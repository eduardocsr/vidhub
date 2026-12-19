package com.vidhub.app;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.content.res.AssetManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.NoiseSuppressor;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;
import org.vosk.LibVosk;
import org.vosk.LogLevel;
import org.vosk.Model;
import org.vosk.Recognizer;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.Normalizer;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

/**
 * Servicio en primer plano de VidHub con motor Vosk offline en 2 fases (compartiendo el mismo modelo):
 * - Fase 1 (commandRecognizer con gramática cerrada + [unk]): absorbe letras de música y ruido de fondo,
 *   detectando limpiamente "pausar", "reproducir", "siguiente", "anterior", "buscar", "cambiar", "habilitar sonido".
 * - Fase 2 (dictationRecognizer con diccionario completo): al detectar "buscar" / "cambiar" / "habilitar sonido"
 *   (o tocar el botón), baja la música al 3%, espera 220ms para limpiar el eco del parlante y captura el nombre
 *   exacto de la canción sin mezcla de música.
 */
public class VoiceWakeService extends Service {
    private static final String TAG = "VidHubVoiceService";
    private static final String CHANNEL_ID = "vidhub_voice_channel";
    private static final int NOTIFICATION_ID = 4102;
    private static final int SAMPLE_RATE = 16000;
    private static final long COMMAND_WINDOW_MS = 6500L;
    private static final long ECHO_SETTLE_MS = 220L;
    private static final long COMMAND_COOLDOWN_MS = 1600L;
    private static final String MODEL_ASSET_DIR = "model-es";
    private static final String MODEL_DEST_DIR = "vosk-model-es-0.42";

    public static final String ACTION_START_CONTINUOUS = "com.vidhub.app.VOICE_START_CONTINUOUS";
    public static final String ACTION_CAPTURE_ONCE = "com.vidhub.app.VOICE_CAPTURE_ONCE";
    public static final String ACTION_STOP = "com.vidhub.app.VOICE_STOP";

    // Gramática cerrada para Fase 1: absorbe letras de canciones en [unk] y prioriza comandos exactos
    private static final String CLOSED_COMMAND_GRAMMAR = "["
        + "\"habilitar sonido\", \"activar sonido\", \"habilitar voz\", \"activar voz\", "
        + "\"buscar\", \"buscar cancion\", \"buscar video\", \"cambiar\", \"cambiar cancion\", \"poner cancion\", "
        + "\"pausar\", \"pausa\", \"detener\", \"deten\", "
        + "\"reproducir\", \"reproduce\", \"continuar\", \"reanudar\", \"seguir\", "
        + "\"siguiente\", \"otra cancion\", \"anterior\", "
        + "\"[unk]\""
        + "]";

    private static final Pattern DICTATION_TRIGGER_PATTERN = Pattern.compile(
        "^(?:habilitar\\s+sonido|activar\\s+sonido|habilitar\\s+voz|activar\\s+voz|buscar|buscar\\s+cancion|buscar\\s+video|cambiar|cambiar\\s+cancion|poner\\s+cancion)$"
    );

    private static final Pattern DIRECT_CONTROL_PATTERN = Pattern.compile(
        "^(?:pausar|pausa|detener|deten|reproducir|reproduce|continuar|reanudar|seguir|siguiente|otra\\s+cancion|anterior)$"
    );

    public interface EventBridge {
        void onVoiceEvent(String type, String text, boolean continuous, boolean capturing);
    }

    private static volatile EventBridge eventBridge = null;
    private static volatile boolean continuousActive = false;
    private static volatile boolean capturingCommand = false;
    private static volatile boolean modelReady = false;

    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicBoolean pendingRecognizerReset = new AtomicBoolean(false);
    private volatile long captureReadyAtMs = 0L;
    private volatile long captureDeadlineMs = 0L;
    private volatile long lastCommandDispatchedAt = 0L;
    private volatile boolean stopAfterSingleCapture = false;
    private volatile String lastPartialInCapture = "";

