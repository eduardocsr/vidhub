import { useCallback, useEffect, useRef, useState } from 'react';

const MAX_LISTEN_MS = 9000;
const AUDIO_FOCUS_RELEASE_DELAY_MS = 220;

const WAKE_WORD_REGEX =
  /(?:^|\s)(?:(?:oye|ok)\s+)?(?:vid\s*hub|vidhap|vidhab|vid\s*app|vidap|bit\s*hub|bithub|beat\s*hub|big\s*hub|bid\s*hub|bidhub|vidja)\b\s*(.*)$/i;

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
  if (/^(?:pausa|pausar|pon\s+pausa|poner\s+pausa|detener|deten|para|parar|stop|silencio)$/.test(normPhrase)) {
    return { type: 'pause', raw: rawTranscript };
  }
  if (
    /^(?:reproduce|reproducir|continuar|continua|reanudar|reanuda|play|dale\s+play|pon\s+play|seguir|sigue|quita\s+pausa|quitar\s+pausa)$/.test(
      normPhrase
    )
  ) {
    return { type: 'play', raw: rawTranscript };
  }
  if (
    /^(?:siguiente|proxima|proximo|siguiente\s+cancion|siguiente\s+video|cambia|cambiar|salta|saltar|pasa|pasar)$/.test(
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
 * Parsea la frase capturada al tocar el micrófono:
 * - Si empieza/contiene "VidHub ...", limpia el prefijo.
 * - Detecta controles: pausa, reproduce/continuar/play, siguiente, anterior.
 * - Detecta búsqueda con verbo ("pon ...", "busca ...", "reproduce ...") O directamente el nombre de la canción/artista.
 */
export function parseHandsFreeCommand(rawTranscript = '') {
  const cleanOriginal = String(rawTranscript || '').trim();
  if (!cleanOriginal) return null;

  const norm = normalizeText(cleanOriginal);
  if (!norm) return null;

  let workingNorm = norm;
  let workingOriginal = cleanOriginal;

  // 1. Si dijo "VidHub ...", usar todo lo que sigue después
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

  // 2. Comandos de control exactos
  const control = matchControlCommand(workingNorm, cleanOriginal);
  if (control) return control;

  // 3. Quitar verbos iniciales ("pon ", "reproduce ", "busca ", etc.) si los usó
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

  // 4. Nombre directo de canción o artista (ya que el usuario tocó el micrófono para pedir algo)
  if (workingOriginal.length >= 2) {
    return { type: 'playQuery', query: workingOriginal, raw: cleanOriginal };
  }

  return null;
}

/**
 * Hook de Control por Voz inteligente (un toque para hablar):
 * - Baja el volumen mientras escucha (evita que la música tape tu voz).
 * - Muestra transcripción en vivo (`interimResults = true`) para feedback inmediato.
 * - Cierra por completo `SpeechRecognition` ANTES de ejecutar el comando, evitando que Android AudioFocus
 *   vuelva a pausar la reproducción en bucle.
 */
export function useHandsFreeVoice({ onCommand, onSessionEnd, showToast }) {
  const [active, setActive] = useState(false);
  const [listening, setListening] = useState(false);
  const [liveTranscript, setLiveTranscript] = useState('');

  const recognitionRef = useRef(null);
  const listenTimeoutRef = useRef(null);
  const execDelayTimerRef = useRef(null);
  const feedbackClearTimerRef = useRef(null);
  const latestTranscriptRef = useRef('');
  const commandDispatchedRef = useRef(false);
  const sessionOpenRef = useRef(false);

  const onCommandRef = useRef(onCommand);
  const onSessionEndRef = useRef(onSessionEnd);
  const showToastRef = useRef(showToast);

  onCommandRef.current = onCommand;
  onSessionEndRef.current = onSessionEnd;
  showToastRef.current = showToast;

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

  const destroyRecognition = useCallback(() => {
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

  const finishSession = useCallback(
    ({ executedCommand = null, toastMessage = null } = {}) => {
      if (listenTimeoutRef.current) {
        clearTimeout(listenTimeoutRef.current);
        listenTimeoutRef.current = null;
      }
      sessionOpenRef.current = false;
      destroyRecognition();
      setListening(false);
      setActive(false);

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
        if (feedbackClearTimerRef.current) clearTimeout(feedbackClearTimerRef.current);
        feedbackClearTimerRef.current = setTimeout(() => setLiveTranscript(''), 3000);

        // Esperar ~220ms tras cerrar el micrófono para que Android libere AudioFocus antes de reproducir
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
    [destroyRecognition]
  );

  const toggleHandsFree = useCallback(() => {
    if (sessionOpenRef.current) {
      finishSession({ executedCommand: null });
      return;
    }

    const isLocalhost =
      typeof window !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    const isSecure = typeof window !== 'undefined' && (window.isSecureContext || isLocalhost);

    if (!isSecure) {
      if (showToastRef.current) {
        showToastRef.current('El control por voz requiere HTTPS (o localhost) para usar el micrófono.');
      }
      return;
    }

    const SpeechRec =
      typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!SpeechRec) {
      if (showToastRef.current) {
        showToastRef.current('Tu navegador no soporta reconocimiento de voz (usa Chrome en HTTPS).');
      }
      return;
    }

    clearTimers();
    destroyRecognition();
    latestTranscriptRef.current = '';
    commandDispatchedRef.current = false;
    sessionOpenRef.current = true;
    setActive(true);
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
            finishSession({ executedCommand: parsed });
          } else {
            finishSession({
              executedCommand: null,
              toastMessage: 'No entendí el comando. Intenta decir el nombre de la canción o "pausa".',
            });
          }
        }
      };

      rec.onerror = (event) => {
        if (!sessionOpenRef.current || commandDispatchedRef.current) return;
        const code = event?.error;
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          commandDispatchedRef.current = true;
          finishSession({
            executedCommand: null,
            toastMessage: 'Permiso de micrófono denegado. Permite el micrófono en Chrome (HTTPS).',
          });
          return;
        }
        if (code === 'audio-capture') {
          commandDispatchedRef.current = true;
          finishSession({
            executedCommand: null,
            toastMessage: 'No se detectó micrófono disponible.',
          });
          return;
        }
        if (code === 'no-speech') {
          commandDispatchedRef.current = true;
          finishSession({
            executedCommand: null,
            toastMessage: 'No se detectó voz. Toca el micrófono y habla cerca.',
          });
          return;
        }
        if (code !== 'aborted') {
          commandDispatchedRef.current = true;
          finishSession({
            executedCommand: null,
            toastMessage: 'Error del micrófono. Intenta de nuevo.',
          });
        }
      };

      rec.onend = () => {
        if (!sessionOpenRef.current || commandDispatchedRef.current) return;
        // Si Android cerró la sesión justo después de capturar texto provisional, ejecutar ese texto
        const fallbackText = latestTranscriptRef.current.trim();
        commandDispatchedRef.current = true;
        if (fallbackText) {
          const parsed = parseHandsFreeCommand(fallbackText);
          if (parsed) {
            finishSession({ executedCommand: parsed });
            return;
          }
        }
        finishSession({ executedCommand: null });
      };

      listenTimeoutRef.current = setTimeout(() => {
        if (!sessionOpenRef.current || commandDispatchedRef.current) return;
        const fallbackText = latestTranscriptRef.current.trim();
        commandDispatchedRef.current = true;
        const parsed = fallbackText ? parseHandsFreeCommand(fallbackText) : null;
        finishSession({
          executedCommand: parsed,
          toastMessage: parsed ? null : 'Tiempo de escucha terminado.',
        });
      }, MAX_LISTEN_MS);

      rec.start();
    } catch {
      finishSession({
        executedCommand: null,
        toastMessage: 'No se pudo iniciar el micrófono. Verifica que estés en HTTPS.',
      });
    }
  }, [clearTimers, destroyRecognition, finishSession]);

  useEffect(() => {
    return () => {
      sessionOpenRef.current = false;
      clearTimers();
      destroyRecognition();
    };
  }, [clearTimers, destroyRecognition]);

  return {
    handsFreeActive: active,
    handsFreeListening: listening,
    handsFreeLastHeard: liveTranscript,
    toggleHandsFree,
  };
}
