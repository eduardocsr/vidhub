import React, { useState } from 'react';
import { Film, Headphones, Clapperboard, Zap, ShieldCheck } from 'lucide-react';

export default function ModeSplash({ onSelectMode }) {
  const [remember, setRemember] = useState(true);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 95,
        background: 'var(--bg-base)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
        overflowY: 'auto',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 440,
          display: 'flex',
          flexDirection: 'column',
          gap: 22,
        }}
      >
        <div style={{ textAlign: 'center' }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 12px',
              borderRadius: 999,
              background: 'var(--accent-soft)',
              color: 'var(--accent)',
              fontSize: '0.74rem',
              fontWeight: 700,
              marginBottom: 12,
            }}
          >
            <ShieldCheck size={14} />
            <span>Sin anuncios · Tu servidor personal</span>
          </div>
          <h1 style={{ margin: 0, fontSize: '1.85rem', fontWeight: 800, letterSpacing: '-0.03em' }}>
            ¿Cómo quieres usar VidHub?
          </h1>
          <p style={{ margin: '8px 0 0', fontSize: '0.86rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
            Puedes cambiar entre Video, Música y Cine en cualquier momento desde la barra superior.
          </p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Tarjeta 1: VidHub Music (estilo YouTube Music) */}
          <button
            onClick={() => onSelectMode('music', remember)}
            style={{
              padding: 20,
              borderRadius: 24,
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-strong)',
              textAlign: 'left',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 16,
              boxShadow: 'var(--shadow-card)',
              transition: 'transform 0.15s ease, border-color 0.2s ease',
            }}
          >
            <div
              style={{
                width: 52,
                height: 52,
                borderRadius: 18,
                background: 'var(--accent)',
                color: '#ffffff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Headphones size={24} />
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: '1.05rem', fontWeight: 800 }}>VidHub Music</span>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: 'var(--success-soft)',
                    color: 'var(--success)',
                    fontSize: '0.7rem',
                    fontWeight: 700,
                  }}
                >
                  <Zap size={11} />
                  Carga 4x más rápida
                </span>
              </div>
              <p style={{ margin: '6px 0 0', fontSize: '0.81rem', color: 'var(--text-secondary)', lineHeight: 1.48 }}>
                Interfaz tipo YouTube Music con carátulas cuadradas, letras sincronizadas, ahorro de datos y reproducción continua con pantalla apagada.
              </p>
            </div>
          </button>

          {/* Tarjeta 2: VidHub Video (estilo YouTube) */}
          <button
            onClick={() => onSelectMode('video', remember)}
            style={{
              padding: 20,
              borderRadius: 24,
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              textAlign: 'left',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 16,
              boxShadow: 'var(--shadow-card)',
              transition: 'transform 0.15s ease, border-color 0.2s ease',
            }}
          >
            <div
              style={{
                width: 52,
                height: 52,
                borderRadius: 18,
                background: 'var(--bg-elevated)',
                color: 'var(--text-primary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Film size={24} />
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: '1.05rem', fontWeight: 800 }}>VidHub Video</div>
              <p style={{ margin: '6px 0 0', fontSize: '0.81rem', color: 'var(--text-secondary)', lineHeight: 1.48 }}>
                Experiencia completa estilo YouTube: video hasta 1080p HD, capítulos interactivos, ventana flotante y cursos.
              </p>
            </div>
          </button>

          {/* Tarjeta 3: VidHub Cine & TV (estilo Netflix / XuperTV) */}
          <button
            onClick={() => onSelectMode('cinema', remember)}
            style={{
              padding: 20,
              borderRadius: 24,
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              textAlign: 'left',
              display: 'flex',
              alignItems: 'flex-start',
              gap: 16,
              boxShadow: 'var(--shadow-card)',
              transition: 'transform 0.15s ease, border-color 0.2s ease',
            }}
          >
            <div
              style={{
                width: 52,
                height: 52,
                borderRadius: 18,
                background: 'var(--accent-soft)',
                color: 'var(--accent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Clapperboard size={24} />
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: '1.05rem', fontWeight: 800 }}>VidHub Cine &amp; TV</div>
              <p style={{ margin: '6px 0 0', fontSize: '0.81rem', color: 'var(--text-secondary)', lineHeight: 1.48 }}>
                Cartelera de películas completas por género, TV en vivo legal (.m3u) y tus películas guardadas en tu Xiaomi.
              </p>
            </div>
          </button>
        </div>

        <label
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 9,
            fontSize: '0.8rem',
            color: 'var(--text-secondary)',
            cursor: 'pointer',
          }}
        >
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            style={{ accentColor: 'var(--accent)', width: 16, height: 16 }}
          />
          <span>Recordar mi elección al abrir VidHub</span>
        </label>
      </div>
    </div>
  );
}
