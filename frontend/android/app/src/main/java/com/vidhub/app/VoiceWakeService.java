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
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.NoiseSuppressor;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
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
import java.util.ArrayList;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Pattern;

/**
 * Motor de voz híbrido de VidHub en 2 fases:
 * - Fase 1 (Vosk offline con gramática cerrada + [unk]): escucha continua 24/7 sin robar AudioFocus
 *   ni pausar tu música. Detecta "pausar", "reproducir", "siguiente", "anterior", "buscar", "cambiar", "habilitar sonido".
 * - Fase 2 (Google SpeechRecognizer nativo de Android + fallback offline Vosk): al decir "buscar" / "cambiar" /
 *   "habilitar sonido" o tocar Hablar, baja la música al 3%, pausa brevemente Vosk y usa el reconocedor de Google
 *   (99% de precisión en español, inglés y nombres de artistas como Bad Bunny, Karol G, Coldplay, Feid) y luego
 *   vuelve de inmediato a la Fase 1.
 */
public class VoiceWakeService extends Service {
    private static final String TAG = "VidHubVoiceService";
    private static final String CHANNEL_ID = "vidhub_voice_channel";
    private static final int NOTIFICATION_ID = 4102;
    private static final int SAMPLE_RATE = 16000;
    private static final long COMMAND_WINDOW_MS = 7500L;
    private static final long ECHO_SETTLE_MS = 220L;
    private static final long BT_SCO_HANDSHAKE_TIMEOUT_MS = 1200L;
    private static final long BT_SCO_SETTLE_MS = 240L;
    private static final long AUDIO_FOCUS_SETTLE_MS = 240L;
    private static final long COMMAND_COOLDOWN_MS = 1600L;
    private static final String MODEL_ASSET_DIR = "model-es";
    private static final String MODEL_DEST_DIR = "vosk-model-es-0.42";

    public static final String ACTION_START_CONTINUOUS = "com.vidhub.app.VOICE_START_CONTINUOUS";
    public static final String ACTION_CAPTURE_ONCE = "com.vidhub.app.VOICE_CAPTURE_ONCE";
    public static final String ACTION_STOP = "com.vidhub.app.VOICE_STOP";
    public static final String EXTRA_ALWAYS_USE_BT_MIC = "always_use_bt_mic";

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
    private static volatile boolean alwaysUseBtMic = false;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean running = new AtomicBoolean(false);
    private final AtomicBoolean pendingRecognizerReset = new AtomicBoolean(false);
    private final AtomicBoolean googleDictationPending = new AtomicBoolean(false);
    private final AtomicBoolean googleDictationRunning = new AtomicBoolean(false);
    private final AtomicBoolean btMicRouted = new AtomicBoolean(false);
    private final AtomicBoolean useBtInProcessDictation = new AtomicBoolean(false);

    private volatile long captureReadyAtMs = 0L;
    private volatile long captureDeadlineMs = 0L;
    private volatile long lastCommandDispatchedAt = 0L;
    private volatile boolean stopAfterSingleCapture = false;
    private volatile String lastPartialInCapture = "";

    private Thread workerThread = null;
    private Model voskModel = null;
    private SpeechRecognizer googleRecognizer = null;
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

