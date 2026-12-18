const { execFile, spawn } = require('child_process');

const MAX_BUFFER = 25 * 1024 * 1024; // 25 MB para soportar JSON extensos de yt-dlp -J
const DEFAULT_TIMEOUT_MS = 60 * 1000; // 60s por consulta
const UPDATE_TIMEOUT_MS = 3 * 60 * 1000; // 3 min para pip install -U yt-dlp
const VIDEO_CACHE_TTL_MS = 20 * 60 * 1000; // 20 min de caché en memoria para evitar re-ejecutar yt-dlp en cada Range request

const videoDetailsCache = new Map();
const inFlightVideoRequests = new Map();

function invalidateVideoCache(videoId) {
  videoDetailsCache.delete(String(videoId || '').trim());
}

function getCacheStats() {
  return {
    cachedVideos: videoDetailsCache.size,
  };
}

function clearVideoCache() {
  const cleared = videoDetailsCache.size;
  videoDetailsCache.clear();
  return cleared;
}

/**
 * Traduce los errores técnicos de yt-dlp a mensajes claros para la interfaz.
 */
function friendlyYtdlpError(details = '') {
  const d = String(details);
  if (/Private video/i.test(d)) return 'Este video es privado.';
  if (/members-only|Join this channel/i.test(d)) return 'Este video es solo para miembros del canal.';
  if (/Sign in to confirm your age|age-restricted|inappropriate for some users/i.test(d)) {
    return 'Este video tiene restricción de edad y requiere iniciar sesión en YouTube.';
  }
  if (/Video unavailable|This video is unavailable|has been removed|does not exist|is not available/i.test(d)) {
    return 'Este video no está disponible o fue eliminado.';
  }
  if (/This channel does not exist|404: Not Found|HTTP Error 404/i.test(d)) {
    return 'No se encontró ese canal o contenido.';
  }
  if (/Premieres in|live event will begin/i.test(d)) return 'Este video es un estreno que aún no comienza.';
  if (/Sign in to confirm you.re not a bot/i.test(d)) {
    return 'YouTube pidió verificación anti-bot. Actualiza el motor yt-dlp o inténtalo más tarde.';
  }
  return null;
}

function statusForYtdlpError(details = '', error = {}) {
  if (error.code === 'ENOENT') return 503;
  if (error.killed) return 504;
  const d = String(details);
  if (/Private video|members-only|Join this channel|Sign in to confirm your age|age-restricted|inappropriate/i.test(d)) return 403;
  if (/Video unavailable|unavailable|removed|does not exist|not available|404/i.test(d)) return 404;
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
          const err = new Error(friendlyYtdlpError(details) || details || `Error ejecutando ${command}`);
          err.code = error.code;
          err.killed = error.killed;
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

/**
 * Obtiene metadatos completos y URLs directas de stream para un video de YouTube.
 */
async function getVideoDetails(videoId, { skipCache = false } = {}) {
  const id = String(videoId || '').trim();
  if (!/^[a-zA-Z0-9_-]{6,20}$/.test(id)) {
    const err = new Error('ID de video inválido.');
    err.statusCode = 400;
    throw err;
  }

  if (!skipCache && videoDetailsCache.has(id)) {
    const cached = videoDetailsCache.get(id);
    if (Date.now() - cached.timestamp < VIDEO_CACHE_TTL_MS) {
      return cached.payload;
    }
    videoDetailsCache.delete(id);
  }

  // Deduplicar peticiones simultáneas al mismo video (ej. /api/video/:id y /api/stream/:id al mismo tiempo)
  if (!skipCache && inFlightVideoRequests.has(id)) {
    return inFlightVideoRequests.get(id);
  }

  const fetchPromise = (async () => {
    const videoUrl = `https://www.youtube.com/watch?v=${id}`;
    const { stdout } = await runCommand('yt-dlp', [
      videoUrl,
      '--no-playlist',
      '--js-runtimes',
      'node',
      '--remote-components',
      'ejs:github',
      '-J',
      '--no-warnings',
    ]);

    const data = JSON.parse(stdout);
    const streams = pickBestStreams(data.formats);
    const chapters = Array.isArray(data.chapters)
      ? data.chapters.map((ch) => ({
          title: ch.title || '',
          startTime: ch.start_time ?? 0,
          endTime: ch.end_time ?? null,
        }))
      : [];

    const fallbackDirectUrl = typeof data.url === 'string' ? data.url : null;

    const payload = {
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

    if (videoDetailsCache.size >= 100) {
      const oldestKey = videoDetailsCache.keys().next().value;
      if (oldestKey) videoDetailsCache.delete(oldestKey);
    }
    videoDetailsCache.set(id, { timestamp: Date.now(), payload });

    return payload;
  })();

  inFlightVideoRequests.set(id, fetchPromise);
  try {
    return await fetchPromise;
  } finally {
    inFlightVideoRequests.delete(id);
  }
}

/**
 * Pre-carga silenciosamente en segundo plano hasta 2 videos siguientes de la cola
 * de forma secuencial para no saturar la CPU en Termux.
 */
let isPrefetching = false;
async function prefetchVideos(ids = []) {
  if (isPrefetching || !Array.isArray(ids)) return;
  const candidates = ids
    .map((x) => String(x || '').trim())
    .filter((id) => /^[a-zA-Z0-9_-]{6,20}$/.test(id) && !videoDetailsCache.has(id))
    .slice(0, 2);

  if (candidates.length === 0) return;

  isPrefetching = true;
  try {
    for (const id of candidates) {
      try {
        await getVideoDetails(id);
      } catch {
        // Ignorar errores silenciosos en pre-carga
      }
    }
  } finally {
    isPrefetching = false;
  }
}

/**
 * Importa hasta 50 videos de una playlist pública de YouTube a partir de su URL o parámetro `list=`.
 */
async function getPlaylistVideos(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    const err = new Error('Debes indicar el enlace o ID de la playlist.');
    err.statusCode = 400;
    throw err;
  }

  let listId = null;
  try {
    const parsed = new URL(trimmed);
    listId = parsed.searchParams.get('list');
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

  const playlistUrl = `https://www.youtube.com/playlist?list=${listId}`;
  const { stdout } = await runCommand('yt-dlp', [
    playlistUrl,
    '--flat-playlist',
    '--playlist-end',
    '50',
    '-J',
    '--no-warnings',
  ]);

  const data = JSON.parse(stdout);
  const entries = Array.isArray(data.entries) ? data.entries : [];
  const videos = entries
    .filter((entry) => entry && entry.id)
    .slice(0, 50)
    .map((entry) => mapVideoSummary(entry));

  return {
    id: data.id || listId,
    title: data.title || 'Playlist importada',
    count: videos.length,
    videos,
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
  getYtdlpVersion,
  checkFfmpegAvailable,
  searchVideos,
  getChannelVideos,
  getPlaylistVideos,
  getVideoDetails,
  invalidateVideoCache,
  getCacheStats,
  clearVideoCache,
  prefetchVideos,
  updateYtdlpEngine,
};
