import React from 'react';
import { Sun, Moon, Settings, Timer, Film, Headphones, Clapperboard, Mic } from 'lucide-react';

export default function Header({
  theme,
  onToggleTheme,
  onOpenSettings,
  onGoHome,
  health,
  serverUrl,
  sleepRemainingMin,
  appExperience = 'video',
  onChangeExperience,
  handsFreeActive = false,
  handsFreeListening = false,
  handsFreeLastHeard = '',
  onToggleHandsFree,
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
          <button onClick={onGoHome} style={{ padding: 0, textAlign: 'left', display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <h1 className="brand-title">VidHub</h1>
            {appExperience === 'music' && (
              <span style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--accent)' }}>Music</span>
            )}
            {appExperience === 'cinema' && (
              <span style={{ fontSize: '0.78rem', fontWeight: 800, color: 'var(--accent)' }}>Cine</span>
            )}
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
          {handsFreeActive && (
            <button
              onClick={onToggleHandsFree}
              className="voice-status-pill"
              title="Modo Manos Libres activo · Toca para desactivar"
            >
              <span className="voice-status-pill-dot" />
              <span>{handsFreeLastHeard ? `“${handsFreeLastHeard}”` : 'Manos libres'}</span>
            </button>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {onChangeExperience && (
          <div className="exp-switcher" role="group" aria-label="Modo de interfaz">
            <button
              onClick={() => onChangeExperience('video')}
              className={`exp-pill ${appExperience === 'video' ? 'active' : ''}`}
              title="Interfaz Video (estilo YouTube)"
            >
              <Film size={13} />
              <span className="hide-mobile-text">Video</span>
            </button>
            <button
              onClick={() => onChangeExperience('music')}
              className={`exp-pill ${appExperience === 'music' ? 'active' : ''}`}
              title="Interfaz Música (estilo YouTube Music)"
            >
              <Headphones size={13} />
              <span className="hide-mobile-text">Música</span>
            </button>
            <button
              onClick={() => onChangeExperience('cinema')}
              className={`exp-pill ${appExperience === 'cinema' ? 'active' : ''}`}
              title="Interfaz Cine & TV (Películas, IPTV y Xiaomi)"
            >
              <Clapperboard size={13} />
              <span className="hide-mobile-text">Cine</span>
            </button>
          </div>
        )}
        {onToggleHandsFree && (
          <button
            onClick={onToggleHandsFree}
            className={`circle-icon-btn voice-mic-btn ${handsFreeActive ? 'active' : ''}`}
            title={
              handsFreeActive
                ? 'Desactivar Modo Manos Libres por voz'
                : 'Activar Modo Manos Libres (di "Pon...", "Pausa", "Siguiente")'
            }
            aria-label="Modo Manos Libres por voz"
            aria-pressed={handsFreeActive}
          >
            <Mic size={18} />
            {handsFreeActive && (
              <span
                className={`voice-pulse-dot ${handsFreeListening ? 'listening' : ''}`}
                aria-hidden="true"
              />
            )}
          </button>
        )}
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
