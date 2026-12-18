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
 * - Usa AudioRecord con VOICE_COMMUNICATION (cancelación de eco por hardware) SIN robar AudioFocus,
 *   por lo que NO pausa la música en reproducción ni fuerza Bluetooth SCO mono.
 * - Soporta escucha continua ("VidHub ..." / "habilitar sonido") y captura puntual de 1 comando.
 */
public class VoiceWakeService extends Service {
    private static final String TAG = "VidHubVoiceService";
    private static final String CHANNEL_ID = "vidhub_voice_channel";
    private static final int NOTIFICATION_ID = 4102;
    private static final int SAMPLE_RATE = 16000;
    private static final long COMMAND_WINDOW_MS = 6500L;
    private static final String MODEL_ASSET_DIR = "model-es";
    private static final String MODEL_DEST_DIR = "vosk-model-es-0.42";

    public static final String ACTION_START_CONTINUOUS = "com.vidhub.app.VOICE_START_CONTINUOUS";
    public static final String ACTION_CAPTURE_ONCE = "com.vidhub.app.VOICE_CAPTURE_ONCE";
    public static final String ACTION_STOP = "com.vidhub.app.VOICE_STOP";

    private static final Pattern WAKE_PATTERN = Pattern.compile(
        "(?:^|\\s)(?:(?:oye|ok)\\s+)?(?:vid\\s*hub|vidhap|vidhab|vid\\s*app|vidap|bit\\s*hub|bithub|beat\\s*hub|big\\s*hub|bid\\s*hub|bidhub|habilitar\\s+sonido|activar\\s+sonido|activar\\s+voz|habilitar\\s+voz)\\b\\s*(.*)$",
        Pattern.CASE_INSENSITIVE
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
            startForegroundWithType(buildNotification("Modo Moto activo · Di \"VidHub...\" o \"habilitar sonido\""));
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
                wakeLock.acquire(4 * 60 * 60 * 1000L); // Máx 4h de seguridad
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

            recorder = new AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufferSize
            );

            if (recorder.getState() != AudioRecord.STATE_INITIALIZED) {
                recorder.release();
                recorder = new AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufferSize
                );
            }

            if (recorder.getState() != AudioRecord.STATE_INITIALIZED) {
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

                // Verificar si expiró la ventana de captura de comando (6.5s)
                if (capturingCommand && captureDeadlineMs > 0 && System.currentTimeMillis() > captureDeadlineMs) {
                    String fallback = lastPartialInCapture.trim();
                    capturingCommand = false;
                    captureDeadlineMs = 0L;
                    lastPartialInCapture = "";
                    recognizer.reset();

                    if (fallback.length() >= 2) {
                        emit("command", fallback);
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

    private void handlePartialText(String partial, Recognizer recognizer) {
        if (partial == null || partial.isEmpty()) return;

        if (capturingCommand) {
            lastPartialInCapture = partial;
            emit("partial", partial);
            return;
        }

        // En espera de wake-word: detectar "vidhub" / "habilitar sonido" apenas aparezca para bajar el volumen al instante
        String norm = normalize(partial);
        Matcher m = WAKE_PATTERN.matcher(norm);
        if (m.find()) {
            String after = m.group(1) != null ? m.group(1).trim() : "";
            // Solo bajar volumen de inmediato si dijo la palabra clave sola ("vidhub" / "habilitar sonido")
            if (after.isEmpty()) {
                capturingCommand = true;
                lastPartialInCapture = "";
                captureDeadlineMs = System.currentTimeMillis() + COMMAND_WINDOW_MS;
                recognizer.reset();
                emit("wakeDetected", "");
            }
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
            emit("command", clean);
            return;
        }

        // En modo escucha continua: verificar si dijo la frase completa con wake-word ("vidhub pon maluma", "vidhub pausa")
        String norm = normalize(clean);
        Matcher m = WAKE_PATTERN.matcher(norm);
        if (m.find()) {
            String after = m.group(1) != null ? m.group(1).trim() : "";
            if (after.length() >= 2) {
                emit("command", "vidhub " + after);
            } else {
                capturingCommand = true;
                lastPartialInCapture = "";
                captureDeadlineMs = System.currentTimeMillis() + COMMAND_WINDOW_MS;
                recognizer.reset();
                emit("wakeDetected", "");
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
            .setContentTitle("VidHub · Manos Libres")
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
