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
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Servicio en primer plano de VidHub para reconocimiento de voz offline (Vosk en español).
 * - Usa AudioSource.VOICE_RECOGNITION con cancelación de eco y supresión de ruido por hardware,
 *   SIN robar AudioFocus (no pausa la música ni cambia Bluetooth A2DP a calidad de llamada).
 * - Reconoce comandos directos en español ("pausar", "reproducir", "siguiente", "pon ...", "busca ...")
 *   y la frase "habilitar sonido" / "activar sonido" para bajar el volumen al 8% y dictar libremente.
 */
public class VoiceWakeService extends Service {
    private static final String TAG = "VidHubVoiceService";
    private static final String CHANNEL_ID = "vidhub_voice_channel";
    private static final int NOTIFICATION_ID = 4102;
    private static final int SAMPLE_RATE = 16000;
    private static final long COMMAND_WINDOW_MS = 6500L;
    private static final long COMMAND_COOLDOWN_MS = 1600L;
    private static final String MODEL_ASSET_DIR = "model-es";
    private static final String MODEL_DEST_DIR = "vosk-model-es-0.42";

    public static final String ACTION_START_CONTINUOUS = "com.vidhub.app.VOICE_START_CONTINUOUS";
    public static final String ACTION_CAPTURE_ONCE = "com.vidhub.app.VOICE_CAPTURE_ONCE";
    public static final String ACTION_STOP = "com.vidhub.app.VOICE_STOP";

    // Frases en español real que Vosk reconoce con alta precisión para abrir ventana con volumen atenuado
    private static final Pattern WAKE_DUCK_PATTERN = Pattern.compile(
        "(?:^|\\s)(?:habilitar\\s+sonido|activar\\s+sonido|habilitar\\s+voz|activar\\s+voz|escuchame|oye\\s+musica|hola\\s+musica|vid\\s*hub|vidhap|bithub)\\b\\s*(.*)$",
        Pattern.CASE_INSENSITIVE
    );

    // Comandos directos de control en español (pueden decirse solos o al final de una frase corta)
    private static final Pattern DIRECT_PAUSE_PATTERN = Pattern.compile(
        "^(?:pausa|pausar|pon\\s+pausa|poner\\s+pausa|detener|deten|detente|para|parar|silencio|callate|pausa\\s+musica|pausa\\s+video|pausar\\s+musica|pausar\\s+video)$"
    );
    private static final Pattern DIRECT_PLAY_PATTERN = Pattern.compile(
        "^(?:reproduce|reproducir|continuar|continua|reanudar|reanuda|seguir|sigue|dale\\s+play|pon\\s+play|quita\\s+pausa|quitar\\s+pausa|play|reproducir\\s+musica|reproducir\\s+video|pon\\s+musica)$"
    );
    private static final Pattern DIRECT_NEXT_PATTERN = Pattern.compile(
        "^(?:siguiente|proxima|proximo|siguiente\\s+cancion|siguiente\\s+video|otra\\s+cancion|cambia\\s+cancion|cambiar\\s+cancion|cambia|cambiar|salta|saltar|pasa\\s+cancion|pasar\\s+cancion)$"
    );
    private static final Pattern DIRECT_PREV_PATTERN = Pattern.compile(
        "^(?:anterior|atras|cancion\\s+anterior|video\\s+anterior|regresa|regresar)$"
    );

    // Comandos directos de búsqueda/reproducción con verbo en español
    private static final Pattern DIRECT_SEARCH_PATTERN = Pattern.compile(
        "(?:^|\\s)(?:ponme|pon|poner|reproduce|reproducir|busca|buscar|quiero\\s+escuchar)\\s+([a-z0-9\\s]{2,})$"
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
    private volatile long captureDeadlineMs = 0L;
    private volatile long lastCommandDispatchedAt = 0L;
    private volatile boolean stopAfterSingleCapture = false;
    private volatile String lastPartialInCapture = "";
    private volatile String lastEmittedHeard = "";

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
            lastEmittedHeard = "";
            pendingRecognizerReset.set(true);
            startForegroundWithType(buildNotification("Voz activa · Di \"pausar\", \"reproducir\", \"pon...\" o \"busca...\""));
            ensureWorkerRunning();
            emit("state", "continuous");
        } else if (ACTION_CAPTURE_ONCE.equals(action)) {
            stopAfterSingleCapture = !continuousActive;
            capturingCommand = true;
            lastPartialInCapture = "";
            captureDeadlineMs = System.currentTimeMillis() + COMMAND_WINDOW_MS;
            pendingRecognizerReset.set(true);
            startForegroundWithType(buildNotification("Escuchando comando de voz..."));
            ensureWorkerRunning();
            emit("wakeDetected", "");
        }

        return continuousActive ? START_STICKY : START_NOT_STICKY;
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
        Recognizer recognizer = null;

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

            recognizer = new Recognizer(voskModel, (float) SAMPLE_RATE);
            short[] pcm = new short[2048];
            recorder.startRecording();

