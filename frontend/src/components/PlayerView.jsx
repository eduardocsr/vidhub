import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  PictureInPicture2,
  Heart,
  Download,
  Pencil,
  ListPlus,
  Play,
  Pause,
  X,
  Headphones,
  Film,
  Check,
  Loader2,
  SkipForward,
  SkipBack,
  Repeat,
  Repeat1,
  Shuffle,
  SlidersHorizontal,
  RotateCcw,
  RotateCw,
  ArrowUp,
  ArrowDown,
  ListMusic,
  Sparkles,
  FileText,
  RefreshCw,
  Bike,
  Radio,
} from 'lucide-react';
import { formatDuration, formatCompactCount, getChannelKey } from '../utils/format';
import { api, fetchSyncedLyrics } from '../services/api';
import { nativeVoice, isNativeVoiceAvailable } from '../services/nativeVoice';
import { CompactVideoRow } from './VideoCard';
import { useMediaWatchdog } from '../hooks/useMediaWatchdog';

export default function PlayerView({
  serverUrl,
  videoData,
  loadingVideo,
  expanded,
  onExpand,
  onMinimize,
  onClosePlayer,
  mode,
  onChangeMode,
  sponsorSegments = [],
  sponsorBlockEnabled = true,
  initialSeekTime = null,
  onClearInitialSeek,
  isFavorite,
  isOfflineSaved,
  downloadingOffline,
  onToggleFavorite,
  onDownloadOffline,
  onSaveNote,
  onOpenCollectionPicker,
  followedChannels,
  onToggleFollowChannel,
  onOpenChannel,
  onProgressUpdate,
  relatedVideos = [],
  userQueue = [],
  onPlayFromQueue,
  onMoveQueueItem,
  onRemoveFromQueue,
  onClearUserQueue,
  onPlayVideo,
  onPrefetchVideo,
  autoPlayNext = true,
  onToggleAutoPlayNext,
  repeatMode = 'off', // 'off' | 'all' | 'one'
  onSetRepeatMode,
  shuffleEnabled = false,
  onToggleShuffle,
  playbackRate = 1,
  onSetPlaybackRate,
  videoQuality = '360',
  onSetVideoQuality,
  ffmpegAvailable = false,
  onPlayNext,
  onPlayPrev,
  hasNext = false,
  hasPrev = false,
  pauseSignal,
  playSignal,
  voiceDucking = false,
  voiceRestoreSignal = 0,
  onPlayingChange,
  onOpenMotoMode,
  onStartMix,
  mixLoading = false,
  activeMixTitle = '',
  showToast,
}) {
  const videoRef = useRef(null);
  const audioRef = useRef(null);
  const hlsRef = useRef(null);
  const savedTimeRef = useRef(0);
  const lastSkippedRef = useRef(-1);
  const prevVideoIdRef = useRef(null);
  const bgHandoffRef = useRef(false);
  const isPlayingRef = useRef(false);
  const lastActivePlayAtRef = useRef(0);
  const explicitUserPausedRef = useRef(false);
  const lastVideoInteractAtRef = useRef(0);
  const audioUnlockedRef = useRef(false);
  const lastNextTrackTapRef = useRef(0);
  const pendingNextTrackTimerRef = useRef(null);
  const onExpandRef = useRef(onExpand);
  onExpandRef.current = onExpand;
  const hdOffsetRef = useRef(0);
  const bgPreloadTimerRef = useRef(null);
  const lastMediaPosSyncRef = useRef(0);
  const mediaHandlersRef = useRef({});
  const lastPauseSignalRef = useRef(0);
  const lastPlaySignalRef = useRef(0);
  const lastVoiceRestoreSignalRef = useRef(0);
  const wasPlayingBeforeVoiceRef = useRef(false);
  const voiceDuckingRef = useRef(false);
  const isSwitchingSourceRef = useRef(false);
  const nativePipRef = useRef(false);
  const lastNativeNotifSyncRef = useRef(0);

  const [isPlaying, setIsPlaying] = useState(true);
  const [buffering, setBuffering] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [seekingTime, setSeekingTime] = useState(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [descOpen, setDescOpen] = useState(false);
  const [chaptersExpanded, setChaptersExpanded] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [ambientGlow, setAmbientGlow] = useState(() => {
    try {
      const saved = localStorage.getItem('vidhub_ambient');
      return saved === null ? true : JSON.parse(saved);
    } catch {
      return true;
    }
  });
  const [lyricsOpen, setLyricsOpen] = useState(false);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [lyricsData, setLyricsData] = useState(null);
  const activeLyricRef = useRef(null);

  useEffect(() => {
    localStorage.setItem('vidhub_ambient', JSON.stringify(ambientGlow));
  }, [ambientGlow]);

  // Limpiar letras al cambiar de video
  useEffect(() => {
    setLyricsData(null);
    setLyricsLoading(false);
  }, [videoData?.id]);

  // Cargar letras sincronizadas (LRCLIB) cuando el usuario abre el panel de Letra
  useEffect(() => {
    if (!lyricsOpen || !videoData?.title || lyricsData !== null) return undefined;
    let cancelled = false;
    setLyricsLoading(true);
    fetchSyncedLyrics(videoData.title, videoData.channel, videoData.duration)
      .then((res) => {
        if (!cancelled) setLyricsData(res);
      })
      .finally(() => {
        if (!cancelled) setLyricsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [lyricsOpen, videoData?.id, videoData?.title, videoData?.channel, videoData?.duration, lyricsData]);

  const activeLyricIdx = React.useMemo(() => {
    if (!lyricsData?.synced?.length) return -1;
    let idx = -1;
    for (let i = 0; i < lyricsData.synced.length; i += 1) {
      if (currentTime >= lyricsData.synced[i].time - 0.25) {
        idx = i;
      } else {
        break;
      }
    }
    return idx;
  }, [lyricsData, currentTime]);

  useEffect(() => {
    if (lyricsOpen && activeLyricIdx >= 0 && activeLyricRef.current) {
      activeLyricRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeLyricIdx, lyricsOpen]);

  const activeMediaEl = () => {
    if (bgHandoffRef.current && audioRef.current) return audioRef.current;
    return mode === 'audio' ? audioRef.current : videoRef.current;
  };

  const isHdRemuxActive = () =>
    Boolean(
      mode === 'video' &&
        !bgHandoffRef.current &&
        videoData?.id &&
        !videoData.offlineBlobUrl &&
        !videoData.directStreamUrl &&
        !videoData.liveHlsUrl &&
        ffmpegAvailable &&
        (videoQuality === '720' || videoQuality === '1080')
    );

  const watchdog = useMediaWatchdog({
    videoId: videoData?.id || null,
    mode,
    isOfflineBlob: Boolean(videoData?.offlineBlobUrl),
    isLiveTv: Boolean(videoData?.isLiveTv),
    playbackRate,
    getActiveElement: activeMediaEl,
    getHlsInstance: () => hlsRef.current,
    isHdRemuxActive,
    getAbsoluteTime: (el) => {
      const raw = el ? el.currentTime || 0 : 0;
      const offset = isHdRemuxActive() ? hdOffsetRef.current : 0;
      return raw + offset || savedTimeRef.current || 0;
    },
    buildHdRemuxUrl: (startSec) =>
      videoData?.id
        ? api.getStreamUrl(videoData.id, 'video', serverUrl, {
            quality: videoQuality,
            start: startSec,
          })
        : '',
    setHdOffset: (sec) => {
      hdOffsetRef.current = sec;
    },
    isBgHandoff: () => bgHandoffRef.current,
    onStatusChange: ({ buffering: nextBuf, playing: nextPlaying }) => {
      if (typeof nextBuf === 'boolean') setBuffering(nextBuf);
      if (typeof nextPlaying === 'boolean') setIsPlaying(nextPlaying);
    },
    showToast,
  });

  const syncMediaSessionPlaybackState = (state) => {
    if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
      try {
        navigator.mediaSession.playbackState = state;
      } catch {
        // Algunos navegadores ignoran playbackState
      }
    }
  };

  useEffect(() => {
    isPlayingRef.current = isPlaying;
    syncMediaSessionPlaybackState(videoData?.id ? (isPlaying ? 'playing' : 'paused') : 'none');
    if (onPlayingChange) onPlayingChange(isPlaying);
  }, [isPlaying, videoData?.id, onPlayingChange]);

  // Desbloquear <audio> en el primer toque del usuario para que Chrome Android permita reproducir en segundo plano al salir
  useEffect(() => {
    const unlockAudio = () => {
      if (audioUnlockedRef.current || !audioRef.current) return;
      const el = audioRef.current;
      if (el.getAttribute('src')) {
        audioUnlockedRef.current = true;
        return;
      }
      el.muted = true;
      el.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
      el.play()
        .then(() => {
          el.pause();
          el.removeAttribute('src');
          el.muted = false;
          audioUnlockedRef.current = true;
        })
        .catch(() => {
          el.muted = false;
        });
    };
    document.addEventListener('pointerdown', unlockAudio, { passive: true });
    return () => document.removeEventListener('pointerdown', unlockAudio);
  }, []);

  // Al volver desde la ventana flotante (PiP) mostrar siempre el video y nunca Inicio
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!videoEl) return undefined;
    const onLeavePip = () => {
      if (onExpand) onExpand();
      window.scrollTo({ top: 0 });
    };
    videoEl.addEventListener('leavepictureinpicture', onLeavePip);
    return () => videoEl.removeEventListener('leavepictureinpicture', onLeavePip);
  }, [onExpand]);

  // Subir automáticamente al reproductor al elegir cualquier video/canción (especialmente en móvil)
  useEffect(() => {
    if (expanded && videoData?.id) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [videoData?.id, expanded]);

  // Relevo automático a segundo plano al salir de la pantalla o bloquear el celular en modo Video
  useEffect(() => {
    const onVisibility = () => {
      if (!videoData?.id || mode !== 'video' || videoData.liveHlsUrl || videoData.directStreamUrl) return;
      const videoEl = videoRef.current;
      const audioEl = audioRef.current;
      if (!videoEl || !audioEl) return;

      if (document.visibilityState === 'hidden') {
        // Si está en Picture-in-Picture (web o nativo Android) o el usuario pausó manualmente, NO iniciar audio en segundo plano
        if (document.pictureInPictureElement === videoEl || nativePipRef.current) return;
        if (explicitUserPausedRef.current) return;

        // En Samsung/Chrome el navegador a veces pausa <video> ~50-150ms ANTES de disparar visibilitychange;
        // comprobamos una ventana corta (450ms) solo si no hubo pausa manual del usuario.
        const recentlyPlaying = Date.now() - lastActivePlayAtRef.current < 450;
        const wasActive = !videoEl.paused || (isPlayingRef.current && recentlyPlaying) || recentlyPlaying;
        if (!wasActive) return;

        const t = videoEl.currentTime || savedTimeRef.current || 0;
        bgHandoffRef.current = true;
        videoEl.pause();

        const audioSrc = videoData.offlineBlobUrl || api.getStreamUrl(videoData.id, 'audio', serverUrl);
        if (!audioEl.src || !audioEl.src.includes(encodeURIComponent(videoData.id))) {
          audioEl.src = audioSrc;
        }
        const startBg = () => {
          if (explicitUserPausedRef.current || !bgHandoffRef.current) return;
          if (t > 0) {
            try { audioEl.currentTime = t; } catch {}
          }
          audioEl.muted = false;
          audioEl.play().then(() => {
            if ('mediaSession' in navigator) {
              navigator.mediaSession.playbackState = 'playing';
            }
          }).catch(() => {});
        };
        if (audioEl.readyState >= 1) {
          startBg();
        } else {
          audioEl.addEventListener('loadedmetadata', startBg, { once: true });
          audioEl.play().catch(() => {});
        }
      } else if (document.visibilityState === 'visible' && bgHandoffRef.current) {
        bgHandoffRef.current = false;
        const t = audioEl.currentTime || savedTimeRef.current || 0;
        const resumePlay = !audioEl.paused && !explicitUserPausedRef.current;
        audioEl.pause();
        if (t > 0) {
          try { videoEl.currentTime = t; } catch {}
        }
        if (resumePlay) {
          videoEl.play().catch(() => {});
        } else {
          explicitUserPausedRef.current = true;
          lastActivePlayAtRef.current = 0;
          watchdog.markUserPause();
          setIsPlaying(false);
        }
      }
    };

    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [videoData?.id, videoData?.offlineBlobUrl, mode, serverUrl]);

  // Sincronizar velocidad de reproducción (0.75x - 2x) en ambos motores
  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = playbackRate;
    if (audioRef.current) audioRef.current.playbackRate = playbackRate;
  }, [playbackRate, videoData?.id, mode]);

  // Atenuación automática de volumen (8%) mientras escucha el micrófono para que la música no tape la voz
  useEffect(() => {
    const prev = voiceDuckingRef.current;
    voiceDuckingRef.current = Boolean(voiceDucking);

    const videoEl = videoRef.current;
    const audioEl = audioRef.current;

    if (voiceDucking && !prev) {
      const activeEl = activeMediaEl();
      wasPlayingBeforeVoiceRef.current = Boolean(
        isPlayingRef.current || (activeEl && !activeEl.paused)
      );
      if (videoEl) videoEl.volume = 0.03;
      if (audioEl) audioEl.volume = 0.03;
    } else if (!voiceDucking && prev) {
      if (videoEl) videoEl.volume = 1;
      if (audioEl) audioEl.volume = 1;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceDucking]);

  // Si se canceló o no se entendió el comando de voz, retomar suavemente si estaba sonando antes
  useEffect(() => {
    if (!voiceRestoreSignal || voiceRestoreSignal === lastVoiceRestoreSignalRef.current) return;
    lastVoiceRestoreSignalRef.current = voiceRestoreSignal;

    if (videoRef.current) videoRef.current.volume = 1;
    if (audioRef.current) audioRef.current.volume = 1;

    if (wasPlayingBeforeVoiceRef.current && !explicitUserPausedRef.current) {
      const el = activeMediaEl();
      if (el && el.paused) {
        el.play().then(() => setIsPlaying(true)).catch(() => {});
      }
    }
    wasPlayingBeforeVoiceRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceRestoreSignal]);

  // Pausar cuando se dispara el temporizador de apagado o comando de voz (deduplicado por señal)
  useEffect(() => {
    if (!pauseSignal || pauseSignal === lastPauseSignalRef.current) return;
    lastPauseSignalRef.current = pauseSignal;
    wasPlayingBeforeVoiceRef.current = false;
    explicitUserPausedRef.current = true;
    lastActivePlayAtRef.current = 0;
    watchdog.markUserPause();
    if (videoRef.current) {
      videoRef.current.volume = 1;
      videoRef.current.pause();
    }
    if (audioRef.current) {
      audioRef.current.volume = 1;
      audioRef.current.pause();
    }
    setIsPlaying(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pauseSignal]);

  // Reanudar cuando se dispara el comando de voz ("reproduce" / "continuar" / "play")
  useEffect(() => {
    if (!playSignal || playSignal === lastPlaySignalRef.current) return;
    lastPlaySignalRef.current = playSignal;
    wasPlayingBeforeVoiceRef.current = false;
    const el = activeMediaEl();
    if (!el) return;
    el.muted = false;
    el.volume = 1;
    explicitUserPausedRef.current = false;
    watchdog.markUserPlay();
    el.play().then(() => setIsPlaying(true)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playSignal]);

  // Configurar fuente de reproducción cortando inmediatamente cualquier conexión previa
  useEffect(() => {
    if (!videoData?.id) return undefined;

    let effectCancelled = false;
    let switchGuardTimer = null;
    let playRetryTimer = null;
    const isNewVideo = prevVideoIdRef.current !== videoData.id;
    bgHandoffRef.current = false;
    explicitUserPausedRef.current = false;
    lastActivePlayAtRef.current = 0;
    isSwitchingSourceRef.current = true;
    watchdog.resetForNewMedia();
    if (bgPreloadTimerRef.current) {
      clearTimeout(bgPreloadTimerRef.current);
      bgPreloadTimerRef.current = null;
    }

    const attemptAutoPlay = (el) => {
      if (!el || effectCancelled || explicitUserPausedRef.current) return;
      el.muted = false;
      el.volume = voiceDuckingRef.current ? 0.03 : 1;
      el.play()
        .then(() => {
          if (!effectCancelled) setIsPlaying(true);
        })
        .catch(() => {
          if (effectCancelled || explicitUserPausedRef.current) return;
          if (playRetryTimer) clearTimeout(playRetryTimer);
          playRetryTimer = setTimeout(() => {
            if (effectCancelled || explicitUserPausedRef.current || !el.paused) return;
            el.muted = false;
            el.volume = voiceDuckingRef.current ? 0.03 : 1;
            el.play()
              .then(() => {
                if (!effectCancelled) setIsPlaying(true);
              })
              .catch(() => {
                if (!effectCancelled) setIsPlaying(false);
              });
          }, 350);
        });
    };

    if (isNewVideo) {
      prevVideoIdRef.current = videoData.id;
      savedTimeRef.current = 0;
      lastSkippedRef.current = -1;
      setCurrentTime(0);
      setDuration(videoData.duration || 0);
      setDescOpen(false);
      setNoteOpen(false);
    }

    const resumeAt =
      initialSeekTime !== null && initialSeekTime !== undefined
        ? Number(initialSeekTime)
        : isNewVideo
          ? 0
          : savedTimeRef.current || 0;

    if (initialSeekTime !== null && onClearInitialSeek) {
      onClearInitialSeek();
    }

    // Limpiar instancia HLS y detener solo el elemento inactivo (evita perder activación autoplay en Chrome Android)
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (mode === 'audio' && videoRef.current) {
      videoRef.current.pause();
      videoRef.current.removeAttribute('src');
      videoRef.current.load();
    }
    if (mode !== 'audio' && audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }

    if (mode === 'audio') {
      const audioEl = audioRef.current;
      if (!audioEl) return undefined;

      const src = videoData.offlineBlobUrl || api.getStreamUrl(videoData.id, 'audio', serverUrl);
      setBuffering(true);
      audioEl.preload = 'auto';
      audioEl.src = src;
      const onLoaded = () => {
        if (resumeAt > 0) {
          try { audioEl.currentTime = resumeAt; } catch {}
        }
        audioEl.playbackRate = playbackRate;
        setBuffering(false);
        attemptAutoPlay(audioEl);
      };
      audioEl.addEventListener('loadedmetadata', onLoaded, { once: true });
      attemptAutoPlay(audioEl);
    } else {
      const videoEl = videoRef.current;
      if (!videoEl) return undefined;

      const offlineSrc = videoData.offlineBlobUrl;
      const directSrc = videoData.directStreamUrl;
      const liveHlsSrc = videoData.liveHlsUrl;
      const isLiveHlsOnly =
        !offlineSrc &&
        !directSrc &&
        (Boolean(liveHlsSrc) ||
          (videoData.streams?.videoWithAudio?.protocol === 'm3u8_native' && Boolean(videoData.hlsUrl)));
      const hlsTargetUrl = liveHlsSrc || videoData.hlsUrl;

      setBuffering(true);

      if (isLiveHlsOnly && hlsTargetUrl) {
        // Carga dinámica de hls.js/light solo cuando realmente se reproduce TV en vivo / HLS
        import('hls.js/light')
          .then(({ default: Hls }) => {
            if (effectCancelled || !videoRef.current) return;
            if (Hls.isSupported()) {
              const hls = new Hls({
                enableWorker: true,
                maxBufferLength: 30,
                maxMaxBufferLength: 60,
                backBufferLength: 20,
              });
              hlsRef.current = hls;
              hls.loadSource(hlsTargetUrl);
              hls.attachMedia(videoRef.current);
              hls.on(Hls.Events.MANIFEST_PARSED, () => {
                if (effectCancelled) return;
                setBuffering(false);
                attemptAutoPlay(videoRef.current);
              });
              hls.on(Hls.Events.ERROR, (_ev, data) => {
                if (data?.fatal) {
                  if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                    hls.startLoad();
                  } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                    hls.recoverMediaError();
                  } else {
                    setBuffering(false);
                    showToast('Este canal no respondió. Prueba otro canal de la lista.');
                  }
                }
              });
            } else {
              // Fallback nativo para Safari/iOS
              videoRef.current.src = hlsTargetUrl;
              videoRef.current.addEventListener('loadedmetadata', () => setBuffering(false), { once: true });
              attemptAutoPlay(videoRef.current);
            }
          })
          .catch(() => {
            if (effectCancelled) return;
            setBuffering(false);
            showToast('No se pudo inicializar el motor HLS para este canal.');
          });
      } else if (directSrc) {
        // Película local del Xiaomi (/api/local-stream/:filename) con soporte nativo 206 Range
        hdOffsetRef.current = 0;
        videoEl.preload = 'auto';
        videoEl.src = directSrc;
        const onLoaded = () => {
          if (resumeAt > 0) {
            try { videoEl.currentTime = resumeAt; } catch {}
          }
          videoEl.playbackRate = playbackRate;
          setBuffering(false);
          attemptAutoPlay(videoEl);
        };
        videoEl.addEventListener('loadedmetadata', onLoaded, { once: true });
        attemptAutoPlay(videoEl);
      } else {
        const isHdRemux = !offlineSrc && ffmpegAvailable && (videoQuality === '720' || videoQuality === '1080');
        const startAt = isHdRemux ? Math.floor(resumeAt) : 0;
        hdOffsetRef.current = startAt;

        const streamSrc =
          offlineSrc ||
          api.getStreamUrl(videoData.id, 'video', serverUrl, {
            quality: isHdRemux ? videoQuality : '360',
            start: startAt,
          });
        videoEl.preload = 'auto';
        videoEl.src = streamSrc;
        const onLoaded = () => {
          if (!isHdRemux && resumeAt > 0) {
            try { videoEl.currentTime = resumeAt; } catch {}
          }
          videoEl.playbackRate = playbackRate;
          setBuffering(false);
          attemptAutoPlay(videoEl);
        };
        videoEl.addEventListener('loadedmetadata', onLoaded, { once: true });
        attemptAutoPlay(videoEl);

        // Diferir preload de <audio> para relevo en segundo plano: así el video recibe 100% del ancho de banda al arrancar
        const targetId = videoData.id;
        bgPreloadTimerRef.current = setTimeout(() => {
          if (effectCancelled || !audioRef.current || prevVideoIdRef.current !== targetId) return;
          if (!audioRef.current.getAttribute('src')) {
            audioRef.current.preload = 'metadata';
            audioRef.current.src = offlineSrc || api.getStreamUrl(targetId, 'audio', serverUrl);
          }
        }, 2800);
      }
    }

    switchGuardTimer = setTimeout(() => {
      isSwitchingSourceRef.current = false;
    }, 200);

    return () => {
      effectCancelled = true;
      isSwitchingSourceRef.current = false;
      if (switchGuardTimer) clearTimeout(switchGuardTimer);
      if (playRetryTimer) clearTimeout(playRetryTimer);
      if (bgPreloadTimerRef.current) {
        clearTimeout(bgPreloadTimerRef.current);
        bgPreloadTimerRef.current = null;
      }
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoData?.id, videoData?.offlineBlobUrl, mode, serverUrl, videoQuality, ffmpegAvailable]);

  // Mantener referencias frescas para los handlers de Media Session (evita closures obsoletos)
  mediaHandlersRef.current = {
    play: () => {
      explicitUserPausedRef.current = false;
      watchdog.markUserPlay();
      const el = activeMediaEl();
      if (el) el.play().then(() => setIsPlaying(true)).catch(() => {});
    },
    pause: () => {
      explicitUserPausedRef.current = true;
      lastActivePlayAtRef.current = 0;
      watchdog.markUserPause();
      const el = activeMediaEl();
      if (el) el.pause();
      setIsPlaying(false);
    },
    seekBy: (delta) => {
      const target = Math.max(0, (savedTimeRef.current || 0) + delta);
      const maxD = duration || videoData?.duration || Infinity;
      seekToTime(Math.min(maxD, target));
    },
    seekTo: (time) => {
      if (Number.isFinite(time)) {
        seekToTime(Math.max(0, time));
      }
    },
    next: () => {
      if (hasNext && onPlayNext) onPlayNext();
    },
    prev: () => {
      if (hasPrev && onPlayPrev) onPlayPrev();
    },
  };

  // Integración Media Session API (Controles estables en notificación y pantalla bloqueada en Android / iOS / Windows)
  useEffect(() => {
    if (!videoData || !('mediaSession' in navigator)) return undefined;

    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: videoData.title || 'VidHub',
        artist: videoData.channel || 'VidHub Personal',
        album: mode === 'audio' ? 'VidHub · Segundo Plano' : 'VidHub · Sin Anuncios',
        artwork: videoData.thumbnail
          ? [
              { src: videoData.thumbnail, sizes: '256x256', type: 'image/jpeg' },
              { src: videoData.thumbnail, sizes: '512x512', type: 'image/jpeg' },
            ]
          : [],
      });

      navigator.mediaSession.setActionHandler('play', () => mediaHandlersRef.current.play?.());
      navigator.mediaSession.setActionHandler('pause', () => mediaHandlersRef.current.pause?.());
      navigator.mediaSession.setActionHandler('seekbackward', (details) => {
        mediaHandlersRef.current.seekBy?.(-(details?.seekOffset || 10));
      });
      navigator.mediaSession.setActionHandler('seekforward', (details) => {
        mediaHandlersRef.current.seekBy?.(details?.seekOffset || 10);
      });
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (details && typeof details.seekTime === 'number') {
          mediaHandlersRef.current.seekTo?.(details.seekTime);
        }
      });
      navigator.mediaSession.setActionHandler(
        'nexttrack',
        hasNext || isNativeVoiceAvailable()
          ? () => {
              if (!isNativeVoiceAvailable()) {
                mediaHandlersRef.current.next?.();
                return;
              }
              const now = Date.now();
              if (now - lastNextTrackTapRef.current <= 1200) {
                // 2 toques en "+" del intercomunicador (ventana 1.2s para debounce del casco) -> abrir micrófono del casco
                lastNextTrackTapRef.current = 0;
                if (pendingNextTrackTimerRef.current) {
                  clearTimeout(pendingNextTrackTimerRef.current);
                  pendingNextTrackTimerRef.current = null;
                }
                nativeVoice.captureOnce().catch(() => {});
              } else {
                lastNextTrackTapRef.current = now;
                if (pendingNextTrackTimerRef.current) {
                  clearTimeout(pendingNextTrackTimerRef.current);
                }
                pendingNextTrackTimerRef.current = setTimeout(() => {
                  pendingNextTrackTimerRef.current = null;
                  if (hasNext) {
                    mediaHandlersRef.current.next?.();
                  }
                }, 900);
              }
            }
          : null
      );
      navigator.mediaSession.setActionHandler('previoustrack', hasPrev ? () => mediaHandlersRef.current.prev?.() : null);
    } catch {
      // Algunos navegadores restringen handlers parciales
    }

    return () => {
      if (pendingNextTrackTimerRef.current) {
        clearTimeout(pendingNextTrackTimerRef.current);
        pendingNextTrackTimerRef.current = null;
      }
      try {
        if (!videoData?.id && 'mediaSession' in navigator) {
          navigator.mediaSession.playbackState = 'none';
        }
      } catch {}
    };
  }, [videoData?.id, videoData?.title, videoData?.channel, videoData?.thumbnail, mode, hasNext, hasPrev]);

  // Sincronizar notificación multimedia nativa de Android (barra superior, pantalla de bloqueo y Bluetooth)
  useEffect(() => {
    if (!isNativeVoiceAvailable()) return undefined;
    if (!videoData?.id) {
      nativeVoice.clearMediaNotification().catch(() => {});
      return undefined;
    }

    nativeVoice
      .updateMediaNotification({
        title: videoData.title || 'VidHub',
        artist: videoData.channel || 'VidHub Personal',
        artwork: videoData.thumbnail || '',
        playing: Boolean(isPlaying),
        durationSec: Number(duration || videoData.duration || 0),
        positionSec: Number(savedTimeRef.current || 0),
        hasNext: Boolean(hasNext),
        hasPrev: Boolean(hasPrev),
      })
      .catch(() => {});
    return undefined;
  }, [videoData?.id, videoData?.title, videoData?.channel, videoData?.thumbnail, isPlaying, duration, hasNext, hasPrev]);

  // Escuchar botones de notificación / pantalla bloqueada / Bluetooth y cambios de ventana flotante PiP nativa
  useEffect(() => {
    if (!isNativeVoiceAvailable()) return undefined;
    let mediaHandle = null;
    let pipHandle = null;

    nativeVoice
      .addMediaActionListener((ev) => {
        if (!ev?.action) return;
        if (ev.action === 'play') mediaHandlersRef.current.play?.();
        else if (ev.action === 'pause') mediaHandlersRef.current.pause?.();
        else if (ev.action === 'next') mediaHandlersRef.current.next?.();
        else if (ev.action === 'prev') mediaHandlersRef.current.prev?.();
        else if (ev.action === 'seekto' && typeof ev.seekSec === 'number') {
          mediaHandlersRef.current.seekTo?.(ev.seekSec);
        }
      })
      .then((h) => { mediaHandle = h; })
      .catch(() => {});

    nativeVoice
      .addPipListener((ev) => {
        const active = Boolean(ev?.active);
        nativePipRef.current = active;
        document.body.classList.toggle('native-pip-mode', active);
        if (!active && onExpandRef.current) {
          onExpandRef.current();
        }
      })
      .then((h) => { pipHandle = h; })
      .catch(() => {});

    return () => {
      document.body.classList.remove('native-pip-mode');
      nativePipRef.current = false;
      mediaHandle?.remove?.();
      pipHandle?.remove?.();
    };
  }, []);

  const handleMediaEnded = () => {
    lastActivePlayAtRef.current = 0;
    watchdog.onMediaEnded();
    if (repeatMode === 'one') {
      const el = activeMediaEl();
      if (el) {
        watchdog.markUserPlay();
        el.currentTime = 0;
        el.play().then(() => setIsPlaying(true)).catch(() => {});
      }
      return;
    }
    setIsPlaying(false);
    if (autoPlayNext && hasNext && onPlayNext) {
      onPlayNext();
    }
  };

  // Recuperación delegada al watchdog (backoff progresivo, hasta 3 intentos y aviso discreto)
  const handleMediaError = (e) => {
    watchdog.onMediaError(e.currentTarget);
  };

  const seekToTime = (targetSec) => {
    const safeSec = Math.max(0, Math.floor(Number(targetSec) || 0));
    const el = activeMediaEl();
    if (!el || !videoData?.id) return;

    const isHdRemux =
      mode === 'video' &&
      !bgHandoffRef.current &&
      !videoData.offlineBlobUrl &&
      !videoData.directStreamUrl &&
      !videoData.liveHlsUrl &&
      ffmpegAvailable &&
      (videoQuality === '720' || videoQuality === '1080');

    if (isHdRemux) {
      watchdog.resetForNewMedia();
      hdOffsetRef.current = safeSec;
      savedTimeRef.current = safeSec;
      setCurrentTime(safeSec);
      setBuffering(true);
      el.src = api.getStreamUrl(videoData.id, 'video', serverUrl, {
        quality: videoQuality,
        start: safeSec,
      });
      el.play().then(() => setIsPlaying(true)).catch(() => {});
    } else {
      try { el.currentTime = safeSec; } catch {}
      savedTimeRef.current = safeSec;
      setCurrentTime(safeSec);
    }
  };

  const handleTimeUpdate = (e) => {
    const el = e.currentTarget;
    const isHdRemux = isHdRemuxActive();
    const rawTime = el.currentTime || 0;
    const t = rawTime + (isHdRemux ? hdOffsetRef.current : 0);
    const d = videoData?.duration || (Number.isFinite(el.duration) ? el.duration : 0) || 0;

    watchdog.onMediaTimeUpdate(rawTime);
    savedTimeRef.current = t;
    if (!el.paused) {
      lastActivePlayAtRef.current = Date.now();
    }
    setCurrentTime(t);
    if (d > 0 && Number.isFinite(d)) {
      setDuration(d);
      const pct = Math.round((t / d) * 100);
      if (onProgressUpdate && videoData?.id && pct > 0) {
        onProgressUpdate(videoData, pct, t);
      }

      // Actualizar barra de progreso nativa en pantalla bloqueada / notificación (throttled ~1s)
      const now = Date.now();
      if (
        !videoData?.isLiveTv &&
        now - lastMediaPosSyncRef.current >= 1000 &&
        'mediaSession' in navigator &&
        typeof navigator.mediaSession.setPositionState === 'function'
      ) {
        lastMediaPosSyncRef.current = now;
        try {
          navigator.mediaSession.setPositionState({
            duration: d,
            playbackRate: el.playbackRate || playbackRate || 1,
            position: Math.min(d, Math.max(0, t)),
          });
        } catch {
          // Algunos dispositivos rechazan valores fuera de rango
        }
      }
      // Sincronizar posición en notificación nativa Android cada 5s para mantener barra de progreso en pantalla bloqueada
      if (isNativeVoiceAvailable() && !videoData?.isLiveTv && now - lastNativeNotifSyncRef.current >= 5000) {
        lastNativeNotifSyncRef.current = now;
        nativeVoice
          .updateMediaNotification({
            title: videoData.title || 'VidHub',
            artist: videoData.channel || 'VidHub Personal',
            artwork: videoData.thumbnail || '',
            playing: !el.paused,
            durationSec: d,
            positionSec: t,
            hasNext: Boolean(hasNext),
            hasPrev: Boolean(hasPrev),
          })
          .catch(() => {});
      }
    }

    // SponsorBlock automático
    if (sponsorBlockEnabled && sponsorSegments.length > 0) {
      for (const seg of sponsorSegments) {
        if (t >= seg.start && t < seg.end - 0.4 && Math.abs(lastSkippedRef.current - seg.start) > 2) {
          lastSkippedRef.current = seg.start;
          seekToTime(seg.end);
          showToast('Segmento patrocinado saltado · SponsorBlock');
          break;
        }
      }
    }
  };

  const togglePlayPause = () => {
    const el = activeMediaEl();
    if (!el) return;
    if (el.paused) {
      explicitUserPausedRef.current = false;
      watchdog.markUserPlay();
      el.play().then(() => setIsPlaying(true)).catch(() => {});
    } else {
      explicitUserPausedRef.current = true;
      lastActivePlayAtRef.current = 0;
      watchdog.markUserPause();
      el.pause();
      setIsPlaying(false);
    }
  };

  const handleSwitchMode = (nextMode) => {
    if (nextMode === mode) return;
    const el = activeMediaEl();
    if (el) {
      savedTimeRef.current = el.currentTime || 0;
    }
    onChangeMode(nextMode);
  };

  const triggerPictureInPicture = async () => {
    try {
      if (mode === 'audio') {
        handleSwitchMode('video');
        showToast('Cambiado a video; toca Flotante de nuevo para abrir la ventana PiP');
        return;
      }

      // En el APK nativo usar Android Picture-in-Picture 16:9 real (estilo YouTube)
      if (isNativeVoiceAvailable()) {
        if (onExpand) onExpand();
        if (mode !== 'video' && onChangeMode) onChangeMode('video');
        document.body.classList.add('native-pip-mode');
        nativePipRef.current = true;
        const res = await nativeVoice.enterPictureInPicture();
        if (res?.entered) {
          return;
        }
        document.body.classList.remove('native-pip-mode');
        nativePipRef.current = false;
      }

      const videoEl = videoRef.current;
      if (videoEl && document.pictureInPictureEnabled && !videoEl.disablePictureInPicture) {
        if (document.pictureInPictureElement) {
          await document.exitPictureInPicture();
          if (onExpand) onExpand();
        } else {
          await videoEl.requestPictureInPicture();
          return;
        }
      } else {
        onMinimize();
        showToast('Reproductor minimizado en barra flotante');
      }
    } catch {
      onMinimize();
      showToast('Reproductor minimizado en barra flotante');
    }
  };

  const handleSaveNoteSubmit = (e) => {
    e.preventDefault();
    const txt = noteDraft.trim();
    if (!txt || !videoData) return;
    onSaveNote({
      videoId: videoData.id,
      videoTitle: videoData.title,
      thumbnail: videoData.thumbnail,
      channel: videoData.channel,
      timestamp: Math.floor(currentTime),
      text: txt,
    });
    setNoteDraft('');
    setNoteOpen(false);
  };

  if (!videoData && !loadingVideo) return null;

  const chKey = getChannelKey(videoData);
  const isFollowed =
    chKey && followedChannels.some((c) => c.key.toLowerCase() === String(chKey).toLowerCase());

  return (
    <>
      {/* ELEMENTOS MULTIMEDIA PERSISTENTES (Nunca se destruyen al minimizar) */}
      <audio
        ref={audioRef}
        preload="auto"
        onTimeUpdate={handleTimeUpdate}
        onWaiting={() => {
          setBuffering(true);
          watchdog.onMediaWaiting();
        }}
        onStalled={() => {
          setBuffering(true);
          watchdog.onMediaStalled();
        }}
        onPlaying={() => {
          setBuffering(false);
          setIsPlaying(true);
          watchdog.onMediaPlaying();
        }}
        onCanPlay={(e) => {
          setBuffering(false);
          const el = e.currentTarget;
          if (mode === 'audio' && el.paused && !watchdog.isUserPaused()) {
            el.play().then(() => setIsPlaying(true)).catch(() => {});
          }
        }}
        onPlay={() => {
          setIsPlaying(true);
          watchdog.markUserPlay();
        }}
        onPause={(e) => {
          if (voiceDuckingRef.current || isSwitchingSourceRef.current) return;
          setIsPlaying(false);
          watchdog.onMediaPause(e.currentTarget);
        }}
        onEnded={handleMediaEnded}
        onError={handleMediaError}
        style={{ display: 'none' }}
      />

      {/* VISTA EXPANDIDA DEL REPRODUCTOR */}
      <div style={{ display: expanded ? 'block' : 'none' }}>
        {loadingVideo && !videoData ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="skeleton" style={{ width: '100%', aspectRatio: '16/9', borderRadius: 22 }} />
            <div className="skeleton" style={{ height: 32, width: '75%' }} />
            <div className="skeleton" style={{ height: 64, width: '100%' }} />
          </div>
        ) : (
          <div className="player-layout">
            {/* Columna Principal */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
              {/* Barra superior de control de vista */}
              {/* Barra superior limpia y espaciosa (sin recortes en móvil) */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <button
                  onClick={onMinimize}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '6px 0',
                    fontSize: '0.84rem',
                    fontWeight: 700,
                    color: 'var(--text-secondary)',
                    whiteSpace: 'nowrap',
                  }}
                >
                  <ChevronDown size={18} />
                  <span>Explorar</span>
                </button>

                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  {hasPrev && (
                    <button onClick={onPlayPrev} className="btn-outline" style={{ padding: '8px 10px' }} title="Anterior">
                      <SkipBack size={14} />
                    </button>
                  )}
                  {hasNext && (
                    <button onClick={onPlayNext} className="btn-outline" style={{ padding: '8px 10px' }} title="Siguiente">
                      <SkipForward size={14} />
                    </button>
                  )}
                  <button
                    onClick={() => setOptionsOpen(true)}
                    className={`btn-outline tabular ${
                      (videoQuality !== '360' && ffmpegAvailable) || playbackRate !== 1 || shuffleEnabled || repeatMode !== 'off'
                        ? 'active'
                        : ''
                    }`}
                    style={{ padding: '8px 12px', fontSize: '0.78rem' }}
                    title="Opciones de calidad, velocidad y reproducción"
                  >
                    <SlidersHorizontal size={14} />
                    <span>
                      {mode === 'video' ? `${ffmpegAvailable ? videoQuality : '360'}p` : `${playbackRate}x`}
                      {mode === 'video' && playbackRate !== 1 ? ` · ${playbackRate}x` : ''}
                    </span>
                  </button>
                  <button onClick={triggerPictureInPicture} className="btn-outline" style={{ padding: '8px 12px' }}>
                    <PictureInPicture2 size={15} />
                    <span>Flotante</span>
                  </button>
                </div>
              </div>

              {/* Selector segmentado: Video HD vs Segundo Plano (Audio) */}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr',
                  padding: 4,
                  borderRadius: 16,
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                  gap: 4,
                }}
              >
                <button
                  onClick={() => handleSwitchMode('video')}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 12,
                    fontSize: '0.81rem',
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 7,
                    background: mode === 'video' ? 'var(--accent)' : 'transparent',
                    color: mode === 'video' ? '#ffffff' : 'var(--text-secondary)',
                    transition: 'all 0.18s ease',
                  }}
                >
                  <Film size={15} />
                  <span>Video HD</span>
                </button>
                <button
                  onClick={() => handleSwitchMode('audio')}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 12,
                    fontSize: '0.81rem',
                    fontWeight: 700,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 7,
                    background: mode === 'audio' ? 'var(--accent)' : 'transparent',
                    color: mode === 'audio' ? '#ffffff' : 'var(--text-secondary)',
                    transition: 'all 0.18s ease',
                  }}
                >
                  <Headphones size={15} />
                  <span>Segundo Plano · Audio</span>
                </button>
              </div>

              {/* Escenario de Video + Fondo Ambiental Dinámico (Ambient Glow) */}
              <div className="ambient-stage-wrap" style={{ display: mode === 'video' ? 'block' : 'none' }}>
                {ambientGlow && videoData?.thumbnail && (
                  <div className="ambient-glow-layer" aria-hidden="true">
                    <img src={videoData.thumbnail} alt="" className="ambient-glow-img" />
                  </div>
                )}
                <div className="video-stage" style={{ position: 'relative' }}>
                  <video
                    ref={videoRef}
                    controls
                    playsInline
                    preload="auto"
                    poster={videoData?.thumbnail || undefined}
                    onPointerDown={() => {
                      lastVideoInteractAtRef.current = Date.now();
                    }}
                    onClick={() => {
                      lastVideoInteractAtRef.current = Date.now();
                    }}
                    onTimeUpdate={handleTimeUpdate}
                    onWaiting={() => {
                      setBuffering(true);
                      watchdog.onMediaWaiting();
                    }}
                    onStalled={() => {
                      setBuffering(true);
                      watchdog.onMediaStalled();
                    }}
                    onPlaying={() => {
                      explicitUserPausedRef.current = false;
                      lastActivePlayAtRef.current = Date.now();
                      setBuffering(false);
                      setIsPlaying(true);
                      watchdog.onMediaPlaying();
                    }}
                    onCanPlay={(e) => {
                      setBuffering(false);
                      const el = e.currentTarget;
                      if (mode === 'video' && !bgHandoffRef.current && el.paused && !watchdog.isUserPaused()) {
                        el.play().then(() => setIsPlaying(true)).catch(() => {});
                      }
                    }}
                    onPlay={() => {
                      explicitUserPausedRef.current = false;
                      lastActivePlayAtRef.current = Date.now();
                      setIsPlaying(true);
                      watchdog.markUserPlay();
                    }}
                    onPause={(e) => {
                      if (voiceDuckingRef.current || isSwitchingSourceRef.current) return;
                      if (!bgHandoffRef.current) {
                        setIsPlaying(false);
                        // Si el usuario tocó el video (controles nativos) antes de pausar, marcar pausa manual explícita
                        if (Date.now() - lastVideoInteractAtRef.current < 1200) {
                          explicitUserPausedRef.current = true;
                          lastActivePlayAtRef.current = 0;
                        }
                      }
                      watchdog.onMediaPause(e.currentTarget);
                    }}
                    onEnded={handleMediaEnded}
                    onError={handleMediaError}
                  />
                  {videoData?.isLiveTv && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 14,
                        right: 14,
                        padding: '4px 10px',
                        borderRadius: 999,
                        background: 'var(--accent)',
                        color: '#ffffff',
                        fontSize: '0.72rem',
                        fontWeight: 800,
                        letterSpacing: '0.04em',
                        pointerEvents: 'none',
                      }}
                    >
                      ● EN VIVO
                    </div>
                  )}
                  {(buffering || watchdog.recoveryState) && (
                    <div
                      style={{
                        position: 'absolute',
                        top: 14,
                        left: 14,
                        padding: '6px 12px',
                        borderRadius: 999,
                        background: 'rgba(9, 9, 12, 0.86)',
                        backdropFilter: 'blur(8px)',
                        color: '#ffffff',
                        fontSize: '0.76rem',
                        fontWeight: 700,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 8,
                        pointerEvents: watchdog.recoveryState === 'failed' ? 'auto' : 'none',
                      }}
                    >
                      {watchdog.recoveryState === 'failed' ? (
                        <>
                          <span>Sin conexión estable</span>
                          <button
                            type="button"
                            onClick={watchdog.triggerManualRetry}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '3px 9px',
                              borderRadius: 999,
                              background: 'var(--accent)',
                              color: '#ffffff',
                              fontSize: '0.72rem',
                              fontWeight: 800,
                            }}
                          >
                            <RefreshCw size={12} />
                            <span>Reintentar</span>
                          </button>
                        </>
                      ) : (
                        <>
                          <Loader2 size={14} style={{ animation: 'spin 0.9s linear infinite', color: 'var(--accent)' }} />
                          <span>
                            {watchdog.recoveryState === 'offline'
                              ? 'Sin conexión · esperando red...'
                              : watchdog.recoveryState === 'resyncing'
                                ? `Re-sincronizando stream (${watchdog.retryAttempt}/${watchdog.maxRetries})...`
                                : watchdog.recoveryState === 'reloading'
                                  ? `Reconectando stream (${watchdog.retryAttempt}/${watchdog.maxRetries})...`
                                  : 'Conectando stream directo sin anuncios...'}
                          </span>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Barra táctil de línea de tiempo + -10s / +10s para control preciso en móvil */}
              {mode === 'video' && videoData && !videoData.isLiveTv && (
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '10px 14px',
                    borderRadius: 16,
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <button
                    onClick={togglePlayPause}
                    className="dock-plus-btn"
                    style={{ width: 34, height: 34, margin: 0, flexShrink: 0 }}
                    title={isPlaying ? 'Pausar' : 'Reproducir'}
                    aria-label={isPlaying ? 'Pausar' : 'Reproducir'}
                  >
                    {isPlaying ? <Pause size={15} /> : <Play size={15} fill="#ffffff" />}
                  </button>

                  <button
                    onClick={() => seekToTime(Math.max(0, currentTime - 10))}
                    className="icon-action-btn"
                    style={{ width: 30, height: 30, flexShrink: 0 }}
                    title="Retroceder 10 segundos"
                    aria-label="Retroceder 10 segundos"
                  >
                    <RotateCcw size={15} />
                  </button>

                  <span className="tabular" style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', minWidth: 42 }}>
                    {formatDuration(seekingTime !== null ? seekingTime : currentTime, { allowLive: false })}
                  </span>

                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, Math.floor(duration || videoData.duration || 100))}
                    value={Math.floor(seekingTime !== null ? seekingTime : currentTime)}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setSeekingTime(val);
                    }}
                    onMouseUp={(e) => {
                      const val = Number(e.currentTarget.value);
                      seekToTime(val);
                      setSeekingTime(null);
                    }}
                    onTouchEnd={(e) => {
                      const val = Number(e.currentTarget.value);
                      seekToTime(val);
                      setSeekingTime(null);
                    }}
                    onKeyUp={(e) => {
                      const val = Number(e.currentTarget.value);
                      seekToTime(val);
                      setSeekingTime(null);
                    }}
                    style={{ flex: 1, accentColor: 'var(--accent)', height: 24, cursor: 'pointer' }}
                    aria-label="Línea de tiempo"
                  />

                  <span className="tabular" style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', minWidth: 42, textAlign: 'right' }}>
                    {formatDuration(duration || videoData.duration || 0, { allowLive: false })}
                  </span>

                  <button
                    onClick={() => {
                      const maxD = duration || videoData.duration || Infinity;
                      seekToTime(Math.min(maxD, currentTime + 10));
                    }}
                    className="icon-action-btn"
                    style={{ width: 32, height: 32 }}
                    title="Adelantar 10 segundos"
                    aria-label="Adelantar 10 segundos"
                  >
                    <RotateCw size={16} />
                  </button>
                </div>
              )}

              {/* Escenario de Música estilo YouTube Music / Apple Music + Ambient Glow */}
              {mode === 'audio' && videoData && (
                <div className="ambient-stage-wrap">
                  {ambientGlow && videoData.thumbnail && (
                    <div className="ambient-glow-layer" aria-hidden="true">
                      <img src={videoData.thumbnail} alt="" className="ambient-glow-img" />
                    </div>
                  )}
                  <div
                    style={{
                      padding: '26px 22px 22px',
                      borderRadius: 26,
                      background: 'var(--bg-glass)',
                      backdropFilter: 'blur(24px)',
                      WebkitBackdropFilter: 'blur(24px)',
                      border: '1px solid var(--border-strong)',
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'center',
                      gap: 18,
                    }}
                  >
                    <span
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '4px 12px',
                        borderRadius: 999,
                        fontSize: '0.73rem',
                        fontWeight: 700,
                        background: watchdog.recoveryState === 'failed' ? 'var(--accent-soft)' : 'var(--success-soft)',
                        color: watchdog.recoveryState === 'failed' ? 'var(--accent)' : 'var(--success)',
                      }}
                    >
                      {watchdog.recoveryState === 'failed' ? (
                        <>
                          <span>Conexión interrumpida</span>
                          <button
                            type="button"
                            onClick={watchdog.triggerManualRetry}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 4,
                              padding: '2px 8px',
                              borderRadius: 999,
                              background: 'var(--accent)',
                              color: '#ffffff',
                              fontSize: '0.7rem',
                              fontWeight: 800,
                            }}
                          >
                            <RefreshCw size={11} />
                            <span>Reintentar</span>
                          </button>
                        </>
                      ) : watchdog.recoveryState === 'offline' ? (
                        'Sin red · reanudará al volver'
                      ) : watchdog.recoveryState === 'resyncing' || watchdog.recoveryState === 'reloading' ? (
                        `Reconectando audio (${watchdog.retryAttempt}/${watchdog.maxRetries})...`
                      ) : buffering ? (
                        'Cargando audio M4A...'
                      ) : (
                        'Modo Música · Sigue con pantalla apagada'
                      )}
                    </span>

                    {videoData.thumbnail && (
                      <img
                        src={videoData.thumbnail}
                        alt={videoData.title}
                        style={{
                          width: 'min(220px, 62vw)',
                          height: 'min(220px, 62vw)',
                          borderRadius: 24,
                          objectFit: 'cover',
                          boxShadow: '0 20px 44px -12px rgba(0, 0, 0, 0.65)',
                          border: '1px solid var(--border-strong)',
                        }}
                      />
                    )}

                    <div style={{ textAlign: 'center', width: '100%', minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: '1.08rem',
                          fontWeight: 800,
                          lineHeight: 1.35,
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {videoData.title}
                      </div>
                      <div style={{ fontSize: '0.84rem', color: 'var(--text-secondary)', marginTop: 4 }}>
                        {videoData.channel}
                      </div>
                    </div>

                    {/* Barra de progreso táctil */}
                    <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <input
                        type="range"
                        min={0}
                        max={Math.max(1, Math.floor(duration || videoData.duration || 100))}
                        value={Math.floor(seekingTime !== null ? seekingTime : currentTime)}
                        onChange={(e) => setSeekingTime(Number(e.target.value))}
                        onMouseUp={(e) => {
                          seekToTime(Number(e.currentTarget.value));
                          setSeekingTime(null);
                        }}
                        onTouchEnd={(e) => {
                          seekToTime(Number(e.currentTarget.value));
                          setSeekingTime(null);
                        }}
                        style={{ width: '100%', accentColor: 'var(--accent)', height: 22, cursor: 'pointer' }}
                        aria-label="Progreso de canción"
                      />
                      <div
                        className="tabular"
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: '0.74rem',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        <span>{formatDuration(seekingTime !== null ? seekingTime : currentTime, { allowLive: false })}</span>
                        <span>{formatDuration(duration || videoData.duration || 0, { allowLive: false })}</span>
                      </div>
                    </div>

                    {/* Controles principales estilo Spotify / YouTube Music */}
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 18 }}>
                      <button
                        onClick={onToggleShuffle}
                        className="icon-action-btn"
                        style={{ color: shuffleEnabled ? 'var(--accent)' : 'var(--text-secondary)' }}
                        title="Aleatorio"
                      >
                        <Shuffle size={19} />
                      </button>
                      <button
                        onClick={onPlayPrev}
                        disabled={!hasPrev}
                        className="icon-action-btn"
                        style={{ opacity: hasPrev ? 1 : 0.35 }}
                        title="Anterior"
                      >
                        <SkipBack size={22} />
                      </button>
                      <button
                        onClick={togglePlayPause}
                        className="dock-plus-btn"
                        style={{ width: 58, height: 58, margin: 0 }}
                        aria-label={isPlaying ? 'Pausar' : 'Reproducir'}
                      >
                        {isPlaying ? <Pause size={24} /> : <Play size={24} fill="#ffffff" />}
                      </button>
                      <button
                        onClick={onPlayNext}
                        disabled={!hasNext}
                        className="icon-action-btn"
                        style={{ opacity: hasNext ? 1 : 0.35 }}
                        title="Siguiente"
                      >
                        <SkipForward size={22} />
                      </button>
                      <button
                        onClick={() => {
                          const order = ['off', 'all', 'one'];
                          const next = order[(order.indexOf(repeatMode) + 1) % order.length];
                          onSetRepeatMode(next);
                        }}
                        className="icon-action-btn"
                        style={{ color: repeatMode !== 'off' ? 'var(--accent)' : 'var(--text-secondary)' }}
                        title="Repetir"
                      >
                        {repeatMode === 'one' ? <Repeat1 size={19} /> : <Repeat size={19} />}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Título y estadísticas */}
              {videoData && (
                <>
                  <div>
                    <h1 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, lineHeight: 1.38 }}>
                      {videoData.title}
                    </h1>
                    <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: 6 }}>
                      {formatCompactCount(videoData.viewCount)
                        ? `${formatCompactCount(videoData.viewCount)} vistas · `
                        : ''}
                      Stream limpio sin anuncios
                      {sponsorBlockEnabled && sponsorSegments.length > 0
                        ? ` · ${sponsorSegments.length} segmentos SponsorBlock detectados`
                        : ''}
                    </div>
                  </div>

                  {/* Fila ordenada de acciones rápidas */}
                  <div className="pills-row">
                    <button
                      onClick={() => onToggleFavorite(videoData)}
                      className="btn-outline"
                      style={
                        isFavorite
                          ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }
                          : undefined
                      }
                    >
                      <Heart size={15} fill={isFavorite ? 'currentColor' : 'none'} />
                      <span>{isFavorite ? 'En Favoritos' : 'Favorito'}</span>
                    </button>

                    {onOpenMotoMode && (
                      <button onClick={onOpenMotoMode} className="btn-outline" title="Abrir Modo Moto con botones XXL para guantes">
                        <Bike size={15} />
                        <span>Modo Moto</span>
                      </button>
                    )}

                    {onStartMix && !videoData?.isLiveTv && !videoData?.isLocalMovie && (
                      <button
                        onClick={() => onStartMix(videoData)}
                        disabled={mixLoading}
                        className="btn-outline"
                        style={
                          activeMixTitle
                            ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }
                            : undefined
                        }
                      >
                        {mixLoading ? (
                          <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
                        ) : (
                          <Radio size={15} />
                        )}
                        <span>{mixLoading ? 'Cargando Mix...' : 'Mix'}</span>
                      </button>
                    )}

                    <button
                      onClick={() => setLyricsOpen((v) => !v)}
                      className="btn-outline"
                      style={
                        lyricsOpen
                          ? { borderColor: 'var(--accent)', color: 'var(--accent)', background: 'var(--accent-soft)' }
                          : undefined
                      }
                    >
                      <FileText size={15} />
                      <span>Letra</span>
                    </button>

                    <button
                      onClick={() => onDownloadOffline(videoData, 'audio')}
                      disabled={downloadingOffline}
                      className="btn-outline"
                      style={
                        isOfflineSaved
                          ? { borderColor: 'var(--success)', color: 'var(--success)', background: 'var(--success-soft)' }
                          : undefined
                      }
                    >
                      {downloadingOffline ? (
                        <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} />
                      ) : isOfflineSaved ? (
                        <Check size={15} />
                      ) : (
                        <Download size={15} />
                      )}
                      <span>
                        {downloadingOffline
                          ? 'Guardando...'
                          : isOfflineSaved
                            ? 'Offline listo'
                            : 'Descargar offline'}
                      </span>
                    </button>

                    <button onClick={() => setNoteOpen((v) => !v)} className="btn-outline">
                      <Pencil size={15} />
                      <span>Guardar nota</span>
                    </button>

                    <button onClick={() => onOpenCollectionPicker(videoData)} className="btn-outline">
                      <ListPlus size={16} />
                      <span>Colección</span>
                    </button>
                  </div>

                  {/* Panel de Letras Sincronizadas en Vivo (LRCLIB) */}
                  {lyricsOpen && (
                    <div className="lyrics-card">
                      <div className="chapters-header">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: '0.88rem', fontWeight: 800 }}>Letra sincronizada</span>
                          {lyricsData?.synced?.length > 0 && (
                            <span className="badge-new">En vivo</span>
                          )}
                        </div>
                        <button
                          onClick={() => setLyricsOpen(false)}
                          style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-secondary)' }}
                        >
                          Cerrar
                        </button>
                      </div>

                      {lyricsLoading ? (
                        <div style={{ padding: 24, textAlign: 'center', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                          Buscando letra sincronizada...
                        </div>
                      ) : lyricsData?.synced?.length > 0 ? (
                        <div className="lyrics-scroll">
                          {lyricsData.synced.map((line, i) => {
                            const isActive = i === activeLyricIdx;
                            return (
                              <button
                                key={`${line.time}-${i}`}
                                ref={isActive ? activeLyricRef : null}
                                onClick={() => seekToTime(line.time)}
                                className={`lyric-line ${isActive ? 'active' : ''}`}
                              >
                                {line.text}
                              </button>
                            );
                          })}
                        </div>
                      ) : lyricsData?.plain ? (
                        <div
                          className="lyrics-scroll"
                          style={{ whiteSpace: 'pre-line', fontSize: '0.88rem', lineHeight: 1.65, color: 'var(--text-secondary)' }}
                        >
                          {lyricsData.plain}
                        </div>
                      ) : (
                        <div style={{ padding: 24, textAlign: 'center', fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                          No se encontró letra sincronizada para este video.
                        </div>
                      )}
                    </div>
                  )}

                  {/* Formulario limpio para Nota con marca de tiempo */}
                  {noteOpen && (
                    <form
                      onSubmit={handleSaveNoteSubmit}
                      style={{
                        padding: 16,
                        borderRadius: 18,
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border-strong)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem' }}>
                        <strong>
                          Nota en minuto{' '}
                          <span className="tabular" style={{ color: 'var(--accent)' }}>
                            {formatDuration(currentTime)}
                          </span>
                        </strong>
                        <button type="button" onClick={() => setNoteOpen(false)} style={{ color: 'var(--text-secondary)' }}>
                          Cancelar
                        </button>
                      </div>
                      <input
                        type="text"
                        autoFocus
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                        placeholder="Escribe tu idea o apunte de este momento..."
                        style={{
                          padding: '10px 13px',
                          borderRadius: 12,
                          border: '1px solid var(--border-subtle)',
                          background: 'var(--bg-base)',
                          color: 'var(--text-primary)',
                          fontSize: '0.86rem',
                          outline: 'none',
                        }}
                      />
                      <button type="submit" className="btn-primary" style={{ alignSelf: 'flex-end' }}>
                        Guardar en Biblioteca
                      </button>
                    </form>
                  )}

                  {/* Tarjeta del canal con suscripción en 1 clic */}
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '14px 16px',
                      borderRadius: 20,
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div
                      onClick={() => {
                        if (chKey) {
                          onMinimize();
                          onOpenChannel({ key: chKey, name: videoData.channel });
                        }
                      }}
                      style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, cursor: chKey ? 'pointer' : 'default' }}
                    >
                      <div
                        style={{
                          width: 42,
                          height: 42,
                          borderRadius: 999,
                          background: 'var(--accent)',
                          color: '#fff',
                          fontWeight: 800,
                          fontSize: '0.88rem',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        {(videoData.channel || 'VH').slice(0, 2).toUpperCase()}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: '0.93rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {videoData.channel}
                        </div>
                        <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {videoData.channelHandle || videoData.channelId || 'Canal de YouTube'}
                        </div>
                      </div>
                    </div>

                    {chKey && (
                      <button
                        onClick={() =>
                          onToggleFollowChannel({
                            key: chKey,
                            name: videoData.channel,
                            handleDisplay: videoData.channelHandle || chKey,
                          })
                        }
                        className={isFollowed ? 'btn-outline' : 'btn-primary'}
                      >
                        {isFollowed ? 'Siguiendo' : '+ Seguir'}
                      </button>
                    )}
                  </div>

                  {/* Lista ordenada de Capítulos / Tracklist si el video los incluye */}
                  {Array.isArray(videoData.chapters) && videoData.chapters.length > 0 && (() => {
                    const chList = videoData.chapters;
                    const activeIdx = chList.findIndex((ch, i) => {
                      const start = Number(ch.startTime || 0);
                      const end = ch.endTime
                        ? Number(ch.endTime)
                        : i < chList.length - 1
                          ? Number(chList[i + 1].startTime || Infinity)
                          : Infinity;
                      return currentTime >= start && currentTime < end;
                    });
                    const activeChapter = activeIdx !== -1 ? chList[activeIdx] : null;

                    return (
                      <div className="chapters-card">
                        <div className="chapters-header">
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ fontSize: '0.88rem', fontWeight: 800 }}>Capítulos</span>
                              <span className="badge-new tabular">{chList.length} pistas</span>
                            </div>
                            {activeChapter && (
                              <div
                                style={{
                                  fontSize: '0.76rem',
                                  color: 'var(--text-secondary)',
                                  marginTop: 3,
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }}
                              >
                                Sonando: {activeChapter.title}
                              </div>
                            )}
                          </div>

                          {chList.length > 5 && (
                            <button
                              onClick={() => setChaptersExpanded((v) => !v)}
                              style={{
                                fontSize: '0.78rem',
                                fontWeight: 700,
                                color: 'var(--accent)',
                                whiteSpace: 'nowrap',
                                padding: '4px 6px',
                              }}
                            >
                              {chaptersExpanded ? 'Compactar' : 'Ampliar'}
                            </button>
                          )}
                        </div>

                        <div className={`chapters-list ${chaptersExpanded ? 'expanded' : ''}`}>
                          {chList.map((ch, idx) => {
                            const isCurrent = idx === activeIdx;
                            return (
                              <button
                                key={`${ch.startTime}-${idx}`}
                                onClick={() => seekToTime(Number(ch.startTime || 0))}
                                className={`chapter-row ${isCurrent ? 'active' : ''}`}
                              >
                                <span className="chapter-time-pill tabular">
                                  {formatDuration(ch.startTime || 0, { allowLive: false })}
                                </span>
                                <span className="chapter-title">{ch.title}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Descripción / Letra desplegable limpia */}
                  {videoData.description && (
                    <div
                      onClick={() => setDescOpen((v) => !v)}
                      style={{
                        padding: 16,
                        borderRadius: 18,
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border-subtle)',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ fontSize: '0.8rem', fontWeight: 700, marginBottom: 6 }}>
                        {descOpen ? 'Ocultar descripción / letra' : 'Ver descripción / letra'}
                      </div>
                      <p
                        style={{
                          margin: 0,
                          fontSize: '0.8rem',
                          color: 'var(--text-secondary)',
                          whiteSpace: 'pre-line',
                          lineHeight: 1.55,
                          display: descOpen ? 'block' : '-webkit-box',
                          WebkitLineClamp: descOpen ? 'unset' : 3,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {videoData.description}
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Columna Derecha: Tu Cola editable + Siguientes sugeridos */}
            {(userQueue.length > 0 || relatedVideos.length > 0) && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 18, minWidth: 0 }}>
                {/* Cola dinámica editable */}
                {userQueue.length > 0 && (
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 20,
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-strong)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                        <ListMusic size={16} style={{ color: 'var(--accent)' }} />
                        <span style={{ fontSize: '0.86rem', fontWeight: 800 }}>En tu cola</span>
                        <span className="badge-new tabular">{userQueue.length}</span>
                      </div>
                      <button
                        onClick={onClearUserQueue}
                        style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-secondary)' }}
                      >
                        Vaciar
                      </button>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {userQueue.map((item, idx) => (
                        <div
                          key={item.id}
                          onClick={() => onPlayFromQueue(item)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            padding: 8,
                            borderRadius: 14,
                            background: 'var(--bg-base)',
                            border: '1px solid var(--border-subtle)',
                            cursor: 'pointer',
                          }}
                        >
                          {item.thumbnail && (
                            <img
                              src={item.thumbnail}
                              alt={item.title}
                              style={{ width: 64, height: 38, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }}
                            />
                          )}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              style={{
                                fontSize: '0.8rem',
                                fontWeight: 700,
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {item.title}
                            </div>
                            <div className="tabular" style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>
                              {item.channel} · {formatDuration(item.duration)}
                            </div>
                          </div>

                          <div
                            onClick={(e) => e.stopPropagation()}
                            style={{ display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 }}
                          >
                            <button
                              onClick={() => onMoveQueueItem(idx, -1)}
                              disabled={idx === 0}
                              className="icon-action-btn"
                              style={{ width: 26, height: 26, opacity: idx === 0 ? 0.3 : 1 }}
                              title="Subir"
                            >
                              <ArrowUp size={13} />
                            </button>
                            <button
                              onClick={() => onMoveQueueItem(idx, 1)}
                              disabled={idx === userQueue.length - 1}
                              className="icon-action-btn"
                              style={{ width: 26, height: 26, opacity: idx === userQueue.length - 1 ? 0.3 : 1 }}
                              title="Bajar"
                            >
                              <ArrowDown size={13} />
                            </button>
                            <button
                              onClick={() => onRemoveFromQueue(item.id)}
                              className="icon-action-btn"
                              style={{ width: 26, height: 26, color: '#ef4444' }}
                              title="Quitar de la cola"
                            >
                              <X size={14} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {relatedVideos.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ fontSize: '0.84rem', fontWeight: 800, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {activeMixTitle ? activeMixTitle : 'A continuación'}
                      </div>
                      {activeMixTitle && (
                        <span style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--accent)', flexShrink: 0 }}>
                          Mix YouTube
                        </span>
                      )}
                    </div>
                    <div className="compact-list">
                      {relatedVideos
                        .filter((item) => item.id !== videoData?.id)
                        .slice(0, 20)
                        .map((item) => (
                          <CompactVideoRow
                            key={item.id}
                            video={item}
                            onPlay={onPlayVideo}
                            onPrefetch={onPrefetchVideo}
                            onAction={onOpenCollectionPicker}
                          />
                        ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* PANEL DESLIZABLE INTUITIVO: OPCIONES DE REPRODUCCIÓN */}
      {optionsOpen && (
        <div className="sheet-backdrop" onClick={() => setOptionsOpen(false)}>
          <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
              <h3 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 800 }}>Opciones de reproducción</h3>
              <button onClick={() => setOptionsOpen(false)} className="icon-action-btn">
                <X size={18} />
              </button>
            </div>

            {/* 1. Calidad de video */}
            <div style={{ marginBottom: 20 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                <span style={{ fontSize: '0.88rem', fontWeight: 700 }}>Calidad de video</span>
                <span style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                  {ffmpegAvailable ? 'FFmpeg HD activo' : 'Solo 360p (instala ffmpeg para HD)'}
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                {[
                  { id: '360', label: '360p', sub: 'Ahorro datos' },
                  { id: '720', label: '720p', sub: 'HD' },
                  { id: '1080', label: '1080p', sub: 'Full HD' },
                ].map((q) => {
                  const locked = q.id !== '360' && !ffmpegAvailable;
                  const active = (ffmpegAvailable ? videoQuality : '360') === q.id;
                  return (
                    <button
                      key={q.id}
                      onClick={() => {
                        onSetVideoQuality(q.id);
                        if (!locked) setOptionsOpen(false);
                      }}
                      className={`filter-pill ${active ? 'active' : ''}`}
                      style={{
                        borderRadius: 16,
                        padding: '11px 8px',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 2,
                        opacity: locked ? 0.45 : 1,
                      }}
                    >
                      <span className="tabular" style={{ fontSize: '0.9rem', fontWeight: 800 }}>{q.label}</span>
                      <span style={{ fontSize: '0.7rem', opacity: 0.78 }}>{q.sub}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. Velocidad de reproducción */}
            <div style={{ marginBottom: 20 }}>
              <div style={{ fontSize: '0.88rem', fontWeight: 700, marginBottom: 10 }}>Velocidad</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 7 }}>
                {[0.75, 1, 1.25, 1.5, 2].map((rate) => {
                  const active = playbackRate === rate;
                  return (
                    <button
                      key={rate}
                      onClick={() => onSetPlaybackRate(rate)}
                      className={`filter-pill tabular ${active ? 'active' : ''}`}
                      style={{ borderRadius: 14, padding: '10px 4px', textAlign: 'center', fontSize: '0.8rem' }}
                    >
                      {rate === 1 ? '1x' : `${rate}x`}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3. Aleatorio y Repetir */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Sparkles size={16} style={{ color: 'var(--text-secondary)' }} />
                  <span style={{ fontSize: '0.88rem', fontWeight: 700 }}>Fondo ambiental (Glow)</span>
                </div>
                <button
                  onClick={() => setAmbientGlow((v) => !v)}
                  className={`ios-switch ${ambientGlow ? 'on' : ''}`}
                  aria-pressed={ambientGlow}
                >
                  <span className="ios-switch-knob" />
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Shuffle size={16} style={{ color: 'var(--text-secondary)' }} />
                  <span style={{ fontSize: '0.88rem', fontWeight: 700 }}>Modo aleatorio</span>
                </div>
                <button
                  onClick={onToggleShuffle}
                  className={`ios-switch ${shuffleEnabled ? 'on' : ''}`}
                  aria-pressed={shuffleEnabled}
                >
                  <span className="ios-switch-knob" />
                </button>
              </div>

              <div>
                <div style={{ fontSize: '0.88rem', fontWeight: 700, marginBottom: 9, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Repeat size={16} style={{ color: 'var(--text-secondary)' }} />
                  <span>Repetir</span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                  {[
                    { id: 'off', label: 'Off' },
                    { id: 'all', label: 'Toda la lista' },
                    { id: 'one', label: '1 canción' },
                  ].map((rep) => (
                    <button
                      key={rep.id}
                      onClick={() => onSetRepeatMode(rep.id)}
                      className={`filter-pill ${repeatMode === rep.id ? 'active' : ''}`}
                      style={{ borderRadius: 14, padding: '10px 6px', textAlign: 'center', fontSize: '0.8rem' }}
                    >
                      {rep.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MINI-REPRODUCTOR FLOTANTE CUANDO ESTÁ MINIMIZADO */}
      {!expanded && videoData && (
        <div className="mini-player-wrap">
          <div className="mini-player-bar">
            <div
              onClick={onExpand}
              style={{ display: 'flex', alignItems: 'center', gap: 11, minWidth: 0, flex: 1, cursor: 'pointer' }}
            >
              {videoData.thumbnail && (
                <img
                  src={videoData.thumbnail}
                  alt={videoData.title}
                  style={{ width: 52, height: 34, borderRadius: 9, objectFit: 'cover', flexShrink: 0 }}
                />
              )}
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: '0.83rem',
                    fontWeight: 700,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {videoData.title}
                </div>
                <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>
                  {videoData.channel} · {mode === 'audio' ? 'Segundo plano' : 'Video HD'}
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
              <button
                onClick={togglePlayPause}
                className="dock-plus-btn"
                style={{ width: 36, height: 36, margin: 0 }}
                aria-label={isPlaying ? 'Pausar' : 'Reproducir'}
              >
                {isPlaying ? <Pause size={16} /> : <Play size={16} />}
              </button>
              {hasNext && (
                <button
                  onClick={onPlayNext}
                  className="icon-action-btn"
                  style={{ width: 32, height: 32 }}
                  aria-label="Siguiente canción o video"
                  title="Siguiente"
                >
                  <SkipForward size={16} />
                </button>
              )}
              <button
                onClick={onClosePlayer}
                className="icon-action-btn"
                style={{ width: 32, height: 32 }}
                aria-label="Cerrar reproductor"
              >
                <X size={16} />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
