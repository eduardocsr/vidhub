import React, { useState, useEffect } from 'react';
import { RefreshCw, Trash2, Lock, Bike } from 'lucide-react';

function formatUptime(sec) {
  if (!sec || sec < 60) return `${sec || 0}s`;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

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
  onClearCache,
  onChangeAutoUpdateSchedule,
  sponsorBlock,
  onToggleSponsorBlock,
  sleepMinutes,
  onSelectSleepMinutes,
  pinCode,
  onSavePinCode,
  askModeOnStart,
  onToggleAskModeOnStart,
  onOpenMotoMode,
  voiceContinuousActive = false,
  nativeVoiceSupported = false,
}) {
  const [urlDraft, setUrlDraft] = useState(serverUrl);
  const [pinDraft, setPinDraft] = useState('');
  const [editingPin, setEditingPin] = useState(false);

  useEffect(() => {
    setUrlDraft(serverUrl);
    setEditingPin(false);
    setPinDraft('');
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

          {isConnected && (
            <div
              className="tabular"
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, 1fr)',
                gap: 8,
                padding: '10px 12px',
                borderRadius: 14,
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                fontSize: '0.74rem',
                textAlign: 'center',
              }}
            >
              <div>
                <div style={{ color: 'var(--text-secondary)' }}>Activo</div>
                <strong style={{ fontSize: '0.84rem' }}>{formatUptime(health.uptime)}</strong>
              </div>
              <div>
                <div style={{ color: 'var(--text-secondary)' }}>RAM</div>
                <strong style={{ fontSize: '0.84rem' }}>{health.memoryMb ? `${health.memoryMb} MB` : '--'}</strong>
              </div>
              <div>
                <div style={{ color: 'var(--text-secondary)' }}>Caché</div>
                <strong style={{ fontSize: '0.84rem' }}>{health.cachedVideos ?? 0} vids</strong>
              </div>
            </div>
          )}

          {isConnected && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '0.78rem' }}>
              <span style={{ color: 'var(--text-secondary)' }}>Motor HD (FFmpeg 720p/1080p)</span>
              <strong style={{ color: health.ffmpegAvailable ? 'var(--success)' : 'var(--text-muted)' }}>
                {health.ffmpegAvailable ? 'Activo (-c copy)' : 'Instalar: pkg install ffmpeg'}
              </strong>
            </div>
          )}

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

          <div style={{ display: 'flex', gap: 8 }}>
            <button
              className="btn-primary"
              onClick={onUpdateEngine}
              disabled={updatingEngine}
              style={{ flex: 1, borderRadius: 14, padding: '12px 14px', fontSize: '0.85rem' }}
            >
              {updatingEngine && <RefreshCw size={15} style={{ animation: 'spin 1s linear infinite' }} />}
              {updatingEngine ? 'Actualizando...' : 'Actualizar yt-dlp'}
            </button>
            <button
              className="btn-outline"
              onClick={onClearCache}
              style={{ borderRadius: 14, padding: '12px 13px' }}
              title="Limpiar caché de streams en el servidor"
            >
              <Trash2 size={15} />
              <span>Caché</span>
            </button>
          </div>
        </div>

        {/* Modo Moto XXL + Voz Continua */}
        {onOpenMotoMode && (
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
              <div style={{ fontSize: '0.93rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Bike size={16} style={{ color: 'var(--accent)' }} />
                <span>Modo Moto (Botones XXL + Voz)</span>
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                {nativeVoiceSupported
                  ? voiceContinuousActive
                    ? 'Voz offline 24/7 activa · Pantalla despierta para guantes'
                    : 'Botones gigantes y voz offline sin pausar la música'
                  : 'Pantalla de alto contraste y botones gigantes para guantes'}
              </div>
            </div>
            <button
              onClick={() => {
                onClose();
                onOpenMotoMode();
              }}
              className="btn-primary"
              style={{ flexShrink: 0 }}
            >
              Abrir
            </button>
          </div>
        )}

        {/* Preguntar modo al iniciar (Video / Música) */}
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
            <div style={{ fontSize: '0.93rem', fontWeight: 700 }}>Preguntar modo al iniciar</div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 2 }}>
              Elegir entre VidHub Video o VidHub Music al abrir
            </div>
          </div>
          <button
            onClick={onToggleAskModeOnStart}
            className={`ios-switch ${askModeOnStart ? 'on' : ''}`}
            aria-pressed={askModeOnStart}
          >
            <span className="ios-switch-knob" />
          </button>
        </div>

        {/* Auto-actualización de yt-dlp (Off / Diaria / Semanal) */}
        <div
          style={{
            paddingBottom: 18,
            marginBottom: 18,
            borderBottom: '1px solid var(--border-subtle)',
          }}
        >
          <div style={{ fontSize: '0.93rem', fontWeight: 700 }}>Auto-actualización de yt-dlp</div>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 2, marginBottom: 11 }}>
            Se ejecuta en segundo plano a las 4:00 AM en tu Xiaomi
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
            {[
              { id: 'off', label: 'Off' },
              { id: 'daily', label: 'Diaria' },
              { id: 'weekly', label: 'Semanal' },
            ].map((opt) => {
              const current = health?.autoUpdateSchedule || 'weekly';
              const active = current === opt.id;
              return (
                <button
                  key={opt.id}
                  onClick={() => onChangeAutoUpdateSchedule(opt.id)}
                  className={`filter-pill ${active ? 'active' : ''}`}
                  style={{ borderRadius: 14, padding: '10px 6px', textAlign: 'center' }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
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
        <div style={{ paddingBottom: 18, marginBottom: 18, borderBottom: '1px solid var(--border-subtle)' }}>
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

        {/* Bloqueo con PIN opcional (4 dígitos) */}
        <div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <div style={{ fontSize: '0.93rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Lock size={15} />
                <span>Bloqueo con PIN</span>
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                {pinCode ? 'Activo (4 dígitos)' : 'Protege VidHub al abrir la app'}
              </div>
            </div>
            {pinCode ? (
              <button
                onClick={() => onSavePinCode('')}
                className="btn-outline"
                style={{ color: '#ef4444' }}
              >
                Desactivar
              </button>
            ) : (
              <button
                onClick={() => setEditingPin((v) => !v)}
                className="btn-outline"
              >
                {editingPin ? 'Cancelar' : 'Configurar'}
              </button>
            )}
          </div>

          {editingPin && !pinCode && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (/^\d{4}$/.test(pinDraft)) {
                  onSavePinCode(pinDraft);
                  setPinDraft('');
                  setEditingPin(false);
                }
              }}
              style={{ display: 'flex', gap: 8, marginTop: 12 }}
            >
              <input
                type="password"
                inputMode="numeric"
                maxLength={4}
                value={pinDraft}
                onChange={(e) => setPinDraft(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="4 dígitos (ej. 1234)"
                style={{
                  flex: 1,
                  padding: '10px 14px',
                  borderRadius: 12,
                  border: '1px solid var(--border-subtle)',
                  background: 'var(--bg-base)',
                  color: 'var(--text-primary)',
                  fontSize: '0.9rem',
                  fontWeight: 700,
                  letterSpacing: '0.2em',
                  outline: 'none',
                }}
              />
              <button type="submit" disabled={pinDraft.length !== 4} className="btn-primary" style={{ borderRadius: 12 }}>
                Activar
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
