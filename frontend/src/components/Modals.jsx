import React, { useState } from 'react';
import { Link2, FolderPlus, Check, Plus, X, ListMusic } from 'lucide-react';
import { extractYoutubeId } from '../utils/format';

export function QuickAddSheet({
  open,
  onClose,
  onPlayById,
  onImportPlaylist,
  onAddChannelByInput,
  onQuickSearch,
}) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    const val = input.trim();
    if (!val) return;

    // Detectar enlace de Playlist de YouTube (youtube.com/playlist?list=...)
    if (/youtube\.com\/playlist/i.test(val) || (/[?&]list=[a-zA-Z0-9_-]{10,}/.test(val) && !/[?&]v=/.test(val))) {
      setBusy(true);
      try {
        await onImportPlaylist(val);
        setInput('');
        onClose();
      } finally {
        setBusy(false);
      }
      return;
    }

    const ytId = extractYoutubeId(val);
    if (ytId) {
      setInput('');
      onClose();
      onPlayById(ytId);
      return;
    }

    if (val.startsWith('@') || /^UC[a-zA-Z0-9_-]{16,32}$/.test(val)) {
      setBusy(true);
      try {
        await onAddChannelByInput(val);
        setInput('');
        onClose();
      } finally {
        setBusy(false);
      }
      return;
    }

    // Si escribe el nombre de un cantante o tema, ir directo al buscador
    setInput('');
    onClose();
    onQuickSearch(val);
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <h3 style={{ margin: 0, fontSize: '1.12rem', fontWeight: 800 }}>Acción rápida</h3>
          <button onClick={onClose} className="icon-action-btn"><X size={18} /></button>
        </div>

        <p style={{ margin: '0 0 14px', fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
          Pega un <strong>enlace de video o playlist de YouTube</strong>, escribe un <strong>@canal</strong> para seguirlo o busca cualquier cantante.
        </p>

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="search-input-shell">
            <Link2 size={17} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
            <input
              type="text"
              autoFocus
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Video, playlist (list=...), @canal o cantante"
            />
          </div>

          <button
            type="submit"
            disabled={busy || !input.trim()}
            className="btn-primary"
            style={{ width: '100%', borderRadius: 14, padding: '13px 16px' }}
          >
            {busy ? 'Procesando...' : 'Continuar'}
          </button>
        </form>
      </div>
    </div>
  );
}

export function CollectionPickerSheet({
  video,
  onClose,
  collections,
  onToggleVideoInCollection,
  onCreateCollection,
  onAddToQueue,
  isInQueue = false,
}) {
  const [newName, setNewName] = useState('');

  if (!video) return null;

  const handleCreate = (e) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    onCreateCollection(trimmed, video);
    setNewName('');
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
          <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800 }}>Guardar en Colección</h3>
          <button onClick={onClose} className="icon-action-btn"><X size={18} /></button>
        </div>
        <p
          style={{
            margin: '0 0 16px',
            fontSize: '0.8rem',
            color: 'var(--text-secondary)',
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {video.title}
        </p>

        {/* Acción rápida: Añadir a la cola dinámica */}
        {onAddToQueue && (
          <button
            onClick={() => {
              onAddToQueue(video);
              onClose();
            }}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '13px 16px',
              borderRadius: 16,
              marginBottom: 14,
              background: isInQueue ? 'var(--success-soft)' : 'var(--bg-elevated)',
              border: `1px solid ${isInQueue ? 'var(--success)' : 'var(--border-strong)'}`,
              textAlign: 'left',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <ListMusic size={18} style={{ color: isInQueue ? 'var(--success)' : 'var(--accent)' }} />
              <div>
                <div style={{ fontSize: '0.9rem', fontWeight: 700 }}>
                  {isInQueue ? 'Ya está en tu cola' : 'Añadir a la cola'}
                </div>
                <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)' }}>
                  Sonará automáticamente después de la actual
                </div>
              </div>
            </div>
            <Plus size={17} style={{ color: isInQueue ? 'var(--success)' : 'var(--text-primary)' }} />
          </button>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 18 }}>
          {collections.map((col) => {
            const exists = col.items.some((i) => i.id === video.id);
            return (
              <button
                key={col.id}
                onClick={() => onToggleVideoInCollection(col.id, video)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '13px 16px',
                  borderRadius: 16,
                  background: exists ? 'var(--accent-soft)' : 'var(--bg-surface)',
                  border: `1px solid ${exists ? 'var(--accent)' : 'var(--border-subtle)'}`,
                  textAlign: 'left',
                }}
              >
                <div>
                  <div style={{ fontSize: '0.9rem', fontWeight: 700 }}>{col.name}</div>
                  <div className="tabular" style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                    {col.items.length} videos
                  </div>
                </div>
                <span
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 999,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: exists ? 'var(--accent)' : 'var(--bg-elevated)',
                    color: exists ? '#fff' : 'var(--text-secondary)',
                  }}
                >
                  {exists ? <Check size={14} /> : <Plus size={14} />}
                </span>
              </button>
            );
          })}
        </div>

        <form onSubmit={handleCreate} style={{ display: 'flex', gap: 8 }}>
          <div className="search-input-shell" style={{ flex: 1, padding: '10px 14px', borderRadius: 14 }}>
            <FolderPlus size={16} style={{ color: 'var(--text-secondary)' }} />
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Nueva colección (ej. Mis Canciones)"
            />
          </div>
          <button
            type="submit"
            disabled={!newName.trim()}
            className="btn-primary"
            style={{ borderRadius: 14, padding: '0 16px' }}
          >
            Crear
          </button>
        </form>
      </div>
    </div>
  );
}
