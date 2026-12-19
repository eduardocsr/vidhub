import { Capacitor } from '@capacitor/core';

const STORAGE_KEY = 'vidhub_server_url';

export function isNativeCapacitorApp() {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function hasSavedServerUrl() {
  try {
    return Boolean(localStorage.getItem(STORAGE_KEY));
  } catch {
    return false;
  }
}

export function getDefaultServerUrl() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) return saved.replace(/\/+$/, '');

  if (typeof window !== 'undefined') {
    // Dentro del APK nativo (Capacitor), el origen es http://localhost (sin backend en puerto 80)
    if (isNativeCapacitorApp()) {
      return 'http://localhost:3001';
    }
    // En desarrollo con Vite (5173 / 4173), apuntar al backend en el puerto 3001 del mismo host
    if (window.location.port === '5173' || window.location.port === '4173') {
      return `http://${window.location.hostname}:3001`;
    }
    // En producción (puerto 3001, HTTPS / Cloudflare Tunnel / dominio propio), usar el mismo origen
    if (window.location.origin && window.location.origin.startsWith('http')) {
      return window.location.origin;
    }
  }

  return 'http://localhost:3001';
}

export function setServerUrl(url) {
  const clean = String(url || '').trim().replace(/\/+$/, '');
  if (clean) {
    localStorage.setItem(STORAGE_KEY, clean);
  }
  return clean || getDefaultServerUrl();
}