            while (running.get() && (continuousActive || capturingCommand)) {
                if (pendingRecognizerReset.compareAndSet(true, false)) {
                    recognizer.reset();
                }

                int read = recorder.read(pcm, 0, pcm.length);
                if (read <= 0) {
                    continue;
                }

                // Verificar si expiró la ventana de captura con volumen atenuado (6.5s)
                if (capturingCommand && captureDeadlineMs > 0 && System.currentTimeMillis() > captureDeadlineMs) {
                    String fallback = lastPartialInCapture.trim();
                    capturingCommand = false;
                    captureDeadlineMs = 0L;
                    lastPartialInCapture = "";
                    recognizer.reset();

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

                boolean isFinal = recognizer.acceptWaveForm(pcm, read);
                if (isFinal) {
                    String text = extractJsonField(recognizer.getResult(), "text");
                    handleFinalText(text, recognizer);
                    if (stopAfterSingleCapture && !continuousActive && !capturingCommand) {
                        break;
                    }
                } else {
                    String partial = extractJsonField(recognizer.getPartialResult(), "partial");
                    handlePartialText(partial, recognizer);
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
            if (recognizer != null) {
                try { recognizer.close(); } catch (Throwable ignored) {}
            }
            releaseWakeLock();
            if (!continuousActive) {
                stopSelf();
            }
        }
    }

    private void dispatchCommand(String commandText) {
        long now = System.currentTimeMillis();
        if (now - lastCommandDispatchedAt < COMMAND_COOLDOWN_MS) {
            return;
        }
        lastCommandDispatchedAt = now;
        lastEmittedHeard = "";
        emit("command", commandText);
    }

    private boolean isDirectControl(String norm) {
        return DIRECT_PAUSE_PATTERN.matcher(norm).matches()
            || DIRECT_PLAY_PATTERN.matcher(norm).matches()
            || DIRECT_NEXT_PATTERN.matcher(norm).matches()
            || DIRECT_PREV_PATTERN.matcher(norm).matches();
    }

    private void handlePartialText(String partial, Recognizer recognizer) {
        if (partial == null || partial.isEmpty()) return;
        String clean = partial.trim();

        if (capturingCommand) {
            lastPartialInCapture = clean;
            emit("partial", clean);
            return;
        }

        // Mostrar en vivo en la barra lo que Vosk está escuchando para feedback inmediato
        if (!clean.equals(lastEmittedHeard)) {
            lastEmittedHeard = clean;
            emit("heard", clean);
        }

        String norm = normalize(clean);

        // Si dice "habilitar sonido" / "activar sonido" -> bajar volumen al 8% al instante para dictar limpio
        Matcher wake = WAKE_DUCK_PATTERN.matcher(norm);
        if (wake.find()) {
            String after = wake.group(1) != null ? wake.group(1).trim() : "";
            if (after.isEmpty()) {
                capturingCommand = true;
                lastPartialInCapture = "";
                captureDeadlineMs = System.currentTimeMillis() + COMMAND_WINDOW_MS;
                recognizer.reset();
                emit("wakeDetected", "");
                return;
            }
        }

        // Reacción instantánea SOLO para controles inequívocos (no "reproduce" porque puede seguir el nombre de una canción)
        if (DIRECT_PAUSE_PATTERN.matcher(norm).matches()
            || DIRECT_NEXT_PATTERN.matcher(norm).matches()
            || DIRECT_PREV_PATTERN.matcher(norm).matches()) {
            recognizer.reset();
            dispatchCommand(clean);
        }
    }

    private void handleFinalText(String text, Recognizer recognizer) {
        if (text == null || text.trim().isEmpty()) return;
        String clean = text.trim();

        if (capturingCommand) {
            capturingCommand = false;
            captureDeadlineMs = 0L;
            lastPartialInCapture = "";
            recognizer.reset();
            dispatchCommand(clean);
            return;
        }

        String norm = normalize(clean);
        emit("heard", clean);

        // 1. Frase con "habilitar sonido ..." / "activar sonido ..." / "vidhub ..."
        Matcher wake = WAKE_DUCK_PATTERN.matcher(norm);
        if (wake.find()) {
            String after = wake.group(1) != null ? wake.group(1).trim() : "";
            if (after.length() >= 2) {
                dispatchCommand(after);
            } else {
                capturingCommand = true;
                lastPartialInCapture = "";
                captureDeadlineMs = System.currentTimeMillis() + COMMAND_WINDOW_MS;
                recognizer.reset();
                emit("wakeDetected", "");
            }
            return;
        }

        // 2. Comandos directos de control ("pausar", "reproducir", "continuar", "siguiente", "anterior")
        if (isDirectControl(norm)) {
            dispatchCommand(clean);
            return;
        }

        // 3. Comandos directos de búsqueda/reproducción ("pon ...", "busca ...", "reproduce ...")
        Matcher search = DIRECT_SEARCH_PATTERN.matcher(norm);
        if (search.find()) {
            String fullMatch = search.group(0) != null ? search.group(0).trim() : clean;
            String queryPart = search.group(1) != null ? search.group(1).trim() : "";
            if (queryPart.length() >= 2) {
                dispatchCommand(fullMatch);
            }
        }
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
