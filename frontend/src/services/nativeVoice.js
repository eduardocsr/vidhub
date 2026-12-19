import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * Puente oficial Capacitor 6 hacia el plugin nativo `VidHubVoice` (Android + Vosk offline).
 * En navegador web / PWA devuelve `false` en `isNativeVoiceAvailable()` sin lanzar errores.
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

  async startContinuous() {
    if (!isNativeVoiceAvailable()) {
      throw new Error('Plugin nativo de voz no disponible en navegador.');
    }
    return VidHubVoice.startContinuous();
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

  async addListener(callback) {
    if (!isNativeVoiceAvailable()) {
      return { remove: async () => {} };
    }
    return VidHubVoice.addListener('voiceEvent', callback);
  },
};