    private Thread workerThread = null;
    private Model voskModel = null;
    private PowerManager.WakeLock wakeLock = null;

    public static void setEventBridge(@Nullable EventBridge bridge) {
        eventBridge = bridge;
    }

    public static boolean isContinuousActive() {
        return continuousActive;
    }

    public static boolean isCapturingCommand() {
        return capturingCommand;
    }

    public static boolean isModelReady() {
        return modelReady;
    }

    private void emit(String type, String text) {
        EventBridge bridge = eventBridge;
        if (bridge != null) {
            bridge.onVoiceEvent(type, text != null ? text : "", continuousActive, capturingCommand);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        try {
            LibVosk.setLogLevel(LogLevel.WARNINGS);
        } catch (Throwable ignored) {
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START_CONTINUOUS;

        if (ACTION_STOP.equals(action)) {
            continuousActive = false;
            capturingCommand = false;
            stopAfterSingleCapture = false;
            emit("state", "stopped");
            stopSelf();
            return START_NOT_STICKY;
        }

        boolean hasMic = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            == PackageManager.PERMISSION_GRANTED;
        if (!hasMic) {
            emit("error", "Permiso de micrófono no concedido.");
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_START_CONTINUOUS.equals(action)) {
            continuousActive = true;
            stopAfterSingleCapture = false;
            capturingCommand = false;
            captureDeadlineMs = 0L;
            captureReadyAtMs = 0L;
            pendingRecognizerReset.set(true);
            startForegroundWithType(buildNotification("Voz activa · Di \"pausar\", \"reproducir\", \"siguiente\" o \"buscar\""));
            ensureWorkerRunning();
            emit("state", "continuous");
        } else if (ACTION_CAPTURE_ONCE.equals(action)) {
            stopAfterSingleCapture = !continuousActive;
            enterDictationPhase();
            pendingRecognizerReset.set(true);
            startForegroundWithType(buildNotification("Música bajada · Di el nombre de la canción..."));
            ensureWorkerRunning();
        }

        return continuousActive ? START_STICKY : START_NOT_STICKY;
    }

    private void enterDictationPhase() {
        long now = System.currentTimeMillis();
        capturingCommand = true;
        lastPartialInCapture = "";
        captureReadyAtMs = now + ECHO_SETTLE_MS;
        captureDeadlineMs = now + ECHO_SETTLE_MS + COMMAND_WINDOW_MS;
        emit("wakeDetected", "");
    }

    private void startForegroundWithType(Notification notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            int fgType = ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                | ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK;
            startForeground(NOTIFICATION_ID, notification, fgType);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void ensureWorkerRunning() {
        if (running.compareAndSet(false, true)) {
            acquireWakeLock();
            workerThread = new Thread(this::runRecognitionLoop, "VidHubVoskWorker");
            workerThread.setPriority(Thread.NORM_PRIORITY);
            workerThread.start();
        }
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "VidHub::MotoVoiceLock");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(4 * 60 * 60 * 1000L);
            }
        } catch (Throwable ignored) {
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Throwable ignored) {
        }
    }

    private AudioRecord createRecorder(int bufferSize) {
        int[] sources = new int[] {
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            MediaRecorder.AudioSource.MIC,
            MediaRecorder.AudioSource.VOICE_COMMUNICATION
        };
        for (int source : sources) {
            AudioRecord candidate = null;
            try {
                candidate = new AudioRecord(
                    source,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufferSize
                );
                if (candidate.getState() == AudioRecord.STATE_INITIALIZED) {
                    Log.i(TAG, "AudioRecord inicializado con AudioSource=" + source);
                    return candidate;
                }
                candidate.release();
            } catch (Throwable ignored) {
                if (candidate != null) {
                    try { candidate.release(); } catch (Throwable ignored2) {}
                }
            }
        }
        return null;
    }

