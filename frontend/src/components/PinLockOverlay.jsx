import React, { useState } from 'react';
import { Lock, Delete } from 'lucide-react';

export default function PinLockOverlay({ expectedPin, onUnlock }) {
  const [digits, setDigits] = useState('');
  const [error, setError] = useState(false);

  const handleDigit = (d) => {
    if (digits.length >= 4) return;
    const next = digits + d;
    setDigits(next);
    setError(false);

    if (next.length === 4) {
      if (next === expectedPin) {
        onUnlock();
      } else {
        setError(true);
        setTimeout(() => {
          setDigits('');
          setError(false);
        }, 550);
      }
    }
  };

  const handleBackspace = () => {
    setDigits((prev) => prev.slice(0, -1));
    setError(false);
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 100,
        background: 'var(--bg-base)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: 320,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 24,
        }}
      >
        <div
          style={{
            width: 56,
            height: 56,
            borderRadius: 20,
            background: 'var(--accent-soft)',
            color: 'var(--accent)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Lock size={26} />
        </div>

        <div style={{ textAlign: 'center' }}>
          <h2 style={{ margin: 0, fontSize: '1.3rem', fontWeight: 800 }}>VidHub bloqueado</h2>
          <p style={{ margin: '6px 0 0', fontSize: '0.82rem', color: error ? '#ef4444' : 'var(--text-secondary)' }}>
            {error ? 'PIN incorrecto, intenta de nuevo' : 'Ingresa tu PIN de 4 dígitos'}
          </p>
        </div>

        {/* 4 puntos indicadores */}
        <div style={{ display: 'flex', gap: 14 }}>
          {[0, 1, 2, 3].map((idx) => (
            <span
              key={idx}
              style={{
                width: 14,
                height: 14,
                borderRadius: 999,
                background: idx < digits.length ? (error ? '#ef4444' : 'var(--accent)') : 'var(--bg-elevated)',
                border: '1px solid var(--border-strong)',
                transition: 'all 0.15s ease',
              }}
            />
          ))}
        </div>

        {/* Teclado numérico limpio */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 72px)', gap: 14 }}>
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => (
            <button
              key={n}
              onClick={() => handleDigit(n)}
              className="circle-icon-btn tabular"
              style={{ width: 72, height: 64, borderRadius: 20, fontSize: '1.25rem', fontWeight: 700 }}
            >
              {n}
            </button>
          ))}
          <div />
          <button
            onClick={() => handleDigit('0')}
            className="circle-icon-btn tabular"
            style={{ width: 72, height: 64, borderRadius: 20, fontSize: '1.25rem', fontWeight: 700 }}
          >
            0
          </button>
          <button
            onClick={handleBackspace}
            className="circle-icon-btn"
            style={{ width: 72, height: 64, borderRadius: 20 }}
            aria-label="Borrar"
          >
            <Delete size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}
