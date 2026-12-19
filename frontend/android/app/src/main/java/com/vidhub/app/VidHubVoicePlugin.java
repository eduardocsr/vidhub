package com.vidhub.app;

import android.Manifest;
import android.app.Activity;
import android.app.role.RoleManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.provider.Settings;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "VidHubVoice",
    permissions = {
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
    }
)
public class VidHubVoicePlugin extends Plugin {
    private static volatile VidHubVoicePlugin activeInstance = null;
    private String pendingAction = null;
    private boolean pendingAlwaysUseBtMic = false;

    public static void notifyPipModeChanged(boolean active) {
        VidHubVoicePlugin inst = activeInstance;
        if (inst != null) {
            JSObject payload = new JSObject();
            payload.put("active", active);
            inst.notifyListeners("pipChanged", payload, true);
        }
    }

    public static void notifyHardwareVoiceTrigger() {
        VidHubVoicePlugin inst = activeInstance;
        if (inst != null) {
            JSObject payload = new JSObject();
            payload.put("type", "error");
            payload.put("text", "Concede primero el permiso de micrófono tocando el ícono de voz.");
            inst.notifyListeners("voiceEvent", payload, true);
        }
    }

    @Override
    public void load() {
        super.load();
        activeInstance = this;

        VoiceWakeService.setEventBridge((type, text, continuous, capturing) -> {
            JSObject payload = new JSObject();
            payload.put("type", type);
            payload.put("text", text);
            payload.put("continuous", continuous);
            payload.put("capturing", capturing);
            notifyListeners("voiceEvent", payload, true);
        });

        MediaControlService.setActionBridge((action, seekMs) -> {
            JSObject payload = new JSObject();
            payload.put("action", action);
            if (seekMs >= 0) {
                payload.put("seekSec", seekMs / 1000.0);
            }
            notifyListeners("mediaAction", payload, true);
        });
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject res = new JSObject();
        res.put("native", true);
        res.put("continuous", VoiceWakeService.isContinuousActive());
        res.put("capturing", VoiceWakeService.isCapturingCommand());
        res.put("modelReady", VoiceWakeService.isModelReady());
        res.put("alwaysUseBtMic", VoiceWakeService.isAlwaysUseBtMic());
        call.resolve(res);
    }

