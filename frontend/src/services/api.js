const STORAGE_KEY = 'vidhub_server_url';

export function getDefaultServerUrl() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) return saved.replace(/\/+$/, '');

  // Si la app se sirve directamente desde el puerto 3001 de Termux/Tailscale, usar el mismo origen
  if (typeof window !== 'undefined' && window.location.port === '3001') {
    return window.location.origin;
  }

  // Si se abre en red local/Tailscale en puerto de Vite (5173), usar el mismo host con puerto 3001
  if (typeof window !== 'undefined' && window.location.hostname) {
    return `http://${window.location.hostname}:3001`;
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
  getVideo: (id, baseUrl) => requestJson(`/api/video/${encodeURIComponent(id)}`, {}, baseUrl),
  updateEngine: (baseUrl) => requestJson('/api/update-engine', { method: 'POST' }, baseUrl),
  prefetch: (ids, baseUrl) =>
    requestJson(
      '/api/prefetch',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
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
  getStreamUrl: (id, type = 'video', baseUrl = getDefaultServerUrl()) =>
    `${baseUrl}/api/stream/${encodeURIComponent(id)}?type=${encodeURIComponent(type)}`,
  getDownloadUrl: (id, type = 'audio', baseUrl = getDefaultServerUrl()) =>
    `${baseUrl}/api/download/${encodeURIComponent(id)}?type=${encodeURIComponent(type)}`,
};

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
