import React from 'react';
import { Sun, Moon, Settings, Timer, Film, Headphones, Clapperboard, Mic, X, Bike } from 'lucide-react';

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
  voiceCapturing = false,
  voiceContinuousActive = false,
  voiceMicSource = '',
  handsFreeListening = false,
  handsFreeLastHeard = '',
  onToggleHandsFree,
  onOpenMotoMode,
}) {
  const isOnline = health?.status === 'ok';
  const isTailscale = /100\.\d+\.\d+\.\d+/.test(serverUrl || '');
  const statusLabel = !isOnline
    ? 'Desconectado'
    : isTailscale
      ? 'Tailscale · Activo'
      : 'Motor local · Activo';

  return (
    <header className="top-header">
      <div className="top-header-inner">
        <div className="header-brand-col">
          <button
            onClick={onGoHome}
            style={{ padding: 0, textAlign: 'left', display: 'flex', alignItems: 'baseline', gap: 5, maxWidth: '100%' }}
          >
            <h1 className="brand-title">VidHub</h1>
            {appExperience === 'music' && (
              <span style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--accent)' }}>Music</span>
            )}
            {appExperience === 'cinema' && (
              <span style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--accent)' }}>Cine</span>
            )}
          </button>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <button onClick={onOpenSettings} className="status-line">
              <span className={`status-dot ${isOnline ? '' : 'offline'}`} />
              <span className="status-label-text">{statusLabel}</span>
            </button>
            {sleepRemainingMin !== null && (
              <span
                className="tabular"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  padding: '2px 7px',
                  borderRadius: 999,
                  fontSize: '0.7rem',
                  fontWeight: 700,
                  background: 'var(--accent-soft)',
                  color: 'var(--accent)',
                  marginTop: 4,
                  flexShrink: 0,
                }}
              >
                <Timer size={11} />
                {sleepRemainingMin}m
              </span>
            )}
          </div>
        </div>

        <div className="header-actions-col">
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
                  ? 'Cancelar escucha de voz'
                  : 'Tocar para hablar (baja la música y busca o controla por voz)'
              }
              aria-label="Modo Manos Libres por voz"
              aria-pressed={handsFreeActive}
            >
              <Mic size={16} />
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
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button
            onClick={onOpenSettings}
            className="circle-icon-btn"
            title="Ajustes del motor"
            aria-label="Ajustes del motor"
          >
            <Settings size={16} />
          </button>
        </div>
      </div>

      {/* Franja dedicada y limpia para Manos Libres (evita desbordamiento en móvil) */}
      {handsFreeActive && (
        <div className="voice-live-bar">
          <div className="voice-live-bar-inner">
            <span
              className={`voice-status-pill-dot ${handsFreeListening || voiceContinuousActive ? 'listening' : ''}`}
              aria-hidden="true"
            />
            <span className="voice-live-text">
              {voiceCapturing
                ? handsFreeLastHeard
                  ? `${voiceMicSource === 'bt' ? 'Mic: Casco BT' : 'Mic: Teléfono'} · “${handsFreeLastHeard}”`
                  : `${voiceMicSource === 'bt' ? 'Mic: Casco BT' : 'Mic: Teléfono'} · Habla ahora...`
                : voiceContinuousActive
                  ? handsFreeLastHeard
                    ? `Comando: “${handsFreeLastHeard}”`
                    : 'Voz activa · Di "pausar", "reproducir", "siguiente" o "buscar"'
                  : 'Escuchando...'}
            </span>
            {onOpenMotoMode && (
              <button
                onClick={onOpenMotoMode}
                className="voice-live-moto-btn"
                title="Abrir pantalla Modo Moto XXL"
              >
                <Bike size={12} />
                <span>Moto</span>
              </button>
            )}
            <button
              onClick={onToggleHandsFree}
              className="voice-live-close"
              aria-label="Cancelar escucha de voz"
              title="Cancelar"
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
