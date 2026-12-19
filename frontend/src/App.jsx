import React, { useEffect, useState, useRef, useCallback, lazy, Suspense } from 'react';
import Header from './components/Header';
import BottomDock from './components/BottomDock';
import { VideoCard, MusicCard, MixCard } from './components/VideoCard';
import PlayerView from './components/PlayerView';
import PinLockOverlay from './components/PinLockOverlay';
import ModeSplash from './components/ModeSplash';
import { QuickAddSheet, CollectionPickerSheet } from './components/Modals';

const SearchView = lazy(() => import('./components/SearchView'));
const ChannelsView = lazy(() => import('./components/ChannelsView'));
const LibraryView = lazy(() => import('./components/LibraryView'));
const SettingsSheet = lazy(() => import('./components/SettingsSheet'));
const CinemaView = lazy(() => import('./components/CinemaView'));
const MotoModeOverlay = lazy(() => import('./components/MotoModeOverlay'));
import {
  api,
  getDefaultServerUrl,
  setServerUrl,
  fetchSponsorSegments,
  isNativeCapacitorApp,
  hasSavedServerUrl,
} from './services/api';
import { useHandsFreeVoice } from './hooks/useHandsFreeVoice';
import {
  listOfflineMedia,
  saveOfflineMedia,
  getOfflineMediaBlob,
  removeOfflineMedia,
} from './services/offlineDb';

const VIDEO_HOME_FILTERS = [
  { label: 'Para ti', query: null, isPersonalized: true },
  { label: 'Suscripciones', query: null, isSubscriptions: true },
  { label: 'Sin ver', query: null },
  { label: 'Música', query: 'exitos musica latina acustico lofi' },
  { label: 'Cursos', query: 'curso completo español programacion arquitectura' },
  { label: 'IA & Dev', query: 'inteligencia artificial desarrollo software nodejs' },
];

const MUSIC_HOME_FILTERS = [
  { label: 'Para ti', query: null, isPersonalized: true },
  { label: 'Suscripciones', query: null, isSubscriptions: true },
  { label: 'Mixes', query: 'mix exitos musica latina reggaeton pop' },
  { label: 'Acústico', query: 'sesiones acusticas en vivo baladas español' },
  { label: 'Lo-Fi', query: 'lofi beats relax focus instrumental' },
];

const PLAYBACK_RATES = [1, 1.25, 1.5, 2, 0.75];
const VIDEO_QUALITIES = ['360', '720', '1080'];
const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

function isValidYoutubeId(rawId) {
  const id = String(rawId || '').trim();
  return YOUTUBE_ID_REGEX.test(id) && !/^(iptv|local)-/i.test(id);
}

function capitalizePill(text) {
  const s = String(text || '').trim();
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1, 24);
}

const DEFAULT_COLLECTIONS = [
  { id: 'col-cursos', name: 'Cursos & Tutoriales', items: [] },
  { id: 'col-ia', name: 'Desarrollo & IA', items: [] },
  { id: 'col-musica', name: 'Música & Lo-Fi', items: [] },
];

const DEFAULT_CHANNELS = [
  { key: '@midudev', name: 'Midudev', handleDisplay: '@midudev' },
];

function readLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export default function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem('vidhub_theme') || 'dark');
  const [appExperience, setAppExperience] = useState(() => localStorage.getItem('vidhub_experience') || 'video'); // 'video' | 'music'
  const [askModeOnStart, setAskModeOnStart] = useState(() => {
    const saved = localStorage.getItem('vidhub_ask_mode');
    return saved === null ? true : saved === '1';
  });
  const [showModeSplash, setShowModeSplash] = useState(() => {
    const hasSavedChoice = Boolean(localStorage.getItem('vidhub_experience'));
    const askPref = localStorage.getItem('vidhub_ask_mode');
    const shouldAsk = askPref === null ? !hasSavedChoice : askPref === '1';
    return shouldAsk && sessionStorage.getItem('vidhub_splash_done') !== '1';
  });
  const [serverUrl, setServerUrlState] = useState(() => getDefaultServerUrl());
  const [health, setHealth] = useState(null);
  const [updatingEngine, setUpdatingEngine] = useState(false);

  const [activeTab, setActiveTab] = useState('home'); // 'home' | 'search' | 'channels' | 'library'
  const [homeFilter, setHomeFilter] = useState('Para ti');
  const [homeVideos, setHomeVideos] = useState([]);
  const [loadingHome, setLoadingHome] = useState(false);
  const feedCacheRef = useRef({});

  // Datos del usuario persistidos localmente
  const [favorites, setFavorites] = useState(() => readLocal('vidhub_favorites', []));
  const [collections, setCollections] = useState(() => readLocal('vidhub_collections', DEFAULT_COLLECTIONS));
  const [followedChannels, setFollowedChannels] = useState(() => readLocal('vidhub_channels', DEFAULT_CHANNELS));
  const [notes, setNotes] = useState(() => readLocal('vidhub_notes', []));
  const [history, setHistory] = useState(() => readLocal('vidhub_history', []));
  const [searchHistory, setSearchHistory] = useState(() => readLocal('vidhub_searches', []));
  const [watchedMap, setWatchedMap] = useState(() => readLocal('vidhub_watched', {}));
  const [sponsorBlock, setSponsorBlock] = useState(() => readLocal('vidhub_sponsorblock', true));
  const [autoPlayNext, setAutoPlayNext] = useState(() => readLocal('vidhub_autoplay', true));
  const [shuffleEnabled, setShuffleEnabled] = useState(() => readLocal('vidhub_shuffle', false));
  const [repeatMode, setRepeatMode] = useState(() => localStorage.getItem('vidhub_repeat') || 'off');
  const [playbackRate, setPlaybackRate] = useState(() => Number(localStorage.getItem('vidhub_rate')) || 1);
  const [videoQuality, setVideoQuality] = useState(() => localStorage.getItem('vidhub_quality') || '360');
  const [pinCode, setPinCode] = useState(() => localStorage.getItem('vidhub_pin') || '');
  const [pinUnlocked, setPinUnlocked] = useState(() => sessionStorage.getItem('vidhub_pin_ok') === '1');
  const [offlineItems, setOfflineItems] = useState([]);
  const libraryHydratedRef = useRef(false);

  // Navegación secundaria y modales
  const [selectedChannel, setSelectedChannel] = useState(null);
  const [quickSearchSeed, setQuickSearchSeed] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [motoModeOpen, setMotoModeOpen] = useState(false);
  const [playerIsPlaying, setPlayerIsPlaying] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [collectionTargetVideo, setCollectionTargetVideo] = useState(null);

  // Estado del Reproductor Inteligente y Cola Continua
  const [currentVideoData, setCurrentVideoData] = useState(null);
  const [playQueue, setPlayQueue] = useState([]);
  const [userQueue, setUserQueue] = useState(() => readLocal('vidhub_user_queue', []));
  const [personalMixes, setPersonalMixes] = useState([]);
  const [loadingMixes, setLoadingMixes] = useState(false);
  const [activeMixTitle, setActiveMixTitle] = useState('');
  const [mixLoadingForCurrent, setMixLoadingForCurrent] = useState(false);
  const mixesSeedKeyRef = useRef('');
  const [loadingVideo, setLoadingVideo] = useState(false);
  const [playerExpanded, setPlayerExpanded] = useState(false);
  const [playerMode, setPlayerMode] = useState(() =>
    localStorage.getItem('vidhub_experience') === 'music' ? 'audio' : 'video'
  ); // 'video' | 'audio'
  const [sponsorSegments, setSponsorSegments] = useState([]);
  const [initialSeekTime, setInitialSeekTime] = useState(null);
  const [downloadingOffline, setDownloadingOffline] = useState(false);
  const activeBlobUrlRef = useRef(null);
  const playRequestSeqRef = useRef(0);
  const prefetchedAtRef = useRef(new Map());

  // Temporizador de apagado
  const [sleepMinutes, setSleepMinutes] = useState(0);
  const [sleepDeadline, setSleepDeadline] = useState(null);
  const [sleepRemainingMin, setSleepRemainingMin] = useState(null);
  const [pauseSignal, setPauseSignal] = useState(0);
  const [playSignal, setPlaySignal] = useState(0);
  const [voiceRestoreSignal, setVoiceRestoreSignal] = useState(0);
  const voiceSearchSeqRef = useRef(0);

  // Toast
  const [toastText, setToastText] = useState('');
  const toastTimerRef = useRef(null);

  const showToast = useCallback((msg) => {
    setToastText(msg);
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastText(''), 2600);
  }, []);

  // Sincronizar tema Día / Noche
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('vidhub_theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#09090c' : '#f5f6f9');
  }, [theme]);

  // Persistir colecciones, favoritos, canales, notas, historial
  useEffect(() => { localStorage.setItem('vidhub_favorites', JSON.stringify(favorites)); }, [favorites]);
  useEffect(() => { localStorage.setItem('vidhub_collections', JSON.stringify(collections)); }, [collections]);
  useEffect(() => { localStorage.setItem('vidhub_channels', JSON.stringify(followedChannels)); }, [followedChannels]);
  useEffect(() => { localStorage.setItem('vidhub_notes', JSON.stringify(notes)); }, [notes]);
  useEffect(() => { localStorage.setItem('vidhub_history', JSON.stringify(history)); }, [history]);
  useEffect(() => { localStorage.setItem('vidhub_searches', JSON.stringify(searchHistory)); }, [searchHistory]);
  useEffect(() => { localStorage.setItem('vidhub_watched', JSON.stringify(watchedMap)); }, [watchedMap]);
  useEffect(() => { localStorage.setItem('vidhub_sponsorblock', JSON.stringify(sponsorBlock)); }, [sponsorBlock]);
  useEffect(() => { localStorage.setItem('vidhub_autoplay', JSON.stringify(autoPlayNext)); }, [autoPlayNext]);
  useEffect(() => { localStorage.setItem('vidhub_shuffle', JSON.stringify(shuffleEnabled)); }, [shuffleEnabled]);
  useEffect(() => { localStorage.setItem('vidhub_repeat', repeatMode); }, [repeatMode]);
  useEffect(() => { localStorage.setItem('vidhub_rate', String(playbackRate)); }, [playbackRate]);
  useEffect(() => { localStorage.setItem('vidhub_quality', videoQuality); }, [videoQuality]);
  useEffect(() => { localStorage.setItem('vidhub_pin', pinCode); }, [pinCode]);
  useEffect(() => { localStorage.setItem('vidhub_user_queue', JSON.stringify(userQueue)); }, [userQueue]);

  // Sincronización bidireccional de Biblioteca con el servidor (PC <-> Celular por Tailscale)
  const lastSyncedAtRef = useRef(0);

  const applyRemoteLibrary = useCallback((d) => {
    if (!d) return;
    if (Array.isArray(d.favorites)) setFavorites(d.favorites);
    if (Array.isArray(d.collections) && d.collections.length > 0) setCollections(d.collections);
    if (Array.isArray(d.followedChannels)) setFollowedChannels(d.followedChannels);
    if (Array.isArray(d.notes)) setNotes(d.notes);
    if (Array.isArray(d.history)) setHistory(d.history);
    if (Array.isArray(d.searchHistory)) setSearchHistory(d.searchHistory);
    if (d.watchedMap && typeof d.watchedMap === 'object') setWatchedMap(d.watchedMap);
    if (d.updatedAt) lastSyncedAtRef.current = d.updatedAt;
  }, []);

  useEffect(() => {
    let cancelled = false;
    libraryHydratedRef.current = false;

    api
      .getLibrary(serverUrl)
      .then((res) => {
        if (cancelled) return;
        if (res?.exists && res.data) {
          applyRemoteLibrary(res.data);
        } else {
          // Subir copia inicial local al servidor para estrenar library.json sin perder datos actuales
          api.saveLibrary(
            { favorites, collections, followedChannels, notes, history, searchHistory, watchedMap },
            serverUrl
          ).then((r) => {
            if (r?.updatedAt) lastSyncedAtRef.current = r.updatedAt;
          }).catch(() => {});
        }
        libraryHydratedRef.current = true;
      })
      .catch(() => {
        libraryHydratedRef.current = true;
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverUrl]);

  // Al volver a la app (cambiar de pestaña o desbloquear el celular) traer cambios hechos en otro dispositivo
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      api
        .getLibrary(serverUrl)
        .then((res) => {
          if (res?.exists && res.data?.updatedAt && res.data.updatedAt > lastSyncedAtRef.current) {
            applyRemoteLibrary(res.data);
          }
        })
        .catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [serverUrl, applyRemoteLibrary]);

  useEffect(() => {
    if (!libraryHydratedRef.current) return undefined;
    const timer = setTimeout(() => {
      api
        .saveLibrary(
          { favorites, collections, followedChannels, notes, history, searchHistory, watchedMap },
          serverUrl
        )
        .then((r) => {
          if (r?.updatedAt) lastSyncedAtRef.current = r.updatedAt;
        })
        .catch(() => {});
    }, 1000);
    return () => clearTimeout(timer);
  }, [favorites, collections, followedChannels, notes, history, searchHistory, watchedMap, serverUrl]);

  // Cargar descargas offline guardadas en IndexedDB
  const refreshOfflineList = useCallback(() => {
    listOfflineMedia().then(setOfflineItems).catch(() => {});
  }, []);

  useEffect(() => {
    refreshOfflineList();
  }, [refreshOfflineList]);

  // Verificar salud del motor
  const checkBackendHealth = useCallback(async (targetUrl = serverUrl) => {
    try {
      const data = await api.getHealth(targetUrl);
      setHealth(data);
      return true;
    } catch {
      setHealth(null);
      return false;
    }
  }, [serverUrl]);

  useEffect(() => {
    checkBackendHealth(serverUrl);
    const interval = setInterval(() => checkBackendHealth(serverUrl), 30000);
    return () => clearInterval(interval);
  }, [checkBackendHealth, serverUrl]);

  // En el primer arranque del APK nativo sin URL guardada, abrir Ajustes para ingresar la IP Tailscale del Xiaomi
  useEffect(() => {
    if (isNativeCapacitorApp() && !hasSavedServerUrl()) {
      setSettingsOpen(true);
      showToast('Ingresa la URL Tailscale de tu Xiaomi (ej. http://100.x.x.x:3001)');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Registrar cada búsqueda real del usuario para adaptar Inicio ("Para ti") con recomendaciones relacionadas
  const handleRecordSearch = useCallback((term) => {
    const clean = String(term || '').trim();
    if (clean.length < 2) return;
    setSearchHistory((prev) => {
      const next = [clean, ...prev.filter((t) => t.toLowerCase() !== clean.toLowerCase())].slice(0, 12);
      return next;
    });
  }, []);

  // Construir chips dinámicos de Inicio según experiencia (VidHub Video vs VidHub Music)
  const homeFilters = React.useMemo(() => {
    const baseList = appExperience === 'music' ? MUSIC_HOME_FILTERS : VIDEO_HOME_FILTERS;
    const baseLabels = new Set(baseList.map((f) => f.label.toLowerCase()));
    const dynamicPills = searchHistory
      .filter((term) => !baseLabels.has(term.toLowerCase()))
      .slice(0, 4)
      .map((term) => ({
        label: capitalizePill(term),
        query: appExperience === 'music' ? `${term} canciones audio mix` : `${term} canciones mix relacionados`,
        isDynamicSearch: true,
      }));
    const splitAt = appExperience === 'music' ? 2 : 3;
    return [
      ...baseList.slice(0, splitAt),
      ...dynamicPills,
      ...baseList.slice(splitAt),
    ];
  }, [searchHistory, appExperience]);

  // Semillas personalizadas basadas en las búsquedas recientes y artistas reproducidos
  const personalizedSeedsKey = React.useMemo(() => {
    const seeds = [];
    for (const s of searchHistory) {
      if (seeds.length >= 2) break;
      seeds.push(s);
    }
    if (seeds.length < 2) {
      for (const h of history) {
        if (seeds.length >= 2) break;
        const ch = (h?.channel || '').trim();
        if (ch && !seeds.some((x) => x.toLowerCase() === ch.toLowerCase())) {
          seeds.push(ch);
        }
      }
    }
    return seeds.join('||');
  }, [searchHistory, history]);

  // Cargar feed de Inicio personalizado, Suscripciones o por categoría
  const loadHomeCategory = useCallback(async (filterLabel, baseUrl = serverUrl) => {
    const found = homeFilters.find((f) => f.label === filterLabel);

    if (filterLabel === 'Suscripciones' || found?.isSubscriptions) {
      const chKeys = followedChannels.slice(0, 4).map((c) => c.key).filter(Boolean);
      if (chKeys.length === 0) {
        setHomeVideos([]);
        return;
      }
      const cacheKey = `${baseUrl}::subs::${chKeys.join(',')}`;
      if (feedCacheRef.current[cacheKey]) {
        setHomeVideos(feedCacheRef.current[cacheKey]);
        return;
      }
      setLoadingHome(true);
      try {
        const responses = await Promise.allSettled(chKeys.map((k) => api.getChannel(k, baseUrl)));
        const lists = responses
          .filter((r) => r.status === 'fulfilled' && Array.isArray(r.value?.videos))
          .map((r) => r.value.videos);

        const merged = [];
        const seen = new Set();
        const maxLen = Math.max(0, ...lists.map((l) => l.length));
        for (let i = 0; i < maxLen; i += 1) {
          for (const l of lists) {
            const item = l[i];
            if (item && item.id && !seen.has(item.id)) {
              seen.add(item.id);
              merged.push(item);
            }
          }
        }
        feedCacheRef.current[cacheKey] = merged;
        setHomeVideos(merged);
      } catch {
        // Silencioso si el motor está offline
      } finally {
        setLoadingHome(false);
      }
      return;
    }

    if (filterLabel === 'Para ti' || found?.isPersonalized) {
      const seeds = personalizedSeedsKey ? personalizedSeedsKey.split('||').filter(Boolean) : [];
      const cacheKey = `${baseUrl}::parati::${personalizedSeedsKey || 'default'}`;
      if (feedCacheRef.current[cacheKey]) {
        setHomeVideos(feedCacheRef.current[cacheKey]);
        return;
      }

      setLoadingHome(true);
      try {
        let combined = [];
        if (seeds.length === 0) {
          const res = await api.search('exitos musica latina programacion tendencias', baseUrl);
          combined = Array.isArray(res.results) ? res.results : [];
        } else {
          // Consultar hasta 2 gustos recientes en paralelo y mezclar recomendaciones intercaladas sin duplicados
          const queries =
            seeds.length === 1
              ? [seeds[0], `${seeds[0]} mix relacionados`]
              : [seeds[0], `${seeds[1]} mix relacionados`];

          const responses = await Promise.allSettled(queries.map((q) => api.search(q, baseUrl)));
          const lists = responses
            .filter((r) => r.status === 'fulfilled' && Array.isArray(r.value?.results))
            .map((r) => r.value.results);

          const seen = new Set();
          const maxLen = Math.max(0, ...lists.map((l) => l.length));
          for (let i = 0; i < maxLen; i += 1) {
            for (const l of lists) {
              const item = l[i];
              if (item && item.id && !seen.has(item.id)) {
                seen.add(item.id);
                combined.push(item);
              }
            }
          }
        }

        feedCacheRef.current[cacheKey] = combined;
        setHomeVideos(combined);
      } catch {
        // Si el motor aún está apagado, se mostrará aviso amigable
      } finally {
        setLoadingHome(false);
      }
      return;
    }

    const queryToUse = found?.query || 'exitos musica latina acustico lofi';
    const cacheKey = `${baseUrl}::${queryToUse}`;

    if (feedCacheRef.current[cacheKey]) {
      setHomeVideos(feedCacheRef.current[cacheKey]);
      return;
    }

    setLoadingHome(true);
    try {
      const res = await api.search(queryToUse, baseUrl);
      const list = Array.isArray(res.results) ? res.results : [];
      feedCacheRef.current[cacheKey] = list;
      setHomeVideos(list);
    } catch {
      // Si el motor aún está apagado, se mostrará aviso amigable
    } finally {
      setLoadingHome(false);
    }
  }, [serverUrl, homeFilters, personalizedSeedsKey, followedChannels]);

  useEffect(() => {
    if (appExperience !== 'cinema' && homeFilter !== 'Sin ver') {
      loadHomeCategory(homeFilter, serverUrl);
    }
  }, [appExperience, homeFilter, serverUrl, personalizedSeedsKey, loadHomeCategory]);

  // Temporizador de apagado automático
  useEffect(() => {
    if (!sleepDeadline) {
      setSleepRemainingMin(null);
      return undefined;
    }
    const tick = () => {
      const diffMs = sleepDeadline - Date.now();
      if (diffMs <= 0) {
        setSleepDeadline(null);
        setSleepMinutes(0);
        setSleepRemainingMin(null);
        setPauseSignal((n) => n + 1);
        showToast('Temporizador finalizado · Reproducción pausada');
      } else {
        setSleepRemainingMin(Math.max(1, Math.ceil(diffMs / 60000)));
      }
    };
    tick();
    const timer = setInterval(tick, 10000);
    return () => clearInterval(timer);
  }, [sleepDeadline, showToast]);

  const handleSelectSleepMinutes = (mins) => {
    setSleepMinutes(mins);
    if (mins <= 0) {
      setSleepDeadline(null);
      showToast('Temporizador desactivado');
    } else {
      setSleepDeadline(Date.now() + mins * 60 * 1000);
      showToast(`Apagado automático en ${mins} min`);
    }
  };

  // Reproducir cualquier video con cambio visual INSTANTÁNEO (0ms)
  const handlePlayById = async (
    videoId,
    summaryFallback = null,
    seekToSeconds = null,
    { expand = true } = {}
  ) => {
    if (!videoId) return;
    playRequestSeqRef.current += 1;
    const reqSeq = playRequestSeqRef.current;

    if (activeBlobUrlRef.current) {
      URL.revokeObjectURL(activeBlobUrlRef.current);
      activeBlobUrlRef.current = null;
    }

    if (expand) setPlayerExpanded(true);
    setInitialSeekTime(seekToSeconds);
    setSponsorSegments([]);

    // Actualización optimista inmediata: cambia título, miniatura y canal en 0ms sin esperar a yt-dlp
    if (summaryFallback) {
      setCurrentVideoData({
        id: videoId,
        title: summaryFallback.title || 'Cargando...',
        channel: summaryFallback.channel || '',
        channelHandle: summaryFallback.channelHandle || null,
        channelId: summaryFallback.channelId || null,
        duration: summaryFallback.duration || null,
        thumbnail: summaryFallback.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        description: '',
        chapters: [],
      });
      setLoadingVideo(false);
      setHistory((prev) => [summaryFallback, ...prev.filter((x) => x.id !== summaryFallback.id)].slice(0, 60));
    } else {
      setCurrentVideoData({
        id: videoId,
        title: 'Cargando video...',
        channel: 'YouTube',
        thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        description: '',
        chapters: [],
      });
      setLoadingVideo(true);
    }

    try {
      const fullVideo = await api.getVideo(videoId, serverUrl);
      if (reqSeq !== playRequestSeqRef.current) return;

      setCurrentVideoData(fullVideo);
      setHistory((prev) => [
        {
          id: fullVideo.id,
          title: fullVideo.title,
          channel: fullVideo.channel,
          channelHandle: fullVideo.channelHandle,
          channelId: fullVideo.channelId,
          duration: fullVideo.duration,
          thumbnail: fullVideo.thumbnail,
        },
        ...prev.filter((x) => x.id !== fullVideo.id),
      ].slice(0, 60));

      fetchSponsorSegments(videoId).then((segs) => {
        if (reqSeq === playRequestSeqRef.current) setSponsorSegments(segs);
      });
    } catch (err) {
      if (reqSeq !== playRequestSeqRef.current) return;
      showToast(err.message || 'No se pudo abrir el stream del video');
    } finally {
      if (reqSeq === playRequestSeqRef.current) {
        setLoadingVideo(false);
      }
    }
  };

  // Cargar Mixes personalizados reales de YouTube basados en historial y favoritos de VidHub
  useEffect(() => {
    if (health?.status !== 'ok') return;
    if (activeTab !== 'home' || appExperience === 'cinema') return;
    if (homeFilter !== 'Para ti' && homeFilter !== 'Mixes') return;

    const seedIds = [];
    const seen = new Set();
    for (const item of [...favorites, ...history]) {
      const id = item?.id;
      if (id && isValidYoutubeId(id) && !seen.has(id)) {
        seen.add(id);
        seedIds.push(id);
        if (seedIds.length >= 4) break;
      }
    }
    if (seedIds.length === 0) {
      seedIds.push('5MZ74YxWt10', 'kJQP7kiw5Fk', 'OPf0YbXqDm0');
    }

    const seedKey = `${serverUrl}|${seedIds.join(',')}`;
    if (mixesSeedKeyRef.current === seedKey && personalMixes.length > 0) return;
    mixesSeedKeyRef.current = seedKey;

    let cancelled = false;
    setLoadingMixes(true);
    api
      .getPersonalMixes(seedIds, serverUrl)
      .then((res) => {
        if (cancelled) return;
        if (Array.isArray(res?.mixes) && res.mixes.length > 0) {
          setPersonalMixes(res.mixes);
        }
      })
      .catch(() => {
        if (!cancelled) mixesSeedKeyRef.current = '';
      })
      .finally(() => {
        if (!cancelled) setLoadingMixes(false);
      });

    return () => {
      cancelled = true;
    };
  }, [health?.status, activeTab, appExperience, homeFilter, favorites, history, serverUrl, personalMixes.length]);

  const handlePlayMix = (mix) => {
    if (!mix?.videos?.length) return;
    setActiveMixTitle(mix.title || 'Mix de YouTube');
    setPlayQueue(mix.videos);
    if (appExperience === 'music') {
      setPlayerMode('audio');
    }
    handlePlayById(mix.videos[0].id, mix.videos[0], null, { expand: true });
    showToast(`${mix.title} · ${mix.videos.length} canciones`);
  };

  const handleStartMixForCurrent = async (video) => {
    if (!video?.id || !isValidYoutubeId(video.id)) return;
    setMixLoadingForCurrent(true);
    try {
      const mix = await api.getMix(video.id, serverUrl);
      if (mix?.videos?.length > 0) {
        const rest = mix.videos.filter((v) => v.id !== video.id);
        setPlayQueue([video, ...rest]);
        setActiveMixTitle(mix.title || `Mix: ${video.title}`);
        showToast(`Mix listo · ${mix.videos.length} canciones variadas`);
      } else {
        showToast('No se pudo generar un Mix para este video');
      }
    } catch (err) {
      showToast(err?.message || 'No se pudo cargar el Mix de YouTube');
    } finally {
      setMixLoadingForCurrent(false);
    }
  };

  const handlePlayVideo = (videoObj, queueList = null) => {
    if (Array.isArray(queueList) && queueList.length > 0) {
      setPlayQueue(queueList);
      if (!queueList.some((item) => item.id === videoObj.id)) {
        setActiveMixTitle('');
      }
    } else if (!playQueue.some((item) => item.id === videoObj.id)) {
      setPlayQueue([videoObj]);
      setActiveMixTitle('');
      // Al reproducir una canción individual (Buscar / Voz), cargar en segundo plano su Mix real de YouTube
      if (videoObj?.id && isValidYoutubeId(videoObj.id) && !videoObj.isLiveTv && !videoObj.isLocalMovie) {
        api
          .getMix(videoObj.id, serverUrl)
          .then((mix) => {
            if (mix?.videos?.length > 1) {
              const rest = mix.videos.filter((v) => v.id !== videoObj.id);
              setPlayQueue([videoObj, ...rest]);
              setActiveMixTitle(mix.title || `Mix: ${videoObj.title}`);
            }
          })
          .catch(() => {});
      }
    }
    handlePlayById(videoObj.id, videoObj, null, { expand: true });
  };

  // Cola efectiva para Auto-Next, botones Siguiente/Anterior y Pre-carga en segundo plano
  const effectiveQueue = playQueue.length > 0 ? playQueue : homeVideos;
  const currentQueueIdx = currentVideoData
    ? effectiveQueue.findIndex((item) => item.id === currentVideoData.id)
    : -1;
  const hasPrevInQueue = currentQueueIdx > 0;
  const hasNextInQueue =
    userQueue.length > 0 ||
    (shuffleEnabled || repeatMode === 'all'
      ? effectiveQueue.length > 1
      : currentQueueIdx !== -1
        ? currentQueueIdx < effectiveQueue.length - 1
        : effectiveQueue.length > 1);

  const handleAddToQueue = (video) => {
    if (!video?.id) return;
    if (userQueue.some((item) => item.id === video.id)) {
      showToast('Ya está en tu cola');
      return;
    }
    const cleanItem = {
      id: video.id,
      title: video.title,
      channel: video.channel,
      channelHandle: video.channelHandle || null,
      channelId: video.channelId || null,
      duration: video.duration || null,
      thumbnail: video.thumbnail || null,
    };
    const nextQueue = [...userQueue, cleanItem];
    setUserQueue(nextQueue);
    showToast(`Añadido a la cola (${nextQueue.length} en fila)`);
  };

  const handleRemoveFromQueue = (videoId) => {
    setUserQueue((prev) => prev.filter((item) => item.id !== videoId));
  };

  const handleMoveQueueItem = (index, direction) => {
    setUserQueue((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const handlePlayFromQueue = (video) => {
    setUserQueue((prev) => prev.filter((item) => item.id !== video.id));
    handlePlayById(video.id, video, null, { expand: playerExpanded });
  };

  const handlePlayNext = () => {
    // Prioridad 1: Cola dinámica creada por el usuario
    if (userQueue.length > 0) {
      const [nextQueued, ...rest] = userQueue;
      setUserQueue(rest);
      if (nextQueued) {
        handlePlayById(nextQueued.id, nextQueued, null, { expand: playerExpanded });
      }
      return;
    }

    if (!effectiveQueue.length) return;
    let nextVideo = null;
    if (shuffleEnabled && effectiveQueue.length > 1) {
      const others = effectiveQueue.filter((item) => item.id !== currentVideoData?.id);
      nextVideo = others[Math.floor(Math.random() * others.length)];
    } else {
      let nextIdx = currentQueueIdx !== -1 ? currentQueueIdx + 1 : 0;
      if (nextIdx >= effectiveQueue.length && repeatMode === 'all') {
        nextIdx = 0;
      }
      nextVideo = effectiveQueue[nextIdx];
    }
    if (nextVideo) {
      handlePlayById(nextVideo.id, nextVideo, null, { expand: playerExpanded });
    }
  };

  const handlePlayPrev = () => {
    if (currentQueueIdx > 0) {
      const prevVideo = effectiveQueue[currentQueueIdx - 1];
      if (prevVideo) {
        handlePlayById(prevVideo.id, prevVideo, null, { expand: playerExpanded });
      }
    }
  };

  // Ejecución de comandos del Modo Manos Libres por Voz (escucha continua)
  const handleVoiceCommand = async (cmd) => {
    if (!cmd) return;

    if (cmd.type === 'pause') {
      if (currentVideoData?.id) {
        setPauseSignal((n) => n + 1);
        showToast('Pausado por voz');
      }
      return;
    }

    if (cmd.type === 'play') {
      if (currentVideoData?.id) {
        setPlaySignal((n) => n + 1);
        showToast('Reproduciendo por voz');
      }
      return;
    }

    if (cmd.type === 'next') {
      if (hasNextInQueue) {
        showToast('Siguiente por voz...');
        handlePlayNext();
      } else {
        showToast('No hay otro video en la cola');
      }
      return;
    }

    if (cmd.type === 'prev') {
      if (hasPrevInQueue) {
        showToast('Anterior por voz...');
        handlePlayPrev();
      } else {
        showToast('No hay un video anterior en la cola');
      }
      return;
    }

    if (cmd.type === 'playQuery' && cmd.query) {
      const query = cmd.query.trim();
      if (query.length < 2) return;
      voiceSearchSeqRef.current += 1;
      const reqSeq = voiceSearchSeqRef.current;

      handleRecordSearch(query);
      showToast(`Buscando por voz: ${query}...`);

      try {
        const data = await api.search(query, serverUrl);
        if (reqSeq !== voiceSearchSeqRef.current) return;

        const validResults = (Array.isArray(data?.results) ? data.results : []).filter(
          (item) => item?.id && isValidYoutubeId(item.id) && !item.isLiveTv && !item.isLocalMovie
        );

        if (validResults.length === 0) {
          showToast(`No se encontró ningún video para "${query}"`);
          return;
        }

        const first = validResults[0];
        showToast(`Reproduciendo: ${first.title}`);
        handlePlayVideo(first, validResults);
      } catch (err) {
        if (reqSeq !== voiceSearchSeqRef.current) return;
        showToast(err?.message || `No se pudo buscar "${query}"`);
      }
    }
  };

  const {
    nativeVoiceSupported,
    voiceCapturing,
    voiceContinuousActive,
    voiceModelLoading,
    voiceMicSource,
    alwaysUseBtMic,
    handsFreeActive,
    handsFreeListening,
    handsFreeLastHeard,
    toggleHandsFree,
    triggerCaptureOnce,
    toggleContinuousMode,
    toggleAlwaysUseBtMic,
  } = useHandsFreeVoice({
    onCommand: handleVoiceCommand,
    onSessionEnd: ({ executed }) => {
      if (!executed) {
        setVoiceRestoreSignal((n) => n + 1);
      }
    },
    showToast,
  });

  // Pre-carga ligera deduplicada en cliente (evita saturar Termux con peticiones repetidas)
  const prefetchCandidates = useCallback(
    (ids = [], { priority = false } = {}) => {
      if (!Array.isArray(ids) || ids.length === 0) return;
      const now = Date.now();
      const TTL_MS = 30 * 60 * 1000;
      const freshIds = [];

      for (const rawId of ids) {
        const id = String(rawId || '').trim();
        if (!isValidYoutubeId(id)) continue;
        if (freshIds.includes(id)) continue;
        const lastAt = prefetchedAtRef.current.get(id);
        if (lastAt && now - lastAt < TTL_MS) continue;
        freshIds.push(id);
        if (freshIds.length >= 2) break;
      }

      if (freshIds.length === 0) return;
      for (const id of freshIds) {
        prefetchedAtRef.current.set(id, now);
      }
      if (prefetchedAtRef.current.size > 150) {
        const oldestKey = prefetchedAtRef.current.keys().next().value;
        if (oldestKey) prefetchedAtRef.current.delete(oldestKey);
      }

      api.prefetch(freshIds, serverUrl, { priority }).catch(() => {
        for (const id of freshIds) {
          prefetchedAtRef.current.delete(id);
        }
      });
    },
    [serverUrl]
  );

  const handlePrefetchVideo = useCallback(
    (video) => {
      if (
        !video?.id ||
        !isValidYoutubeId(video.id) ||
        video.offlineBlobUrl ||
        video.isLiveTv ||
        video.isLocalMovie ||
        video.liveHlsUrl ||
        video.directStreamUrl
      ) {
        return;
      }
      prefetchCandidates([video.id], { priority: true });
    },
    [prefetchCandidates]
  );

  // Pre-carga ligera en segundo plano del próximo video en cola (1 solo video, 5s después para no competir con el arranque en Termux)
  useEffect(() => {
    if (
      !currentVideoData?.id ||
      !isValidYoutubeId(currentVideoData.id) ||
      currentVideoData.offlineBlobUrl ||
      currentVideoData.isLiveTv ||
      currentVideoData.isLocalMovie
    ) {
      return undefined;
    }
    const startIdx = currentQueueIdx !== -1 ? currentQueueIdx + 1 : 0;
    const candidates = [
      ...userQueue,
      ...effectiveQueue.slice(startIdx, startIdx + 2),
    ];
    const nextIds = [];
    for (const v of candidates) {
      if (
        v?.id &&
        isValidYoutubeId(v.id) &&
        !v.isLiveTv &&
        !v.isLocalMovie &&
        !v.liveHlsUrl &&
        !v.directStreamUrl &&
        v.id !== currentVideoData.id &&
        !nextIds.includes(v.id)
      ) {
        nextIds.push(v.id);
      }
      if (nextIds.length >= 1) break;
    }

    if (nextIds.length === 0) return undefined;

    const timer = setTimeout(() => {
      prefetchCandidates(nextIds, { priority: false });
    }, 5000);

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentVideoData?.id, currentQueueIdx, userQueue, serverUrl, prefetchCandidates]);

  // Reproducir desde IndexedDB (Descargas offline sin internet)
  const handlePlayOfflineItem = async (offlineSummary) => {
    try {
      const record = await getOfflineMediaBlob(offlineSummary.id);
      if (!record || !record.blob) {
        showToast('No se encontró el archivo offline local');
        return;
      }
      if (activeBlobUrlRef.current) {
        URL.revokeObjectURL(activeBlobUrlRef.current);
      }
      const blobUrl = URL.createObjectURL(record.blob);
      activeBlobUrlRef.current = blobUrl;

      setPlayerMode(record.mediaType === 'video' ? 'video' : 'audio');
      setSponsorSegments([]);
      setCurrentVideoData({
        ...offlineSummary,
        offlineBlobUrl: blobUrl,
        videoUrl: blobUrl,
        audioUrl: blobUrl,
      });
      setPlayerExpanded(true);
      showToast('Reproduciendo descarga offline local');
    } catch {
      showToast('Error al abrir archivo offline');
    }
  };

  const handleDownloadOffline = async (videoData, mediaType = 'audio') => {
    if (!videoData?.id || downloadingOffline) return;
    setDownloadingOffline(true);
    showToast('Descargando para modo sin conexión...');
    try {
      const url = api.getDownloadUrl(videoData.id, mediaType, serverUrl);
      const res = await fetch(url);
      if (!res.ok) throw new Error('No se pudo descargar el archivo');
      const blob = await res.blob();
      await saveOfflineMedia(videoData, blob, mediaType);
      refreshOfflineList();
      showToast('Guardado en Biblioteca → Descargas offline');
    } catch (err) {
      showToast(err.message || 'Error al guardar descarga offline');
    } finally {
      setDownloadingOffline(false);
    }
  };

  const handleDeleteOffline = async (id) => {
    await removeOfflineMedia(id);
    refreshOfflineList();
    showToast('Descarga offline eliminada');
  };

  // Favoritos
  const handleToggleFavorite = (video) => {
    if (!video?.id) return;
    setFavorites((prev) => {
      const exists = prev.some((v) => v.id === video.id);
      if (exists) {
        showToast('Quitado de Favoritos');
        return prev.filter((v) => v.id !== video.id);
      }
      showToast('Guardado en Favoritos');
      return [
        {
          id: video.id,
          title: video.title,
          channel: video.channel,
          channelHandle: video.channelHandle || null,
          channelId: video.channelId || null,
          duration: video.duration,
          thumbnail: video.thumbnail,
        },
        ...prev,
      ];
    });
  };

  // Colecciones
  const handleToggleVideoInCollection = (colId, video) => {
    setCollections((prev) =>
      prev.map((col) => {
        if (col.id !== colId) return col;
        const exists = col.items.some((i) => i.id === video.id);
        showToast(exists ? `Quitado de ${col.name}` : `Guardado en ${col.name}`);
        return {
          ...col,
          items: exists
            ? col.items.filter((i) => i.id !== video.id)
            : [
                {
                  id: video.id,
                  title: video.title,
                  channel: video.channel,
                  channelHandle: video.channelHandle || null,
                  channelId: video.channelId || null,
                  duration: video.duration,
                  thumbnail: video.thumbnail,
                },
                ...col.items,
              ],
        };
      })
    );
  };

  const handleCreateCollection = (name, optionalVideo = null) => {
    const newCol = {
      id: `col-${Date.now()}`,
      name,
      items: optionalVideo
        ? [
            {
              id: optionalVideo.id,
              title: optionalVideo.title,
              channel: optionalVideo.channel,
              duration: optionalVideo.duration,
              thumbnail: optionalVideo.thumbnail,
            },
          ]
        : [],
    };
    setCollections((prev) => [...prev, newCol]);
    showToast(`Colección "${name}" creada`);
  };

  const handleDeleteCollection = (colId) => {
    setCollections((prev) => prev.filter((c) => c.id !== colId));
    showToast('Colección eliminada');
  };

  // Canales
  const handleToggleFollowChannel = (chObj) => {
    if (!chObj?.key) return;
    setFollowedChannels((prev) => {
      const exists = prev.some((c) => c.key.toLowerCase() === chObj.key.toLowerCase());
      if (exists) {
        showToast(`Dejaste de seguir a ${chObj.name || chObj.key}`);
        return prev.filter((c) => c.key.toLowerCase() !== chObj.key.toLowerCase());
      }
      showToast(`Siguiendo a ${chObj.name || chObj.key}`);
      return [
        {
          key: chObj.key,
          name: chObj.name || chObj.key,
          handleDisplay: chObj.handleDisplay || chObj.key,
          subscriberCount: chObj.subscriberCount || null,
          avatar: chObj.avatar || null,
        },
        ...prev,
      ];
    });
  };

  const handleAddChannelByInput = async (rawHandle) => {
    try {
      const data = await api.getChannel(rawHandle, serverUrl);
      const entry = {
        key: data.handle || rawHandle,
        name: data.channel || rawHandle,
        handleDisplay: data.handle || rawHandle,
        subscriberCount: data.subscriberCount || null,
        avatar: data.avatar || null,
        videoIds: (data.videos || []).map((v) => v.id),
      };
      setFollowedChannels((prev) => [
        entry,
        ...prev.filter((c) => c.key.toLowerCase() !== entry.key.toLowerCase()),
      ]);
      setSelectedChannel(entry);
      setActiveTab('channels');
      setPlayerExpanded(false);
      showToast(`Canal ${entry.name} agregado`);
    } catch (err) {
      showToast(err.message || 'No se encontró ese canal');
    }
  };

  const handleCacheChannelMeta = (meta) => {
    setFollowedChannels((prev) =>
      prev.map((c) =>
        c.key.toLowerCase() === meta.key.toLowerCase()
          ? { ...c, ...meta }
          : c
      )
    );
  };

  // Notas con marca de tiempo
  const handleSaveNote = (notePayload) => {
    const newNote = {
      id: `note-${Date.now()}`,
      ...notePayload,
      createdAt: Date.now(),
    };
    setNotes((prev) => [newNote, ...prev]);
    showToast('Nota guardada en Biblioteca');
  };

  const handleJumpToNote = (note) => {
    handlePlayById(
      note.videoId,
      {
        id: note.videoId,
        title: note.videoTitle,
        channel: note.channel || '',
        thumbnail: note.thumbnail || null,
      },
      note.timestamp
    );
  };

  // Restaurar automáticamente el video activo si el navegador/acceso directo en Samsung recargó la pestaña
  const sessionRestoredRef = useRef(false);
  useEffect(() => {
    if (sessionRestoredRef.current) return;
    sessionRestoredRef.current = true;
    const savedSession = readLocal('vidhub_active_session', null);
    if (
      savedSession?.video?.id &&
      isValidYoutubeId(savedSession.video.id) &&
      savedSession.updatedAt &&
      Date.now() - savedSession.updatedAt < 45 * 60 * 1000
    ) {
      if (savedSession.mode === 'audio' || savedSession.mode === 'video') {
        setPlayerMode(savedSession.mode);
      }
      handlePlayById(
        savedSession.video.id,
        savedSession.video,
        savedSession.time || 0,
        { expand: savedSession.expanded !== false }
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Progreso de visualización + persistencia de sesión activa (para volver al video al tocar el icono en Samsung)
  const lastSessionSaveRef = useRef(0);
  const handleProgressUpdate = useCallback((video, pct, timeSec = 0) => {
    setWatchedMap((prev) => {
      const prevPct = prev[video.id] || 0;
      if (Math.abs(pct - prevPct) < 4 && pct < 95) return prev;
      return { ...prev, [video.id]: Math.max(prevPct, pct) };
    });

    const now = Date.now();
    if (
      now - lastSessionSaveRef.current > 2000 &&
      video?.id &&
      isValidYoutubeId(video.id) &&
      !video.isLiveTv &&
      !video.isLocalMovie &&
      !video.offlineBlobUrl
    ) {
      lastSessionSaveRef.current = now;
      try {
        localStorage.setItem(
          'vidhub_active_session',
          JSON.stringify({
            video: {
              id: video.id,
              title: video.title,
              channel: video.channel,
              channelHandle: video.channelHandle || null,
              channelId: video.channelId || null,
              duration: video.duration || null,
              thumbnail: video.thumbnail || null,
            },
            time: Math.floor(timeSec || 0),
            mode: playerMode,
            expanded: playerExpanded,
            updatedAt: now,
          })
        );
      } catch {
        // Ignorar si storage está lleno
      }
    }
  }, [playerMode, playerExpanded]);

  // Guardar URL del servidor / Tailscale y actualizar motor
  const handleSaveServerUrl = async (nextUrl) => {
    const saved = setServerUrl(nextUrl);
    setServerUrlState(saved);
    const ok = await checkBackendHealth(saved);
    if (ok) {
      showToast(`Conectado a ${saved}`);
      loadHomeCategory(homeFilter, saved);
    } else {
      showToast('URL guardada, pero el servidor no responde');
    }
  };

  const handleImportPlaylist = async (playlistUrl) => {
    try {
      const data = await api.getPlaylist(playlistUrl, serverUrl);
      if (!data.videos || data.videos.length === 0) {
        showToast('La playlist no tiene videos disponibles');
        return;
      }
      const newCol = {
        id: `col-pl-${Date.now()}`,
        name: data.title || 'Playlist importada',
        items: data.videos,
      };
      setCollections((prev) => [newCol, ...prev]);
      setActiveTab('library');
      setPlayerExpanded(false);
      showToast(`Playlist "${newCol.name}" importada (${data.videos.length} videos)`);
    } catch (err) {
      showToast(err.message || 'No se pudo importar esa playlist');
    }
  };

  const handleClearCache = async () => {
    try {
      const res = await api.clearCache(serverUrl);
      feedCacheRef.current = {};
      prefetchedAtRef.current.clear();
      await checkBackendHealth(serverUrl);
      showToast(`Caché limpiada (${res.cleared || 0} videos liberados)`);
    } catch {
      showToast('No se pudo limpiar la caché del servidor');
    }
  };

  const handleChangeAutoUpdateSchedule = async (schedule) => {
    try {
      await api.setAutoUpdateSchedule(schedule, serverUrl);
      await checkBackendHealth(serverUrl);
      const label =
        schedule === 'daily'
          ? 'Auto-actualización diaria activada (4:00 AM)'
          : schedule === 'weekly'
            ? 'Auto-actualización semanal activada (domingos 4:00 AM)'
            : 'Auto-actualización desactivada';
      showToast(label);
    } catch {
      showToast('No se pudo actualizar la configuración del servidor');
    }
  };

  const handleUpdateEngine = async () => {
    setUpdatingEngine(true);
    try {
      const res = await api.updateEngine(serverUrl);
      await checkBackendHealth(serverUrl);
      showToast(`Motor actualizado: yt-dlp ${res.ytdlpVersion}`);
    } catch (err) {
      showToast(err.message || 'Error al actualizar yt-dlp');
    } finally {
      setUpdatingEngine(false);
    }
  };

  // Navegación desde el Dock
  const handleSelectTab = (tab) => {
    setActiveTab(tab);
    setPlayerExpanded(false);
    if (tab === 'channels') setSelectedChannel(null);
  };

  const handleOpenChannel = (ch) => {
    setSelectedChannel(ch);
    setActiveTab('channels');
    setPlayerExpanded(false);
  };

  const displayedHomeVideos =
    homeFilter === 'Sin ver'
      ? homeVideos.filter((v) => !(watchedMap[v.id] > 15))
      : homeVideos;

  const isInAnyCol = (videoId) =>
    collections.some((c) => c.items.some((i) => i.id === videoId));

  const handlePlayLiveTv = (channel) => {
    if (!channel?.url) return;
    setPlayerMode('video');
    setSponsorSegments([]);
    setCurrentVideoData({
      id: channel.id,
      title: channel.name,
      channel: `TV en Vivo · ${channel.group || 'General'}`,
      thumbnail: channel.logo || null,
      liveHlsUrl: channel.url,
      isLiveTv: true,
    });
    setPlayerExpanded(true);
    showToast(`Conectando canal: ${channel.name}`);
  };

  const handlePlayLocalMovie = (movie) => {
    if (!movie?.filename) return;
    setPlayerMode('video');
    setSponsorSegments([]);
    setCurrentVideoData({
      id: movie.id,
      title: movie.title,
      channel: `Mi Xiaomi · ${movie.ext} (${movie.sizeMb} MB)`,
      thumbnail: null,
      directStreamUrl: api.getLocalStreamUrl(movie.filename, serverUrl),
      isLocalMovie: true,
    });
    setPlayerExpanded(true);
    showToast(`Reproduciendo desde tu Xiaomi: ${movie.title}`);
  };

  const handleSelectExperience = (nextExp, persistChoice = true) => {
    setAppExperience(nextExp);
    setPlayerMode(nextExp === 'music' ? 'audio' : 'video');
    setHomeFilter('Para ti');
    if (nextExp === 'cinema') {
      setActiveTab('home');
      setPlayerExpanded(false);
    }
    if (persistChoice) {
      localStorage.setItem('vidhub_experience', nextExp);
    }
    showToast(
      nextExp === 'music'
        ? 'VidHub Music activo · Carga rápida y segundo plano'
        : nextExp === 'cinema'
          ? 'VidHub Cine & TV activo · Películas, TV en vivo y Xiaomi'
          : 'VidHub Video activo · Experiencia completa'
    );
  };

  const handleSplashChoose = (chosenMode, remember) => {
    localStorage.setItem('vidhub_experience', chosenMode);
    localStorage.setItem('vidhub_ask_mode', remember ? '0' : '1');
    setAskModeOnStart(!remember);
    sessionStorage.setItem('vidhub_splash_done', '1');
    setShowModeSplash(false);
    handleSelectExperience(chosenMode, true);
  };

  return (
    <div className="app-container">
      {showModeSplash && !(pinCode && !pinUnlocked) && (
        <ModeSplash onSelectMode={handleSplashChoose} />
      )}
      {pinCode && !pinUnlocked && (
        <PinLockOverlay
          expectedPin={pinCode}
          onUnlock={() => {
            sessionStorage.setItem('vidhub_pin_ok', '1');
            setPinUnlocked(true);
          }}
        />
      )}
      <Header
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onOpenSettings={() => setSettingsOpen(true)}
        onGoHome={() => handleSelectTab('home')}
        health={health}
        serverUrl={serverUrl}
        sleepRemainingMin={sleepRemainingMin}
        appExperience={appExperience}
        onChangeExperience={(exp) => handleSelectExperience(exp, true)}
        handsFreeActive={handsFreeActive}
        voiceCapturing={voiceCapturing}
        voiceContinuousActive={voiceContinuousActive}
        voiceMicSource={voiceMicSource}
        handsFreeListening={handsFreeListening}
        handsFreeLastHeard={handsFreeLastHeard}
        onToggleHandsFree={toggleHandsFree}
        onOpenMotoMode={() => setMotoModeOpen(true)}
      />

      <main className="page-body">
        {/* Reproductor persistente (Expandido o Mini-barra flotante) */}
        <PlayerView
          serverUrl={serverUrl}
          videoData={currentVideoData}
          loadingVideo={loadingVideo}
          expanded={playerExpanded}
          onExpand={() => setPlayerExpanded(true)}
          onMinimize={() => setPlayerExpanded(false)}
          onClosePlayer={() => {
            setPlayerExpanded(false);
            setCurrentVideoData(null);
            localStorage.removeItem('vidhub_active_session');
          }}
          mode={playerMode}
          onChangeMode={(m) => {
            setPlayerMode(m);
            showToast(
              m === 'audio'
                ? 'Modo Segundo Plano activo (pantalla bloqueada)'
                : 'Modo Video HD activo'
            );
          }}
          sponsorSegments={sponsorSegments}
          sponsorBlockEnabled={sponsorBlock}
          initialSeekTime={initialSeekTime}
          onClearInitialSeek={() => setInitialSeekTime(null)}
          isFavorite={Boolean(currentVideoData && favorites.some((f) => f.id === currentVideoData.id))}
          isOfflineSaved={Boolean(currentVideoData && offlineItems.some((o) => o.id === currentVideoData.id))}
          downloadingOffline={downloadingOffline}
          onToggleFavorite={handleToggleFavorite}
          onDownloadOffline={handleDownloadOffline}
          onSaveNote={handleSaveNote}
          onOpenCollectionPicker={setCollectionTargetVideo}
          followedChannels={followedChannels}
          onToggleFollowChannel={handleToggleFollowChannel}
          onOpenChannel={handleOpenChannel}
          onProgressUpdate={handleProgressUpdate}
          relatedVideos={effectiveQueue}
          userQueue={userQueue}
          onPlayFromQueue={handlePlayFromQueue}
          onMoveQueueItem={handleMoveQueueItem}
          onRemoveFromQueue={handleRemoveFromQueue}
          onClearUserQueue={() => {
            setUserQueue([]);
            showToast('Cola vaciada');
          }}
          onPlayVideo={(v) => handlePlayVideo(v, effectiveQueue)}
          onPrefetchVideo={handlePrefetchVideo}
          autoPlayNext={autoPlayNext}
          onToggleAutoPlayNext={() => {
            setAutoPlayNext((v) => {
              showToast(!v ? 'Reproducción continua automática activada' : 'Reproducción automática desactivada');
              return !v;
            });
          }}
          repeatMode={repeatMode}
          onSetRepeatMode={(next) => {
            setRepeatMode(next);
            showToast(
              next === 'one'
                ? 'Repetir esta canción'
                : next === 'all'
                  ? 'Repetir toda la lista'
                  : 'Repetición desactivada'
            );
          }}
          shuffleEnabled={shuffleEnabled}
          onToggleShuffle={() => {
            setShuffleEnabled((v) => {
              showToast(!v ? 'Modo aleatorio activado' : 'Modo aleatorio desactivado');
              return !v;
            });
          }}
          playbackRate={playbackRate}
          onSetPlaybackRate={(next) => {
            setPlaybackRate(next);
            showToast(`Velocidad ${next}x`);
          }}
          videoQuality={videoQuality}
          ffmpegAvailable={Boolean(health?.ffmpegAvailable)}
          onSetVideoQuality={(next) => {
            if (next !== '360' && !health?.ffmpegAvailable) {
              showToast('Instala ffmpeg en Termux (pkg install ffmpeg -y) para activar 720p y 1080p');
              return;
            }
            setVideoQuality(next);
            showToast(
              next === '1080'
                ? 'Calidad 1080p Full HD'
                : next === '720'
                  ? 'Calidad 720p HD'
                  : 'Calidad 360p (ahorro de datos)'
            );
          }}
          onPlayNext={handlePlayNext}
          onPlayPrev={handlePlayPrev}
          hasNext={hasNextInQueue}
          hasPrev={hasPrevInQueue}
          pauseSignal={pauseSignal}
          playSignal={playSignal}
          voiceDucking={voiceCapturing}
          voiceRestoreSignal={voiceRestoreSignal}
          onPlayingChange={setPlayerIsPlaying}
          onOpenMotoMode={() => setMotoModeOpen(true)}
          onStartMix={handleStartMixForCurrent}
          mixLoading={mixLoadingForCurrent}
          activeMixTitle={activeMixTitle}
          showToast={showToast}
        />

        {/* Vistas principales cuando el reproductor no ocupa pantalla completa */}
        {!playerExpanded && (
          <>
            {/* 1. INICIO */}
            {activeTab === 'home' && appExperience === 'cinema' && (
              <Suspense fallback={<div className="skeleton" style={{ height: 220, borderRadius: 20 }} />}>
                <CinemaView
                  serverUrl={serverUrl}
                  api={api}
                  watchedMap={watchedMap}
                  favorites={favorites}
                  onPlayMovie={(movie, list) => {
                    setPlayerMode('video');
                    handlePlayVideo(movie, list);
                  }}
                  onPrefetchVideo={handlePrefetchVideo}
                  onPlayLiveTv={handlePlayLiveTv}
                  onPlayLocalMovie={handlePlayLocalMovie}
                  onToggleFavorite={handleToggleFavorite}
                  onOpenCollectionPicker={setCollectionTargetVideo}
                  showToast={showToast}
                />
              </Suspense>
            )}

            {activeTab === 'home' && appExperience !== 'cinema' && (
              <div>
                <div className="pills-row">
                  {homeFilters.map((f) => (
                    <button
                      key={f.label}
                      onClick={() => setHomeFilter(f.label)}
                      className={`filter-pill ${homeFilter === f.label ? 'active' : ''}`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                {/* Mixes personalizados reales de YouTube (como la app oficial) */}
                {(homeFilter === 'Para ti' || homeFilter === 'Mixes') && (personalMixes.length > 0 || loadingMixes) && (
                  <section className="mix-section" aria-label="Mixes para ti">
                    <div className="mix-section-header">
                      <span className="mix-section-title">
                        <span style={{ color: 'var(--accent)' }}>((•))</span>
                        <span>Mixes para ti</span>
                      </span>
                      <span style={{ fontSize: '0.73rem', color: 'var(--text-secondary)' }}>
                        Basados en tu historial
                      </span>
                    </div>
                    {loadingMixes && personalMixes.length === 0 ? (
                      <div className="mix-carousel">
                        {[1, 2, 3].map((n) => (
                          <div key={n} className="skeleton" style={{ flex: '0 0 248px', height: 196, borderRadius: 18 }} />
                        ))}
                      </div>
                    ) : (
                      <div className="mix-carousel">
                        {personalMixes.map((mix) => (
                          <MixCard key={mix.id} mix={mix} onPlayMix={handlePlayMix} />
                        ))}
                      </div>
                    )}
                  </section>
                )}

                {loadingHome && (
                  <div className="video-grid">
                    {[1, 2, 3, 4, 5, 6].map((n) => (
                      <div key={n} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        <div className="skeleton" style={{ width: '100%', aspectRatio: '16/9' }} />
                        <div className="skeleton" style={{ height: 20, width: '85%' }} />
                        <div className="skeleton" style={{ height: 16, width: '50%' }} />
                      </div>
                    ))}
                  </div>
                )}

                {!loadingHome && displayedHomeVideos.length > 0 && (
                  appExperience === 'music' ? (
                    <div className="music-grid">
                      {displayedHomeVideos.map((video) => (
                        <MusicCard
                          key={video.id}
                          video={video}
                          isFavorite={favorites.some((f) => f.id === video.id)}
                          onPlay={(v) => {
                            setPlayerMode('audio');
                            handlePlayVideo(v, displayedHomeVideos);
                          }}
                          onPrefetch={handlePrefetchVideo}
                          onToggleFavorite={handleToggleFavorite}
                          onOpenCollectionPicker={setCollectionTargetVideo}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className="video-grid">
                      {displayedHomeVideos.map((video) => (
                        <VideoCard
                          key={video.id}
                          video={video}
                          watchedPct={watchedMap[video.id] || 0}
                          isFavorite={favorites.some((f) => f.id === video.id)}
                          inAnyCollection={isInAnyCol(video.id)}
                          onPlay={(v) => handlePlayVideo(v, displayedHomeVideos)}
                          onPrefetch={handlePrefetchVideo}
                          onToggleFavorite={handleToggleFavorite}
                          onOpenCollectionPicker={setCollectionTargetVideo}
                          onOpenChannel={handleOpenChannel}
                        />
                      ))}
                    </div>
                  )
                )}

                {!loadingHome && displayedHomeVideos.length === 0 && (
                  <div
                    style={{
                      marginTop: 24,
                      padding: 32,
                      borderRadius: 24,
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--border-subtle)',
                      textAlign: 'center',
                    }}
                  >
                    <h3 style={{ margin: '0 0 8px', fontSize: '1.05rem', fontWeight: 800 }}>
                      {health?.status === 'ok'
                        ? 'No hay videos sin ver en esta categoría'
                        : 'Conectando con el motor de VidHub'}
                    </h3>
                    <p style={{ margin: '0 0 18px', fontSize: '0.84rem', color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                      {health?.status === 'ok'
                        ? 'Prueba seleccionando otra categoría o usa la pestaña Buscar.'
                        : `Asegúrate de que el backend esté activo en ${serverUrl} o configura la IP Tailscale de tu Android.`}
                    </p>
                    <button
                      onClick={() => (health?.status === 'ok' ? setHomeFilter('Para ti') : setSettingsOpen(true))}
                      className="btn-primary"
                    >
                      {health?.status === 'ok' ? 'Ver Para ti' : 'Abrir Ajustes del motor'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* 2. BUSCAR */}
            {activeTab === 'search' && (
              <Suspense fallback={<div className="skeleton" style={{ height: 180, borderRadius: 20 }} />}>
                <SearchView
                  serverUrl={serverUrl}
                  api={api}
                  watchedMap={watchedMap}
                  collections={collections}
                  followedChannels={followedChannels}
                  onPlayVideo={handlePlayVideo}
                  onPlayById={(id) => handlePlayById(id)}
                  onPrefetchVideo={handlePrefetchVideo}
                  onOpenCollectionPicker={setCollectionTargetVideo}
                  onOpenChannel={handleOpenChannel}
                  onToggleFollowChannel={handleToggleFollowChannel}
                  onRecordSearch={handleRecordSearch}
                  initialQuery={quickSearchSeed}
                  showToast={showToast}
                />
              </Suspense>
            )}

            {/* 3. CANALES */}
            {activeTab === 'channels' && (
              <Suspense fallback={<div className="skeleton" style={{ height: 180, borderRadius: 20 }} />}>
                <ChannelsView
                  serverUrl={serverUrl}
                  api={api}
                  followedChannels={followedChannels}
                  selectedChannel={selectedChannel}
                  onSelectChannel={setSelectedChannel}
                  onToggleFollowChannel={handleToggleFollowChannel}
                  onOpenAddModal={() => setQuickAddOpen(true)}
                  watchedMap={watchedMap}
                  collections={collections}
                  onPlayVideo={handlePlayVideo}
                  onPrefetchVideo={handlePrefetchVideo}
                  onOpenCollectionPicker={setCollectionTargetVideo}
                  onCacheChannelMeta={handleCacheChannelMeta}
                  showToast={showToast}
                />
              </Suspense>
            )}

            {/* 4. BIBLIOTECA */}
            {activeTab === 'library' && (
              <Suspense fallback={<div className="skeleton" style={{ height: 180, borderRadius: 20 }} />}>
                <LibraryView
                  favorites={favorites}
                  offlineItems={offlineItems}
                  notes={notes}
                  history={history}
                  collections={collections}
                  watchedMap={watchedMap}
                  onPlayVideo={handlePlayVideo}
                  onPlayOfflineItem={handlePlayOfflineItem}
                  onDeleteOfflineItem={handleDeleteOffline}
                  onJumpToNote={handleJumpToNote}
                  onDeleteNote={(id) => {
                    setNotes((prev) => prev.filter((n) => n.id !== id));
                    showToast('Nota eliminada');
                  }}
                  onClearHistory={() => {
                    setHistory([]);
                    setWatchedMap({});
                    showToast('Historial limpiado');
                  }}
                  onOpenCollectionPicker={setCollectionTargetVideo}
                  onCreateCollection={handleCreateCollection}
                  onDeleteCollection={handleDeleteCollection}
                />
              </Suspense>
            )}
          </>
        )}
      </main>

      {/* Barra inferior flotante de 5 botones */}
      <BottomDock
        activeTab={playerExpanded ? '' : activeTab}
        onSelectTab={handleSelectTab}
        onOpenQuickAdd={() => setQuickAddOpen(true)}
      />

      {/* Ajustes del motor (Bottom Sheet) */}
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsSheet
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            health={health}
            serverUrl={serverUrl}
            onSaveServerUrl={handleSaveServerUrl}
            onUpdateEngine={handleUpdateEngine}
            updatingEngine={updatingEngine}
            onClearCache={handleClearCache}
            onChangeAutoUpdateSchedule={handleChangeAutoUpdateSchedule}
            sponsorBlock={sponsorBlock}
            onToggleSponsorBlock={() => {
              setSponsorBlock((v) => {
                showToast(!v ? 'SponsorBlock automático activado' : 'SponsorBlock desactivado');
                return !v;
              });
            }}
            sleepMinutes={sleepMinutes}
            onSelectSleepMinutes={handleSelectSleepMinutes}
            pinCode={pinCode}
            askModeOnStart={askModeOnStart}
            onOpenMotoMode={() => setMotoModeOpen(true)}
            voiceContinuousActive={voiceContinuousActive}
            nativeVoiceSupported={nativeVoiceSupported}
            onToggleAskModeOnStart={() => {
              setAskModeOnStart((v) => {
                const next = !v;
                localStorage.setItem('vidhub_ask_mode', next ? '1' : '0');
                showToast(next ? 'Preguntará Video / Música al abrir VidHub' : 'Entrará directo al último modo');
                return next;
              });
            }}
            onSavePinCode={(nextPin) => {
              setPinCode(nextPin);
              if (nextPin) {
                sessionStorage.setItem('vidhub_pin_ok', '1');
                setPinUnlocked(true);
                showToast('Bloqueo con PIN activado');
              } else {
                sessionStorage.removeItem('vidhub_pin_ok');
                showToast('Bloqueo con PIN desactivado');
              }
            }}
          />
        </Suspense>
      )}

      {/* Acción rápida (+) */}
      <QuickAddSheet
        open={quickAddOpen}
        onClose={() => setQuickAddOpen(false)}
        onPlayById={(id) => handlePlayById(id)}
        onImportPlaylist={handleImportPlaylist}
        onAddChannelByInput={handleAddChannelByInput}
        onQuickSearch={(q) => {
          setQuickSearchSeed(q);
          setActiveTab('search');
          setPlayerExpanded(false);
        }}
      />

      {/* Guardar en Colección / Añadir a la cola */}
      <CollectionPickerSheet
        video={collectionTargetVideo}
        onClose={() => setCollectionTargetVideo(null)}
        collections={collections}
        onToggleVideoInCollection={handleToggleVideoInCollection}
        onCreateCollection={handleCreateCollection}
        onAddToQueue={handleAddToQueue}
        isInQueue={Boolean(collectionTargetVideo && userQueue.some((i) => i.id === collectionTargetVideo.id))}
      />

      {/* Modo Moto XXL (Botones gigantes para guantes + Voz continua offline) */}
      {motoModeOpen && (
        <Suspense fallback={null}>
          <MotoModeOverlay
            open={motoModeOpen}
            onClose={() => setMotoModeOpen(false)}
            currentVideo={currentVideoData}
            isPlaying={playerIsPlaying}
            hasPrev={hasPrevInQueue}
            hasNext={hasNextInQueue}
            onTogglePlayPause={() => {
              if (playerIsPlaying) {
                setPauseSignal((n) => n + 1);
              } else {
                setPlaySignal((n) => n + 1);
              }
            }}
            onPlayPrev={handlePlayPrev}
            onPlayNext={handlePlayNext}
            nativeVoiceSupported={nativeVoiceSupported}
            voiceCapturing={voiceCapturing}
            voiceContinuousActive={voiceContinuousActive}
            voiceModelLoading={voiceModelLoading}
            voiceMicSource={voiceMicSource}
            alwaysUseBtMic={alwaysUseBtMic}
            voiceLiveTranscript={handsFreeLastHeard}
            onTapSpeak={triggerCaptureOnce}
            onToggleContinuous={toggleContinuousMode}
            onToggleAlwaysUseBtMic={toggleAlwaysUseBtMic}
          />
        </Suspense>
      )}

      {toastText && <div className="toast-banner">{toastText}</div>}
    </div>
  );
}
