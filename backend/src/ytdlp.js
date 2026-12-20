const { execFile, spawn } = require('child_process');
const { initInnertube, extractVideoWithInnertube } = require('./innertube');

const MAX_BUFFER = 25 * 1024 * 1024; // 25 MB para soportar JSON extensos de yt-dlp -J
const DEFAULT_TIMEOUT_MS = Number(process.env.YTDLP_TIMEOUT_MS) || 60 * 1000; // 60s por consulta
const UPDATE_TIMEOUT_MS = 3 * 60 * 1000; // 3 min para pip install -U yt-dlp
const VIDEO_CACHE_TTL_MS = Number(process.env.VIDEO_CACHE_TTL_MS) || 45 * 60 * 1000; // 45 min TTL configurable
const VIDEO_CACHE_MAX_ENTRIES = Number(process.env.VIDEO_CACHE_MAX_ENTRIES) || 100;
const STREAM_CACHE_MAX_ENTRIES = VIDEO_CACHE_MAX_ENTRIES * 3;
const CACHE_CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // Limpieza automática cada 5 min
const OPTIONAL_IPV4_FLAGS = process.env.YTDLP_FORCE_IPV4 === '1' ? ['--force-ipv4'] : [];

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

function isValidYoutubeId(rawId) {
  const id = String(rawId || '').trim();
  if (!YOUTUBE_ID_REGEX.test(id)) return false;
  if (/^(iptv|local)-/i.test(id)) return false;
  return true;
}

const videoDetailsCache = new Map();
const streamEntryCache = new Map(); // Indexado por `${videoId}:${mode}:${quality}`
const inFlightVideoRequests = new Map();
const inFlightRefreshRequests = new Map();

function pruneExpiredMap(map, now = Date.now()) {
  let removed = 0;
  for (const [key, entry] of map.entries()) {
    if (!entry || entry.expiresAt <= now) {
      map.delete(key);
      removed += 1;
    }
  }
  return removed;
}

function pruneExpiredCaches() {
  const now = Date.now();
  pruneExpiredMap(videoDetailsCache, now);
  pruneExpiredMap(streamEntryCache, now);
}

