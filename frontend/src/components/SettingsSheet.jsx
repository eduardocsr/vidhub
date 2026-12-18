import React, { useState, useEffect } from 'react';
import { RefreshCw } from 'lucide-react';

const SLEEP_OPTIONS = [
  { label: 'Off', minutes: 0 },
  { label: '15 min', minutes: 15 },
  { label: '30 min', minutes: 30 },
  { label: '60 min', minutes: 60 },
];

export default function SettingsSheet({
  open,
  onClose,
  health,
  serverUrl,
  onSaveServerUrl,
  onUpdateEngine,
  updatingEngine,
  sponsorBlock,
  onToggleSponsorBlock,
  sleepMinutes,
  onSelectSleepMinutes,
}) {
  const [urlDraft, setUrlDraft] = useState(serverUrl);

  useEffect(() => {
    setUrlDraft(serverUrl);
  }, [serverUrl, open]);

  if (!open) return null;

  const isConnected = health?.status === 'ok';

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />

        {/* Cabecera Ajustes del motor */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
          <h2 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 800 }}>Ajustes del motor</h2>
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 7,
              padding: '6px 13px',
              borderRadius: 999,
              fontSize: '0.77rem',
              fontWeight: 700,
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <span className={`status-dot ${isConnected ? '' : 'offline'}`} />
            {isConnected ? 'Conectado' : 'Sin conexión'}
          </span>
        </div>

        {/* Tarjeta del motor local / Tailscale */}
        <div
          style={{
            padding: 18,
            borderRadius: 22,
            background: 'var(--bg-base)',
            border: '1px solid var(--border-subtle)',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            marginBottom: 20,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.84rem' }}>
            <span style={{ color: 'var(--text-secondary)' }}>Motor local</span>
            <strong className="tabular" style={{ fontWeight: 800 }}>
              {health?.ytdlpVersion ? `yt-dlp ${health.ytdlpVersion}` : 'No detectado'}
            </strong>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', color: 'var(--text-secondary)', marginBottom: 7 }}>
              URL del servidor (Wi-Fi / Tailscale)
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                value={urlDraft}
                onChange={(e) => setUrlDraft(e.target.value)}
                onBlur={() => {
                  if (urlDraft.trim() && urlDraft.trim() !== serverUrl) {
                    onSaveServerUrl(urlDraft.trim());
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && urlDraft.trim()) {
                    onSaveServerUrl(urlDraft.trim());
                  }
                }}
                placeholder="http://100.x.x.x:3001"
                style={{
                  width: '100%',
                  padding: '11px 14px',
                  borderRadius: 14,
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                  fontSize: '0.9rem',
                  fontWeight: 700,
                  outline: 'none',
                }}
              />
            </div>
          </div>

          <button
            className="btn-primary"
            onClick={onUpdateEngine}
            disabled={updatingEngine}
            style={{ width: '100%', borderRadius: 14, padding: '13px 16px', fontSize: '0.88rem' }}
          >
            {updatingEngine && <RefreshCw size={16} className="spin" />}
            {updatingEngine ? 'Actualizando motor (pip)...' : 'Actualizar motor (yt-dlp)'}
          </button>
        </div>

        {/* SponsorBlock automático */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            paddingBottom: 18,
            marginBottom: 18,
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div>
            <div style={{ fontSize: '0.93rem', fontWeight: 700 }}>SponsorBlock automático</div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 2 }}>
              Salta patrocinios e intros largas
            </div>
          </div>
          <button
            onClick={onToggleSponsorBlock}
            className={`ios-switch ${sponsorBlock ? 'on' : ''}`}
            aria-pressed={sponsorBlock}
          >
            <span className="ios-switch-knob" />
          </button>
        </div>

        {/* Temporizador de apagado */}
        <div>
          <div style={{ fontSize: '0.93rem', fontWeight: 700, marginBottom: 11 }}>
            Temporizador de apagado
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
            {SLEEP_OPTIONS.map((opt) => {
              const active = sleepMinutes === opt.minutes;
              return (
                <button
                  key={opt.label}
                  onClick={() => onSelectSleepMinutes(opt.minutes)}
                  className={`filter-pill ${active ? 'active' : ''}`}
                  style={{ borderRadius: 14, padding: '11px 6px', textAlign: 'center' }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
