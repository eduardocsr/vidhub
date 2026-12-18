import { useCallback, useEffect, useRef, useState } from 'react';

const INITIAL_LOAD_TIMEOUT_MS = 12000;
const STALL_THRESHOLD_MS = 4500;
const WATCHDOG_POLL_MS = 1000;
const MAX_CONSECUTIVE_RETRIES = 3;
const RETRY_BACKOFF_MS = [0, 1500, 3000];

function buildCacheBustedUrl(rawSrc) {
  try {
    const parsed = new URL(rawSrc, window.location.origin);
    parsed.searchParams.set('_r', String(Date.now()));
    return parsed.toString();
  } catch {
    const clean = String(rawSrc || '').replace(/([?&])_r=\d+(&?)/g, (_, p1, p2) => (p2 ? p1 : ''));
    const sep = clean.includes('?') ? '&' : '?';
    return `${clean}${sep}_r=${Date.now()}`;
  }
}

/**
 * Vigilancia de reproducción (stall watchdog) y auto-recuperación para <video> y <audio>.
 * - No interrumpe el cold start inicial de yt-dlp: espera `playing` o `currentTime > 0.5`
 *   (con un timeout largo de 24s solo si la carga inicial realmente se cuelga).
 * - Una vez iniciada la reproducción, vigila cortes reales (`waiting`/`stalled` > 4.5s):
 *   - Intento 1: re-sincronización ligera (`currentTime - 0.1` + `play()`).
 *   - Intentos 2-3: recarga controlada con backoff progresivo preservando `currentTime`.
 * - Retoma automáticamente al recuperar conexión (`window.online`).
 */