function enforceMaxEntries(map, maxEntries) {
  while (map.size >= maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

// Limpieza periódica automática para evitar retener entradas expiradas en Termux
const cacheCleanupTimer = setInterval(pruneExpiredCaches, CACHE_CLEANUP_INTERVAL_MS);
cacheCleanupTimer.unref();

function buildStreamCacheKey(videoId, mode = 'video', quality = '360') {
  const cleanMode = mode === 'audio' ? 'audio' : 'video';
  const cleanQuality = cleanMode === 'audio' ? 'audio' : String(quality || '360');
  return `${videoId}:${cleanMode}:${cleanQuality}`;
}

function selectStreamFromPayload(video, mode = 'video', quality = '360') {
  if (!video) return { streamObj: null, url: null };
  if (mode === 'audio') {
    const streamObj = video.streams?.audioOnly || video.streams?.videoWithAudio || null;
    return { streamObj, url: streamObj?.url || video.audioUrl || null };
  }

  if (quality === '1080') {
    const hd = video.streams?.video1080 || video.streams?.video720 || null;
    if (hd?.url) return { streamObj: hd, url: hd.url };
  } else if (quality === '720') {
    const hd = video.streams?.video720 || video.streams?.video1080 || null;
    if (hd?.url) return { streamObj: hd, url: hd.url };
  }

  const streamObj =
    video.streams?.videoWithAudio?.protocol === 'https' || video.streams?.videoWithAudio?.protocol === 'http'
      ? video.streams.videoWithAudio
      : video.streams?.audioOnly || video.streams?.videoWithAudio || null;
  return { streamObj, url: streamObj?.url || video.videoUrl || null };
}

function getCachedVideo(videoId) {
  const id = String(videoId || '').trim();
  if (!id || !videoDetailsCache.has(id)) return null;
  const cached = videoDetailsCache.get(id);
  if (!cached || cached.expiresAt <= Date.now()) {
    videoDetailsCache.delete(id);
    return null;
  }
  // Renovar posición LRU al acertar caché
  videoDetailsCache.delete(id);
  videoDetailsCache.set(id, cached);
  return cached.payload;
}

function setCachedVideo(videoId, payload) {
  const now = Date.now();
  const expiresAt = now + VIDEO_CACHE_TTL_MS;
  pruneExpiredCaches();
  if (videoDetailsCache.has(videoId)) {
    videoDetailsCache.delete(videoId);
  }
  enforceMaxEntries(videoDetailsCache, VIDEO_CACHE_MAX_ENTRIES);
  videoDetailsCache.set(videoId, { timestamp: now, expiresAt, payload });

  // Indexar también las variantes de stream por videoId + modo/calidad
  const variants = [
    ['video', '360'],
    ['audio', 'audio'],
    ['video', '720'],
    ['video', '1080'],
  ];
  for (const [mode, quality] of variants) {
    const { streamObj, url } = selectStreamFromPayload(payload, mode, quality);
    if (!url) continue;
    const key = buildStreamCacheKey(videoId, mode, quality);
    if (streamEntryCache.has(key)) streamEntryCache.delete(key);
    enforceMaxEntries(streamEntryCache, STREAM_CACHE_MAX_ENTRIES);
    streamEntryCache.set(key, {
      timestamp: now,
      expiresAt,
      video: payload,
      streamObj,
      url,
    });
  }
}

function getCachedStreamEntry(videoId, mode = 'video', quality = '360') {
  const id = String(videoId || '').trim();
  const key = buildStreamCacheKey(id, mode, quality);
  if (!streamEntryCache.has(key)) return null;
  const cached = streamEntryCache.get(key);
  if (!cached || cached.expiresAt <= Date.now()) {
    streamEntryCache.delete(key);
    return null;
  }
  // Renovar posición LRU
  streamEntryCache.delete(key);
  streamEntryCache.set(key, cached);
  return { video: cached.video, streamObj: cached.streamObj, url: cached.url };
}

function invalidateVideoCache(videoId) {
  const id = String(videoId || '').trim();
  if (!id) return;
  videoDetailsCache.delete(id);
  const prefix = `${id}:`;
  for (const key of streamEntryCache.keys()) {
    if (key.startsWith(prefix)) {
      streamEntryCache.delete(key);
    }
  }
}

function getCacheStats() {
  pruneExpiredCaches();
  return {
    cachedVideos: videoDetailsCache.size,
    cachedStreams: streamEntryCache.size,
    ttlMinutes: Math.round(VIDEO_CACHE_TTL_MS / 60000),
    maxEntries: VIDEO_CACHE_MAX_ENTRIES,
    inFlight: inFlightVideoRequests.size + inFlightRefreshRequests.size,
  };
}

function clearVideoCache() {
  const cleared = videoDetailsCache.size;
  videoDetailsCache.clear();
  streamEntryCache.clear();
  return cleared;
}

function extractPrimaryStderrLine(details = '') {
  const lines = String(details || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const errorLine = lines.find((l) => /^ERROR:/i.test(l));
  return errorLine || lines[lines.length - 1] || '';
}

/**
 * Traduce solo errores inequívocos de yt-dlp a mensajes claros para la interfaz,
 * preservando el error real cuando no coincide con un caso conocido.
 */
function friendlyYtdlpError(details = '') {
  const d = String(details);
  if (/Private video/i.test(d)) return 'Este video es privado.';
  if (/members-only|Join this channel/i.test(d)) return 'Este video es solo para miembros del canal.';
  if (/Sign in to confirm your age|age-restricted|inappropriate for some users/i.test(d)) {
    return 'Este video tiene restricción de edad y requiere iniciar sesión en YouTube.';
  }
  if (/Video unavailable|This video is unavailable|This video has been removed|Video does not exist/i.test(d)) {
    return 'Este video no está disponible o fue eliminado.';
  }
  if (/This channel does not exist|404: Not Found|HTTP Error 404/i.test(d)) {
    return 'No se encontró ese canal o contenido.';
  }
  if (/Premieres in|live event will begin/i.test(d)) return 'Este video es un estreno que aún no comienza.';
  if (/Sign in to confirm you.re not a bot/i.test(d)) {
    return 'YouTube pidió verificación anti-bot. Actualiza el motor yt-dlp o inténtalo más tarde.';
  }
  if (/HTTP Error 429|Too Many Requests/i.test(d)) {
    return 'YouTube limitó temporalmente las consultas (429). Espera unos segundos e intenta de nuevo.';
  }
  if (/Temporary failure in name resolution|Failed to resolve|Network is unreachable/i.test(d)) {
    return 'No hay conexión estable desde el servidor hacia YouTube. Verifica la red del servidor.';
  }
  return null;
}

function statusForYtdlpError(details = '', error = {}) {
  if (error.code === 'ENOENT') return 503;
  if (error.killed) return 504;
  const d = String(details);
  if (/HTTP Error 429|Too Many Requests/i.test(d)) return 429;
  if (/Private video|members-only|Join this channel|Sign in to confirm your age|age-restricted|inappropriate/i.test(d)) return 403;
  if (/Video unavailable|This video is unavailable|This video has been removed|This channel does not exist|HTTP Error 404/i.test(d)) return 404;
  return 502;
}

/**
 * Ejecuta un binario del sistema sin invocar shell (evita inyección de comandos
 * y mantiene bajo consumo de recursos en Termux).
 */
function runCommand(command, args, timeout = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        maxBuffer: MAX_BUFFER,
        timeout,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const details = (stderr || error.message || '').trim();
          console.error(
            `[VidHub ${command} stderr] target=${args[0] || ''} code=${error.code || 'EXIT'} killed=${Boolean(error.killed)}:\n${details}`
          );
          const friendly = friendlyYtdlpError(details);
          const primaryLine = extractPrimaryStderrLine(details);
          const message = error.killed
            ? `Tiempo de espera agotado ejecutando ${command} (${Math.round(timeout / 1000)}s).`
            : friendly || primaryLine || `Error ejecutando ${command}`;
          const err = new Error(message);
          err.code = error.code;
          err.killed = error.killed;
          err.rawDetails = details;
          err.statusCode = statusForYtdlpError(details, error);
          return reject(err);
        }
        resolve({ stdout, stderr });
      }
    );
  });
}

/**
 * Ejecuta un proceso con spawn capturando salida combinada (útil para tareas
 * de mantenimiento como actualizar yt-dlp con pip).
 */
