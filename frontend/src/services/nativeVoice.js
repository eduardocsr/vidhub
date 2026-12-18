/**
 * Puente limpio hacia el plugin nativo `VidHubVoice` (Capacitor Android + Vosk offline).
 * En navegador web / PWA devuelve `false` en `isNativeVoiceAvailable()` sin lanzar errores.
 */

export function isNativeAndroidApp() {
  return Boolean(
    typeof window !== 'undefined' &&
      window.Capacitor &&
      typeof window.Capacitor.isNativePlatform === 'function' &&
      window.Capacitor.isNativePlatform()
  );
}

export function getNativeVoicePlugin() {
  if (!isNativeAndroidApp()) return null;
  return window.Capacitor?.Plugins?.VidHubVoice || null;
}

export function isNativeVoiceAvailable() {
  return Boolean(getNativeVoicePlugin());
}

export const nativeVoice = {
  isAvailable: isNativeVoiceAvailable,

  async getStatus() {
    const plugin = getNativeVoicePlugin();
    if (!plugin) return { native: false, continuous: false, capturing: false, modelReady: false };
    return plugin.getStatus();
  },

  async startContinuous() {
    const plugin = getNativeVoicePlugin();
    if (!plugin) throw new Error('Plugin nativo de voz no disponible en navegador.');
    return plugin.startContinuous();
  },

  async stopContinuous() {
    const plugin = getNativeVoicePlugin();
    if (!plugin) return { stopped: true };
    return plugin.stopContinuous();
  },

  async captureOnce() {
    const plugin = getNativeVoicePlugin();
    if (!plugin) throw new Error('Plugin nativo de voz no disponible en navegador.');
    return plugin.captureOnce();
  },

  async addListener(callback) {
    const plugin = getNativeVoicePlugin();
    if (!plugin || typeof plugin.addListener !== 'function') {
      return { remove: async () => {} };
    }
    return plugin.addListener('voiceEvent', callback);
  },
};
