package com.vidhub.app;

import android.Manifest;
import android.app.PictureInPictureParams;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.util.Rational;
import android.view.KeyEvent;
import android.webkit.WebSettings;
import android.webkit.WebView;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.BridgeActivity;

import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private static final int REQ_RUNTIME_PERMS = 4201;
    private static final long DOUBLE_TAP_WINDOW_MS = 420L;

    private long lastVolumeKeyAtMs = 0L;
    private int lastVolumeKeyCode = -1;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(VidHubVoicePlugin.class);
        super.onCreate(savedInstanceState);

        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            WebSettings settings = webView.getSettings();
            // Permitir reproducción automática inmediata tras comandos de voz y carga sobre Tailscale HTTP
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }

        requestRecommendedRuntimePermissions();
        handleVoiceTriggerIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleVoiceTriggerIntent(intent);
    }

    private void handleVoiceTriggerIntent(Intent intent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_VOICE_COMMAND.equals(action)
            || Intent.ACTION_ASSIST.equals(action)) {
            triggerVoiceDictationFromHardwareKey();
        }
    }

    private void requestRecommendedRuntimePermissions() {
        List<String> needed = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.POST_NOTIFICATIONS);
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT)
                != PackageManager.PERMISSION_GRANTED) {
                needed.add(Manifest.permission.BLUETOOTH_CONNECT);
            }
        }
        if (!needed.isEmpty()) {
            ActivityCompat.requestPermissions(this, needed.toArray(new String[0]), REQ_RUNTIME_PERMS);
        }
    }

    /**
     * Doble toque rápido en el botón físico de Volumen (Vol+ o Vol-):
     * baja la música al 3%, abre el micrófono Bluetooth del casco (si está conectado) o el del celular
     * y activa el dictado por voz de Google — 100% infalible con guantes y parlante al 100%.
     */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        if (event.getAction() == KeyEvent.ACTION_DOWN
            && event.getRepeatCount() == 0
            && (code == KeyEvent.KEYCODE_VOICE_ASSIST || code == KeyEvent.KEYCODE_ASSIST)) {
            if (triggerVoiceDictationFromHardwareKey()) {
                return true;
            }
        }
        if (event.getAction() == KeyEvent.ACTION_DOWN
            && event.getRepeatCount() == 0
            && (code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN)) {
            long now = System.currentTimeMillis();
            if (code == lastVolumeKeyCode && (now - lastVolumeKeyAtMs) <= DOUBLE_TAP_WINDOW_MS) {
                lastVolumeKeyAtMs = 0L;
                lastVolumeKeyCode = -1;
                if (triggerVoiceDictationFromHardwareKey()) {
                    return true; // Consumir el 2do toque para no alterar el volumen
                }
            } else {
                lastVolumeKeyAtMs = now;
                lastVolumeKeyCode = code;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    public boolean triggerVoiceDictationFromHardwareKey() {
        boolean hasMic = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            == PackageManager.PERMISSION_GRANTED;
        if (!hasMic) {
            VidHubVoicePlugin.notifyHardwareVoiceTrigger();
            return true;
        }
        Intent intent = new Intent(this, VoiceWakeService.class);
        intent.setAction(VoiceWakeService.ACTION_CAPTURE_ONCE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ContextCompat.startForegroundService(this, intent);
        } else {
            startService(intent);
        }
        return true;
    }

    public boolean enterPipMode() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return false;
        }
        try {
            PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder()
                .setAspectRatio(new Rational(16, 9));
            return enterPictureInPictureMode(builder.build());
        } catch (Throwable err) {
            return false;
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        VidHubVoicePlugin.notifyPipModeChanged(isInPictureInPictureMode);
    }
}