function spawnCommand(command, args, timeout = UPDATE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, timeout);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) {
        return reject(new Error(`Tiempo de espera agotado ejecutando ${command}`));
      }
      if (code !== 0) {
        const msg = (stderr || stdout || `Proceso terminó con código ${code}`).trim();
        return reject(new Error(msg));
      }
      resolve({ stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

/**
 * Selecciona la mejor miniatura disponible en un objeto de yt-dlp.
 */
function pickThumbnail(item) {
  if (item.thumbnail && typeof item.thumbnail === 'string') {
    return item.thumbnail;
  }
  if (Array.isArray(item.thumbnails) && item.thumbnails.length > 0) {
    const sorted = [...item.thumbnails]
      .filter((t) => t && typeof t.url === 'string')
      .sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)));
    if (sorted.length > 0) {
      return sorted[0].url;
    }
  }
  if (item.id) {
    return `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`;
  }
  return null;
}

/**
 * Normaliza un item de lista plana (--flat-playlist) a un resumen limpio.
 */
function mapVideoSummary(entry, fallbackChannel = null, fallbackHandle = null, fallbackChannelId = null) {
  return {
    id: entry.id || null,
    title: entry.title || 'Sin título',
    channel: entry.channel || entry.uploader || fallbackChannel || 'Desconocido',
    channelHandle: entry.uploader_id || fallbackHandle || null,
    channelId: entry.channel_id || fallbackChannelId || null,
    duration: typeof entry.duration === 'number' ? entry.duration : null,
    viewCount: typeof entry.view_count === 'number' ? entry.view_count : null,
    thumbnail: pickThumbnail(entry),
  };
}

/**
 * Obtiene la versión actual instalada de yt-dlp.
 */
async function getYtdlpVersion() {
  const { stdout } = await runCommand('yt-dlp', ['--version'], 10000);
  return stdout.trim();
}

/**
 * Busca hasta 15 videos en YouTube usando yt-dlp "ytsearch15:<query>" --flat-playlist -J.
 */
async function searchVideos(query) {
  const trimmed = String(query || '').trim();
  if (!trimmed) {
    const err = new Error('El parámetro "q" es obligatorio.');
    err.statusCode = 400;
    throw err;
  }

  const { stdout } = await runCommand('yt-dlp', [
    `ytsearch15:${trimmed}`,
    '--flat-playlist',
    ...OPTIONAL_IPV4_FLAGS,
    '-J',
    '--no-warnings',
  ]);

  const data = JSON.parse(stdout);
  const entries = Array.isArray(data.entries) ? data.entries : [];

  return entries
    .filter((entry) => entry && entry.id)
    .map((entry) => mapVideoSummary(entry));
}

/**
 * Obtiene los últimos 20 videos de un canal a partir de su @handle o channelId (UC...).
 */
async function getChannelVideos(rawHandle) {
  const trimmed = String(rawHandle || '').trim();
  if (!trimmed) {
    const err = new Error('El parámetro "handle" es obligatorio (ej. @nombre o UC...).');
    err.statusCode = 400;
    throw err;
  }

  const isChannelId = /^UC[a-zA-Z0-9_-]{16,32}$/.test(trimmed);
  let handle = trimmed;
  let channelUrl;

  if (isChannelId) {
    channelUrl = `https://www.youtube.com/channel/${trimmed}/videos`;
  } else {
    handle = trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
    if (!/^@[a-zA-Z0-9._-]{1,100}$/.test(handle)) {
      const err = new Error('Formato de handle o ID de canal inválido.');
      err.statusCode = 400;
      throw err;
    }
    channelUrl = `https://www.youtube.com/${handle}/videos`;
  }

  const { stdout } = await runCommand('yt-dlp', [
    channelUrl,
    '--flat-playlist',
    '--playlist-end',
    '20',
    ...OPTIONAL_IPV4_FLAGS,
    '-J',
    '--no-warnings',
  ]);

  const data = JSON.parse(stdout);
  const channelName = (data.channel || data.uploader || data.title || handle).replace(/ - Videos$/i, '');
  const resolvedHandle = data.uploader_id || handle;
  const resolvedChannelId = data.channel_id || (isChannelId ? trimmed : null);
  const entries = Array.isArray(data.entries) ? data.entries : [];

  let avatar = null;
  if (Array.isArray(data.thumbnails) && data.thumbnails.length > 0) {
    const avatarThumb = data.thumbnails.find((t) => t && t.id === 'avatar_uncropped')
      || data.thumbnails.find((t) => t && t.height && t.width && Math.abs(t.height - t.width) < 40)
      || data.thumbnails[data.thumbnails.length - 1];
    if (avatarThumb && avatarThumb.url) avatar = avatarThumb.url;
  }

  return {
    handle: resolvedHandle,
    channel: channelName,
    channelId: resolvedChannelId,
    subscriberCount: typeof data.channel_follower_count === 'number' ? data.channel_follower_count : null,
    avatar,
    videos: entries
      .filter((entry) => entry && entry.id)
      .slice(0, 20)
      .map((entry) => mapVideoSummary(entry, channelName, resolvedHandle, resolvedChannelId)),
  };
}

/**
 * Selecciona los mejores streams directos (video con audio, y solo audio).
 */
