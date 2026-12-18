import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Film, Radio, HardDrive, Search as SearchIcon, Play, Heart, ListPlus, Loader2, RefreshCw } from 'lucide-react';
import { formatDuration } from '../utils/format';

const MOVIE_GENRES = [
  { label: 'Destacadas', query: 'pelicula completa en español latino HD' },
  { label: 'Acción', query: 'pelicula completa accion español latino' },
  { label: 'Terror', query: 'pelicula completa terror suspenso español latino' },
  { label: 'Comedia', query: 'pelicula completa comedia español latino' },
  { label: 'Ciencia Ficción', query: 'pelicula completa ciencia ficcion español latino' },
  { label: 'Anime', query: 'pelicula anime completa español latino' },
  { label: 'Documentales', query: 'documental completo español HD historia ciencia' },
  { label: 'Clásicos', query: 'pelicula clasica completa español cine oro' },
];

export default function CinemaView({
  serverUrl,
  api,
  watchedMap = {},
  favorites = [],
  onPlayMovie,
  onPrefetchVideo,
  onPlayLiveTv,
  onPlayLocalMovie,
  onToggleFavorite,
  onOpenCollectionPicker,
  showToast,
}) {
  const [section, setSection] = useState('movies'); // 'movies' | 'tv' | 'local'
  const [genre, setGenre] = useState('Destacadas');
  const [movies, setMovies] = useState([]);
  const [loadingMovies, setLoadingMovies] = useState(false);
  const moviesCacheRef = useRef({});

  // Estado TV en Vivo (.m3u)
  const [m3uUrl, setM3uUrl] = useState(() => localStorage.getItem('vidhub_iptv_url') || '');
  const [tvChannels, setTvChannels] = useState([]);
  const [tvGroups, setTvGroups] = useState([]);
  const [selectedTvGroup, setSelectedTvGroup] = useState('Todos');
  const [tvSearch, setTvSearch] = useState('');
  const [loadingTv, setLoadingTv] = useState(false);
  const [tvLoadedOnce, setTvLoadedOnce] = useState(false);

  // Estado Películas locales del Xiaomi
  const [localMovies, setLocalMovies] = useState([]);
  const [localFolder, setLocalFolder] = useState('');
  const [loadingLocal, setLoadingLocal] = useState(false);

  // Cargar películas por género
  useEffect(() => {
    if (section !== 'movies') return undefined;
    const found = MOVIE_GENRES.find((g) => g.label === genre) || MOVIE_GENRES[0];
    const cacheKey = `${serverUrl}::${found.query}`;
    if (moviesCacheRef.current[cacheKey]) {
      setMovies(moviesCacheRef.current[cacheKey]);
      return undefined;
    }

    let cancelled = false;
    setLoadingMovies(true);
    api
      .search(found.query, serverUrl)
      .then((res) => {
        if (cancelled) return;
        const raw = Array.isArray(res.results) ? res.results : [];
        // Priorizar películas/documentales reales (>= 35 min) para filtrar tráilers cortos
        const fullLength = raw.filter((v) => (v.duration || 0) >= 2100);
        const list = fullLength.length >= 4 ? fullLength : raw;
        moviesCacheRef.current[cacheKey] = list;
        setMovies(list);
      })
      .catch(() => {
        if (!cancelled) setMovies([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingMovies(false);
      });

    return () => {
      cancelled = true;
    };
  }, [section, genre, serverUrl, api]);

  // Cargar canales IPTV (.m3u)
  const loadIptvList = async (targetUrl = m3uUrl) => {
    setLoadingTv(true);
    setTvLoadedOnce(true);
    try {
      const res = await api.getIptv(targetUrl.trim(), serverUrl);
      setTvChannels(Array.isArray(res.channels) ? res.channels : []);
      setTvGroups(Array.isArray(res.groups) ? res.groups : []);
      setSelectedTvGroup('Todos');
      if (targetUrl.trim()) {
        localStorage.setItem('vidhub_iptv_url', targetUrl.trim());
      }
      if (res.count === 0) {
        showToast('La lista .m3u no contenía canales válidos');
      }
    } catch (err) {
      showToast(err.message || 'No se pudo cargar la lista de TV en vivo');
    } finally {
      setLoadingTv(false);
    }
  };

  useEffect(() => {
    if (section === 'tv' && !tvLoadedOnce) {
      loadIptvList(m3uUrl);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  // Cargar películas locales del Xiaomi
  const loadLocalMovies = async () => {
    setLoadingLocal(true);
    try {
      const res = await api.getLocalMovies(serverUrl);
      setLocalMovies(Array.isArray(res.movies) ? res.movies : []);
      setLocalFolder(res.folder || '~/storage/movies');
    } catch {
      setLocalMovies([]);
    } finally {
      setLoadingLocal(false);
    }
  };

  useEffect(() => {
    if (section === 'local') {
      loadLocalMovies();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section, serverUrl]);

  const filteredTvChannels = useMemo(() => {
    const q = tvSearch.trim().toLowerCase();
    return tvChannels.filter((ch) => {
      const matchGroup = selectedTvGroup === 'Todos' || ch.group === selectedTvGroup;
      const matchSearch = !q || ch.name.toLowerCase().includes(q) || ch.group.toLowerCase().includes(q);
      return matchGroup && matchSearch;
    });
  }, [tvChannels, selectedTvGroup, tvSearch]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {/* Selector superior limpio: Películas | TV en Vivo | Mis Archivos */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          padding: 4,
          borderRadius: 18,
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-subtle)',
          gap: 4,
        }}
      >
        {[
          { id: 'movies', label: 'Películas', icon: Film },
          { id: 'tv', label: 'TV en Vivo', icon: Radio },
          { id: 'local', label: 'Mi Xiaomi', icon: HardDrive },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = section === tab.id;
          return (
            <button
              key={tab.id}
              onClick={() => setSection(tab.id)}
              style={{
                padding: '10px 8px',
                borderRadius: 14,
                fontSize: '0.8rem',
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                background: active ? 'var(--accent)' : 'transparent',
                color: active ? '#ffffff' : 'var(--text-secondary)',
                transition: 'all 0.18s ease',
              }}
            >
              <Icon size={15} />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* SECCIÓN 1: PELÍCULAS POR GÉNERO */}
      {section === 'movies' && (
        <div>
          <div className="pills-row">
            {MOVIE_GENRES.map((g) => (
              <button
                key={g.label}
                onClick={() => setGenre(g.label)}
                className={`filter-pill ${genre === g.label ? 'active' : ''}`}
              >
                {g.label}
              </button>
            ))}
          </div>

          {loadingMovies && (
            <div className="cinema-grid">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <div key={n} className="skeleton" style={{ aspectRatio: '2/3', borderRadius: 18 }} />
              ))}
            </div>
          )}

          {!loadingMovies && movies.length > 0 && (
            <div className="cinema-grid">
              {movies.map((movie) => {
                const isFav = favorites.some((f) => f.id === movie.id);
                const watchedPct = watchedMap[movie.id] || 0;
                return (
                  <article
                    key={movie.id}
                    className="poster-card"
                    onPointerDown={() => onPrefetchVideo && onPrefetchVideo(movie)}
                    onClick={() => onPlayMovie(movie, movies)}
                  >
                    <div className="poster-frame">
                      {movie.thumbnail && (
                        <img src={movie.thumbnail} alt={movie.title} className="poster-img" loading="lazy" />
                      )}
                      <div className="poster-gradient">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                          <span
                            className="tabular"
                            style={{
                              padding: '2px 7px',
                              borderRadius: 6,
                              background: 'rgba(225, 29, 72, 0.9)',
                              color: '#ffffff',
                              fontSize: '0.68rem',
                              fontWeight: 800,
                            }}
                          >
                            {formatDuration(movie.duration)}
                          </span>
                          <div style={{ display: 'flex', gap: 4 }}>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleFavorite(movie);
                              }}
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 999,
                                background: 'rgba(9,9,12,0.72)',
                                color: isFav ? 'var(--accent)' : '#ffffff',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                              title="Favorito"
                            >
                              <Heart size={13} fill={isFav ? 'currentColor' : 'none'} />
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                onOpenCollectionPicker(movie);
                              }}
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 999,
                                background: 'rgba(9,9,12,0.72)',
                                color: '#ffffff',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                              title="Guardar en Colección"
                            >
                              <ListPlus size={14} />
                            </button>
                          </div>
                        </div>

                        <h3
                          style={{
                            margin: 0,
                            color: '#ffffff',
                            fontSize: '0.84rem',
                            fontWeight: 800,
                            lineHeight: 1.3,
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                          }}
                        >
                          {movie.title}
                        </h3>
                        <div
                          style={{
                            marginTop: 3,
                            fontSize: '0.72rem',
                            color: 'rgba(255,255,255,0.72)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {movie.channel}
                        </div>
                      </div>

                      {watchedPct > 0 && (
                        <div className="watched-bar-track">
                          <div className="watched-bar-fill" style={{ width: `${Math.min(100, watchedPct)}%` }} />
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECCIÓN 2: TV EN VIVO (.m3u / IPTV LEGAL) */}
      {section === 'tv' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* URL de lista .m3u personalizable */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadIptvList(m3uUrl);
            }}
            style={{ display: 'flex', gap: 8 }}
          >
            <div className="search-input-shell" style={{ flex: 1, padding: '10px 14px', borderRadius: 16 }}>
              <Radio size={16} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <input
                type="text"
                value={m3uUrl}
                onChange={(e) => setM3uUrl(e.target.value)}
                placeholder="Lista .m3u (vacío = TV abierta en español)"
              />
            </div>
            <button type="submit" disabled={loadingTv} className="btn-primary" style={{ borderRadius: 16 }}>
              {loadingTv ? <Loader2 size={15} style={{ animation: 'spin 1s linear infinite' }} /> : 'Cargar'}
            </button>
          </form>

          {/* Buscador de canales */}
          {tvChannels.length > 0 && (
            <div className="search-input-shell" style={{ padding: '10px 14px', borderRadius: 16 }}>
              <SearchIcon size={16} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
              <input
                type="text"
                value={tvSearch}
                onChange={(e) => setTvSearch(e.target.value)}
                placeholder={`Filtrar entre ${tvChannels.length} canales en vivo...`}
              />
            </div>
          )}

          {/* Categorías IPTV */}
          {tvGroups.length > 0 && (
            <div className="pills-row">
              {['Todos', ...tvGroups.slice(0, 14)].map((grp) => (
                <button
                  key={grp}
                  onClick={() => setSelectedTvGroup(grp)}
                  className={`filter-pill ${selectedTvGroup === grp ? 'active' : ''}`}
                >
                  {grp}
                </button>
              ))}
            </div>
          )}

          {loadingTv && (
            <div className="tv-grid">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <div key={n} className="skeleton" style={{ height: 74 }} />
              ))}
            </div>
          )}

          {!loadingTv && filteredTvChannels.length > 0 && (
            <div className="tv-grid">
              {filteredTvChannels.slice(0, 60).map((ch) => (
                <div
                  key={ch.id}
                  onClick={() => onPlayLiveTv(ch)}
                  className="compact-card"
                  style={{ justifyContent: 'space-between', padding: '12px 14px' }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                    {ch.logo ? (
                      <img
                        src={ch.logo}
                        alt={ch.name}
                        loading="lazy"
                        onError={(e) => { e.currentTarget.style.display = 'none'; }}
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 12,
                          objectFit: 'contain',
                          background: 'var(--bg-elevated)',
                          padding: 4,
                          flexShrink: 0,
                        }}
                      />
                    ) : (
                      <div
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: 12,
                          background: 'var(--accent-soft)',
                          color: 'var(--accent)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 800,
                          fontSize: '0.82rem',
                          flexShrink: 0,
                        }}
                      >
                        TV
                      </div>
                    )}
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '0.88rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {ch.name}
                      </div>
                      <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ color: '#ef4444', fontWeight: 800 }}>● EN VIVO</span>
                        <span>· {ch.group}</span>
                      </div>
                    </div>
                  </div>
                  <span
                    className="circle-icon-btn"
                    style={{ width: 34, height: 34, background: 'var(--accent)', color: '#fff', border: 'none', flexShrink: 0 }}
                  >
                    <Play size={14} fill="#ffffff" />
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SECCIÓN 3: PELÍCULAS LOCALES DEL XIAOMI */}
      {section === 'local' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div style={{ fontSize: '0.96rem', fontWeight: 800 }}>Películas en tu Xiaomi</div>
              <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                Carpeta: <code>{localFolder || '~/storage/movies'}</code>
              </div>
            </div>
            <button onClick={loadLocalMovies} className="btn-outline">
              <RefreshCw size={14} />
              <span>Actualizar</span>
            </button>
          </div>

          {loadingLocal && <div className="skeleton" style={{ height: 100 }} />}

          {!loadingLocal && localMovies.length === 0 && (
            <div
              style={{
                padding: 26,
                borderRadius: 20,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                textAlign: 'center',
                color: 'var(--text-secondary)',
                fontSize: '0.84rem',
                lineHeight: 1.6,
              }}
            >
              No hay archivos de video en la carpeta de películas de tu Xiaomi todavía.
              <br />
              Copia cualquier <strong>.mp4</strong>, <strong>.mkv</strong> o <strong>.webm</strong> en la carpeta <strong>Movies</strong> de tu Xiaomi (tras ejecutar <code>termux-setup-storage</code>) y aparecerán aquí listas para ver en tu S26 Ultra.
            </div>
          )}

          {!loadingLocal && localMovies.length > 0 && (
            <div className="compact-list">
              {localMovies.map((m) => (
                <div
                  key={m.id}
                  onClick={() => onPlayLocalMovie(m)}
                  className="compact-card"
                  style={{ justifyContent: 'space-between' }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                    <div
                      style={{
                        width: 48,
                        height: 48,
                        borderRadius: 14,
                        background: 'var(--accent-soft)',
                        color: 'var(--accent)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: 800,
                        fontSize: '0.78rem',
                        flexShrink: 0,
                      }}
                    >
                      {m.ext}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: '0.92rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {m.title}
                      </div>
                      <div className="tabular" style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                        Archivo local · {m.sizeMb} MB
                      </div>
                    </div>
                  </div>
                  <span
                    className="circle-icon-btn"
                    style={{ width: 36, height: 36, background: 'var(--accent)', color: '#fff', border: 'none', flexShrink: 0 }}
                  >
                    <Play size={15} fill="#ffffff" />
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
