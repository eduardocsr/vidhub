import React, { useEffect, useRef } from 'react';
import { Mic, Play, Pause, SkipBack, SkipForward, X, Radio, Bike, Bluetooth, Headphones } from 'lucide-react';
import { nativeVoice } from '../services/nativeVoice';

/**
 * Modo Moto XXL: interfaz de alto contraste con botones gigantes diseñada para
 * manejar con guantes y mantener la pantalla despierta (Screen Wake Lock).
 */
export default function MotoModeOverlay({
  open,
  onClose,
  currentVideo,
  isPlaying,
  hasPrev,
  hasNext,
  onTogglePlayPause,
  onPlayPrev,
  onPlayNext,
  nativeVoiceSupported,
  voiceCapturing,
  voiceContinuousActive,
  voiceModelLoading,
  voiceMicSource = '',
  alwaysUseBtMic = false,
  voiceLiveTranscript,
  onTapSpeak,
  onToggleContinuous,
  onToggleAlwaysUseBtMic,
}) {
  const wakeLockRef = useRef(null);

  // Mantener pantalla encendida mientras el Modo Moto está abierto
  useEffect(() => {
    if (!open) return undefined;
    let released = false;

    const acquire = async () => {
      try {
        if ('wakeLock' in navigator && navigator.wakeLock?.request) {
          const lock = await navigator.wakeLock.request('screen');
          if (released) {
            lock.release().catch(() => {});
          } else {
            wakeLockRef.current = lock;
          }
        }
      } catch {
        // Ignorar si el dispositivo restringe WakeLock
      }
    };

    acquire();
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !released) {
        acquire();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      released = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (wakeLockRef.current) {
        wakeLockRef.current.release().catch(() => {});
        wakeLockRef.current = null;
      }
    };
  }, [open]);

  if (!open) return null;

  const effectivelyPlaying = Boolean(currentVideo?.id && isPlaying);

  return (
    <div className="moto-overlay" role="dialog" aria-modal="true" aria-label="Modo Moto">
      <div className="moto-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="moto-badge">
            <Bike size={16} />
            <span>MODO MOTO</span>
          </span>
          {voiceContinuousActive && (
            <span className="moto-live-chip">
              <span className="voice-status-pill-dot listening" />
              <span>Voz 24/7</span>
            </span>
          )}
        </div>
        <button
          onClick={onClose}
          className="moto-close-btn"
          aria-label="Salir de Modo Moto"
          title="Salir de Modo Moto"
        >
          <X size={24} />
        </button>
      </div>

      {/* Tarjeta de canción actual */}
      <div className="moto-track-card">
        {currentVideo?.thumbnail ? (
          <img src={currentVideo.thumbnail} alt="" className="moto-thumb" />
        ) : (
          <div className="moto-thumb moto-thumb-placeholder">VH</div>
        )}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="moto-track-title">
            {currentVideo?.title || 'Sin reproducción activa'}
          </div>
          <div className="moto-track-sub">
            {currentVideo?.channel || 'Pide una canción con el botón rojo'}
          </div>
        </div>
      </div>

      {/* Feedback de voz en vivo */}
      <div className={`moto-transcript-box ${voiceCapturing ? 'capturing' : ''}`}>
        <span
          className={`voice-status-pill-dot ${voiceCapturing || voiceContinuousActive ? 'listening' : ''}`}
          style={{ opacity: voiceCapturing || voiceContinuousActive ? 1 : 0.35 }}
        />
        <span className="moto-transcript-text">
          {voiceModelLoading
            ? 'Cargando motor de voz offline en español...'
            : voiceCapturing
              ? voiceLiveTranscript
                ? `${voiceMicSource === 'bt' ? 'Mic: Casco BT' : 'Mic: Teléfono'} · “${voiceLiveTranscript}”`
                : `${voiceMicSource === 'bt' ? 'Mic: Casco BT' : 'Mic: Teléfono'} · Di el nombre de la canción...`
              : voiceContinuousActive
                ? voiceLiveTranscript
                  ? `${voiceMicSource === 'bt' ? 'Mic: Casco BT · ' : ''}Último comando: “${voiceLiveTranscript}”`
                  : `${voiceMicSource === 'bt' ? 'Mic: Casco BT' : 'Mic: Teléfono'} · Di "pausar", "reproducir", "siguiente" o "buscar"`
                : 'Toca el botón gigante para hablar (baja la música al 3%)'}
        </span>
      </div>

      {/* Botón gigante para guantes: HABLAR */}
      <button
        onClick={onTapSpeak}
        className={`moto-speak-btn ${voiceCapturing ? 'active' : ''}`}
      >
        <Mic size={40} />
        <span>{voiceCapturing ? 'ESCUCHANDO...' : 'TOCAR PARA HABLAR'}</span>
        <small>
          {voiceCapturing
            ? 'Música al 3% · Habla por el casco o el teléfono'
            : 'O haz 2 toques rápidos en + del casco o Vol+ del celular'}
        </small>
      </button>

      {/* Interruptor de escucha continua 24/7 (toda la tarjeta es tocable con guantes) */}
      <div
        role="button"
        tabIndex={0}
        onClick={onToggleContinuous}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onToggleContinuous();
          }
        }}
        className="moto-continuous-card"
        style={{ cursor: 'pointer' }}
        aria-label="Activar o desactivar escucha continua"
        aria-pressed={voiceContinuousActive}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
          <Radio size={20} style={{ color: voiceContinuousActive ? 'var(--success)' : 'var(--text-secondary)', flexShrink: 0 }} />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '0.95rem', fontWeight: 800 }}>
              Escucha continua (&quot;VidHub&quot; / &quot;Habilitar sonido&quot;)
            </div>
            <div style={{ fontSize: '0.76rem', color: 'var(--text-secondary)', marginTop: 2 }}>
              {nativeVoiceSupported
                ? 'Voz offline sin pausar la música ni bajar calidad Bluetooth A2DP'
                : 'Disponible en VidHub.apk (en Chrome usa el botón gigante de arriba)'}
            </div>
          </div>
        </div>
        <span
          className={`ios-switch ${voiceContinuousActive ? 'on' : ''}`}
          aria-hidden="true"
          style={{ flexShrink: 0 }}
        >
          <span className="ios-switch-knob" />
        </span>
      </div>

      {/* Interruptor opcional: usar micrófono del casco Bluetooth siempre */}
      {nativeVoiceSupported && typeof onToggleAlwaysUseBtMic === 'function' && (
        <div
          role="button"
          tabIndex={0}
          onClick={onToggleAlwaysUseBtMic}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onToggleAlwaysUseBtMic();
            }
          }}
          className="moto-continuous-card"
          style={{ cursor: 'pointer' }}
          aria-label="Usar micrófono del casco Bluetooth siempre"
          aria-pressed={alwaysUseBtMic}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
            <Bluetooth size={20} style={{ color: alwaysUseBtMic ? 'var(--accent)' : 'var(--text-secondary)', flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: '0.92rem', fontWeight: 800 }}>
                Micrófono del casco siempre activo
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                {alwaysUseBtMic
                  ? 'Activo · Habla directo al casco sin tocar nada (audio modo llamada)'
                  : 'Apagado · Música en Stereo HD; casco se abre al tocar Hablar o Vol+ x2'}
              </div>
            </div>
          </div>
          <span
            className={`ios-switch ${alwaysUseBtMic ? 'on' : ''}`}
            aria-hidden="true"
            style={{ flexShrink: 0 }}
          >
            <span className="ios-switch-knob" />
          </span>
        </div>
      )}

      {/* Botón 1-toque para asignar VidHub como asistente de voz del botón del casco */}
      {nativeVoiceSupported && (
        <button
          type="button"
          onClick={() => nativeVoice.requestAssistantRole().catch(() => {})}
          className="moto-continuous-card"
          style={{ width: '100%', textAlign: 'left', cursor: 'pointer' }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
            <Headphones size={20} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: '0.92rem', fontWeight: 800 }}>
                Vincular botón de voz del casco
              </div>
              <div style={{ fontSize: '0.74rem', color: 'var(--text-secondary)', marginTop: 2 }}>
                Elige VidHub como asistente para hablar manteniendo presionado + del casco en Stereo HD
              </div>
            </div>
          </div>
          <span
            style={{
              fontSize: '0.75rem',
              fontWeight: 700,
              color: 'var(--accent)',
              flexShrink: 0,
            }}
          >
            Configurar
          </span>
        </button>
      )}

      {/* Controles XXL de reproducción para guantes */}
      <div className="moto-controls-grid">
        <button
          onClick={onPlayPrev}
          disabled={!hasPrev}
          className="moto-ctrl-btn"
          style={{ opacity: hasPrev ? 1 : 0.35 }}
          aria-label="Anterior"
        >
          <SkipBack size={34} />
          <span>Anterior</span>
        </button>

        <button
          onClick={onTogglePlayPause}
          disabled={!currentVideo?.id}
          className={`moto-ctrl-btn ${currentVideo?.id ? 'primary' : ''}`}
          style={{ opacity: currentVideo?.id ? 1 : 0.35 }}
          aria-label={effectivelyPlaying ? 'Pausar' : 'Reproducir'}
        >
          {effectivelyPlaying ? <Pause size={38} /> : <Play size={38} fill="currentColor" />}
          <span>{effectivelyPlaying ? 'Pausa' : 'Play'}</span>
        </button>

        <button
          onClick={onPlayNext}
          disabled={!hasNext}
          className="moto-ctrl-btn"
          style={{ opacity: hasNext ? 1 : 0.35 }}
          aria-label="Siguiente"
        >
          <SkipForward size={34} />
          <span>Siguiente</span>
        </button>
      </div>
    </div>
  );
}