function pickBestStreams(formats = []) {
  const usable = formats.filter((f) => {
    if (!f || typeof f.url !== 'string' || !f.url.startsWith('http')) return false;
    if (f.ext === 'mhtml') return false;
    const note = String(f.format_note || '').toLowerCase();
    if (note.includes('storyboard')) return false;
    return true;
  });

  const isDirectHttp = (f) => f.protocol === 'https' || f.protocol === 'http';

  // 1. Video con audio (muxed / progresivo o HLS combinado)
  const combinedFormats = usable
    .filter((f) => f.vcodec && f.vcodec !== 'none' && f.acodec && f.acodec !== 'none')
    .sort((a, b) => {
      // Priorizar HTTP(S) progresivo directo y contenedor MP4 para máxima compatibilidad HTML5
      const aDirect = isDirectHttp(a) ? 1 : 0;
      const bDirect = isDirectHttp(b) ? 1 : 0;
      if (bDirect !== aDirect) return bDirect - aDirect;

      const aMp4 = a.ext === 'mp4' ? 1 : 0;
      const bMp4 = b.ext === 'mp4' ? 1 : 0;
      if (bMp4 !== aMp4) return bMp4 - aMp4;

      const heightDiff = (b.height || 0) - (a.height || 0);
      if (heightDiff !== 0) return heightDiff;

      return (b.tbr || 0) - (a.tbr || 0);
    });

  // 2. Solo audio (ideal para modo música en segundo plano)
  const audioOnlyFormats = usable
    .filter((f) => (!f.vcodec || f.vcodec === 'none') && f.acodec && f.acodec !== 'none')
    .sort((a, b) => {
      const aDirect = isDirectHttp(a) ? 1 : 0;
      const bDirect = isDirectHttp(b) ? 1 : 0;
      if (bDirect !== aDirect) return bDirect - aDirect;

      // Priorizar m4a/aac o webm/opus reproducibles directamente en navegadores/Android
      const scoreExt = (ext) => (ext === 'm4a' ? 2 : ext === 'webm' || ext === 'opus' ? 1 : 0);
      const extDiff = scoreExt(b.ext) - scoreExt(a.ext);
      if (extDiff !== 0) return extDiff;

      const abrDiff = (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0);
      return abrDiff;
    });

  // 3. Manifiesto HLS maestro (soporta hasta 1080p con audio y transmisiones en vivo)
  const hlsFormat = usable
    .filter((f) => f.protocol === 'm3u8_native' && typeof f.manifest_url === 'string')
    .sort((a, b) => (b.height || 0) - (a.height || 0))[0];
  const hlsManifestUrl = hlsFormat ? hlsFormat.manifest_url : null;

  // 4. Streams solo-video H.264 MP4 para remuxing HD al vuelo con ffmpeg -c copy (720p y 1080p)
  const pickVideoOnly = (maxHeight) => {
    const candidates = usable
      .filter(
        (f) =>
          isDirectHttp(f) &&
          f.vcodec &&
          f.vcodec !== 'none' &&
          (!f.acodec || f.acodec === 'none') &&
          (f.height || 0) <= maxHeight &&
          (f.height || 0) >= Math.min(480, maxHeight)
      )
      .sort((a, b) => {
        // Priorizar H.264 (avc1) + MP4 porque ffmpeg -c copy en fragmented MP4 funciona en el 100% de navegadores
        const aAvc = String(a.vcodec || '').startsWith('avc1') && a.ext === 'mp4' ? 1 : 0;
        const bAvc = String(b.vcodec || '').startsWith('avc1') && b.ext === 'mp4' ? 1 : 0;
        if (bAvc !== aAvc) return bAvc - aAvc;

        const heightDiff = (b.height || 0) - (a.height || 0);
        if (heightDiff !== 0) return heightDiff;

        return (b.tbr || 0) - (a.tbr || 0);
      });

    const best = candidates[0];
    if (!best) return null;
    return {
      url: best.url,
      formatId: best.format_id || null,
      ext: best.ext || null,
      height: best.height || null,
      width: best.width || null,
      fps: best.fps || null,
      vcodec: best.vcodec || null,
      protocol: best.protocol || null,
      availableAt: best.available_at || null,
      httpHeaders: best.http_headers || null,
    };
  };

  const video720 = pickVideoOnly(720);
  const video1080 = pickVideoOnly(1080);

  const bestVideo = combinedFormats[0] || null;
  const bestAudio = audioOnlyFormats[0] || bestVideo || null;

  return {
    video: bestVideo
      ? {
          url: bestVideo.url,
          formatId: bestVideo.format_id || null,
          ext: bestVideo.ext || null,
          height: bestVideo.height || null,
          width: bestVideo.width || null,
          fps: bestVideo.fps || null,
          vcodec: bestVideo.vcodec || null,
          acodec: bestVideo.acodec || null,
          protocol: bestVideo.protocol || null,
          availableAt: bestVideo.available_at || null,
          httpHeaders: bestVideo.http_headers || null,
        }
      : hlsManifestUrl
        ? {
            url: hlsManifestUrl,
            formatId: 'hls-master',
            ext: 'm3u8',
            height: hlsFormat.height || null,
            width: hlsFormat.width || null,
            fps: hlsFormat.fps || null,
            vcodec: hlsFormat.vcodec || null,
            acodec: 'aac',
            protocol: 'm3u8_native',
            availableAt: hlsFormat.available_at || null,
            httpHeaders: hlsFormat.http_headers || null,
          }
        : null,
    audio: bestAudio
      ? {
          url: bestAudio.url,
          formatId: bestAudio.format_id || null,
          ext: bestAudio.ext || null,
          abr: bestAudio.abr || bestAudio.tbr || null,
          asr: bestAudio.asr || null,
          acodec: bestAudio.acodec || null,
          protocol: bestAudio.protocol || null,
          availableAt: bestAudio.available_at || null,
          httpHeaders: bestAudio.http_headers || null,
        }
      : null,
    video720,
    video1080,
    hlsManifestUrl,
  };
}