    public static boolean isAlwaysUseBtMic() {
        return alwaysUseBtMic;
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
            googleDictationPending.set(false);
            googleDictationRunning.set(false);
            useBtInProcessDictation.set(false);
            destroyGoogleRecognizerOnMain();
            closeBluetoothMic();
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
            if (intent != null && intent.hasExtra(EXTRA_ALWAYS_USE_BT_MIC)) {
                alwaysUseBtMic = intent.getBooleanExtra(EXTRA_ALWAYS_USE_BT_MIC, false);
            }
            continuousActive = true;
            stopAfterSingleCapture = false;
            capturingCommand = false;
            googleDictationPending.set(false);
            googleDictationRunning.set(false);
            useBtInProcessDictation.set(false);
            if (!alwaysUseBtMic) {
                closeBluetoothMic();
            }
            captureDeadlineMs = 0L;
            captureReadyAtMs = 0L;
            pendingRecognizerReset.set(true);
            startForegroundWithType(buildNotification(
                alwaysUseBtMic
                    ? "Micrófono del casco activo · Di \"pausar\", \"siguiente\" o \"buscar\""
                    : "Voz activa · Di \"pausar\", \"reproducir\", \"siguiente\" o \"buscar\""
            ));
            ensureWorkerRunning();
            emit("state", "continuous");
        } else if (ACTION_CAPTURE_ONCE.equals(action)) {
            stopAfterSingleCapture = !continuousActive;
            startForegroundWithType(buildNotification("Música bajada · Habla por el casco o el teléfono..."));
            enterDictationPhase();
            if (useBtInProcessDictation.get()) {
                // Con intercomunicador BT: grabar en nuestro propio proceso con AudioRecord + Vosk (sin choque con Google)
                ensureWorkerRunning();
            } else if (!googleDictationPending.get() && !googleDictationRunning.get()) {
                ensureWorkerRunning();
            } else if (continuousActive) {
                ensureWorkerRunning();
            } else {
                scheduleGoogleDictationOnMain();
            }
        }