async function requestJson(path, options = {}, baseUrl = getDefaultServerUrl()) {
  const res = await fetch(`${baseUrl}${path}`, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Error HTTP ${res.status}`);
  }
  return data;
}

export const api = {
  getHealth: (baseUrl) => requestJson('/api/health', {}, baseUrl),
  search: (q, baseUrl) => requestJson(`/api/search?q=${encodeURIComponent(q)}`, {}, baseUrl),
  getChannel: (handle, baseUrl) => requestJson(`/api/channel?handle=${encodeURIComponent(handle)}`, {}, baseUrl),
  getPlaylist: (url, baseUrl) => requestJson(`/api/playlist?url=${encodeURIComponent(url)}`, {}, baseUrl),
  getIptv: (url, baseUrl) =>
    requestJson(url ? `/api/iptv?url=${encodeURIComponent(url)}` : '/api/iptv', {}, baseUrl),
  getLocalMovies: (baseUrl) => requestJson('/api/local-movies', {}, baseUrl),
  getLocalStreamUrl: (filename, baseUrl = getDefaultServerUrl()) =>
    `${baseUrl}/api/local-stream/${encodeURIComponent(filename)}`,
  clearCache: (baseUrl) => requestJson('/api/cache/clear', { method: 'POST' }, baseUrl),
  getVideo: (id, baseUrl) => requestJson(`/api/video/${encodeURIComponent(id)}`, {}, baseUrl),
  updateEngine: (baseUrl) => requestJson('/api/update-engine', { method: 'POST' }, baseUrl),
  setAutoUpdateSchedule: (schedule, baseUrl) =>
    requestJson(
      '/api/auto-update',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schedule }),
      },
      baseUrl
    ),
  prefetch: (ids, baseUrl, { priority = false } = {}) =>
    requestJson(
      '/api/prefetch',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, priority }),
      },
      baseUrl
    ),
  getLibrary: (baseUrl) => requestJson('/api/library', {}, baseUrl),
  saveLibrary: (payload, baseUrl) =>
    requestJson(
      '/api/library',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
      baseUrl
    ),
  getStreamUrl: (id, type = 'video', baseUrl = getDefaultServerUrl(), { quality = '360', start = 0 } = {}) => {
    const params = new URLSearchParams({ type });
    if (type === 'video' && quality && quality !== '360') {
      params.set('quality', String(quality));
    }
    if (start > 0) {
      params.set('start', String(Math.floor(start)));
    }
    return `${baseUrl}/api/stream/${encodeURIComponent(id)}?${params.toString()}`;
  },
  getDownloadUrl: (id, type = 'audio', baseUrl = getDefaultServerUrl()) =>
    `${baseUrl}/api/download/${encodeURIComponent(id)}?type=${encodeURIComponent(type)}`,
  getMix: (videoId, baseUrl = getDefaultServerUrl(), listId = null) => {
    const params = new URLSearchParams();
    if (listId) params.set('list', listId);
    const qs = params.toString();
    return requestJson(`/api/mix/${encodeURIComponent(videoId)}${qs ? `?${qs}` : ''}`, {}, baseUrl);
  },
  getPersonalMixes: (seeds = [], baseUrl = getDefaultServerUrl()) =>
    requestJson(
      '/api/mixes',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seeds }),
      },
      baseUrl
    ),
};

/**
 * Limpia títulos típicos de YouTube ("Artista - Canción (Official Video)")
 * y busca letras sincronizadas (.lrc) en LRCLIB (público, gratuito y sin API key).
 */
function parseLrcLines(lrcText) {
  if (!lrcText) return [];
  const lines = [];
  const regex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)/;
  for (const rawLine of String(lrcText).split('\n')) {
    const match = regex.exec(rawLine.trim());
    if (!match) continue;
    const mins = Number(match[1]);
    const secs = Number(match[2]);
    const ms = match[3] ? Number(match[3].padEnd(3, '0')) / 1000 : 0;
    const text = match[4].trim();
    if (text) {
      lines.push({ time: mins * 60 + secs + ms, text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

function cleanSongQuery(title = '', channel = '') {
  let cleaned = String(title)
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:official|video|audio|letra|lyrics|hd|4k|live|en vivo|lyric|visualizer|remastered|sopot|festival)[^)]*\)/gi, ' ')
    .replace(/\b(?:official video|video oficial|lyric video|letra|lyrics|audio oficial|hd|4k)\b/gi, ' ')
    .replace(/\|.*$/, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned.includes('-') && channel) {
    const cleanCh = String(channel)
      .replace(/\s*-\s*Topic$/i, '')
      .replace(/VEVO$/i, '')
      .replace(/Oficial|Official/gi, '')
      .trim();
    if (cleanCh && !cleaned.toLowerCase().includes(cleanCh.toLowerCase())) {
      cleaned = `${cleanCh} ${cleaned}`;
    }
  }
  return cleaned.trim();
}

export async function fetchSyncedLyrics(title, channel, durationSec) {
  const query = cleanSongQuery(title, channel);
  if (!query) return { synced: [], plain: null };

  try {
    const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(query)}`);
    if (!res.ok) return { synced: [], plain: null };
    const list = await res.json();
    if (!Array.isArray(list) || list.length === 0) return { synced: [], plain: null };

    // Elegir el resultado con letras sincronizadas más cercano a la duración real del video
    const scored = [...list].sort((a, b) => {
      const aHasSync = a.syncedLyrics ? 1 : 0;
      const bHasSync = b.syncedLyrics ? 1 : 0;
      if (bHasSync !== aHasSync) return bHasSync - aHasSync;
      if (durationSec) {
        const aDiff = Math.abs((a.duration || 0) - durationSec);
        const bDiff = Math.abs((b.duration || 0) - durationSec);
        return aDiff - bDiff;
      }
      return 0;
    });

    const best = scored[0];
    const synced = parseLrcLines(best?.syncedLyrics);
    return {
      synced,
      plain: best?.plainLyrics || null,
      trackName: best?.trackName || null,
      artistName: best?.artistName || null,
    };
  } catch {
    return { synced: [], plain: null };
  }
}

/**
 * Consulta segmentos de patrocinadores e intros en SponsorBlock público.
 */
export async function fetchSponsorSegments(videoId) {
  try {
    const categories = encodeURIComponent(JSON.stringify(['sponsor', 'selfpromo', 'intro', 'outro', 'interaction']));
    const res = await fetch(`https://sponsor.ajay.app/api/skipSegments?videoID=${encodeURIComponent(videoId)}&categories=${categories}`);
    if (!res.ok) return [];
    const data = await res.json();
    if (!Array.isArray(data)) return [];
    return data
      .filter((item) => Array.isArray(item.segment) && item.segment.length === 2)
      .map((item) => ({
        start: Number(item.segment[0]),
        end: Number(item.segment[1]),
        category: item.category || 'sponsor',
      }));
  } catch {
    return [];
  }
}
