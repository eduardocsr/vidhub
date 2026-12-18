package com.vidhub.app;

import android.Manifest;
import android.content.Intent;
import android.os.Build;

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

    private String pendingAction = null;

    @Override
    public void load() {
        super.load();
        VoiceWakeService.setEventBridge((type, text, continuous, capturing) -> {
            JSObject payload = new JSObject();
            payload.put("type", type);
            payload.put("text", text);
            payload.put("continuous", continuous);
            payload.put("capturing", capturing);
            notifyListeners("voiceEvent", payload, true);
        });
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject res = new JSObject();
        res.put("native", true);
        res.put("continuous", VoiceWakeService.isContinuousActive());
        res.put("capturing", VoiceWakeService.isCapturingCommand());
        res.put("modelReady", VoiceWakeService.isModelReady());
        call.resolve(res);
    }

    @PluginMethod
    public void startContinuous(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            pendingAction = VoiceWakeService.ACTION_START_CONTINUOUS;
            requestPermissionForAlias("microphone", call, "microphonePermsCallback");
            return;
        }
        launchService(VoiceWakeService.ACTION_START_CONTINUOUS);
        JSObject res = new JSObject();
        res.put("started", true);
        call.resolve(res);
    }

    @PluginMethod
    public void captureOnce(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            pendingAction = VoiceWakeService.ACTION_CAPTURE_ONCE;
            requestPermissionForAlias("microphone", call, "microphonePermsCallback");
            return;
        }
        launchService(VoiceWakeService.ACTION_CAPTURE_ONCE);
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

    @PermissionCallback
    private void microphonePermsCallback(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            call.reject("Permiso de micrófono denegado.");
            return;
        }
        String action = pendingAction != null ? pendingAction : VoiceWakeService.ACTION_START_CONTINUOUS;
        pendingAction = null;
        launchService(action);
        JSObject res = new JSObject();
        res.put("started", true);
        call.resolve(res);
    }

    private void launchService(String action) {
        Intent intent = new Intent(getContext(), VoiceWakeService.class);
        intent.setAction(action);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            ContextCompat.startForegroundService(getContext(), intent);
        } else {
            getContext().startService(intent);
        }
    }

    @Override
    protected void handleOnDestroy() {
        VoiceWakeService.setEventBridge(null);
        super.handleOnDestroy();
    }
}
