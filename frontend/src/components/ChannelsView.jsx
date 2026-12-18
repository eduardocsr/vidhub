import React, { useState, useEffect } from 'react';
import { ChevronRight, ChevronLeft } from 'lucide-react';
import { CompactVideoRow } from './VideoCard';
import { formatCompactCount } from '../utils/format';

const AVATAR_PALETTE = ['#e11d48', '#0284c7', '#4f46e5', '#0d9488', '#d97706', '#7c3aed'];

function pickColor(str) {
  let hash = 0;
  for (let i = 0; i < String(str).length; i += 1) {
    hash = String(str).charCodeAt(i) + ((hash << 5) - hash);
  }
  return AVATAR_PALETTE[Math.abs(hash) % AVATAR_PALETTE.length];
}

export default function ChannelsView({
  serverUrl,
  api,
  followedChannels,
  selectedChannel,
  onSelectChannel,
  onToggleFollowChannel,
  onOpenAddModal,
  watchedMap,
  collections,
  onPlayVideo,
  onPrefetchVideo,
  onOpenCollectionPicker,
  onCacheChannelMeta,
  showToast,
}) {
  const [channelFeed, setChannelFeed] = useState(null);
  const [loadingFeed, setLoadingFeed] = useState(false);
  const [onlyNew, setOnlyNew] = useState(false);

  useEffect(() => {
    if (!selectedChannel?.key) {
      setChannelFeed(null);
      return;
    }

    let cancelled = false;
    setLoadingFeed(true);
    setOnlyNew(false);

    api
      .getChannel(selectedChannel.key, serverUrl)
      .then((data) => {
        if (cancelled) return;
        setChannelFeed(data);
        if (onCacheChannelMeta) {
          onCacheChannelMeta({
            key: selectedChannel.key,
            name: data.channel || selectedChannel.name,
            handleDisplay: data.handle || selectedChannel.key,
            subscriberCount: data.subscriberCount || null,
            avatar: data.avatar || null,
            videoIds: (data.videos || []).map((v) => v.id),
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          showToast(err.message || 'No se pudo cargar el canal');
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingFeed(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedChannel?.key, serverUrl]);

  const isFollowing = (key) =>
    followedChannels.some((c) => c.key.toLowerCase() === String(key).toLowerCase());

  const isInAnyCol = (videoId) =>
    collections.some((c) => c.items.some((item) => item.id === videoId));

  // Subvista: Detalle de un canal ("< Canales" + "Solo nuevos")
  if (selectedChannel) {
    const displayName = channelFeed?.channel || selectedChannel.name || selectedChannel.key;
    const subs = formatCompactCount(channelFeed?.subscriberCount || selectedChannel.subscriberCount);
    const handleText = channelFeed?.handle || selectedChannel.handleDisplay || selectedChannel.key;
    const avatarUrl = channelFeed?.avatar || selectedChannel.avatar;
    const followed = isFollowing(selectedChannel.key);

    const allVideos = channelFeed?.videos || [];
    const displayedVideos = onlyNew
      ? allVideos.filter((v) => !(watchedMap[v.id] > 15))
      : allVideos;

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <button
          onClick={() => onSelectChannel(null)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: 0,
            fontSize: '0.84rem',
            fontWeight: 600,
            color: 'var(--text-secondary)',
            alignSelf: 'flex-start',
          }}
        >
          <ChevronLeft size={17} />
          <span>Canales</span>
        </button>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 14,
            paddingBottom: 18,
            borderBottom: '1px solid var(--border-subtle)',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
            {avatarUrl ? (
              <img
                src={avatarUrl}
                alt={displayName}
                style={{ width: 56, height: 56, borderRadius: 999, objectFit: 'cover', flexShrink: 0 }}
              />
            ) : (
              <div
                style={{
                  width: 56,
                  height: 56,
                  borderRadius: 999,
                  background: pickColor(displayName),
                  color: '#fff',
                  fontWeight: 800,
                  fontSize: '1.05rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                {displayName.slice(0, 2).toUpperCase()}
              </div>
            )}

            <div style={{ minWidth: 0 }}>
              <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {displayName}
              </h2>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: 3 }}>
                {handleText}
                {subs ? ` · ${subs}` : ''}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              onClick={() => setOnlyNew((v) => !v)}
              className={`btn-outline ${onlyNew ? 'active' : ''}`}
            >
              Solo nuevos
            </button>
            <button
              onClick={() =>
                onToggleFollowChannel({
                  key: selectedChannel.key,
                  name: displayName,
                  handleDisplay: handleText,
                  subscriberCount: channelFeed?.subscriberCount,
                  avatar: avatarUrl,
                })
              }
              className={followed ? 'btn-outline' : 'btn-primary'}
            >
              {followed ? 'Siguiendo' : '+ Seguir'}
            </button>
          </div>
        </div>

        {loadingFeed && (
          <div className="compact-list">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="skeleton" style={{ height: 94 }} />
            ))}
          </div>
        )}

        {!loadingFeed && displayedVideos.length > 0 && (
          <div className="compact-list">
            {displayedVideos.map((video) => (
              <CompactVideoRow
                key={video.id}
                video={video}
                watchedPct={watchedMap[video.id] || 0}
                inAnyCollection={isInAnyCol(video.id)}
                onPlay={(v) => onPlayVideo(v, displayedVideos)}
                onPrefetch={onPrefetchVideo}
                onAction={onOpenCollectionPicker}
              />
            ))}
          </div>
        )}

        {!loadingFeed && displayedVideos.length === 0 && (
          <div
            style={{
              padding: 28,
              borderRadius: 20,
              textAlign: 'center',
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
              fontSize: '0.86rem',
            }}
          >
            {onlyNew ? 'Estás al día: no hay videos sin ver en este canal.' : 'No se encontraron videos recientes.'}
          </div>
        )}
      </div>
    );
  }

  // Vista Principal: Lista de Canales Suscritos
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <h2 className="section-heading">Canales</h2>
        <button onClick={onOpenAddModal} className="btn-primary">
          + Agregar canal
        </button>
      </div>

      {followedChannels.length === 0 ? (
        <div
          style={{
            padding: 32,
            borderRadius: 22,
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-subtle)',
            textAlign: 'center',
            color: 'var(--text-secondary)',
            fontSize: '0.88rem',
            lineHeight: 1.6,
          }}
        >
          Aún no sigues ningún canal. Busca cualquier cantante o creador y pulsa <strong>+ Seguir</strong> con un solo toque.
        </div>
      ) : (
        <div className="divided-list">
          {followedChannels.map((ch) => {
            const subs = formatCompactCount(ch.subscriberCount);
            const knownIds = Array.isArray(ch.videoIds) ? ch.videoIds : [];
            const unwatchedCount = knownIds.length
              ? knownIds.filter((id) => !(watchedMap[id] > 15)).length
              : ch.newCount || 0;

            return (
              <div
                key={ch.key}
                className="divided-row"
                onClick={() => onSelectChannel(ch)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
                  {ch.avatar ? (
                    <img
                      src={ch.avatar}
                      alt={ch.name}
                      style={{ width: 48, height: 48, borderRadius: 999, objectFit: 'cover', flexShrink: 0 }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 48,
                        height: 48,
                        borderRadius: 999,
                        background: pickColor(ch.name),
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
                  )}

                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '0.96rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {ch.name}
                    </div>
                    <div style={{ fontSize: '0.79rem', color: 'var(--text-secondary)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {ch.handleDisplay || ch.key}
                      {subs ? ` · ${subs}` : ''}
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
                  {unwatchedCount > 0 && (
                    <span className="badge-new tabular">
                      {unwatchedCount} {unwatchedCount === 1 ? 'nuevo' : 'nuevos'}
                    </span>
                  )}
                  <ChevronRight size={18} style={{ color: 'var(--text-muted)' }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
