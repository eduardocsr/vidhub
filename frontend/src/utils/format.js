export function formatDuration(seconds, { allowLive = true } = {}) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) {
    return allowLive ? 'EN VIVO' : '00:00';
  }
  const total = Math.max(0, Math.floor(Number(seconds)));
  if (total === 0 && allowLive) {
    return '00:00';
  }
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatCompactCount(num) {
  if (!num || Number.isNaN(Number(num))) return null;
  const n = Number(num);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

export function extractYoutubeId(input) {
  const str = String(input || '').trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(str)) return str;
  try {
    const url = new URL(str);
    if (url.hostname.includes('youtu.be')) {
      const id = url.pathname.split('/').filter(Boolean)[0];
      if (id && /^[a-zA-Z0-9_-]{6,20}$/.test(id)) return id;
    }
    const v = url.searchParams.get('v');
    if (v && /^[a-zA-Z0-9_-]{6,20}$/.test(v)) return v;
    const parts = url.pathname.split('/').filter(Boolean);
    const shortsIdx = parts.findIndex((p) => p === 'shorts' || p === 'live' || p === 'embed');
    if (shortsIdx !== -1 && parts[shortsIdx + 1]) return parts[shortsIdx + 1];
  } catch {
    // No es URL
  }
  return null;
}

export function getChannelKey(item) {
  if (!item) return null;
  if (item.channelHandle) return item.channelHandle;
  if (item.channelId) return item.channelId;
  if (item.handle) return item.handle;
  return null;
}
