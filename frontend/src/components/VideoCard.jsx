import React from 'react';
import { Heart, ListPlus, Plus, Check, Trash2 } from 'lucide-react';
import { formatDuration, formatCompactCount, getChannelKey } from '../utils/format';

export function VideoCard({
  video,
  watchedPct = 0,
  isFavorite = false,
  inAnyCollection = false,
  onPlay,
  onToggleFavorite,
  onOpenCollectionPicker,
  onOpenChannel,
}) {
  const views = formatCompactCount(video.viewCount);
  const chKey = getChannelKey(video);

  return (
    <article className="video-card" onClick={() => onPlay(video)}>
      <div className="thumb-wrap">
        {video.thumbnail ? (
          <img
            src={video.thumbnail}
            alt={video.title}
            className="thumb-img"
            loading="lazy"
          />
        ) : (
          <div style={{ width: '100%', height: '100%', background: 'var(--bg-elevated)' }} />
        )}
        <span className="duration-badge tabular">{formatDuration(video.duration)}</span>
        {watchedPct > 0 && (
          <div className="watched-bar-track">
            <div className="watched-bar-fill" style={{ width: `${Math.min(100, watchedPct)}%` }} />
          </div>
        )}
      </div>

      <div className="card-meta-row">
        <div style={{ minWidth: 0, flex: 1 }}>
          <h3 className="card-title">{video.title}</h3>
          <div className="card-subline">
            <button
              className="channel-link-btn"
              onClick={(e) => {
                e.stopPropagation();
                if (onOpenChannel && chKey) {
                  onOpenChannel({
                    key: chKey,
                    name: video.channel,
                  });
                }
              }}
              title={chKey ? `Ver canal ${video.channel}` : video.channel}
            >
              {video.channel}
            </button>
            {views && <span>· {views} vistas</span>}
          </div>
        </div>

        <div className="card-actions">
          <button
            className={`icon-action-btn ${isFavorite ? 'active-heart' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleFavorite(video);
            }}
            title={isFavorite ? 'Quitar de Favoritos' : 'Guardar en Favoritos'}
          >
            <Heart size={17} fill={isFavorite ? 'currentColor' : 'none'} />
          </button>
          <button
            className="icon-action-btn"
            style={inAnyCollection ? { color: 'var(--success)' } : undefined}
            onClick={(e) => {
              e.stopPropagation();
              onOpenCollectionPicker(video);
            }}
            title="Guardar en Colección"
          >
            <ListPlus size={18} />
          </button>
        </div>
      </div>
    </article>
  );
}

export function CompactVideoRow({
  video,
  watchedPct = 0,
  inAnyCollection = false,
  onPlay,
  onAction,
  actionIcon = 'plus',
  subtitleExtra = null,
}) {
  return (
    <div className="compact-card" onClick={() => onPlay(video)}>
      <div className="compact-thumb">
        {video.thumbnail && <img src={video.thumbnail} alt={video.title} loading="lazy" />}
        {watchedPct > 0 && (
          <div className="watched-bar-track">
            <div className="watched-bar-fill" style={{ width: `${Math.min(100, watchedPct)}%` }} />
          </div>
        )}
      </div>

      <div style={{ flex: 1, minWidth: 0 }}>
        <h4
          style={{
            margin: 0,
            fontSize: '0.9rem',
            fontWeight: 700,
            lineHeight: 1.35,
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
          }}
        >
          {video.title}
        </h4>
        <div
          className="tabular"
          style={{
            marginTop: 5,
            fontSize: '0.78rem',
            color: 'var(--text-secondary)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {video.channel} · {formatDuration(video.duration)}
          {subtitleExtra ? ` · ${subtitleExtra}` : ''}
        </div>
      </div>

      {onAction && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            onAction(video);
          }}
          className="circle-icon-btn"
          style={{
            width: 38,
            height: 38,
            flexShrink: 0,
            color: actionIcon === 'trash' ? '#ef4444' : inAnyCollection ? 'var(--success)' : 'var(--text-primary)',
          }}
          title={actionIcon === 'trash' ? 'Eliminar' : 'Guardar en Colección'}
        >
          {actionIcon === 'trash' ? (
            <Trash2 size={16} />
          ) : inAnyCollection ? (
            <Check size={17} />
          ) : (
            <Plus size={18} />
          )}
        </button>
      )}
    </div>
  );
}