function buildVideoPayload(data, id) {
  const streams = pickBestStreams(data.formats);
  const chapters = Array.isArray(data.chapters)
    ? data.chapters.map((ch) => ({
        title: ch.title || '',
        startTime: ch.start_time ?? 0,
        endTime: ch.end_time ?? null,
      }))
    : [];

  const fallbackDirectUrl = typeof data.url === 'string' ? data.url : null;

  return {
    id: data.id || id,
    title: data.title || 'Sin título',
    description: data.description || '',
    channel: data.channel || data.uploader || 'Desconocido',
    channelHandle: data.uploader_id || null,
    channelId: data.channel_id || null,
    duration: typeof data.duration === 'number' ? data.duration : null,
    uploadDate: data.upload_date || null,
    viewCount: typeof data.view_count === 'number' ? data.view_count : null,
    thumbnail: pickThumbnail(data),
    chapters,
    streams: {
      videoWithAudio: streams.video,
      audioOnly: streams.audio,
      video720: streams.video720,
      video1080: streams.video1080,
      hlsManifestUrl: streams.hlsManifestUrl,
    },
    videoUrl: streams.video ? streams.video.url : fallbackDirectUrl,
    audioUrl: streams.audio ? streams.audio.url : fallbackDirectUrl,
    hlsUrl: streams.hlsManifestUrl,
  };
}

/**
 * Extrae metadatos y URLs de stream con los flags probados y estables en Termux
 * (incluyendo `--js-runtimes node` y `--remote-components ejs:github` para el reto JS de YouTube).
 */
async function extractVideoWithYtdlp(id) {
  const videoUrl = `https://www.youtube.com/watch?v=${id}`;
  const startedAt = Date.now();

  const { stdout } = await runCommand('yt-dlp', [
    videoUrl,
    '--no-playlist',
    '--skip-download',
    '--js-runtimes',
    'node',
    '--remote-components',
    'ejs:github',
    ...OPTIONAL_IPV4_FLAGS,
    '-J',
    '--no-warnings',
  ]);

  const data = JSON.parse(stdout);
  const payload = buildVideoPayload(data, id);
  console.log(`[VidHub yt-dlp] ${id} resuelto en ${Date.now() - startedAt}ms`);
  return payload;
}

/**
 * Obtiene metadatos completos y URLs directas de stream para un video de YouTube,
 * intentando primero `youtubei.js` en memoria (rápido) con respaldo automático a `yt-dlp`,
 * con caché en memoria (TTL 45m) y deduplicación de peticiones concurrentes.
 */
async function getVideoDetails(videoId, { skipCache = false, forceYtdlp = false } = {}) {
  const id = String(videoId || '').trim();
  if (!isValidYoutubeId(id)) {
    const err = new Error('ID de video de YouTube inválido.');
    err.statusCode = 400;
    throw err;
  }

  if (!skipCache) {
    const cached = getCachedVideo(id);
    if (cached && (!forceYtdlp || cached._extractor !== 'youtubei.js')) {
      return cached;
    }

    // Si ya hay un refresco o una extracción en curso, reutilizar la misma promesa
    if (inFlightRefreshRequests.has(id)) {
      return inFlightRefreshRequests.get(id);
    }
    if (!forceYtdlp && inFlightVideoRequests.has(id)) {
      return inFlightVideoRequests.get(id);
    }
  } else if (inFlightRefreshRequests.has(id)) {
    // Evitar lanzar múltiples extracciones paralelas si varios Range requests reciben 403 a la vez
    return inFlightRefreshRequests.get(id);
  }

  const targetMap = skipCache || forceYtdlp ? inFlightRefreshRequests : inFlightVideoRequests;
  const fetchPromise = (async () => {
    let payload = null;
    if (!forceYtdlp) {
      try {
        payload = await extractVideoWithInnertube(id);
      } catch (err) {
        console.warn(
          `[VidHub Fast] youtubei.js falló para ${id}, usando fallback yt-dlp: ${err?.message || err}`
        );
      }
    }

    if (!payload) {
      payload = await extractVideoWithYtdlp(id);
      payload._extractor = 'yt-dlp';
    }

    setCachedVideo(id, payload);
    return payload;
  })();

  targetMap.set(id, fetchPromise);
  try {
    return await fetchPromise;
  } finally {
    if (targetMap.get(id) === fetchPromise) {
      targetMap.delete(id);
    }
  }
}

/**
 * Resuelve rápidamente una entrada de stream por videoId + modo/calidad,
 * usando caché indexada, `youtubei.js` como motor principal y fallback automático a `yt-dlp`.
 */
async function resolveStreamDetails(videoId, mode = 'video', quality = '360', { skipCache = false } = {}) {
  const id = String(videoId || '').trim();
  if (!isValidYoutubeId(id)) {
    const err = new Error('ID de video de YouTube inválido.');
    err.statusCode = 400;
    throw err;
  }

  if (!skipCache) {
    const cachedEntry = getCachedStreamEntry(id, mode, quality);
    if (cachedEntry?.url) return cachedEntry;
  }

  // Si viene de un reintento por 403/410 (skipCache=true), forzar respaldo directo con yt-dlp
  let video = await getVideoDetails(id, { skipCache, forceYtdlp: skipCache });
  let selected = selectStreamFromPayload(video, mode, quality);

  // Si youtubei.js no entregó el formato específico pedido (ej. video combinado 360p), caer a yt-dlp
  if (!selected.url && video?._extractor === 'youtubei.js') {
    console.warn(
      `[VidHub Fast] youtubei.js falló para ${id}, usando fallback yt-dlp: sin formato ${mode}/${quality} reproducible`
    );
    video = await getVideoDetails(id, { skipCache: true, forceYtdlp: true });
    selected = selectStreamFromPayload(video, mode, quality);
  }

  return { video, streamObj: selected.streamObj, url: selected.url };
}