        return continuousActive ? START_STICKY : START_NOT_STICKY;
    }

    private boolean hasBluetoothPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT)
                == PackageManager.PERMISSION_GRANTED;
        }
        return true;
    }

    @Nullable
    private AudioDeviceInfo findBluetoothInputDevice(AudioManager am) {
        if (am == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return null;
        try {
            AudioDeviceInfo[] inputs = am.getDevices(AudioManager.GET_DEVICES_INPUTS);
            for (AudioDeviceInfo dev : inputs) {
                int type = dev.getType();
                if (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                    || type == AudioDeviceInfo.TYPE_BLE_HEADSET) {
                    return dev;
                }
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    @Nullable
    private AudioDeviceInfo findBluetoothCommDevice(AudioManager am) {
        if (am == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null;
        try {
            java.util.List<AudioDeviceInfo> devices = am.getAvailableCommunicationDevices();
            for (AudioDeviceInfo dev : devices) {
                int type = dev.getType();
                if (type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                    || type == AudioDeviceInfo.TYPE_BLE_HEADSET) {
                    return dev;
                }
            }
        } catch (Throwable ignored) {
        }
        return null;
    }

    private boolean isBluetoothHeadsetAvailable() {
        try {
            if (!hasBluetoothPermission()) return false;
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                return findBluetoothCommDevice(am) != null || findBluetoothInputDevice(am) != null;
            }
            return findBluetoothInputDevice(am) != null
                || (am.isBluetoothScoAvailableOffCall() && am.isBluetoothA2dpOn());
        } catch (Throwable ignored) {
            return false;
        }
    }

    private void enterDictationPhase() {
        long now = System.currentTimeMillis();
        capturingCommand = true;
        lastPartialInCapture = "";
        pendingRecognizerReset.set(true);

        boolean hasBtHeadset = isBluetoothHeadsetAvailable();
        if (hasBtHeadset) {
            // Con casco/intercomunicador BT: grabar en nuestro propio proceso para enrutar correctamente el micro BT SCO
            useBtInProcessDictation.set(true);
            googleDictationPending.set(false);
            captureReadyAtMs = now + BT_SCO_SETTLE_MS;
            captureDeadlineMs = now + BT_SCO_SETTLE_MS + COMMAND_WINDOW_MS;
            emit("wakeDetected", "bt");
            return;
        }

        useBtInProcessDictation.set(false);
        captureReadyAtMs = now + ECHO_SETTLE_MS;
        captureDeadlineMs = now + ECHO_SETTLE_MS + COMMAND_WINDOW_MS;

        boolean canUseGoogle = false;
        try {
            canUseGoogle = SpeechRecognizer.isRecognitionAvailable(this);
        } catch (Throwable ignored) {
        }

        googleDictationPending.set(canUseGoogle);
        emit("wakeDetected", "phone");
    }

    /**
     * Abre el micrófono Bluetooth del intercomunicador del casco (SCO/BLE) y espera el handshake real
     * antes de crear AudioRecord (en Samsung/Android 12+ abrir AudioRecord antes de que enlace SCO
     * hace que Android grabe desde el micrófono interno del celular).
     */
    private boolean openBluetoothMicIfConnected() {
        try {
            if (!hasBluetoothPermission()) return false;
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return false;

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                AudioDeviceInfo btDevice = findBluetoothCommDevice(am);
                if (btDevice != null) {
                    am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                    boolean ok = am.setCommunicationDevice(btDevice);
                    if (ok) {
                        btMicRouted.set(true);
                        long deadline = System.currentTimeMillis() + BT_SCO_HANDSHAKE_TIMEOUT_MS;
                        while (System.currentTimeMillis() < deadline && running.get()) {
                            AudioDeviceInfo active = am.getCommunicationDevice();
                            if (active != null && (active.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                                || active.getType() == AudioDeviceInfo.TYPE_BLE_HEADSET)) {
                                break;
                            }
                            try { Thread.sleep(50); } catch (InterruptedException ie) { break; }
                        }
                        // Margen breve para que el chip del casco termine de cambiar de A2DP a SCO
                        try { Thread.sleep(180); } catch (InterruptedException ignored) {}
                        Log.i(TAG, "Micrófono Bluetooth del casco enlazado (API 31+): " + btDevice.getProductName());
                        return true;
                    }
                }
            }

            if (am.isBluetoothScoAvailableOffCall()) {
                am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                am.startBluetoothSco();
                am.setBluetoothScoOn(true);
                btMicRouted.set(true);
                long deadline = System.currentTimeMillis() + BT_SCO_HANDSHAKE_TIMEOUT_MS;
                while (System.currentTimeMillis() < deadline && running.get()) {
                    if (am.isBluetoothScoOn()) break;
                    try { Thread.sleep(50); } catch (InterruptedException ie) { break; }
                }
                try { Thread.sleep(180); } catch (InterruptedException ignored) {}
                Log.i(TAG, "Micrófono Bluetooth SCO activado (fallback clásico)");
                return true;
            }
        } catch (Throwable err) {
            Log.w(TAG, "No se pudo enrutar micrófono Bluetooth, usando micrófono del teléfono", err);
        }
        return false;
    }

    /**
     * Cierra el micrófono Bluetooth del casco y regresa inmediatamente a música estéreo HD (A2DP).
     */
    private void closeBluetoothMic() {
        if (!btMicRouted.compareAndSet(true, false)) return;
        try {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                am.clearCommunicationDevice();
            }
            try {
                am.setBluetoothScoOn(false);
                am.stopBluetoothSco();
            } catch (Throwable ignored) {
            }
            am.setMode(AudioManager.MODE_NORMAL);
            Log.i(TAG, "Bluetooth restaurado a modo Música Estéreo HD (A2DP)");
        } catch (Throwable ignored) {
        }
    }

    private void scheduleGoogleDictationOnMain() {
        if (!googleDictationRunning.compareAndSet(false, true)) return;
        googleDictationPending.set(false);

        long startDelay = ECHO_SETTLE_MS;

        mainHandler.postDelayed(() -> {
            if (!capturingCommand || !googleDictationRunning.get()) {
                closeBluetoothMic();
                googleDictationRunning.set(false);
                return;
            }
            try {
                destroyGoogleRecognizerSync();
                googleRecognizer = SpeechRecognizer.createSpeechRecognizer(getApplicationContext());
                googleRecognizer.setRecognitionListener(new RecognitionListener() {
                    @Override public void onReadyForSpeech(Bundle params) {}
                    @Override public void onBeginningOfSpeech() {}
                    @Override public void onRmsChanged(float rmsdB) {}
                    @Override public void onBufferReceived(byte[] buffer) {}
                    @Override public void onEndOfSpeech() {}
                    @Override public void onEvent(int eventType, Bundle params) {}

                    @Override
                    public void onPartialResults(Bundle partialResults) {
                        if (!capturingCommand) return;
                        ArrayList<String> list = partialResults != null
                            ? partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            : null;
                        if (list != null && !list.isEmpty()) {
                            String txt = list.get(0) != null ? list.get(0).trim() : "";
                            if (!txt.isEmpty()) {
                                lastPartialInCapture = txt;
                                emit("partial", txt);
                            }
                        }
                    }

                    @Override
                    public void onResults(Bundle results) {
                        ArrayList<String> list = results != null
                            ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            : null;
                        String best = (list != null && !list.isEmpty() && list.get(0) != null)
                            ? list.get(0).trim()
                            : lastPartialInCapture.trim();
                        finishGoogleDictation(best, false);
                    }

                    @Override
                    public void onError(int error) {
                        Log.w(TAG, "Google SpeechRecognizer error=" + error);
                        // Si falla red/servidor de Google, caer automáticamente a Vosk offline
                        boolean networkFailure = (error == SpeechRecognizer.ERROR_NETWORK
                            || error == SpeechRecognizer.ERROR_NETWORK_TIMEOUT
                            || error == SpeechRecognizer.ERROR_SERVER
                            || error == SpeechRecognizer.ERROR_CLIENT);
                        if (networkFailure && lastPartialInCapture.trim().isEmpty()) {
                            fallbackToVoskOfflineDictation();
                        } else {
                            finishGoogleDictation(lastPartialInCapture.trim(), false);
                        }
                    }
                });

                Intent recIntent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                recIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                recIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "es-PE");
                recIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "es-PE");
                recIntent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
                recIntent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
                recIntent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1400L);
                googleRecognizer.startListening(recIntent);
            } catch (Throwable err) {
                Log.w(TAG, "No se pudo abrir Google SpeechRecognizer, usando Vosk offline", err);
                fallbackToVoskOfflineDictation();
            }
        }, startDelay);
    }

    private void fallbackToVoskOfflineDictation() {
        destroyGoogleRecognizerOnMain();
        closeBluetoothMic();
        googleDictationRunning.set(false);
        googleDictationPending.set(false);
        long now = System.currentTimeMillis();
        captureReadyAtMs = now + 100L;
        captureDeadlineMs = now + COMMAND_WINDOW_MS;
        pendingRecognizerReset.set(true);
        ensureWorkerRunning();
    }

    private void finishGoogleDictation(String capturedText, boolean silentCancel) {
        destroyGoogleRecognizerSync();
        closeBluetoothMic();
        capturingCommand = false;
        captureDeadlineMs = 0L;
        lastPartialInCapture = "";
        googleDictationPending.set(false);

        // Dar ~240ms para que Android libere AudioFocus del reconocedor de Google antes de reproducir/retomar Vosk
        mainHandler.postDelayed(() -> {
            googleDictationRunning.set(false);
            if (!silentCancel && capturedText != null && capturedText.length() >= 2) {
                dispatchCommand(capturedText);
            } else {
                emit("captureEnded", "");
            }
            if (stopAfterSingleCapture && !continuousActive) {
                stopSelf();
            }
        }, AUDIO_FOCUS_SETTLE_MS);
    }

    private void destroyGoogleRecognizerSync() {
        if (googleRecognizer != null) {
            try { googleRecognizer.cancel(); } catch (Throwable ignored) {}
            try { googleRecognizer.destroy(); } catch (Throwable ignored) {}
            googleRecognizer = null;
        }
    }

    private void destroyGoogleRecognizerOnMain() {
        mainHandler.post(this::destroyGoogleRecognizerSync);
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

    private AudioRecord createRecorder(int bufferSize, boolean preferBtMic) {
        AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        AudioDeviceInfo btInput = preferBtMic ? findBluetoothInputDevice(am) : null;

        int[] sources = preferBtMic
            ? new int[] {
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                MediaRecorder.AudioSource.MIC,
                MediaRecorder.AudioSource.VOICE_RECOGNITION
            }
            : new int[] {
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
                    if (btInput != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        boolean prefOk = candidate.setPreferredDevice(btInput);
                        Log.i(TAG, "setPreferredDevice(" + btInput.getProductName() + ")=" + prefOk);
                    }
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

            commandRecognizer = new Recognizer(voskModel, (float) SAMPLE_RATE, CLOSED_COMMAND_GRAMMAR);
            dictationRecognizer = new Recognizer(voskModel, (float) SAMPLE_RATE);

            short[] pcm = new short[2048];
            boolean recorderBoundToBt = false;

            while (running.get() && (continuousActive || capturingCommand)) {
                // Si toca Fase 2 con Google SpeechRecognizer (sin BT), liberar temporalmente AudioRecord
                if (googleDictationPending.get() || googleDictationRunning.get()) {
                    if (recorder != null) {
                        try { recorder.stop(); } catch (Throwable ignored) {}
                        try { recorder.release(); } catch (Throwable ignored) {}
                        recorder = null;
                        recorderBoundToBt = false;
                    }
                    if (aec != null) {
                        try { aec.release(); } catch (Throwable ignored) {}
                        aec = null;
                    }
                    if (ns != null) {
                        try { ns.release(); } catch (Throwable ignored) {}
                        ns = null;
                    }

                    if (googleDictationPending.get()) {
                        scheduleGoogleDictationOnMain();
                    }
                    try {
                        Thread.sleep(90);
                    } catch (InterruptedException ie) {
                        break;
                    }
                    continue;
                }

                // Determinar si debemos usar micrófono Bluetooth del casco (Fase 2 BT o modo casco continuo)
                boolean wantBtMic = (capturingCommand && useBtInProcessDictation.get())
                    || (continuousActive && alwaysUseBtMic && isBluetoothHeadsetAvailable());
                if (wantBtMic && !recorderBoundToBt) {
                    if (recorder != null) {
                        try { recorder.stop(); } catch (Throwable ignored) {}
                        try { recorder.release(); } catch (Throwable ignored) {}
                        recorder = null;
                    }
                    if (aec != null) { try { aec.release(); } catch (Throwable ignored) {} aec = null; }
                    if (ns != null) { try { ns.release(); } catch (Throwable ignored) {} ns = null; }
                    boolean btOpened = openBluetoothMicIfConnected();
                    recorderBoundToBt = btOpened;
                    if (capturingCommand) {
                        long afterHandshake = System.currentTimeMillis();
                        captureReadyAtMs = afterHandshake + BT_SCO_SETTLE_MS;
                        captureDeadlineMs = afterHandshake + BT_SCO_SETTLE_MS + COMMAND_WINDOW_MS;
                    }
                } else if (!wantBtMic && recorderBoundToBt) {
                    if (recorder != null) {
                        try { recorder.stop(); } catch (Throwable ignored) {}
                        try { recorder.release(); } catch (Throwable ignored) {}
                        recorder = null;
                    }
                    if (aec != null) { try { aec.release(); } catch (Throwable ignored) {} aec = null; }
                    if (ns != null) { try { ns.release(); } catch (Throwable ignored) {} ns = null; }
                    closeBluetoothMic();
                    recorderBoundToBt = false;
                }

                // Asegurar AudioRecord abierto para Vosk (Fase 1 o Fase 2 in-process BT/offline)
                if (recorder == null) {
                    recorder = createRecorder(bufferSize, recorderBoundToBt);
                    if (recorder == null) {
                        emit("error", "No se pudo inicializar el micrófono del dispositivo.");
                        break;
                    }
                    // En micrófono del teléfono aplicar AEC/NS; en casco BT no (el intercom ya tiene DSP/CVC propio)
                    if (!recorderBoundToBt) {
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
                    }
                    commandRecognizer.reset();
                    dictationRecognizer.reset();
                    recorder.startRecording();

                    // Verificar a qué micrófono enrutó realmente Android e informar a la UI
                    boolean actuallyBt = recorderBoundToBt;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                        try {
                            AudioDeviceInfo routed = recorder.getRoutedDevice();
                            if (routed != null) {
                                int rType = routed.getType();
                                actuallyBt = (rType == AudioDeviceInfo.TYPE_BLUETOOTH_SCO
                                    || rType == AudioDeviceInfo.TYPE_BLE_HEADSET);
                                Log.i(TAG, "AudioRecord enrutado realmente a: " + routed.getProductName() + " (type=" + rType + ")");
                            }
                        } catch (Throwable ignored) {
                        }
                    }
                    emit("micRoute", actuallyBt ? "bt" : "phone");
                }

                if (pendingRecognizerReset.compareAndSet(true, false)) {
                    commandRecognizer.reset();
                    dictationRecognizer.reset();
                }

                int read = recorder.read(pcm, 0, pcm.length);
                if (read <= 0) {
                    continue;
                }

                long now = System.currentTimeMillis();

                // Fase 2 in-process (micrófono del casco BT o fallback offline)
                if (capturingCommand) {
                    if (now < captureReadyAtMs) {
                        continue;
                    }
                    if (captureDeadlineMs > 0 && now > captureDeadlineMs) {
                        String fallback = cleanUnknownTokens(lastPartialInCapture);
                        capturingCommand = false;
                        useBtInProcessDictation.set(false);
                        captureDeadlineMs = 0L;
                        lastPartialInCapture = "";
                        dictationRecognizer.reset();
                        commandRecognizer.reset();
                        if (recorderBoundToBt && !(continuousActive && alwaysUseBtMic)) {
                            try { recorder.stop(); } catch (Throwable ignored) {}
                            try { recorder.release(); } catch (Throwable ignored) {}
                            recorder = null;
                            closeBluetoothMic();
                            recorderBoundToBt = false;
                        }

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
                            useBtInProcessDictation.set(false);
                            captureDeadlineMs = 0L;
                            lastPartialInCapture = "";
                            dictationRecognizer.reset();
                            commandRecognizer.reset();
                            if (recorderBoundToBt && !(continuousActive && alwaysUseBtMic)) {
                                try { recorder.stop(); } catch (Throwable ignored) {}
                                try { recorder.release(); } catch (Throwable ignored) {}
                                recorder = null;
                                closeBluetoothMic();
                                recorderBoundToBt = false;
                            }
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

                // FASE 1: Vosk con gramática cerrada mientras suena la música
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
            closeBluetoothMic();
            releaseWakeLock();
            if (!continuousActive && !googleDictationRunning.get()) {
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

        if (DICTATION_TRIGGER_PATTERN.matcher(norm).matches()) {
            commandRecognizer.reset();
            dictationRecognizer.reset();
            enterDictationPhase();
            return;
        }

        if (DIRECT_CONTROL_PATTERN.matcher(norm).matches()) {
            commandRecognizer.reset();
            dispatchCommand(cleaned);
            return;
        }

        // Detectar disparadores o controles en cualquier parte de la frase (incluyendo parciales, ej. "buscar Maluma")
        String[] parts = norm.split("\\s+");
        if (parts.length > 0) {
            for (int i = 0; i < parts.length; i++) {
                String one = parts[i];
                String two = (i + 1 < parts.length) ? (one + " " + parts[i + 1]) : "";
                if (DICTATION_TRIGGER_PATTERN.matcher(two).matches()
                    || DICTATION_TRIGGER_PATTERN.matcher(one).matches()) {
                    commandRecognizer.reset();
                    dictationRecognizer.reset();
                    enterDictationPhase();
                    return;
                }
            }
            if (isFinal) {
                String lastOne = parts[parts.length - 1];
                String lastTwo = parts.length >= 2 ? parts[parts.length - 2] + " " + lastOne : "";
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
        googleDictationPending.set(false);
        googleDictationRunning.set(false);
        destroyGoogleRecognizerOnMain();
        closeBluetoothMic();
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