    private void runRecognitionLoop() {
        AudioRecord recorder = null;
        AcousticEchoCanceler aec = null;
        NoiseSuppressor ns = null;
        Recognizer commandRecognizer = null;
        Recognizer dictationRecognizer = null;

        try {
            emit("state", "loadingModel");
            File modelDir = unpackModelIfNeeded();
            if (modelDir == null) {
                emit("error", "Modelo de voz en español no encontrado dentro del APK.");
                stopSelf();
                return;
            }

            if (voskModel == null) {
                voskModel = new Model(modelDir.getAbsolutePath());
            }
            modelReady = true;
            emit("state", capturingCommand ? "capturing" : "listening");

            int minBuf = AudioRecord.getMinBufferSize(
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            );
            int bufferSize = Math.max(minBuf * 2, 4096);

            recorder = createRecorder(bufferSize);
            if (recorder == null) {
                emit("error", "No se pudo inicializar el micrófono del dispositivo.");
                stopSelf();
                return;
            }

            int sessionId = recorder.getAudioSessionId();
            try {
                if (AcousticEchoCanceler.isAvailable()) {
                    aec = AcousticEchoCanceler.create(sessionId);
                    if (aec != null) aec.setEnabled(true);
                }
                if (NoiseSuppressor.isAvailable()) {
                    ns = NoiseSuppressor.create(sessionId);
                    if (ns != null) ns.setEnabled(true);
                }
            } catch (Throwable ignored) {
            }

            // Dos reconocedores compartiendo el mismo modelo: gramática cerrada (Fase 1) + diccionario completo (Fase 2)
            commandRecognizer = new Recognizer(voskModel, (float) SAMPLE_RATE, CLOSED_COMMAND_GRAMMAR);
            dictationRecognizer = new Recognizer(voskModel, (float) SAMPLE_RATE);

            short[] pcm = new short[2048];
            recorder.startRecording();

            while (running.get() && (continuousActive || capturingCommand)) {
                if (pendingRecognizerReset.compareAndSet(true, false)) {
                    commandRecognizer.reset();
                    dictationRecognizer.reset();
                }

                int read = recorder.read(pcm, 0, pcm.length);
                if (read <= 0) {
                    continue;
                }

                long now = System.currentTimeMillis();

                if (capturingCommand) {
                    // Esperar 220ms tras bajar la música al 3% para que no entre eco residual al dictado
                    if (now < captureReadyAtMs) {
                        continue;
                    }

                    // Verificar si venció la ventana de dictado (6.5s)
                    if (captureDeadlineMs > 0 && now > captureDeadlineMs) {
                        String fallback = cleanUnknownTokens(lastPartialInCapture);
                        capturingCommand = false;
                        captureDeadlineMs = 0L;
                        lastPartialInCapture = "";
                        dictationRecognizer.reset();
                        commandRecognizer.reset();

                        if (fallback.length() >= 2) {
                            dispatchCommand(fallback);
                        } else {
                            emit("captureEnded", "");
                        }
                        if (stopAfterSingleCapture && !continuousActive) {
                            break;
                        }
                        continue;
                    }

                    boolean isFinal = dictationRecognizer.acceptWaveForm(pcm, read);
                    if (isFinal) {
                        String text = cleanUnknownTokens(extractJsonField(dictationRecognizer.getResult(), "text"));
                        if (text.length() >= 2) {
                            capturingCommand = false;
                            captureDeadlineMs = 0L;
                            lastPartialInCapture = "";
                            dictationRecognizer.reset();
                            commandRecognizer.reset();
                            dispatchCommand(text);
                            if (stopAfterSingleCapture && !continuousActive) {
                                break;
                            }
                        }
                    } else {
                        String partial = cleanUnknownTokens(extractJsonField(dictationRecognizer.getPartialResult(), "partial"));
                        if (!partial.isEmpty()) {
                            lastPartialInCapture = partial;
                            emit("partial", partial);
                        }
                    }
                    continue;
                }

                // FASE 1: Gramática cerrada mientras suena la música (ignora letras como [unk])
                boolean isFinal = commandRecognizer.acceptWaveForm(pcm, read);
                if (isFinal) {
                    String raw = extractJsonField(commandRecognizer.getResult(), "text");
                    handleClosedGrammarResult(raw, commandRecognizer, dictationRecognizer, true);
                } else {
                    String partial = extractJsonField(commandRecognizer.getPartialResult(), "partial");
                    handleClosedGrammarResult(partial, commandRecognizer, dictationRecognizer, false);
                }
            }
        } catch (Throwable err) {
            Log.e(TAG, "Error en reconocimiento Vosk", err);
            emit("error", "Error en motor de voz offline: " + err.getMessage());
        } finally {
            running.set(false);
            if (recorder != null) {
                try { recorder.stop(); } catch (Throwable ignored) {}
                try { recorder.release(); } catch (Throwable ignored) {}
            }
            if (aec != null) {
                try { aec.release(); } catch (Throwable ignored) {}
            }
            if (ns != null) {
                try { ns.release(); } catch (Throwable ignored) {}
            }
            if (commandRecognizer != null) {
                try { commandRecognizer.close(); } catch (Throwable ignored) {}
            }
            if (dictationRecognizer != null) {
                try { dictationRecognizer.close(); } catch (Throwable ignored) {}
            }
            releaseWakeLock();
            if (!continuousActive) {
                stopSelf();
            }
        }
    }