/**
 * Cola secuencial ligera de pre-carga (concurrencia = 1 para proteger CPU en Termux).
 * Soporta prioridad alta (al tocar una tarjeta) y deduplica contra caché e in-flight.
 */
const MAX_PREFETCH_QUEUE = 4;
const prefetchQueue = [];
let isPrefetching = false;

async function drainPrefetchQueue() {
  if (isPrefetching) return;
  isPrefetching = true;
  try {
    while (prefetchQueue.length > 0) {
      const id = prefetchQueue.shift();
      if (!id) continue;
      if (getCachedVideo(id) || inFlightVideoRequests.has(id) || inFlightRefreshRequests.has(id)) {
        continue;
      }
      try {
        await getVideoDetails(id);
      } catch (err) {
        console.warn(`[VidHub Prefetch] Omitido ${id}: ${err.message}`);
      }
    }
  } finally {
    isPrefetching = false;
  }
}

function prefetchVideos(ids = [], { priority = false } = {}) {
  if (!Array.isArray(ids)) return { queued: 0, queueSize: prefetchQueue.length };

  const cleanIds = [];
  for (const raw of ids) {
    const id = String(raw || '').trim();
    if (!isValidYoutubeId(id)) continue;
    if (cleanIds.includes(id)) continue;
    if (getCachedVideo(id)) continue;
    if (inFlightVideoRequests.has(id) || inFlightRefreshRequests.has(id)) continue;
    cleanIds.push(id);
    if (cleanIds.length >= 2) break;
  }

  let queued = 0;
  for (const id of priority ? [...cleanIds].reverse() : cleanIds) {
    const existingIdx = prefetchQueue.indexOf(id);
    if (existingIdx !== -1) {
      if (priority && existingIdx > 0) {
        prefetchQueue.splice(existingIdx, 1);
        prefetchQueue.unshift(id);
      }
      continue;
    }

    if (priority) {
      prefetchQueue.unshift(id);
      if (prefetchQueue.length > MAX_PREFETCH_QUEUE) {
        prefetchQueue.pop();
      }
    } else {
      if (prefetchQueue.length >= MAX_PREFETCH_QUEUE) continue;
      prefetchQueue.push(id);
    }
    queued += 1;
  }

  if (prefetchQueue.length > 0 && !isPrefetching) {
    void drainPrefetchQueue();
  }

  return { queued, queueSize: prefetchQueue.length };
}

const MIX_CACHE_TTL_MS = 30 * 60 * 1000;
const MIX_CACHE_MAX_ENTRIES = 60;
const mixCache = new Map();

function parseDurationTextToSec(text) {
  if (!text || typeof text !== 'string') return 0;
  const parts = text.trim().split(':').map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function getCachedMix(key) {
  const entry = mixCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    mixCache.delete(key);
    return null;
  }
  mixCache.delete(key);
  mixCache.set(key, entry);
  return entry.data;
}

function setCachedMix(key, data) {
  if (mixCache.has(key)) mixCache.delete(key);
  mixCache.set(key, { data, expiresAt: Date.now() + MIX_CACHE_TTL_MS });
  while (mixCache.size > MIX_CACHE_MAX_ENTRIES) {
    const oldest = mixCache.keys().next().value;
    if (!oldest) break;
    mixCache.delete(oldest);
  }
}

/**
 * Obtiene el Mix real de YouTube (RD<videoId>) usando el endpoint público InnerTube /youtubei/v1/next
 * en ~300-500ms sin lanzar yt-dlp ni saturar la CPU de Termux.
 */
