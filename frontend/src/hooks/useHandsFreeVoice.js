import { useCallback, useEffect, useRef, useState } from 'react';

const COMMAND_COOLDOWN_MS = 1800;
const RESTART_DELAY_MS = 280;
const NETWORK_RETRY_DELAY_MS = 1200;

// Variantes fonéticas frecuentes cuando Chrome en español escucha "VidHub"
const WAKE_WORD_REGEX =
  /(?:^|\s)(?:(?:oye|ok)\s+)?(?:vid\s*hub|vidhap|vidhab|vid\s*app|vidap|bit\s*hub|bithub|beat\s*hub|big\s*hub|bid\s*hub|bidhub|vidja)\b\s*(.*)$/i;

const ACTION_VERBS_REGEX =
  /^(?:ponme|pon|poner|reproduce|reproducir|busca|buscar|escuchar|quiero\s+escuchar)\s+(.+)$/i;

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
  if (/^(?:pausa|pausar|detener|deten|para|parar|stop|silencio)$/.test(normPhrase)) {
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
 * Interpreta comandos por palabra clave ("VidHub ...") incluso si hay letras de música antes,
 * y también comandos directos claros ("pon ...", "reproduce", "pausa", "busca ...", "siguiente").
 */
export function parseHandsFreeCommand(rawTranscript = '') {
  const cleanOriginal = String(rawTranscript || '').trim();
  if (!cleanOriginal) return null;

  const norm = normalizeText(cleanOriginal);
  if (!norm) return null;

  // 1. Si contiene la palabra clave "VidHub" (en cualquier parte de la frase, ignorando música previa)
  const wakeMatch = WAKE_WORD_REGEX.exec(norm);
  if (wakeMatch) {
    const afterWakeNorm = String(wakeMatch[1] || '').trim();
    if (!afterWakeNorm) return null;

    const control = matchControlCommand(afterWakeNorm, cleanOriginal);
    if (control) return control;

    // Extraer texto original posterior a la palabra clave para preservar tildes/mayúsculas
    const origMatch = WAKE_WORD_REGEX.exec(
      cleanOriginal.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    );
    const totalWordsBeforeWake = origMatch
      ? cleanOriginal
          .slice(0, origMatch.index + origMatch[0].length - (origMatch[1]?.length || 0))
          .trim()
          .split(/\s+/)
          .filter(Boolean).length
      : 0;
    const afterWakeOriginal = sliceAfterWords(cleanOriginal, totalWordsBeforeWake) || afterWakeNorm;

    // Si tras "VidHub" viene un verbo ("VidHub pon Maluma", "VidHub busca Shakira", "VidHub reproduce...")
    const verbMatch = ACTION_VERBS_REGEX.exec(afterWakeNorm);
    if (verbMatch) {
      const verbWords = afterWakeNorm
        .slice(0, afterWakeNorm.length - verbMatch[1].length)
        .trim()
        .split(/\s+/)
        .filter(Boolean).length;
      const query = sliceAfterWords(afterWakeOriginal, verbWords) || verbMatch[1].trim();
      if (query.length >= 2) {
        return { type: 'playQuery', query, raw: cleanOriginal };
      }
      return null;
    }

    if (afterWakeOriginal.length >= 2) {
      return { type: 'playQuery', query: afterWakeOriginal, raw: cleanOriginal };
    }
    return null;
  }

  // 2. Sin "VidHub": aceptar comandos exactos de control ("pausa", "reproduce", "continuar", "siguiente", "anterior")
  const directControl = matchControlCommand(norm, cleanOriginal);
  if (directControl) return directControl;

  // 3. Sin "VidHub": aceptar prefijos directos al inicio ("pon ...", "reproduce ...", "busca ...")
  const directVerbMatch = ACTION_VERBS_REGEX.exec(norm);
  if (directVerbMatch) {
    const verbWords = norm
      .slice(0, norm.length - directVerbMatch[1].length)
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
    const query = sliceAfterWords(cleanOriginal, verbWords) || directVerbMatch[1].trim();
    if (query.length >= 2) {
      return { type: 'playQuery', query, raw: cleanOriginal };
    }
  }

  return null;
}

/**
 * Hook de Modo Manos Libres por Voz (escucha continua) usando Web Speech API nativa.
 * - En Chrome Android usa sesiones cortas auto-reiniciables (`continuous = false` + reinicio en `onend`)
 *   para evitar el bloqueo de Chromium Android tras el primer comando.
 * - Cooldown de 1.8s para evitar ejecuciones duplicadas.
 * - Limpieza garantizada al desactivar o desmontar.
 */
export function useHandsFreeVoice({ onCommand, showToast }) {
  const [active, setActive] = useState(false);
  const [listening, setListening] = useState(false);
  const [lastHeard, setLastHeard] = useState('');

  const enabledRef = useRef(false);
  const recognitionRef = useRef(null);
  const restartTimerRef = useRef(null);
  const feedbackTimerRef = useRef(null);
  const lastCommandAtRef = useRef(0);
  const lastErrorWasNetworkRef = useRef(false);
  const onCommandRef = useRef(onCommand);
  const showToastRef = useRef(showToast);

  onCommandRef.current = onCommand;
  showToastRef.current = showToast;

  const clearTimers = useCallback(() => {
    if (restartTimerRef.current) {
      clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    if (feedbackTimerRef.current) {
      clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
  }, []);

  const stopRecognitionInstance = useCallback(() => {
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

  const disableHandsFree = useCallback(
    (toastMessage = null) => {
      enabledRef.current = false;
      clearTimers();
      stopRecognitionInstance();
      setActive(false);
      setListening(false);
      setLastHeard('');
      if (toastMessage && showToastRef.current) {
        showToastRef.current(toastMessage);
      }
    },
    [clearTimers, stopRecognitionInstance]
  );

  const startRecognitionSession = useCallback(() => {
    if (!enabledRef.current) return;
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      disableHandsFree('Tu navegador no soporta reconocimiento de voz (usa Chrome en HTTPS).');
      return;
    }

    stopRecognitionInstance();

    try {
      const rec = new SpeechRec();
      const isAndroid = /Android/i.test(navigator.userAgent || '');
      const browserLang = String(navigator.language || '').trim();
      rec.lang = browserLang.toLowerCase().startsWith('es') ? browserLang : 'es-PE';
      // En Android Chrome `continuous = true` suele congelarse tras el 1er resultado;
      // usar `false` + reinicio automático en `onend` mantiene la escucha viva indefinidamente.
      rec.continuous = !isAndroid;
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      recognitionRef.current = rec;
      lastErrorWasNetworkRef.current = false;

      rec.onstart = () => {
        if (!enabledRef.current) return;
        setListening(true);
      };

      rec.onresult = (event) => {
        if (!enabledRef.current) return;
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          if (!result || !result.isFinal) continue;
          const transcript = String(result[0]?.transcript || '').trim();
          if (!transcript) continue;

          const parsed = parseHandsFreeCommand(transcript);
          if (!parsed) continue;

          const now = Date.now();
          if (now - lastCommandAtRef.current < COMMAND_COOLDOWN_MS) {
            continue;
          }
          lastCommandAtRef.current = now;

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

          setLastHeard(label);
          if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
          feedbackTimerRef.current = setTimeout(() => setLastHeard(''), 4000);

          if (onCommandRef.current) {
            onCommandRef.current(parsed);
          }

          // En escritorio reiniciar sesión limpia tras comando para evitar acumulación del buffer de voz
          if (!isAndroid) {
            try {
              rec.stop();
            } catch {}
          }
          break;
        }
      };

      rec.onerror = (event) => {
        const code = event?.error;
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          disableHandsFree('Permiso de micrófono denegado. Permite el micrófono en Chrome (requiere HTTPS).');
          return;
        }
        if (code === 'audio-capture') {
          disableHandsFree('No se detectó un micrófono disponible en este dispositivo.');
          return;
        }
        if (code === 'network') {
          lastErrorWasNetworkRef.current = true;
        }
      };

      rec.onend = () => {
        setListening(false);
        if (!enabledRef.current) return;

        const delay = lastErrorWasNetworkRef.current ? NETWORK_RETRY_DELAY_MS : RESTART_DELAY_MS;
        lastErrorWasNetworkRef.current = false;
        if (restartTimerRef.current) clearTimeout(restartTimerRef.current);
        restartTimerRef.current = setTimeout(() => {
          restartTimerRef.current = null;
          if (enabledRef.current) {
            startRecognitionSession();
          }
        }, delay);
      };

      rec.start();
    } catch {
      disableHandsFree('No se pudo iniciar el micrófono. Verifica que estés en HTTPS.');
    }
  }, [disableHandsFree, stopRecognitionInstance]);

  const toggleHandsFree = useCallback(() => {
    if (enabledRef.current) {
      disableHandsFree('Modo Manos Libres desactivado');
      return;
    }

    const isLocalhost =
      typeof window !== 'undefined' &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    const isSecure = typeof window !== 'undefined' && (window.isSecureContext || isLocalhost);

    if (!isSecure) {
      if (showToastRef.current) {
        showToastRef.current('El Modo Manos Libres requiere HTTPS (o localhost) para usar el micrófono.');
      }
      return;
    }

    const SpeechRec =
      typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition);
    if (!SpeechRec) {
      if (showToastRef.current) {
        showToastRef.current('Tu navegador no soporta reconocimiento de voz continuo (usa Chrome en HTTPS).');
      }
      return;
    }

    enabledRef.current = true;
    setActive(true);
    if (showToastRef.current) {
      showToastRef.current('Manos Libres activo · Di "VidHub pon...", "VidHub pausa" o "VidHub reproduce"');
    }
    startRecognitionSession();
  }, [disableHandsFree, startRecognitionSession]);

  useEffect(() => {
    return () => {
      enabledRef.current = false;
      clearTimers();
      stopRecognitionInstance();
    };
  }, [clearTimers, stopRecognitionInstance]);

  return {
    handsFreeActive: active,
    handsFreeListening: listening,
    handsFreeLastHeard: lastHeard,
    toggleHandsFree,
    disableHandsFree,
  };
}