    private void handleClosedGrammarResult(
        String rawText,
        Recognizer commandRecognizer,
        Recognizer dictationRecognizer,
        boolean isFinal
    ) {
        String cleaned = cleanUnknownTokens(rawText);
        if (cleaned.isEmpty()) return;

        String norm = normalize(cleaned);
        if (norm.isEmpty()) return;

        long now = System.currentTimeMillis();
        if (now - lastCommandDispatchedAt < COMMAND_COOLDOWN_MS) {
            return;
        }

        // 1. Disparador de Fase 2 ("buscar", "cambiar", "habilitar sonido"): baja música al 3% de inmediato
        if (DICTATION_TRIGGER_PATTERN.matcher(norm).matches()) {
            commandRecognizer.reset();
            dictationRecognizer.reset();
            enterDictationPhase();
            return;
        }

        // 2. Comandos de control exactos ("pausar", "reproducir", "siguiente", "anterior")
        if (DIRECT_CONTROL_PATTERN.matcher(norm).matches()) {
            commandRecognizer.reset();
            dispatchCommand(cleaned);
            return;
        }

        // Si en final vienen varios tokens con [unk] mezclado, extraer la última frase reconocida válida
        if (isFinal) {
            String[] parts = norm.split("\\s+");
            if (parts.length > 0) {
                String lastOne = parts[parts.length - 1];
                String lastTwo = parts.length >= 2 ? parts[parts.length - 2] + " " + lastOne : "";
                if (DICTATION_TRIGGER_PATTERN.matcher(lastTwo).matches()
                    || DICTATION_TRIGGER_PATTERN.matcher(lastOne).matches()) {
                    commandRecognizer.reset();
                    dictationRecognizer.reset();
                    enterDictationPhase();
                    return;
                }
                if (DIRECT_CONTROL_PATTERN.matcher(lastTwo).matches()) {
                    commandRecognizer.reset();
                    dispatchCommand(lastTwo);
                } else if (DIRECT_CONTROL_PATTERN.matcher(lastOne).matches()) {
                    commandRecognizer.reset();
                    dispatchCommand(lastOne);
                }
            }
        }
    }

    private void dispatchCommand(String commandText) {
        long now = System.currentTimeMillis();
        if (now - lastCommandDispatchedAt < COMMAND_COOLDOWN_MS) {
            return;
        }
        lastCommandDispatchedAt = now;
        emit("command", commandText);
    }

