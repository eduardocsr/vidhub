import { useCallback, useEffect, useRef, useState } from 'react';

const COMMAND_COOLDOWN_MS = 2000;
const RESTART_DELAY_MS = 350;
const NETWORK_RETRY_DELAY_MS = 1200;

function normalizeText(text = '') {
  return String(text)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[.,!?¡¿"']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extrae el texto original tras las primeras N palabras (preserva acentos/mayúsculas para la búsqueda).
 */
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

/**
 * Interpreta solo comandos con palabra clave explícita para evitar falsos positivos
 * cuando está sonando música o alguien habla de fondo.
 */
export function parseHandsFreeCommand(rawTranscript = '') {
  const cleanOriginal = String(rawTranscript || '').trim();
  if (!cleanOriginal) return null;

  const norm = normalizeText(cleanOriginal);
  if (!norm) return null;

  // 1. Comandos rápidos de control exactos (opcionalmente precedidos de "vidhub")
  if (/^(?:(?:oye|ok)\s+)?(?:vidhub\s+)?(?:pausa|pausar|detener|deten|para|parar)$/.test(norm)) {
    return { type: 'pause', raw: cleanOriginal };
  }
  if (/^(?:(?:oye|ok)\s+)?(?:vidhub\s+)?(?:continuar|continua|reanudar|reanuda|play|seguir|sigue)$/.test(norm)) {
    return { type: 'play', raw: cleanOriginal };
  }
  if (/^(?:(?:oye|ok)\s+)?(?:vidhub\s+)?(?:siguiente|proxima|proximo|siguiente cancion|siguiente video|cambia|cambiar|salta|saltar)$/.test(norm)) {
    return { type: 'next', raw: cleanOriginal };
  }

  // 2. Comandos de búsqueda/reproducción con prefijo ("pon ...", "reproduce ...", "reproducir ...", "busca ...", "vidhub ...")
  const playPrefixMatch = /^((?:(?:oye|ok)\s+)?(?:vidhub|pon|ponme|reproduce|reproducir|busca|buscar))\s+(.+)$/.exec(norm);
  if (playPrefixMatch) {
    const prefixWords = playPrefixMatch[1].split(/\s+/).filter(Boolean).length;
    const normRest = playPrefixMatch[2].trim();

    // Si tras "vidhub" viene un comando de control, tratarlo como control en vez de búsqueda
    if (/^(?:pausa|pausar|detener|deten|para|parar)$/.test(normRest)) {
      return { type: 'pause', raw: cleanOriginal };
    }
    if (/^(?:continuar|continua|reanudar|reanuda|play|seguir|sigue)$/.test(normRest)) {
      return { type: 'play', raw: cleanOriginal };
    }
    if (/^(?:siguiente|proxima|proximo|siguiente cancion|siguiente video)$/.test(normRest)) {
      return { type: 'next', raw: cleanOriginal };
    }

    const query = sliceAfterWords(cleanOriginal, prefixWords) || normRest;
    if (query.length >= 2) {
      return { type: 'playQuery', query, raw: cleanOriginal };
    }
  }

  return null;
}

/**
 * Hook de Modo Manos Libres por Voz (escucha continua) usando Web Speech API nativa.
 * - Solicita permiso de micrófono una sola vez y reinicia en `onend` si sigue activo.
 * - Cooldown de 2s para evitar comandos/búsquedas duplicadas.
 * - Limpieza completa al desactivar o desmontar.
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
      const browserLang = String(navigator.language || '').trim();
      rec.lang = browserLang.toLowerCase().startsWith('es') ? browserLang : 'es-PE';
      rec.continuous = true;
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

          setLastHeard(parsed.type === 'playQuery' ? parsed.query : parsed.raw);
          if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
          feedbackTimerRef.current = setTimeout(() => setLastHeard(''), 4000);

          if (onCommandRef.current) {
            onCommandRef.current(parsed);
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
      showToastRef.current('Manos Libres activo · Di "Pon...", "Pausa" o "Siguiente"');
    }
    startRecognitionSession();
  }, [disableHandsFree, startRecognitionSession]);

  // Limpieza garantizada al desmontar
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