    @PluginMethod
    public void startContinuous(PluginCall call) {
        boolean alwaysUseBtMic = Boolean.TRUE.equals(call.getBoolean("alwaysUseBtMic", false));
        ensureBluetoothPermissionPrompted();
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            pendingAction = VoiceWakeService.ACTION_START_CONTINUOUS;
            pendingAlwaysUseBtMic = alwaysUseBtMic;
            requestPermissionForAlias("microphone", call, "microphonePermsCallback");
            return;
        }
        launchVoiceService(VoiceWakeService.ACTION_START_CONTINUOUS, alwaysUseBtMic);
        JSObject res = new JSObject();
        res.put("started", true);
        call.resolve(res);
    }

    @PluginMethod
    public void captureOnce(PluginCall call) {
        ensureBluetoothPermissionPrompted();
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            pendingAction = VoiceWakeService.ACTION_CAPTURE_ONCE;
            pendingAlwaysUseBtMic = false;
            requestPermissionForAlias("microphone", call, "microphonePermsCallback");
            return;
        }
        launchVoiceService(VoiceWakeService.ACTION_CAPTURE_ONCE, false);
        JSObject res = new JSObject();
        res.put("capturing", true);
        call.resolve(res);
    }

    @PluginMethod
    public void stopContinuous(PluginCall call) {
        Intent intent = new Intent(getContext(), VoiceWakeService.class);
        getContext().stopService(intent);
        JSObject res = new JSObject();
        res.put("stopped", true);
        call.resolve(res);
    }

    @PluginMethod
    public void enterPictureInPicture(PluginCall call) {
        Activity activity = getActivity();
        if (!(activity instanceof MainActivity)) {
            call.reject("Ventana flotante PiP no disponible.");
            return;
        }
        activity.runOnUiThread(() -> {
            boolean ok = ((MainActivity) activity).enterPipMode();
            JSObject res = new JSObject();
            res.put("entered", ok);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void requestAssistantRole(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Actividad no disponible.");
            return;
        }
        activity.runOnUiThread(() -> {
            boolean alreadyHeld = false;
            boolean launched = false;
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    RoleManager rm = (RoleManager) activity.getSystemService(Context.ROLE_SERVICE);
                    if (rm != null && rm.isRoleAvailable(RoleManager.ROLE_ASSISTANT)) {
                        if (rm.isRoleHeld(RoleManager.ROLE_ASSISTANT)) {
                            alreadyHeld = true;
                        } else {
                            Intent roleIntent = rm.createRequestRoleIntent(RoleManager.ROLE_ASSISTANT);
                            activity.startActivityForResult(roleIntent, 4205);
                            launched = true;
                        }
                    }
                }
                if (!alreadyHeld && !launched) {
                    Intent settingsIntent = new Intent(Settings.ACTION_VOICE_INPUT_SETTINGS);
                    settingsIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    activity.startActivity(settingsIntent);
                    launched = true;
                }
            } catch (Throwable err) {
                try {
                    Intent fallback = new Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS);
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    activity.startActivity(fallback);
                    launched = true;
                } catch (Throwable ignored) {
                }
            }
            JSObject res = new JSObject();
            res.put("alreadyHeld", alreadyHeld);
            res.put("launched", launched);
            call.resolve(res);
        });
    }

    @PluginMethod
    public void updateMediaNotification(PluginCall call) {
        Intent intent = new Intent(getContext(), MediaControlService.class);
        intent.setAction(MediaControlService.ACTION_UPDATE);
        intent.putExtra(MediaControlService.EXTRA_TITLE, call.getString("title", "VidHub"));
        intent.putExtra(MediaControlService.EXTRA_ARTIST, call.getString("artist", "VidHub Personal"));
        intent.putExtra(MediaControlService.EXTRA_ARTWORK, call.getString("artwork", ""));
        intent.putExtra(MediaControlService.EXTRA_PLAYING, Boolean.TRUE.equals(call.getBoolean("playing", false)));

        Double durSec = call.getDouble("durationSec", 0.0);
        Double posSec = call.getDouble("positionSec", 0.0);
        intent.putExtra(MediaControlService.EXTRA_DURATION_MS, Math.max(0L, Math.round((durSec != null ? durSec : 0.0) * 1000.0)));
        intent.putExtra(MediaControlService.EXTRA_POSITION_MS, Math.max(0L, Math.round((posSec != null ? posSec : 0.0) * 1000.0)));
        intent.putExtra(MediaControlService.EXTRA_HAS_NEXT, Boolean.TRUE.equals(call.getBoolean("hasNext", false)));
        intent.putExtra(MediaControlService.EXTRA_HAS_PREV, Boolean.TRUE.equals(call.getBoolean("hasPrev", false)));

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ContextCompat.startForegroundService(getContext(), intent);
        } else {
            getContext().startService(intent);
        }

        JSObject res = new JSObject();
        res.put("updated", true);
        call.resolve(res);
    }

    @PluginMethod
    public void clearMediaNotification(PluginCall call) {
        Intent intent = new Intent(getContext(), MediaControlService.class);
        getContext().stopService(intent);
        JSObject res = new JSObject();
        res.put("cleared", true);
        call.resolve(res);
    }

    @PermissionCallback
    private void microphonePermsCallback(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("Permiso de micrófono denegado.");
            return;
        }
        String action = pendingAction != null ? pendingAction : VoiceWakeService.ACTION_START_CONTINUOUS;
        boolean useBt = pendingAlwaysUseBtMic;
        pendingAction = null;
        pendingAlwaysUseBtMic = false;
        launchVoiceService(action, useBt);
        JSObject res = new JSObject();
        res.put("started", true);
        call.resolve(res);
    }

    private void ensureBluetoothPermissionPrompted() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return;
        Activity activity = getActivity();
        if (activity == null) return;
        if (ContextCompat.checkSelfPermission(activity, Manifest.permission.BLUETOOTH_CONNECT)
            != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(
                activity,
                new String[] { Manifest.permission.BLUETOOTH_CONNECT },
                4202
            );
        }
    }

    private void launchVoiceService(String action, boolean alwaysUseBtMic) {
        Intent intent = new Intent(getContext(), VoiceWakeService.class);
        intent.setAction(action);
        if (VoiceWakeService.ACTION_START_CONTINUOUS.equals(action)) {
            intent.putExtra(VoiceWakeService.EXTRA_ALWAYS_USE_BT_MIC, alwaysUseBtMic);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ContextCompat.startForegroundService(getContext(), intent);
        } else {
            getContext().startService(intent);
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        VoiceWakeService.setEventBridge(null);
        MediaControlService.setActionBridge(null);
        super.handleOnDestroy();
    }
}
