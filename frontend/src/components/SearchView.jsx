import React, { useState, useEffect, useRef } from 'react';
import { Search as SearchIcon, Loader2, X, Mic, MicOff } from 'lucide-react';
import { CompactVideoRow } from './VideoCard';
import { extractYoutubeId, getChannelKey } from '../utils/format';

const SUB_TABS = ['Videos', 'Canales', 'Playlists'];

export default function SearchView({
  serverUrl,
  api,
  watchedMap,
  collections,
  followedChannels,
  onPlayVideo,
  onPlayById,
  onPrefetchVideo,
  onOpenCollectionPicker,
  onOpenChannel,
  onToggleFollowChannel,
  onRecordSearch,
  initialQuery = '',
  showToast,
}) {
  const [query, setQuery] = useState(initialQuery);
  const [subTab, setSubTab] = useState('Videos');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(false);
  const [searchedOnce, setSearchedOnce] = useState(false);
  const [listening, setListening] = useState(false);
  const lastExecutedRef = useRef('');
  const recognitionRef = useRef(null);

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try { recognitionRef.current.stop(); } catch {}
      }
    };
  }, []);

  const toggleVoiceSearch = () => {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      showToast('Tu navegador no soporta búsqueda por voz');
      return;
    }

    if (listening && recognitionRef.current) {
      try { recognitionRef.current.stop(); } catch {}
      setListening(false);
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = navigator.language || 'es-ES';
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;
      recognitionRef.current = rec;

      rec.onstart = () => {
        setListening(true);
        showToast('Escuchando... di el cantante o canción');
      };

      rec.onresult = (event) => {
        let transcript = '';
        let isFinal = false;
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          transcript += event.results[i][0].transcript;
          if (event.results[i].isFinal) isFinal = true;
        }
        const clean = transcript.trim();
        if (clean) {
          setQuery(clean);
          if (isFinal) {
            setListening(false);
            executeSearch(clean, subTab);
          }
        }
      };

      rec.onerror = (event) => {
        setListening(false);
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          showToast('Permiso de micrófono denegado (requiere HTTPS o flag seguro en Chrome)');
        } else if (event.error === 'no-speech') {
          showToast('No se detectó voz, intenta hablar más cerca');
        } else if (event.error !== 'aborted') {
          showToast('No se pudo activar el micrófono');
        }
      };

      rec.onend = () => {
        setListening(false);
      };

      rec.start();
    } catch {
      setListening(false);
      showToast('No se pudo iniciar la búsqueda por voz');
    }
  };

  const executeSearch = async (rawQ, activeSub = subTab) => {
    const trimmed = String(rawQ || '').trim();
    if (!trimmed) return;

    // Si pegó directamente un enlace de YouTube, abrirlo al instante
    const directId = extractYoutubeId(trimmed);
    if (directId && (trimmed.includes('http') || trimmed.includes('youtu'))) {
      onPlayById(directId);
      return;
    }

    const cacheKey = `${activeSub}::${trimmed.toLowerCase()}`;
    lastExecutedRef.current = cacheKey;
    if (onRecordSearch && trimmed.length >= 2) {
      onRecordSearch(trimmed);
    }

    setLoading(true);
    setSearchedOnce(true);
    try {
      const effectiveQuery = activeSub === 'Playlists' ? `${trimmed} mix album completo` : trimmed;
      const data = await api.search(effectiveQuery, serverUrl);
      // Evitar sobrescribir si el usuario ya lanzó una búsqueda más reciente
      if (lastExecutedRef.current === cacheKey) {
        setResults(Array.isArray(data.results) ? data.results : []);
      }
    } catch (err) {
      showToast(err.message || 'Error al buscar en YouTube');
    } finally {
      if (lastExecutedRef.current === cacheKey) {
        setLoading(false);
      }
    }
  };

  // Búsqueda inicial si viene desde el botón (+)
  useEffect(() => {
    if (initialQuery) {
      setQuery(initialQuery);
      executeSearch(initialQuery, subTab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery]);

  // Búsqueda automática al dejar de escribir (650ms) para no obligar a presionar Enter
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) return undefined;
    const cacheKey = `${subTab}::${trimmed.toLowerCase()}`;
    if (lastExecutedRef.current === cacheKey) return undefined;

    const timer = setTimeout(() => {
      executeSearch(trimmed, subTab);
    }, 650);

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, subTab]);

  const handleSubTabChange = (nextTab) => {
    setSubTab(nextTab);
    if (query.trim()) {
      executeSearch(query, nextTab);
    }
  };

  const discoveredChannels = React.useMemo(() => {
    const map = new Map();
    results.forEach((v) => {
      const key = getChannelKey(v);
      if (key && !map.has(key)) {
        map.set(key, {
          key,
          name: v.channel || key,
          sampleThumb: v.thumbnail,
        });
      }
    });
    return Array.from(map.values());
  }, [results]);

  const filteredVideos = React.useMemo(() => {
    if (subTab === 'Playlists') {
      const longForm = results.filter((v) => (v.duration || 0) >= 600);
      return longForm.length > 0 ? longForm : results;
    }
    return results;
  }, [results, subTab]);

  const isInAnyCol = (videoId) =>
    collections.some((c) => c.items.some((item) => item.id === videoId));

  const isFollowing = (key) =>
    followedChannels.some((c) => c.key.toLowerCase() === String(key).toLowerCase());

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <h2 className="section-heading">Buscar</h2>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          executeSearch(query, subTab);
        }}
      >
        <div className="search-input-shell" style={{ padding: '8px 10px 8px 16px' }}>
          <SearchIcon size={18} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              listening
                ? 'Escuchando... di el cantante o canción'
                : 'Buscar videos, cantantes o pegar enlace de YouTube...'
            }
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setResults([]);
                setSearchedOnce(false);
                lastExecutedRef.current = '';
              }}
              className="icon-action-btn"
              style={{ width: 30, height: 30 }}
              title="Limpiar"
            >
              <X size={15} />
            </button>
          )}
          <button
            type="button"
            onClick={toggleVoiceSearch}
            className="icon-action-btn"
            style={{
              width: 34,
              height: 34,
              background: listening ? 'var(--accent)' : 'var(--bg-elevated)',
              color: listening ? '#ffffff' : 'var(--text-primary)',
              flexShrink: 0,
            }}
            title={listening ? 'Detener micrófono' : 'Buscar por voz'}
            aria-label="Buscar por voz"
          >
            {listening ? <MicOff size={16} /> : <Mic size={16} />}
          </button>
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="btn-primary"
            style={{ padding: '8px 16px', fontSize: '0.8rem', flexShrink: 0 }}
          >
            {loading ? (
              <>
                <Loader2 size={14} style={{ animation: 'spin 0.9s linear infinite' }} />
                <span>Buscando...</span>
              </>
            ) : (
              'Buscar'
            )}
          </button>
        </div>
      </form>

      {/* Sub-pestañas Videos | Canales | Playlists */}
      <div className="pills-row">
        {SUB_TABS.map((tab) => (
          <button
            key={tab}
            onClick={() => handleSubTabChange(tab)}
            className={`filter-pill ${subTab === tab ? 'active' : ''}`}
          >
            {tab}
          </button>
        ))}
      </div>

      {/* Sugerencias rápidas */}
      {!searchedOnce && !loading && (
        <div
          style={{
            padding: 20,
            borderRadius: 20,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ fontSize: '0.84rem', fontWeight: 700, marginBottom: 10 }}>
            Sugerencias rápidas
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {['Ana Gabriel', 'Karol G', 'Midudev', 'Aventura', 'Lo-Fi Focus', 'Node.js'].map((term) => (
              <button
                key={term}
                onClick={() => {
                  setQuery(term);
                  executeSearch(term, subTab);
                }}
                className="btn-outline"
              >
                {term}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Estado buscando en vivo en YouTube */}
      {loading && (
        <div className="compact-list">
          <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', padding: '2px 4px' }}>
            Consultando YouTube en tiempo real con yt-dlp (tarda ~2-3 seg)...
          </div>
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="skeleton" style={{ height: 94 }} />
          ))}
        </div>
      )}

      {/* Resultados: Canales */}
      {!loading && subTab === 'Canales' && discoveredChannels.length > 0 && (
        <div className="compact-list">
          {discoveredChannels.map((ch) => {
            const followed = isFollowing(ch.key);
            return (
              <div
                key={ch.key}
                className="compact-card"
                onClick={() => onOpenChannel({ key: ch.key, name: ch.name })}
                style={{ justifyContent: 'space-between' }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 13, minWidth: 0 }}>
                  <div
                    style={{
                      width: 46,
                      height: 46,
                      borderRadius: 999,
                      background: 'var(--accent)',
                      color: '#fff',
                      fontWeight: 800,
                      fontSize: '0.92rem',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    {ch.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: '0.95rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {ch.name}
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {ch.key}
                    </div>
                  </div>
                </div>

                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleFollowChannel({ key: ch.key, name: ch.name });
                  }}
                  className={followed ? 'btn-outline' : 'btn-primary'}
                  style={{ flexShrink: 0 }}
                >
                  {followed ? 'Siguiendo' : '+ Seguir'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Resultados: Videos o Playlists */}
      {!loading && subTab !== 'Canales' && filteredVideos.length > 0 && (
        <div className="compact-list">
          {filteredVideos.map((video) => (
            <CompactVideoRow
              key={video.id}
              video={video}
              watchedPct={watchedMap[video.id] || 0}
              inAnyCollection={isInAnyCol(video.id)}
              onPlay={(v) => onPlayVideo(v, filteredVideos)}
              onPrefetch={onPrefetchVideo}
              onAction={onOpenCollectionPicker}
            />
          ))}
        </div>
      )}

      {!loading && searchedOnce && results.length === 0 && (
        <div
          style={{
            padding: 28,
            borderRadius: 20,
            textAlign: 'center',
            color: 'var(--text-secondary)',
            border: '1px solid var(--border-subtle)',
            background: 'var(--bg-surface)',
            fontSize: '0.86rem',
          }}
        >
          No se encontraron resultados para esta búsqueda.
        </div>
      )}
    </div>
  );
}
