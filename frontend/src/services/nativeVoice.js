import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * Puente oficial Capacitor 6 hacia el plugin nativo `VidHubVoice`
 * (Voz híbrida Vosk+Google, PiP flotante 16:9 y Notificación/Pantalla de Bloqueo Android).
 */
const VidHubVoice = registerPlugin('VidHubVoice');

export function isNativeAndroidApp() {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isNativeVoiceAvailable() {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('VidHubVoice');
  } catch {
    return false;
  }
}

export const nativeVoice = {
  isAvailable: isNativeVoiceAvailable,

  async getStatus() {
    if (!isNativeVoiceAvailable()) {
      return { native: false, continuous: false, capturing: false, modelReady: false };
    }
    return VidHubVoice.getStatus();
  },

  async startContinuous(options = {}) {
    if (!isNativeVoiceAvailable()) {
      throw new Error('Plugin nativo de voz no disponible en navegador.');
    }
    return VidHubVoice.startContinuous({
      alwaysUseBtMic: Boolean(options?.alwaysUseBtMic),
    });
  },

  async stopContinuous() {
    if (!isNativeVoiceAvailable()) return { stopped: true };
    return VidHubVoice.stopContinuous();
  },

  async captureOnce() {
    if (!isNativeVoiceAvailable()) {
      throw new Error('Plugin nativo de voz no disponible en navegador.');
    }
    return VidHubVoice.captureOnce();
  },

  async enterPictureInPicture() {
    if (!isNativeVoiceAvailable()) return { entered: false };
    return VidHubVoice.enterPictureInPicture();
  },

  async requestAssistantRole() {
    if (!isNativeVoiceAvailable()) return { alreadyHeld: false, launched: false };
    return VidHubVoice.requestAssistantRole();
  },

  async updateMediaNotification(payload) {
    if (!isNativeVoiceAvailable()) return { updated: false };
    return VidHubVoice.updateMediaNotification(payload);
  },

  async clearMediaNotification() {
    if (!isNativeVoiceAvailable()) return { cleared: true };
    return VidHubVoice.clearMediaNotification();
  },

  async addListener(callback) {
    if (!isNativeVoiceAvailable()) {
      return { remove: async () => {} };
    }
    return VidHubVoice.addListener('voiceEvent', callback);
  },

  async addMediaActionListener(callback) {
    if (!isNativeVoiceAvailable()) {
      return { remove: async () => {} };
    }
    return VidHubVoice.addListener('mediaAction', callback);
  },

  async addPipListener(callback) {
    if (!isNativeVoiceAvailable()) {
      return { remove: async () => {} };
    }
    return VidHubVoice.addListener('pipChanged', callback);
  },
};
