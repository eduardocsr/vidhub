import React, { useState } from 'react';
import { Heart, Download, Pencil, Clock, ChevronRight, ChevronLeft, Trash2, FolderPlus } from 'lucide-react';
import { CompactVideoRow } from './VideoCard';
import { formatDuration } from '../utils/format';

export default function LibraryView({
  favorites,
  offlineItems,
  notes,
  history,
  collections,
  watchedMap,
  onPlayVideo,
  onPlayOfflineItem,
  onDeleteOfflineItem,
  onJumpToNote,
  onDeleteNote,
  onClearHistory,
  onOpenCollectionPicker,
  onCreateCollection,
  onDeleteCollection,
}) {
  const [subView, setSubView] = useState(null); // null | 'fav' | 'offline' | 'notes' | 'history' | 'col:<id>'
  const [creatingCol, setCreatingCol] = useState(false);
  const [newColName, setNewColName] = useState('');

  const handleCreateCol = (e) => {
    e.preventDefault();
    const trimmed = newColName.trim();
    if (!trimmed) return;
    onCreateCollection(trimmed);
    setNewColName('');
    setCreatingCol(false);
  };

  // Subvista de detalle
  if (subView) {
    let title = '';
    let items = [];
    let activeCollection = null;

    if (subView === 'fav') {
      title = 'Favoritos';
      items = favorites;
    } else if (subView === 'offline') {
      title = 'Descargas offline';
      items = offlineItems;
    } else if (subView === 'history') {
      title = 'Historial';
      items = history;
    } else if (subView.startsWith('col:')) {
      activeCollection = collections.find((c) => `col:${c.id}` === subView);
      title = activeCollection ? activeCollection.name : 'Colección';
      items = activeCollection ? activeCollection.items : [];
    } else if (subView === 'notes') {
      title = 'Notas guardadas';
    }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <button
          onClick={() => setSubView(null)}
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
          <span>Biblioteca</span>
        </button>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <h2 className="section-heading">{title}</h2>
          {subView === 'history' && history.length > 0 && (
            <button onClick={onClearHistory} className="btn-outline" style={{ fontSize: '0.76rem' }}>
              Limpiar historial
            </button>
          )}
          {activeCollection && (
            <button
              onClick={() => {
                onDeleteCollection(activeCollection.id);
                setSubView(null);
              }}
              className="btn-outline"
              style={{ fontSize: '0.76rem', color: '#ef4444' }}
            >
              Eliminar colección
            </button>
          )}
        </div>

        {/* Vista de Notas */}
        {subView === 'notes' ? (
          notes.length === 0 ? (
            <div
              style={{
                padding: 28,
                borderRadius: 20,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                textAlign: 'center',
                color: 'var(--text-secondary)',
                fontSize: '0.86rem',
              }}
            >
              Aún no tienes notas. Mientras reproduces un video o curso, pulsa <strong>Guardar nota</strong> para anotar ideas con el minuto exacto.
            </div>
          ) : (
            <div className="compact-list">
              {notes.map((note) => (
                <div
                  key={note.id}
                  onClick={() => onJumpToNote(note)}
                  className="compact-card"
                  style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ fontSize: '0.85rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {note.videoTitle}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                      <span className="badge-new tabular">{formatDuration(note.timestamp)}</span>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteNote(note.id);
                        }}
                        className="icon-action-btn"
                        style={{ width: 28, height: 28 }}
                        title="Borrar nota"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                  <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                    {note.text}
                  </p>
                </div>
              ))}
            </div>
          )
        ) : items.length === 0 ? (
          <div
            style={{
              padding: 28,
              borderRadius: 20,
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              textAlign: 'center',
              color: 'var(--text-secondary)',
              fontSize: '0.86rem',
            }}
          >
            Esta sección aún está vacía.
          </div>
        ) : (
          <div className="compact-list">
            {items.map((video) => (
              <CompactVideoRow
                key={video.id}
                video={video}
                watchedPct={watchedMap[video.id] || 0}
                onPlay={
                  subView === 'offline'
                    ? onPlayOfflineItem
                    : (v) => onPlayVideo(v, items)
                }
                actionIcon={subView === 'offline' ? 'trash' : 'plus'}
                subtitleExtra={
                  subView === 'offline'
                    ? `${video.mediaType === 'video' ? 'Video MP4' : 'Audio M4A'} · Offline`
                    : null
                }
                onAction={
                  subView === 'offline'
                    ? () => onDeleteOfflineItem(video.id)
                    : onOpenCollectionPicker
                }
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  // Vista Principal de Biblioteca (Bento 2x2 + Colecciones)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 26 }}>
      <h2 className="section-heading">Biblioteca</h2>

      {/* Bento 2x2 */}
      <div className="bento-grid">
        <button className="bento-card" onClick={() => setSubView('fav')}>
          <Heart size={20} color="var(--accent)" />
          <div>
            <div className="bento-number tabular">{favorites.length}</div>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: 3 }}>
              Favoritos
            </div>
          </div>
        </button>

        <button className="bento-card" onClick={() => setSubView('offline')}>
          <Download size={20} style={{ color: 'var(--text-secondary)' }} />
          <div>
            <div className="bento-number tabular">{offlineItems.length}</div>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: 3 }}>
              Descargas offline
            </div>
          </div>
        </button>

        <button
          className="bento-card"
          onClick={() => setSubView('notes')}
          style={{ flexDirection: 'row', alignItems: 'center' }}
        >
          <div>
            <div style={{ fontSize: '0.96rem', fontWeight: 800 }}>Notas</div>
            <div className="tabular" style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 3 }}>
              {notes.length} {notes.length === 1 ? 'guardada' : 'guardadas'}
            </div>
          </div>
          <Pencil size={17} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
        </button>

        <button
          className="bento-card"
          onClick={() => setSubView('history')}
          style={{ flexDirection: 'row', alignItems: 'center' }}
        >
          <div>
            <div style={{ fontSize: '0.96rem', fontWeight: 800 }}>Historial</div>
            <div className="tabular" style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 3 }}>
              {history.length} {history.length === 1 ? 'visto' : 'vistos'}
            </div>
          </div>
          <Clock size={17} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
        </button>
      </div>

      {/* Colecciones */}
      <div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <h3 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 800 }}>Colecciones</h3>
          <button
            onClick={() => setCreatingCol((v) => !v)}
            style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--accent)', padding: '4px 0' }}
          >
            {creatingCol ? 'Cancelar' : '+ Nueva'}
          </button>
        </div>

        {creatingCol && (
          <form onSubmit={handleCreateCol} style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
            <div className="search-input-shell" style={{ flex: 1, padding: '10px 14px', borderRadius: 14 }}>
              <FolderPlus size={16} style={{ color: 'var(--text-secondary)' }} />
              <input
                type="text"
                autoFocus
                value={newColName}
                onChange={(e) => setNewColName(e.target.value)}
                placeholder="Nombre de la colección..."
              />
            </div>
            <button type="submit" className="btn-primary" style={{ borderRadius: 14 }}>
              Guardar
            </button>
          </form>
        )}

        <div className="divided-list">
          {collections.map((col) => (
            <div
              key={col.id}
              className="divided-row"
              onClick={() => setSubView(`col:${col.id}`)}
            >
              <span style={{ fontSize: '0.94rem', fontWeight: 600 }}>{col.name}</span>
              <div
                className="tabular"
                style={{ display: 'flex', alignItems: 'center', gap: 8, color: 'var(--text-secondary)', fontSize: '0.84rem' }}
              >
                <span>{col.items.length}</span>
                <ChevronRight size={17} style={{ color: 'var(--text-muted)' }} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