async function getYouTubeMix(videoId, { listId = null, limit = 25 } = {}) {
  const cleanId = String(videoId || '').trim();
  if (!isValidYoutubeId(cleanId)) {
    const err = new Error('ID de video inválido para generar Mix.');
    err.statusCode = 400;
    throw err;
  }

  const effectiveListId =
    listId && /^[a-zA-Z0-9_-]{10,64}$/.test(String(listId).trim())
      ? String(listId).trim()
      : `RD${cleanId}`;
  const cacheKey = `${cleanId}:${effectiveListId}`;
  const cached = getCachedMix(cacheKey);
  if (cached) return cached;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
        'Accept-Language': 'es-PE,es;q=0.9',
      },
      body: JSON.stringify({
        videoId: cleanId,
        playlistId: effectiveListId,
        context: {
          client: {
            clientName: 'WEB',
            clientVersion: '2.20241120.01.00',
            hl: 'es',
            gl: 'PE',
          },
        },
      }),
    });

    if (!res.ok) {
      throw new Error(`YouTube Mix respondió HTTP ${res.status}`);
    }

    const data = await res.json();
    const playlistObj = data?.contents?.twoColumnWatchNextResults?.playlist?.playlist;
    const panelContents = Array.isArray(playlistObj?.contents) ? playlistObj.contents : [];
    const seen = new Set();
    const videos = [];

    for (const item of panelContents) {
      const r = item?.playlistPanelVideoRenderer;
      const vid = r?.videoId;
      if (!vid || !isValidYoutubeId(vid) || seen.has(vid)) continue;
      seen.add(vid);
      const title =
        r?.title?.simpleText ||
        (Array.isArray(r?.title?.runs) ? r.title.runs.map((x) => x.text).join('') : '') ||
        'Sin título';
      const channel =
        r?.shortBylineText?.runs?.[0]?.text ||
        r?.longBylineText?.runs?.[0]?.text ||
        'YouTube';
      const lenText = r?.lengthText?.simpleText || '';
      videos.push({
        id: vid,
        title,
        channel,
        channelHandle: null,
        channelId: r?.shortBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId || null,
        duration: parseDurationTextToSec(lenText),
        views: 0,
        thumbnail: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
      });
      if (videos.length >= limit) break;
    }

    // Fallback a videos relacionados laterales (compactVideoRenderer) si el panel Mix vino vacío
    if (videos.length < 3) {
      const secondary = data?.contents?.twoColumnWatchNextResults?.secondaryResults?.secondaryResults?.results || [];
      for (const item of secondary) {
        const c = item?.compactVideoRenderer;
        const vid = c?.videoId;
        if (!vid || !isValidYoutubeId(vid) || seen.has(vid)) continue;
        seen.add(vid);
        const title =
          c?.title?.simpleText ||
          (Array.isArray(c?.title?.runs) ? c.title.runs.map((x) => x.text).join('') : '') ||
          'Sin título';
        const channel = c?.shortBylineText?.runs?.[0]?.text || c?.longBylineText?.runs?.[0]?.text || 'YouTube';
        const lenText = c?.lengthText?.simpleText || '';
        videos.push({
          id: vid,
          title,
          channel,
          channelHandle: null,
          channelId: c?.shortBylineText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId || null,
          duration: parseDurationTextToSec(lenText),
          views: 0,
          thumbnail: `https://i.ytimg.com/vi/${vid}/hqdefault.jpg`,
        });
        if (videos.length >= limit) break;
      }
    }

    // Construir resumen de artistas distintos (como "Taburete, Dvicio, Mau y Ricky y más")
    const uniqueArtists = [];
    const artistSet = new Set();
    for (const v of videos) {
      const cleanArtist = String(v.channel || '')
        .replace(/\s*-\s*Topic$/i, '')
        .replace(/\s*Oficial$/i, '')
        .trim();
      const norm = cleanArtist.toLowerCase();
      if (cleanArtist && !artistSet.has(norm)) {
        artistSet.add(norm);
        uniqueArtists.push(cleanArtist);
        if (uniqueArtists.length >= 4) break;
      }
    }

    const artistsSummary =
      uniqueArtists.length > 2
        ? `${uniqueArtists.slice(0, 3).join(', ')} y más`
        : uniqueArtists.join(', ') || 'Varios artistas';

    const rawTitle = playlistObj?.title || (videos[0]?.title ? `Mix: ${videos[0].title}` : 'Mix de YouTube');
    const result = {
      id: effectiveListId,
      listId: effectiveListId,
      seedVideoId: cleanId,
      title: rawTitle,
      artistsSummary,
      thumbnail: videos[0]?.thumbnail || `https://i.ytimg.com/vi/${cleanId}/hqdefault.jpg`,
      count: videos.length,
      videos,
    };

    if (videos.length > 0) {
      setCachedMix(cacheKey, result);
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Genera hasta 4 tarjetas de Mixes personalizados (estilo YouTube) a partir de canciones semilla del usuario.
 */
async function getPersonalMixes(seeds = []) {
  const validSeeds = [];
  const seen = new Set();
  for (const raw of Array.isArray(seeds) ? seeds : []) {
    const id = typeof raw === 'string' ? raw.trim() : String(raw?.id || '').trim();
    if (!isValidYoutubeId(id) || seen.has(id)) continue;
    seen.add(id);
    validSeeds.push(id);
    if (validSeeds.length >= 4) break;
  }

  const mixes = [];
  // Concurrencia suave (2 en paralelo) para no cargar Termux
  for (let i = 0; i < validSeeds.length; i += 2) {
    const batch = validSeeds.slice(i, i + 2);
    const settled = await Promise.allSettled(
      batch.map((id) => getYouTubeMix(id, { limit: 25 }))
    );
    for (const item of settled) {
      if (item.status === 'fulfilled' && item.value?.videos?.length >= 3) {
        mixes.push(item.value);
      }
    }
  }
  return mixes;
}

/**
 * Importa hasta 50 videos de una playlist pública o Mix/Radio (list=RD...) de YouTube.
 */
async function getPlaylistVideos(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    const err = new Error('Debes indicar el enlace o ID de la playlist.');
    err.statusCode = 400;
    throw err;
  }

  let listId = null;
  let videoIdParam = null;
  try {
    const parsed = new URL(trimmed);
    listId = parsed.searchParams.get('list');
    videoIdParam = parsed.searchParams.get('v');
  } catch {
    if (/^[a-zA-Z0-9_-]{10,64}$/.test(trimmed)) {
      listId = trimmed;
    }
  }

  if (!listId || !/^[a-zA-Z0-9_-]{10,64}$/.test(listId)) {
    const err = new Error('Enlace o ID de playlist inválido.');
    err.statusCode = 400;
    throw err;
  }

  const isRadioMix = /^RD/i.test(listId);
  let seedVideoId = isValidYoutubeId(videoIdParam) ? videoIdParam : null;
  if (!seedVideoId && isRadioMix) {
    const rdMatch = /^RD(?:AMVM|MM)?([a-zA-Z0-9_-]{11})$/i.exec(listId);
    if (rdMatch && isValidYoutubeId(rdMatch[1])) {
      seedVideoId = rdMatch[1];
    }
  }

  // Para Mixes de YouTube (list=RD...), usar primero InnerTube /youtubei/v1/next (real, variado y ~400ms)
  if (isRadioMix && seedVideoId) {
    try {
      const mix = await getYouTubeMix(seedVideoId, { listId, limit: 30 });
      if (mix?.videos?.length > 0) {
        return {
          id: mix.id,
          title: mix.title,
          artistsSummary: mix.artistsSummary,
          count: mix.count,
          videos: mix.videos,
        };
      }
    } catch (err) {
      console.warn(`[VidHub Mix] InnerTube falló para ${listId}, probando yt-dlp: ${err.message}`);
    }
  }

  // En YouTube, las listas Mix/Radio (list=RD...) no cargan con /playlist?list=, requieren /watch?v=...&list=
  const playlistUrl =
    isRadioMix && seedVideoId
      ? `https://www.youtube.com/watch?v=${seedVideoId}&list=${listId}`
      : `https://www.youtube.com/playlist?list=${listId}`;

  const ytdlpArgs = [
    playlistUrl,
    '--yes-playlist',
    '--flat-playlist',
    '--playlist-end',
    isRadioMix ? '30' : '50',
    ...OPTIONAL_IPV4_FLAGS,
    '-J',
    '--no-warnings',
  ];

  try {
    const { stdout } = await runCommand('yt-dlp', ytdlpArgs);
    const data = JSON.parse(stdout);
    const entries = Array.isArray(data.entries) ? data.entries : [];
    const videos = entries
      .filter((entry) => entry && entry.id && isValidYoutubeId(entry.id))
      .slice(0, 50)
      .map((entry) => mapVideoSummary(entry));

    if (videos.length > 0) {
      return {
        id: data.id || listId,
        title: data.title || (isRadioMix ? 'Mix de YouTube' : 'Playlist importada'),
        count: videos.length,
        videos,
      };
    }
  } catch (err) {
    if (!seedVideoId) {
      throw err;
    }
    console.warn(`[VidHub Playlist] Mix ${listId} falló con yt-dlp, usando fallback desde video semilla ${seedVideoId}: ${err.message}`);
  }

  // Fallback inteligente para Mixes dinámicos (RD...) si YouTube restringe el Mix sin cookies:
  // carga el video semilla y arma un Mix automático con temas relacionados.
  if (seedVideoId) {
    const seed = await getVideoDetails(seedVideoId);
    const seedSummary = {
      id: seed.id,
      title: seed.title,
      channel: seed.channel,
      channelHandle: seed.channelHandle || null,
      channelId: seed.channelId || null,
      duration: seed.duration || 0,
      views: seed.views || 0,
      thumbnail: seed.thumbnail || `https://i.ytimg.com/vi/${seed.id}/hqdefault.jpg`,
    };
    const searchSeed = `${seed.channel || ''} ${seed.title || ''}`.trim().slice(0, 70);
    let related = [];
    try {
      related = await searchVideos(searchSeed, 15);
    } catch {
      related = [];
    }
    const seen = new Set([seedSummary.id]);
    const mixVideos = [seedSummary];
    for (const item of related) {
      if (item?.id && isValidYoutubeId(item.id) && !seen.has(item.id)) {
        seen.add(item.id);
        mixVideos.push(item);
      }
    }
    return {
      id: listId,
      title: `Mix · ${seed.title || 'YouTube'}`,
      count: mixVideos.length,
      videos: mixVideos,
    };
  }

  return {
    id: listId,
    title: 'Playlist importada',
    count: 0,
    videos: [],
  };
}