export function useMediaWatchdog({
  videoId,
  mode,
  isOfflineBlob,
  isLiveTv,
  playbackRate,
  getActiveElement,
  getHlsInstance,
  isHdRemuxActive,
  getAbsoluteTime,
  buildHdRemuxUrl,
  setHdOffset,
  isBgHandoff,
  onStatusChange,
  showToast,
}) {
  const [recoveryState, setRecoveryState] = useState(null); // null | 'resyncing' | 'reloading' | 'offline' | 'failed'
  const [retryAttempt, setRetryAttempt] = useState(0);

  const userPausedRef = useRef(false);
  const endedRef = useRef(false);
  const hasStartedPlayingRef = useRef(false);
  const loadStartedAtRef = useRef(Date.now());
  const recoveringRef = useRef(false);
  const retryCountRef = useRef(0);
  const stalledSinceRef = useRef(null);
  const lastRawTimeRef = useRef(0);
  const lastProgressAtRef = useRef(Date.now());
  const progressSinceRecoveryRef = useRef(0);
  const wasActiveBeforeOfflineRef = useRef(false);
  const backoffTimerRef = useRef(null);
  const pollIntervalRef = useRef(null);

  const callbacksRef = useRef({
    getActiveElement,
    getHlsInstance,
    isHdRemuxActive,
    getAbsoluteTime,
    buildHdRemuxUrl,
    setHdOffset,
    isBgHandoff,
    onStatusChange,
    showToast,
    playbackRate,
    isOfflineBlob,
    isLiveTv,
  });

  callbacksRef.current = {
    getActiveElement,
    getHlsInstance,
    isHdRemuxActive,
    getAbsoluteTime,
    buildHdRemuxUrl,
    setHdOffset,
    isBgHandoff,
    onStatusChange,
    showToast,
    playbackRate,
    isOfflineBlob,
    isLiveTv,
  };

  const clearTimers = useCallback(() => {
    if (backoffTimerRef.current) {
      clearTimeout(backoffTimerRef.current);
      backoffTimerRef.current = null;
    }
  }, []);

  const resetForNewMedia = useCallback(() => {
    clearTimers();
    const now = Date.now();
    userPausedRef.current = false;
    endedRef.current = false;
    hasStartedPlayingRef.current = false;
    loadStartedAtRef.current = now;
    recoveringRef.current = false;
    retryCountRef.current = 0;
    stalledSinceRef.current = null;
    lastRawTimeRef.current = 0;
    lastProgressAtRef.current = now;
    progressSinceRecoveryRef.current = 0;
    wasActiveBeforeOfflineRef.current = false;
    setRecoveryState(null);
    setRetryAttempt(0);
  }, [clearTimers]);

  const executeControlledReload = useCallback((el, resumeSec) => {
    loadStartedAtRef.current = Date.now();
    const cb = callbacksRef.current;
    const hls = cb.getHlsInstance ? cb.getHlsInstance() : null;

    if (hls) {
      try {
        hls.recoverMediaError();
        hls.startLoad();
        el.play().catch(() => {});
      } catch {
        // continuar sin romper
      }
      return;
    }

    const hdRemux = cb.isHdRemuxActive ? cb.isHdRemuxActive() : false;
    if (hdRemux && cb.buildHdRemuxUrl) {
      const startSec = Math.max(0, Math.floor(resumeSec || 0));
      if (cb.setHdOffset) cb.setHdOffset(startSec);
      const nextUrl = buildCacheBustedUrl(cb.buildHdRemuxUrl(startSec));
      el.src = nextUrl;
      el.load();
      el.playbackRate = cb.playbackRate || 1;
      el.play().catch(() => {});
      return;
    }

    const currentSrc = el.getAttribute('src') || el.currentSrc;
    if (!currentSrc || currentSrc.startsWith('data:') || currentSrc.startsWith('blob:')) return;

    const nextUrl = buildCacheBustedUrl(currentSrc);
    const targetTime = Math.max(0, Number(resumeSec) || 0);
    const onMeta = () => {
      if (targetTime > 0.25 && !cb.isLiveTv) {
        try {
          el.currentTime = targetTime;
        } catch {
          // Algunos streams en vivo no aceptan seek
        }
      }
      el.playbackRate = cb.playbackRate || 1;
      el.play().catch(() => {});
    };

    el.src = nextUrl;
    el.addEventListener('loadedmetadata', onMeta, { once: true });
    el.load();
    el.play().catch(() => {});
  }, []);

  const runRecoveryStep = useCallback(
    (reason = 'stall', forceReload = false) => {
      const cb = callbacksRef.current;
      const el = cb.getActiveElement ? cb.getActiveElement() : null;
      if (!el || !videoId) return;
      if (userPausedRef.current || endedRef.current) return;
      if (cb.isOfflineBlob) return;

      const src = el.getAttribute('src');
      if (!src || src.startsWith('data:') || src.startsWith('blob:')) return;

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        wasActiveBeforeOfflineRef.current = true;
        setRecoveryState('offline');
        if (cb.onStatusChange) cb.onStatusChange({ buffering: true, playing: false });
        return;
      }

      if (retryCountRef.current >= MAX_CONSECUTIVE_RETRIES) {
        recoveringRef.current = false;
        stalledSinceRef.current = null;
        setRecoveryState('failed');
        if (cb.onStatusChange) cb.onStatusChange({ buffering: false, playing: false });
        if (cb.showToast) {
          cb.showToast('Conexión inestable. Toca Reintentar cuando vuelva la señal.');
        }
        return;
      }

      const nextAttempt = retryCountRef.current + 1;
      retryCountRef.current = nextAttempt;
      setRetryAttempt(nextAttempt);
      recoveringRef.current = true;
      stalledSinceRef.current = Date.now();
      progressSinceRecoveryRef.current = 0;

      const isHdRemux = cb.isHdRemuxActive ? cb.isHdRemuxActive() : false;
      const canSoftResync = !forceReload && nextAttempt === 1 && reason !== 'error' && !isHdRemux && el.readyState >= 1;
      const backoffMs = RETRY_BACKOFF_MS[Math.min(nextAttempt - 1, RETRY_BACKOFF_MS.length - 1)] || 0;

      if (cb.onStatusChange) cb.onStatusChange({ buffering: true });

      clearTimers();

      if (canSoftResync) {
        setRecoveryState('resyncing');
        const hls = cb.getHlsInstance ? cb.getHlsInstance() : null;
        if (hls) {
          try {
            hls.startLoad();
          } catch {}
        } else if (!cb.isLiveTv) {
          try {
            el.currentTime = Math.max(0, (el.currentTime || 0) - 0.1);
          } catch {}
        }
        el.play().catch(() => {});
        return;
      }

      setRecoveryState('reloading');
      const resumeSec = cb.getAbsoluteTime ? cb.getAbsoluteTime(el) : el.currentTime || 0;
      backoffTimerRef.current = setTimeout(() => {
        backoffTimerRef.current = null;
        if (userPausedRef.current || endedRef.current) {
          recoveringRef.current = false;
          return;
        }
        const activeEl = callbacksRef.current.getActiveElement ? callbacksRef.current.getActiveElement() : null;
        if (!activeEl) {
          recoveringRef.current = false;
          return;
        }
        executeControlledReload(activeEl, resumeSec);
      }, backoffMs);
    },
    [videoId, clearTimers, executeControlledReload]
  );

  // Reiniciar estado completo al cambiar de video o de modo
  useEffect(() => {
    resetForNewMedia();
    return () => {
      clearTimers();
    };
  }, [videoId, mode, resetForNewMedia, clearTimers]);

  // Vigilancia periódica de 1s para detectar congelamientos > 4s sin avance de currentTime
  useEffect(() => {
    if (!videoId || isOfflineBlob) return undefined;

    pollIntervalRef.current = setInterval(() => {
      if (userPausedRef.current || endedRef.current || backoffTimerRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

      const cb = callbacksRef.current;
      const el = cb.getActiveElement ? cb.getActiveElement() : null;
      if (!el) return;
      const src = el.getAttribute('src');
      if (!src || src.startsWith('data:') || src.startsWith('blob:')) return;

      const now = Date.now();
      const rawTime = el.currentTime || 0;

      if (rawTime > 0.5 && !hasStartedPlayingRef.current) {
        hasStartedPlayingRef.current = true;
      }

      if (Math.abs(rawTime - lastRawTimeRef.current) >= 0.05) {
        lastRawTimeRef.current = rawTime;
        lastProgressAtRef.current = now;
        stalledSinceRef.current = null;
        return;
      }

      // Durante la carga inicial (cold start de yt-dlp), NO disparar el watchdog de 4.5s;
      // esperar hasta INITIAL_LOAD_TIMEOUT_MS (24s) antes de considerar la carga colgada.
      if (!hasStartedPlayingRef.current) {
        if (el.readyState < 3 && now - loadStartedAtRef.current >= INITIAL_LOAD_TIMEOUT_MS) {
          loadStartedAtRef.current = now;
          runRecoveryStep('initial-timeout', true);
        }
        return;
      }

      // Una vez iniciada la reproducción, vigilar microcortes reales (`waiting`/`stalled` > 4.5s)
      const isBufferStarved = el.readyState < 3 || el.networkState === 2 || stalledSinceRef.current !== null;
      const stuckReference = stalledSinceRef.current || lastProgressAtRef.current;
      const elapsedStuckMs = now - stuckReference;

      if (isBufferStarved && elapsedStuckMs >= STALL_THRESHOLD_MS) {
        runRecoveryStep('stall');
      }
    }, WATCHDOG_POLL_MS);

    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
    };
  }, [videoId, mode, isOfflineBlob, runRecoveryStep]);

  // Recuperación automática cuando vuelve internet (4G/5G/Wi-Fi/Tailscale)
  useEffect(() => {
    if (!videoId) return undefined;

    const handleOffline = () => {
      if (!userPausedRef.current && !endedRef.current) {
        wasActiveBeforeOfflineRef.current = true;
        setRecoveryState('offline');
      }
    };

    const handleOnline = () => {
      if (userPausedRef.current || endedRef.current) return;
      const shouldResume =
        wasActiveBeforeOfflineRef.current ||
        stalledSinceRef.current !== null ||
        recoveringRef.current ||
        retryCountRef.current > 0;
      if (!shouldResume) return;

      wasActiveBeforeOfflineRef.current = false;
      retryCountRef.current = 0;
      setRetryAttempt(0);
      runRecoveryStep('online', true);
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [videoId, runRecoveryStep]);

  const markUserPause = useCallback(() => {
    userPausedRef.current = true;
    wasActiveBeforeOfflineRef.current = false;
    recoveringRef.current = false;
    stalledSinceRef.current = null;
    clearTimers();
    setRecoveryState(null);
  }, [clearTimers]);

  const markUserPlay = useCallback(() => {
    userPausedRef.current = false;
    endedRef.current = false;
    lastProgressAtRef.current = Date.now();
    if (recoveryState === 'failed') {
      retryCountRef.current = 0;
      setRetryAttempt(0);
      setRecoveryState(null);
    }
  }, [recoveryState]);

  const onMediaWaiting = useCallback(() => {
    if (userPausedRef.current || endedRef.current || !hasStartedPlayingRef.current) return;
    if (stalledSinceRef.current === null) {
      stalledSinceRef.current = Date.now();
    }
  }, []);

  const onMediaStalled = useCallback(() => {
    if (userPausedRef.current || endedRef.current || !hasStartedPlayingRef.current) return;
    if (stalledSinceRef.current === null) {
      stalledSinceRef.current = Date.now();
    }
  }, []);

  const onMediaPlaying = useCallback(() => {
    userPausedRef.current = false;
    endedRef.current = false;
    hasStartedPlayingRef.current = true;
    wasActiveBeforeOfflineRef.current = false;
    stalledSinceRef.current = null;
    lastProgressAtRef.current = Date.now();
    clearTimers();
    if (recoveringRef.current || recoveryState !== null) {
      recoveringRef.current = false;
      setRecoveryState(null);
    }
  }, [clearTimers, recoveryState]);

  const onMediaTimeUpdate = useCallback((rawTime) => {
    const t = Number(rawTime) || 0;
    if (t > 0.5 && !hasStartedPlayingRef.current) {
      hasStartedPlayingRef.current = true;
    }
    const delta = Math.abs(t - lastRawTimeRef.current);
    if (delta >= 0.05) {
      lastRawTimeRef.current = t;
      lastProgressAtRef.current = Date.now();
      stalledSinceRef.current = null;
      if (retryCountRef.current > 0) {
        progressSinceRecoveryRef.current += Math.min(delta, 1);
        if (progressSinceRecoveryRef.current >= 0.5) {
          retryCountRef.current = 0;
          setRetryAttempt(0);
          progressSinceRecoveryRef.current = 0;
        }
      }
      if (recoveringRef.current || recoveryState !== null) {
        recoveringRef.current = false;
        setRecoveryState(null);
      }
    }
  }, [recoveryState]);

  const onMediaPause = useCallback((el) => {
    const cb = callbacksRef.current;
    if (cb.isBgHandoff && cb.isBgHandoff()) return;
    if (recoveringRef.current) return;
    if (el && el.ended) return;
    // Si el elemento tiene buffer sano (readyState >= 3) y no está buscando, fue pausa intencional del usuario/controles nativos
    if (el && el.readyState >= 3 && !el.seeking) {
      userPausedRef.current = true;
      stalledSinceRef.current = null;
      clearTimers();
    }
  }, [clearTimers]);

  const onMediaEnded = useCallback(() => {
    endedRef.current = true;
    recoveringRef.current = false;
    stalledSinceRef.current = null;
    clearTimers();
    setRecoveryState(null);
  }, [clearTimers]);

  const onMediaError = useCallback(
    (el) => {
      if (!el || !videoId) return;
      const src = el.getAttribute('src');
      if (!src || src.startsWith('data:')) return;
      if (src.startsWith('blob:')) {
        if (callbacksRef.current.onStatusChange) {
          callbacksRef.current.onStatusChange({ buffering: false, playing: false });
        }
        if (callbacksRef.current.showToast) {
          callbacksRef.current.showToast('No se pudo reproducir el archivo offline');
        }
        return;
      }
      runRecoveryStep('error', true);
    },
    [videoId, runRecoveryStep]
  );

  const triggerManualRetry = useCallback(() => {
    userPausedRef.current = false;
    endedRef.current = false;
    retryCountRef.current = 0;
    setRetryAttempt(0);
    setRecoveryState('reloading');
    runRecoveryStep('manual', true);
  }, [runRecoveryStep]);

  const isUserPaused = useCallback(() => userPausedRef.current, []);

  return {
    recoveryState,
    retryAttempt,
    maxRetries: MAX_CONSECUTIVE_RETRIES,
    isUserPaused,
    markUserPause,
    markUserPlay,
    onMediaWaiting,
    onMediaStalled,
    onMediaPlaying,
    onMediaTimeUpdate,
    onMediaPause,
    onMediaEnded,
    onMediaError,
    triggerManualRetry,
    resetForNewMedia,
  };
}
