import React from 'react';
import { Sun, Moon, Settings, Timer } from 'lucide-react';

export default function Header({
  theme,
  onToggleTheme,
  onOpenSettings,
  onGoHome,
  health,
  serverUrl,
  sleepRemainingMin,
}) {
  const isOnline = health?.status === 'ok';
  const isTailscale = /100\.\d+\.\d+\.\d+/.test(serverUrl || '');
  const statusLabel = !isOnline
    ? 'Motor desconectado · Revisar ajustes'
    : isTailscale
      ? 'Tailscale · Activo'
      : 'Motor local · Activo';

  return (
    <header className="top-header">
      <div className="top-header-inner">
        <div>
          <button onClick={onGoHome} style={{ padding: 0, textAlign: 'left', display: 'block' }}>
            <h1 className="brand-title">VidHub</h1>
          </button>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button onClick={onOpenSettings} className="status-line">
            <span className={`status-dot ${isOnline ? '' : 'offline'}`} />
            <span>{statusLabel}</span>
          </button>
          {sleepRemainingMin !== null && (
            <span
              className="tabular"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                padding: '2px 8px',
                borderRadius: 999,
                fontSize: '0.72rem',
                fontWeight: 700,
                background: 'var(--accent-soft)',
                color: 'var(--accent)',
                marginTop: 4,
              }}
            >
              <Timer size={12} />
              {sleepRemainingMin}m
            </span>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <button
          onClick={onToggleTheme}
          className="circle-icon-btn"
          title={theme === 'dark' ? 'Cambiar a Modo Día' : 'Cambiar a Modo Noche'}
          aria-label="Cambiar tema"
        >
          {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>
        <button
          onClick={onOpenSettings}
          className="circle-icon-btn"
          title="Ajustes del motor"
          aria-label="Ajustes del motor"
        >
          <Settings size={18} />
        </button>
      </div>
      </div>
    </header>
  );
}
