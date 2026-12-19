import { useCallback, useEffect, useRef, useState } from 'react';
import { nativeVoice, isNativeVoiceAvailable } from '../services/nativeVoice';

const MAX_LISTEN_MS = 9000;
const AUDIO_FOCUS_RELEASE_DELAY_MS = 220;

const WAKE_WORD_REGEX =
  /(?:^|\s)(?:(?:oye|ok)\s+)?(?:vid\s*hub|vidhap|vidhab|vid\s*app|vidap|bit\s*hub|bithub|beat\s*hub|big\s*hub|bid\s*hub|bidhub|vidja|habilitar\s+sonido|activar\s+sonido|activar\s+voz|habilitar\s+voz)\b\s*(.*)$/i;

const ACTION_VERBS_REGEX =
  /^(?:ponme|pon|poner|reproduce|reproducir|busca|buscar|escuchar|quiero\s+escuchar|quiero\s+oir|oir)\s+(.+)$/i;

function normalizeText(text = '') {
  return String(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[.,:;!?¡¿"']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sliceAfterWords(originalText, wordCount) {
  const tokens = String(originalText || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return tokens
    .slice(wordCount)
    .join(' ')
    .replace(/^[.,:;!?¡¿-]+|[.,:;!?¡¿-]+$/g, '')
    .trim();
}

function matchControlCommand(normPhrase, rawTranscript) {
  if (
    /^(?:pausa|pausar|pon\s+pausa|poner\s+pausa|detener|deten|detente|para|parar|stop|silencio|callate|pausa\s+musica|pausa\s+video|pausar\s+musica|pausar\s+video)$/.test(
      normPhrase
    )
  ) {
    return { type: 'pause', raw: rawTranscript };
  }
  if (
    /^(?:reproduce|reproducir|continuar|continua|reanudar|reanuda|play|dale\s+play|pon\s+play|seguir|sigue|quita\s+pausa|quitar\s+pausa|reproducir\s+musica|reproducir\s+video|pon\s+musica)$/.test(
      normPhrase
    )
  ) {
    return { type: 'play', raw: rawTranscript };
  }
  if (
    /^(?:siguiente|proxima|proximo|siguiente\s+cancion|siguiente\s+video|otra\s+cancion|cambia\s+cancion|cambiar\s+cancion|cambia|cambiar|salta|saltar|pasa|pasar|pasa\s+cancion|pasar\s+cancion)$/.test(
      normPhrase
    )
  ) {
    return { type: 'next', raw: rawTranscript };
  }
  if (/^(?:anterior|atras|cancion\s+anterior|video\s+anterior|regresa|regresar)$/.test(normPhrase)) {
    return { type: 'prev', raw: rawTranscript };
  }
  return null;
}

/**
 * Parsea la frase capturada por voz (tanto en APK nativo Vosk como en Web Speech API):
 * - Acepta palabra clave "VidHub ..." / "habilitar sonido ..."
 * - Detecta controles: pausa, reproduce/continuar/play, siguiente, anterior
 * - Detecta búsqueda con verbo ("pon ...", "busca ...", "reproduce ...") o nombre directo de canción/artista.
 */
export function parseHandsFreeCommand(rawTranscript = '') {
  const cleanOriginal = String(rawTranscript || '').trim();
  if (!cleanOriginal) return null;

  const norm = normalizeText(cleanOriginal);
  if (!norm) return null;

  let workingNorm = norm;
  let workingOriginal = cleanOriginal;

  const wakeMatch = WAKE_WORD_REGEX.exec(norm);
  if (wakeMatch) {
    const afterWakeNorm = String(wakeMatch[1] || '').trim();
    if (!afterWakeNorm) return null;

    const origNoAccents = cleanOriginal.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const origMatch = WAKE_WORD_REGEX.exec(origNoAccents);
    const wordsBefore = origMatch
      ? cleanOriginal
          .slice(0, origMatch.index + origMatch[0].length - (origMatch[1]?.length || 0))
          .trim()
          .split(/\s+/)
          .filter(Boolean).length
      : 0;

    workingNorm = afterWakeNorm;
    workingOriginal = sliceAfterWords(cleanOriginal, wordsBefore) || afterWakeNorm;
  }

  const control = matchControlCommand(workingNorm, cleanOriginal);
  if (control) return control;

  const verbMatch = ACTION_VERBS_REGEX.exec(workingNorm);
  if (verbMatch) {
    const verbWords = workingNorm
      .slice(0, workingNorm.length - verbMatch[1].length)
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    const query = sliceAfterWords(workingOriginal, verbWords) || verbMatch[1].trim();
    if (query.length >= 2) {
      return { type: 'playQuery', query, raw: cleanOriginal };
    }
    return null;
  }

  if (workingOriginal.length >= 2) {
    return { type: 'playQuery', query: workingOriginal, raw: cleanOriginal };
  }

  return null;
}

/**
 * Hook unificado de Control por Voz:
 * - En APK nativo (Capacitor Android + Vosk offline):
 *   - Soporta escucha continua real 24/7 (`continuousActive`) sin robar AudioFocus ni pausar la música.
 *   - Al detectar "VidHub" / "habilitar sonido" o tocar el botón, atenúa el volumen (`voiceDucking`) y captura tu comando.
 * - En navegador Web / PWA:
 *   - Funciona como "1 toque para hablar" con atenuación automática al 8% y cierre limpio de AudioFocus.
 */
export function useHandsFreeVoice({ onCommand, onSessionEnd, showToast }) {
  const nativeSupported = isNativeVoiceAvailable();

  const [capturing, setCapturing] = useState(false);
  const [continuousActive, setContinuousActive] = useState(false);
  const [modelLoading, setModelLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState('');
  const [micSource, setMicSource] = useState(''); // '' | 'bt' | 'phone'
  const [alwaysUseBtMic, setAlwaysUseBtMic] = useState(() => {
    try {
      return localStorage.getItem('vidhub_always_bt_mic') === '1';
    } catch {
      return false;
    }
  });
  const alwaysUseBtMicRef = useRef(alwaysUseBtMic);
  alwaysUseBtMicRef.current = alwaysUseBtMic;

  const recognitionRef = useRef(null);
  const listenTimeoutRef = useRef(null);
  const execDelayTimerRef = useRef(null);
  const feedbackClearTimerRef = useRef(null);
  const latestTranscriptRef = useRef('');
  const commandDispatchedRef = useRef(false);
  const sessionOpenRef = useRef(false);
  const continuousRef = useRef(false);

  const onCommandRef = useRef(onCommand);
  const onSessionEndRef = useRef(onSessionEnd);
  const showToastRef = useRef(showToast);

  onCommandRef.current = onCommand;
  onSessionEndRef.current = onSessionEnd;
  showToastRef.current = showToast;

  const scheduleClearFeedback = useCallback((ms = 3200) => {
    if (feedbackClearTimerRef.current) clearTimeout(feedbackClearTimerRef.current);
    feedbackClearTimerRef.current = setTimeout(() => setLiveTranscript(''), ms);
  }, []);

  // Suscripción a eventos del servicio nativo Vosk (solo dentro del APK Android)
  useEffect(() => {
    if (!nativeSupported) return undefined;
    let handle = null;
    let mounted = true;

    nativeVoice
      .getStatus()
      .then((status) => {
        if (!mounted || !status) return;
        continuousRef.current = Boolean(status.continuous);
        setContinuousActive(Boolean(status.continuous));
        setCapturing(Boolean(status.capturing));
        setListening(Boolean(status.continuous || status.capturing));
      })
      .catch(() => {});

    nativeVoice
      .addListener((ev) => {
        if (!mounted || !ev) return;
        const { type, text, continuous, capturing: isCap } = ev;

        if (typeof continuous === 'boolean') {
          continuousRef.current = continuous;
          setContinuousActive(continuous);
        }

        if (type === 'state') {
          if (text === 'loadingModel') {
            setModelLoading(true);
            setLiveTranscript('Preparando voz offline...');
          } else if (text === 'listening' || text === 'continuous') {
            setModelLoading(false);
            setListening(true);
            setCapturing(Boolean(isCap));
            if (!isCap) setLiveTranscript('');
          } else if (text === 'capturing') {
            setModelLoading(false);
            setListening(true);
            setCapturing(true);
          } else if (text === 'stopped') {
            setModelLoading(false);
            setListening(false);
            setCapturing(false);
            setContinuousActive(false);
            setMicSource('');
            continuousRef.current = false;
            setLiveTranscript('');
          }
          return;
        }

        if (type === 'wakeDetected') {
          setModelLoading(false);
          setListening(true);
          setCapturing(true);
          setMicSource(text === 'bt' ? 'bt' : 'phone');
          setLiveTranscript('');
          return;
        }

        if (type === 'micRoute') {
          setMicSource(text === 'bt' ? 'bt' : 'phone');
          return;
        }

        if (type === 'partial') {
          setCapturing(true);
          setLiveTranscript(String(text || '').trim());
          return;
        }

        if (type === 'heard') {
          const heardText = String(text || '').trim();
          if (heardText) {
            setLiveTranscript(heardText);
            scheduleClearFeedback(3500);
          }
          return;
        }

        if (type === 'captureEnded') {
          setCapturing(false);
          setMicSource('');
          setLiveTranscript('');
          if (onSessionEndRef.current) {
            onSessionEndRef.current({ executed: false, command: null });
          }
          return;
        }

        if (type === 'command') {
          setCapturing(false);
          setMicSource('');
          const parsed = parseHandsFreeCommand(text);
          if (parsed) {
            const label =
              parsed.type === 'playQuery'
                ? parsed.query
                : parsed.type === 'pause'
                  ? 'Pausa'
                  : parsed.type === 'play'
                    ? 'Reproducir'
                    : parsed.type === 'next'
                      ? 'Siguiente'
                      : 'Anterior';
            setLiveTranscript(label);
            scheduleClearFeedback(3200);
            if (onSessionEndRef.current) {
              onSessionEndRef.current({ executed: true, command: parsed });
            }
            if (onCommandRef.current) {
              onCommandRef.current(parsed);
            }
          } else {
            setLiveTranscript('');
            if (onSessionEndRef.current) {
              onSessionEndRef.current({ executed: false, command: null });
            }
          }
          return;
        }

        if (type === 'error') {
          setModelLoading(false);
          setCapturing(false);
          setListening(false);
          if (showToastRef.current && text) {
            showToastRef.current(text);
          }
        }
      })
      .then((h) => {
        handle = h;
      })
      .catch(() => {});

    return () => {
      mounted = false;
      if (handle && typeof handle.remove === 'function') {
        handle.remove();
      }
    };
  }, [nativeSupported, scheduleClearFeedback]);

  const clearTimers = useCallback(() => {
    if (listenTimeoutRef.current) {
      clearTimeout(listenTimeoutRef.current);
      listenTimeoutRef.current = null;
    }
    if (execDelayTimerRef.current) {
      clearTimeout(execDelayTimerRef.current);
      execDelayTimerRef.current = null;
    }
    if (feedbackClearTimerRef.current) {
      clearTimeout(feedbackClearTimerRef.current);
      feedbackClearTimerRef.current = null;
    }
  }, []);

  const destroyWebRecognition = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        try {
          rec.stop();
        } catch {}
      }
    }
  }, []);

  const finishWebSession = useCallback(
    ({ executedCommand = null, toastMessage = null } = {}) => {
      if (listenTimeoutRef.current) {
        clearTimeout(listenTimeoutRef.current);
        listenTimeoutRef.current = null;
      }
      sessionOpenRef.current = false;
      destroyWebRecognition();
      setListening(false);
      setCapturing(false);

      if (toastMessage && showToastRef.current) {
        showToastRef.current(toastMessage);
      }

      if (executedCommand) {
        const label =
          executedCommand.type === 'playQuery'
            ? executedCommand.query
            : executedCommand.type === 'pause'
              ? 'Pausa'
              : executedCommand.type === 'play'
                ? 'Reproducir'
                : executedCommand.type === 'next'
                  ? 'Siguiente'
                  : 'Anterior';
        setLiveTranscript(label);
        scheduleClearFeedback(3000);

        if (execDelayTimerRef.current) clearTimeout(execDelayTimerRef.current);
        execDelayTimerRef.current = setTimeout(() => {
          execDelayTimerRef.current = null;
          if (onSessionEndRef.current) {
            onSessionEndRef.current({ executed: true, command: executedCommand });
          }
          if (onCommandRef.current) {
            onCommandRef.current(executedCommand);
          }
        }, AUDIO_FOCUS_RELEASE_DELAY_MS);
      } else {
        setLiveTranscript('');
        if (execDelayTimerRef.current) clearTimeout(execDelayTimerRef.current);
        execDelayTimerRef.current = setTimeout(() => {
          execDelayTimerRef.current = null;
          if (onSessionEndRef.current) {
            onSessionEndRef.current({ executed: false, command: null });
          }
        }, AUDIO_FOCUS_RELEASE_DELAY_MS);
      }
    },
    [destroyWebRecognition, scheduleClearFeedback]
  );

  // Activar/desactivar escucha continua 24/7 (nativa en APK Android)
  const toggleContinuousMode = useCallback(async () => {
    if (!nativeSupported) {
      if (showToastRef.current) {
        showToastRef.current('La escucha continua sin pausar música funciona en VidHub APK. En web usa el botón Hablar.');
      }
      return;
    }

    try {
      if (continuousRef.current) {
        await nativeVoice.stopContinuous();
        continuousRef.current = false;
        setContinuousActive(false);
        setCapturing(false);
        setListening(false);
        setLiveTranscript('');
        if (showToastRef.current) showToastRef.current('Escucha continua desactivada');
      } else {
        setModelLoading(true);
        await nativeVoice.startContinuous({ alwaysUseBtMic: alwaysUseBtMicRef.current });
        continuousRef.current = true;
        setContinuousActive(true);
        if (showToastRef.current) {
          showToastRef.current(
            alwaysUseBtMicRef.current
              ? 'Micrófono del casco activo · Di "pausar", "siguiente" o "buscar"'
              : 'Voz activa · Di "pausar", "reproducir", "siguiente" o "buscar"'
          );
        }
      }
    } catch (err) {
      setModelLoading(false);
      if (showToastRef.current) {
        showToastRef.current(err?.message || 'No se pudo activar el micrófono nativo.');
      }
    }
  }, [nativeSupported]);

  // Captura puntual con atenuación de volumen al 8% (botón gigante del Modo Moto o web)
  const triggerCaptureOnce = useCallback(async () => {
    if (nativeSupported) {
      try {
        if (capturing) {
          if (!continuousRef.current) {
            await nativeVoice.stopContinuous();
          }
          setCapturing(false);
          setLiveTranscript('');
          if (onSessionEndRef.current) {
            onSessionEndRef.current({ executed: false, command: null });
          }
          return;
        }
        setCapturing(true);
        setLiveTranscript('');
        await nativeVoice.captureOnce();
      } catch (err) {
        setCapturing(false);
        if (showToastRef.current) {
          showToastRef.current(err?.message || 'Permiso de micrófono requerido.');
        }
      }
      return;
    }

    if (sessionOpenRef.current) {
      finishWebSession({ executedCommand: null });
      return;
    }

    const isLocalhost =
      typeof window !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    const isSecure = typeof window !== 'undefined' && (window.isSecureContext || isLocalhost);

    if (!isSecure) {
      if (showToastRef.current) {
        showToastRef.current('El control por voz en navegador requiere HTTPS (en el APK funciona directo por Tailscale).');
      }
      return;
    }

    const SpeechRec =
      typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!SpeechRec) {
      if (showToastRef.current) {
        showToastRef.current('Tu navegador no soporta reconocimiento de voz (usa Chrome o el APK de VidHub).');
      }
      return;
    }

    clearTimers();
    destroyWebRecognition();
    latestTranscriptRef.current = '';
    commandDispatchedRef.current = false;
    sessionOpenRef.current = true;
    setCapturing(true);
    setLiveTranscript('');

    try {
      const rec = new SpeechRec();
      const browserLang = String(navigator.language || '').trim();
      rec.lang = browserLang.toLowerCase().startsWith('es') ? browserLang : 'es-PE';
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 1;
      recognitionRef.current = rec;

      rec.onstart = () => {
        if (!sessionOpenRef.current) return;
        setListening(true);
      };

      rec.onresult = (event) => {
        if (!sessionOpenRef.current || commandDispatchedRef.current) return;

        let combined = '';
        let hasFinal = false;
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const res = event.results[i];
          if (!res || !res[0]) continue;
          combined += res[0].transcript;
          if (res.isFinal) hasFinal = true;
        }

        const clean = combined.trim();
        if (!clean) return;
        latestTranscriptRef.current = clean;
        setLiveTranscript(clean);

        if (hasFinal) {
          commandDispatchedRef.current = true;
          const parsed = parseHandsFreeCommand(clean);
          if (parsed) {
            finishWebSession({ executedCommand: parsed });
          } else {
            finishWebSession({
              executedCommand: null,
              toastMessage: 'No entendí el comando. Di el nombre de la canción o "pausa".',
            });
          }
        }
      };

      rec.onerror = (event) => {
        if (!sessionOpenRef.current || commandDispatchedRef.current) return;
        const code = event?.error;
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          commandDispatchedRef.current = true;
          finishWebSession({
            executedCommand: null,
            toastMessage: 'Permiso de micrófono denegado.',
          });
          return;
        }
        if (code === 'audio-capture') {
          commandDispatchedRef.current = true;
          finishWebSession({
            executedCommand: null,
            toastMessage: 'No se detectó micrófono disponible.',
          });
          return;
        }
        if (code === 'no-speech') {
          commandDispatchedRef.current = true;
          finishWebSession({
            executedCommand: null,
            toastMessage: 'No se detectó voz. Toca el micrófono y habla cerca.',
          });
          return;
        }
        if (code !== 'aborted') {
          commandDispatchedRef.current = true;
          finishWebSession({
            executedCommand: null,
            toastMessage: 'Error del micrófono. Intenta de nuevo.',
          });
        }
      };

      rec.onend = () => {
        if (!sessionOpenRef.current || commandDispatchedRef.current) return;
        const fallbackText = latestTranscriptRef.current.trim();
        commandDispatchedRef.current = true;
        if (fallbackText) {
          const parsed = parseHandsFreeCommand(fallbackText);
          if (parsed) {
            finishWebSession({ executedCommand: parsed });
            return;
          }
        }
        finishWebSession({ executedCommand: null });
      };

      listenTimeoutRef.current = setTimeout(() => {
        if (!sessionOpenRef.current || commandDispatchedRef.current) return;
        const fallbackText = latestTranscriptRef.current.trim();
        commandDispatchedRef.current = true;
        const parsed = fallbackText ? parseHandsFreeCommand(fallbackText) : null;
        finishWebSession({
          executedCommand: parsed,
          toastMessage: parsed ? null : 'Tiempo de escucha terminado.',
        });
      }, MAX_LISTEN_MS);

      rec.start();
    } catch {
      finishWebSession({
        executedCommand: null,
        toastMessage: 'No se pudo iniciar el micrófono.',
      });
    }
  }, [nativeSupported, capturing, clearTimers, destroyWebRecognition, finishWebSession]);

  // Botón del Header: en APK nativo activa/desactiva la escucha continua en pantalla normal; en web hace 1 toque para hablar
  const toggleHandsFree = useCallback(async () => {
    if (nativeSupported) {
      await toggleContinuousMode();
      return;
    }
    await triggerCaptureOnce();
  }, [nativeSupported, toggleContinuousMode, triggerCaptureOnce]);

  useEffect(() => {
    return () => {
      sessionOpenRef.current = false;
      clearTimers();
      destroyWebRecognition();
    };
  }, [clearTimers, destroyWebRecognition]);

  const toggleAlwaysUseBtMic = useCallback(async () => {
    const next = !alwaysUseBtMicRef.current;
    alwaysUseBtMicRef.current = next;
    setAlwaysUseBtMic(next);
    try {
      localStorage.setItem('vidhub_always_bt_mic', next ? '1' : '0');
    } catch {}

    if (nativeSupported && continuousRef.current) {
      try {
        await nativeVoice.startContinuous({ alwaysUseBtMic: next });
      } catch {}
    }

    if (showToastRef.current) {
      showToastRef.current(
        next
          ? 'Micrófono del casco siempre activo (modo llamada Bluetooth)'
          : 'Micrófono del casco solo al dictar (música en Stereo HD)'
      );
    }
  }, [nativeSupported]);

  return {
    nativeVoiceSupported: nativeSupported,
    voiceCapturing: capturing,
    voiceContinuousActive: continuousActive,
    voiceModelLoading: modelLoading,
    voiceMicSource: micSource,
    alwaysUseBtMic,
    handsFreeActive: capturing || continuousActive,
    handsFreeListening: listening,
    handsFreeLastHeard: liveTranscript,
    toggleHandsFree,
    triggerCaptureOnce,
    toggleContinuousMode,
    toggleAlwaysUseBtMic,
  };
}