    private static String cleanUnknownTokens(String text) {
        if (text == null || text.isEmpty()) return "";
        return text
            .replace("[unk]", " ")
            .replaceAll("\\s+", " ")
            .trim();
    }

    private static String normalize(String input) {
        String n = Normalizer.normalize(input.toLowerCase(Locale.ROOT), Normalizer.Form.NFD);
        return n.replaceAll("[\\p{InCombiningDiacriticalMarks}]", "").replaceAll("\\s+", " ").trim();
    }

    private static String extractJsonField(String jsonStr, String field) {
        if (jsonStr == null || jsonStr.isEmpty()) return "";
        try {
            JSONObject obj = new JSONObject(jsonStr);
            return obj.optString(field, "").trim();
        } catch (Throwable ignored) {
            return "";
        }
    }

    @Nullable
    private File unpackModelIfNeeded() throws IOException {
        File destDir = new File(getFilesDir(), MODEL_DEST_DIR);
        File readyMarker = new File(destDir, ".ready");
        if (readyMarker.exists() && destDir.isDirectory()) {
            return destDir;
        }

        AssetManager assets = getAssets();
        String[] topEntries = assets.list(MODEL_ASSET_DIR);
        if (topEntries == null || topEntries.length == 0) {
            return null;
        }

        if (destDir.exists()) {
            deleteRecursive(destDir);
        }
        if (!destDir.mkdirs()) {
            throw new IOException("No se pudo crear el directorio del modelo de voz.");
        }

        copyAssetFolder(assets, MODEL_ASSET_DIR, destDir);
        if (!readyMarker.createNewFile()) {
            Log.w(TAG, "No se pudo crear marcador .ready");
        }
        return destDir;
    }

    private void copyAssetFolder(AssetManager assets, String assetPath, File destDir) throws IOException {
        String[] children = assets.list(assetPath);
        if (children == null || children.length == 0) {
            copyAssetFile(assets, assetPath, destDir);
            return;
        }
        if (!destDir.exists() && !destDir.mkdirs()) {
            throw new IOException("No se pudo crear carpeta: " + destDir.getAbsolutePath());
        }
        for (String child : children) {
            String childAssetPath = assetPath + "/" + child;
            File childDest = new File(destDir, child);
            String[] grandChildren = assets.list(childAssetPath);
            if (grandChildren != null && grandChildren.length > 0) {
                copyAssetFolder(assets, childAssetPath, childDest);
            } else {
                copyAssetFile(assets, childAssetPath, childDest);
            }
        }
    }

    private void copyAssetFile(AssetManager assets, String assetPath, File destFile) throws IOException {
        try (InputStream in = assets.open(assetPath);
             OutputStream out = new FileOutputStream(destFile)) {
            byte[] buf = new byte[16384];
            int len;
            while ((len = in.read(buf)) > 0) {
                out.write(buf, 0, len);
            }
        }
    }

    private void deleteRecursive(File file) {
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursive(c);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID,
                "VidHub · Modo Moto y Voz",
                NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Mantiene activa la escucha de voz offline y el audio en segundo plano");
            channel.setShowBadge(false);
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.createNotificationChannel(channel);
            }
        }
    }

    private Notification buildNotification(String subtitle) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent openPending = PendingIntent.getActivity(this, 0, openIntent, piFlags);

        Intent stopIntent = new Intent(this, VoiceWakeService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPending = PendingIntent.getService(this, 1, stopIntent, piFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("VidHub · Voz Activa")
            .setContentText(subtitle)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(openPending)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Apagar", stopPending)
            .build();
    }

    @Override
    public void onDestroy() {
        running.set(false);
        continuousActive = false;
        capturingCommand = false;
        if (workerThread != null) {
            workerThread.interrupt();
            workerThread = null;
        }
        if (voskModel != null) {
            try { voskModel.close(); } catch (Throwable ignored) {}
            voskModel = null;
        }
        releaseWakeLock();
        emit("state", "stopped");
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
