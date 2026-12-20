/**
 * Motor principal de extracción rápida en memoria basado en `youtubei.js` (Innertube).
 * - Mantiene una única instancia reutilizable de `Innertube.create()` al arrancar el servidor.
 * - Resuelve URLs de video/audio en ~200-600ms sin lanzar subprocesos.
 * - Si falla, no entrega URL reproducible o recibe 403/decipher, el llamador (`ytdlp.js`)
 *   cae automáticamente a `yt-dlp` como respaldo sin cortar la reproducción.
 */

const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const INNERTUBE_CLIENTS = ['IOS', 'ANDROID_VR', 'WEB'];
const EXTRACT_TIMEOUT_MS = 8500;

let innertubeInstance = null;
let initPromise = null;
let shimConfigured = false;

function withTimeout(promise, ms, label) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timeout (${ms}ms) en ${label}`));
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

/**
 * Inicializa una única instancia reutilizable de `Innertube.create()` al arrancar el servidor.
 */
async function initInnertube() {
  if (innertubeInstance) return innertubeInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const startedAt = Date.now();
    const { Innertube, Platform, Log } = await import('youtubei.js');

    // Silenciar advertencias ruidosas del parser interno de youtubei.js
    if (Log && typeof Log.setLevel === 'function' && Log.Level) {
      Log.setLevel(Log.Level.NONE);
    }

    // Registrar evaluador JS en memoria para descifrar firmas `sig` y parámetro `n` en youtubei.js v15+
    if (!shimConfigured && Platform?.shim) {
      Platform.shim.eval = async (data, env) => {
        const properties = [];
        if (env?.n) {
          properties.push(`n: exportedVars.nFunction(${JSON.stringify(env.n)})`);
        }
        if (env?.sig) {
          properties.push(`sig: exportedVars.sigFunction(${JSON.stringify(env.sig)})`);
        }
        const code = `${data.output}\nreturn { ${properties.join(', ')} };`;
        // eslint-disable-next-line no-new-func
        return new Function(code)();
      };
      shimConfigured = true;
    }

    const yt = await Innertube.create({
      lang: 'es',
      location: 'PE',
    });
    innertubeInstance = yt;
    console.log(`[VidHub Fast] Cliente Innertube (youtubei.js) listo en ${Date.now() - startedAt}ms`);
    return yt;
  })().catch((err) => {
    initPromise = null;
    console.warn(`[VidHub Fast] No se pudo inicializar youtubei.js: ${err?.message || err}`);
    throw err;
  });

  return initPromise;
}

function getClientUserAgent(client) {
  if (client === 'IOS') {
    return 'com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)';
  }
  if (client === 'ANDROID_VR') {
    return 'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';
  }
  return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';
}

function extractExt(mimeType = '') {
  const mime = String(mimeType).toLowerCase();
  if (mime.includes('audio/mp4') || mime.includes('mp4a')) return 'm4a';
  if (mime.includes('video/mp4')) return 'mp4';
  if (mime.includes('webm')) return 'webm';
  return null;
}

function extractCodec(mimeType = '', kind = 'video') {
  const match = /codecs="([^"]+)"/i.exec(String(mimeType));
  if (!match) return null;
  const parts = match[1].split(',').map((s) => s.trim());
  if (kind === 'audio') {
    return parts.length > 1 ? parts[1] : parts[0];
  }
  return parts[0] || null;
}

async function resolveFormatUrl(format, player) {
  if (!format) return null;
  try {
    if (typeof format.decipher === 'function' && player) {
      const deciphered = await format.decipher(player);
      if (typeof deciphered === 'string' && deciphered.startsWith('http')) {
        return deciphered;
      }
    }
  } catch (err) {
    // Si tiene url directa sin cifrar, usarla; si no, propagar error para que dispare fallback
    if (typeof format.url === 'string' && format.url.startsWith('http')) {
      return format.url;
    }
    throw new Error(`Error descifrando formato itag=${format.itag}: ${err?.message || err}`);
  }
  if (typeof format.url === 'string' && format.url.startsWith('http')) {
    return format.url;
  }
  return null;
}

function scoreCombinedFormat(fmt) {
  const ext = extractExt(fmt.mime_type);
  const vcodec = String(extractCodec(fmt.mime_type, 'video') || '');
  const isMp4 = ext === 'mp4' ? 1 : 0;
  const isAvc = vcodec.startsWith('avc1') ? 1 : 0;
  const height = Number(fmt.height) || 0;
  const targetDiff = Math.abs(height - 360);
  const bitrate = Number(fmt.bitrate) || 0;
  return isMp4 * 1e9 + isAvc * 1e8 + (height <= 720 ? 1e7 : 0) - targetDiff * 1e4 + Math.min(bitrate, 5e6) / 1000;
}

function scoreAudioFormat(fmt) {
  const mime = String(fmt.mime_type || '').toLowerCase();
  const isM4a = mime.includes('audio/mp4') || mime.includes('mp4a') ? 1 : 0;
  const bitrate = Number(fmt.bitrate) || 0;
  return isM4a * 1e8 + bitrate;
}

function scoreVideoOnlyFormat(fmt, maxHeight) {
  const ext = extractExt(fmt.mime_type);
  const vcodec = String(extractCodec(fmt.mime_type, 'video') || '');
  const isAvcMp4 = ext === 'mp4' && vcodec.startsWith('avc1') ? 1 : 0;
  const height = Number(fmt.height) || 0;
  if (height <= 0 || height > maxHeight) return -1;
  const bitrate = Number(fmt.bitrate) || 0;
  return isAvcMp4 * 1e9 + height * 1e5 + Math.min(bitrate, 2e7) / 1000;
}

function mapStreamObj(fmt, url, client) {
  if (!fmt || !url) return null;
  const mime = String(fmt.mime_type || '');
  const ext = extractExt(mime);
  return {
    url,
    formatId: fmt.itag != null ? String(fmt.itag) : null,
    ext,
    height: fmt.height || null,
    width: fmt.width || null,
    fps: fmt.fps || null,
    vcodec: fmt.has_video ? extractCodec(mime, 'video') : null,
    acodec: fmt.has_audio ? extractCodec(mime, 'audio') : null,
    abr: fmt.bitrate ? Math.round(fmt.bitrate / 1000) : null,
    asr: fmt.audio_sample_rate ? Number(fmt.audio_sample_rate) : null,
    protocol: 'https',
    availableAt: null,
    httpHeaders: {
      'User-Agent': getClientUserAgent(client),
    },
  };
}

/**
 * Extrae metadatos y URLs directas de stream con `youtubei.js` en memoria.
 * Devuelve un objeto 100% compatible con `buildVideoPayload` de `ytdlp.js`.
 */
async function extractVideoWithInnertube(videoId) {
  const id = String(videoId || '').trim();
  if (!YOUTUBE_ID_REGEX.test(id)) {
    throw new Error('ID de YouTube inválido');
  }

  const startedAt = Date.now();
  const yt = await withTimeout(initInnertube(), EXTRACT_TIMEOUT_MS, 'Innertube.create');
  let lastReason = 'sin formatos reproducibles';

  for (const client of INNERTUBE_CLIENTS) {
    try {
      const info = await withTimeout(
        yt.getBasicInfo(id, { client }),
        EXTRACT_TIMEOUT_MS,
        `getBasicInfo(${client})`
      );

      const playability = info?.playability_status;
      if (playability?.status && playability.status !== 'OK') {
        lastReason = `${client}: ${playability.status} (${playability.reason || 'no reproducible'})`;
        continue;
      }

      const sd = info?.streaming_data;
      if (!sd) {
        lastReason = `${client}: sin streaming_data`;
        continue;
      }

      const formats = Array.isArray(sd.formats) ? sd.formats : [];
      const adaptiveFormats = Array.isArray(sd.adaptive_formats) ? sd.adaptive_formats : [];
      const hlsManifestUrl = typeof sd.hls_manifest_url === 'string' ? sd.hls_manifest_url : null;

      const combinedCandidates = formats
        .filter((f) => f && f.has_video && f.has_audio)
        .sort((a, b) => scoreCombinedFormat(b) - scoreCombinedFormat(a));

      const audioCandidates = adaptiveFormats
        .filter((f) => f && f.has_audio && !f.has_video)
        .sort((a, b) => scoreAudioFormat(b) - scoreAudioFormat(a));

      const video360Candidates = adaptiveFormats
        .filter((f) => f && f.has_video && !f.has_audio && scoreVideoOnlyFormat(f, 360) > 0)
        .sort((a, b) => scoreVideoOnlyFormat(b, 360) - scoreVideoOnlyFormat(a, 360));

      const video720Candidates = adaptiveFormats
        .filter((f) => f && f.has_video && !f.has_audio && scoreVideoOnlyFormat(f, 720) > 0)
        .sort((a, b) => scoreVideoOnlyFormat(b, 720) - scoreVideoOnlyFormat(a, 720));

      const video1080Candidates = adaptiveFormats
        .filter((f) => f && f.has_video && !f.has_audio && scoreVideoOnlyFormat(f, 1080) > 0)
        .sort((a, b) => scoreVideoOnlyFormat(b, 1080) - scoreVideoOnlyFormat(a, 1080));

      const player = yt.session?.player;
      const bestCombinedFmt = combinedCandidates[0] || null;
      const bestAudioFmt = audioCandidates[0] || bestCombinedFmt || null;
      const best360Fmt = video360Candidates[0] || null;
      const best720Fmt = video720Candidates[0] || null;
      const best1080Fmt = video1080Candidates[0] || null;

      const [combinedUrl, audioUrl, v360Url, v720Url, v1080Url] = await Promise.all([
        resolveFormatUrl(bestCombinedFmt, player).catch(() => null),
        bestAudioFmt === bestCombinedFmt
          ? Promise.resolve(null)
          : resolveFormatUrl(bestAudioFmt, player).catch(() => null),
        resolveFormatUrl(best360Fmt, player).catch(() => null),
        resolveFormatUrl(best720Fmt, player).catch(() => null),
        resolveFormatUrl(best1080Fmt, player).catch(() => null),
      ]);

      // En ANDROID_VR el formato combinado suele responder 403; solo confiar en combinedUrl si no es ANDROID_VR
      const safeCombinedUrl = client === 'ANDROID_VR' ? null : combinedUrl;
      const resolvedAudioUrl = audioUrl || safeCombinedUrl || null;
      const resolvedVideoUrl = safeCombinedUrl || hlsManifestUrl || null;

      if (!resolvedVideoUrl && !resolvedAudioUrl) {
        lastReason = `${client}: no devolvió URL directa (decipher/PO token)`;
        continue;
      }

      const videoStream = safeCombinedUrl
        ? mapStreamObj(bestCombinedFmt, safeCombinedUrl, client)
        : hlsManifestUrl
          ? {
              url: hlsManifestUrl,
              formatId: 'hls-master',
              ext: 'm3u8',
              height: null,
              width: null,
              fps: null,
              vcodec: null,
              acodec: 'aac',
              protocol: 'm3u8_native',
              availableAt: null,
              httpHeaders: { 'User-Agent': getClientUserAgent(client) },
            }
          : null;

      const audioStream = resolvedAudioUrl
        ? mapStreamObj(bestAudioFmt || bestCombinedFmt, resolvedAudioUrl, client)
        : null;

      const video360 = v360Url ? mapStreamObj(best360Fmt, v360Url, client) : null;
      const video720 = v720Url ? mapStreamObj(best720Fmt, v720Url, client) : null;
      const video1080 = v1080Url ? mapStreamObj(best1080Fmt, v1080Url, client) : null;

      const bi = info.basic_info || {};
      const thumbs = Array.isArray(bi.thumbnail) ? bi.thumbnail : [];
      const bestThumb =
        thumbs.length > 0
          ? thumbs[thumbs.length - 1]?.url
          : `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

      const elapsedMs = Date.now() - startedAt;
      console.log(`[VidHub Fast] ${id} resuelto con youtubei.js (${client}) en ${elapsedMs}ms`);

      return {
        id: bi.id || id,
        title: bi.title || 'Sin título',
        description: bi.short_description || '',
        channel: bi.author || bi.channel?.name || 'Desconocido',
        channelHandle: null,
        channelId: bi.channel_id || bi.channel?.id || null,
        duration: typeof bi.duration === 'number' ? bi.duration : null,
        uploadDate: null,
        viewCount: typeof bi.view_count === 'number' ? bi.view_count : null,
        thumbnail: bestThumb || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
        chapters: [],
        streams: {
          videoWithAudio: videoStream,
          audioOnly: audioStream,
          video360,
          video720,
          video1080,
          hlsManifestUrl,
        },
        videoUrl: resolvedVideoUrl,
        audioUrl: resolvedAudioUrl,
        hlsUrl: hlsManifestUrl,
        _extractor: 'youtubei.js',
      };
    } catch (err) {
      lastReason = `${client}: ${err?.message || err}`;
    }
  }

  throw new Error(lastReason);
}

module.exports = {
  initInnertube,
  extractVideoWithInnertube,
};