/**
 * Actualiza yt-dlp mediante `pip install -U yt-dlp` y devuelve la nueva versión.
 */
async function updateYtdlpEngine() {
  let pipResult;
  try {
    pipResult = await spawnCommand('pip', ['install', '-U', 'yt-dlp[default]']);
  } catch (err) {
    // Fallback por si pip no está expuesto directamente en PATH pero python3/python sí
    if (err.code === 'ENOENT') {
      pipResult = await spawnCommand('python3', ['-m', 'pip', 'install', '-U', 'yt-dlp[default]']);
    } else {
      throw err;
    }
  }

  const version = await getYtdlpVersion();
  return {
    version,
    output: pipResult.stdout,
  };
}

let cachedFfmpegAvailable = null;
async function checkFfmpegAvailable() {
  if (cachedFfmpegAvailable !== null) return cachedFfmpegAvailable;
  try {
    await runCommand('ffmpeg', ['-version'], 5000);
    cachedFfmpegAvailable = true;
  } catch {
    cachedFfmpegAvailable = false;
  }
  return cachedFfmpegAvailable;
}

module.exports = {
  initInnertube,
  isValidYoutubeId,
  getYtdlpVersion,
  checkFfmpegAvailable,
  searchVideos,
  getChannelVideos,
  getPlaylistVideos,
  getYouTubeMix,
  getPersonalMixes,
  getVideoDetails,
  resolveStreamDetails,
  invalidateVideoCache,
  getCacheStats,
  clearVideoCache,
  prefetchVideos,
  updateYtdlpEngine,
};
