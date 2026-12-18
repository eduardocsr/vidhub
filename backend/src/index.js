const os = require('os');
const path = require('path');
const fs = require('fs');
const { once } = require('events');
const { spawn } = require('child_process');
const express = require('express');
const cors = require('cors');
const {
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
} = require('./ytdlp');

const app = express();

const PORT = Number(process.env.PORT) || 3001;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = path.join(__dirname, '../data');
const LIBRARY_FILE = path.join(DATA_DIR, 'library.json');
const ENGINE_STATE_FILE = path.join(DATA_DIR, 'engine-state.json');

function readEngineState() {
  try {
    if (fs.existsSync(ENGINE_STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(ENGINE_STATE_FILE, 'utf8'));
      if (!parsed.autoUpdateSchedule) {
        parsed.autoUpdateSchedule = parsed.weeklyAutoUpdate === false ? 'off' : 'weekly';
      }
      return parsed;
    }
  } catch {}
  return { autoUpdateSchedule: 'weekly', lastAutoUpdate: null };
}

function writeEngineState(nextState) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(ENGINE_STATE_FILE, JSON.stringify(nextState, null, 2), 'utf8');
  } catch {}
}

let engineState = readEngineState();

// Permitir cualquier origen (desarrollo local y red privada Tailscale)
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '5mb' }));

let isUpdatingEngine = false;

/**
 * 1. GET /api/health
 * Devuelve estado del servidor, versión de yt-dlp y tiempo activo.
 */
app.get('/api/health', async (_req, res) => {
  let ytdlpVersion = null;
  try {
    ytdlpVersion = await getYtdlpVersion();
  } catch {
    ytdlpVersion = 'unavailable';
  }

  const { cachedVideos } = getCacheStats();
  const memoryMb = Math.round(process.memoryUsage().rss / (1024 * 1024));
  const ffmpegAvailable = await checkFfmpegAvailable();

  res.json({
    status: 'ok',
    ytdlpVersion,
    uptime: Math.floor(process.uptime()),
    memoryMb,
    cachedVideos,
    ffmpegAvailable,
    autoUpdateSchedule: engineState.autoUpdateSchedule || 'weekly',
    weeklyAutoUpdate: engineState.autoUpdateSchedule !== 'off',
    lastAutoUpdate: engineState.lastAutoUpdate || null,
  });
});

/**
 * 1b. POST /api/auto-update
 * Configura la frecuencia de auto-actualización de yt-dlp ('off' | 'daily' | 'weekly') a las 4:00 AM.
 */
app.post('/api/auto-update', (req, res) => {
  const raw = req.body?.schedule;
  let schedule = 'weekly';
  if (raw === 'off' || raw === 'daily' || raw === 'weekly') {
    schedule = raw;
  } else if (typeof req.body?.enabled === 'boolean') {
    schedule = req.body.enabled ? 'weekly' : 'off';
  }
  engineState = { ...engineState, autoUpdateSchedule: schedule };
  writeEngineState(engineState);
  res.json({ status: 'ok', autoUpdateSchedule: schedule });
});

/**
 * 2. GET /api/search?q=texto
 * Busca videos en YouTube usando yt-dlp "ytsearch15:texto" --flat-playlist -J.
 */
app.get('/api/search', async (req, res, next) => {
  try {
    const results = await searchVideos(req.query.q);
    res.json({
      query: String(req.query.q).trim(),
      count: results.length,
      results,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * 3. GET /api/channel?handle=@nombre
 * Obtiene los últimos 20 videos de un canal usando su @handle.
 */
app.get('/api/channel', async (req, res, next) => {
  try {
    const channelData = await getChannelVideos(req.query.handle);
    res.json(channelData);
  } catch (err) {
    next(err);
  }
});

/**
 * 3b. GET /api/playlist?url=...
 * Importa hasta 50 videos de una playlist pública de YouTube.
 */
app.get('/api/playlist', async (req, res, next) => {
  try {
    const playlist = await getPlaylistVideos(req.query.url || req.query.list);
    res.json(playlist);
  } catch (err) {
    next(err);
  }
});

/**
 * 3c. POST /api/cache/clear
 * Limpia la caché en memoria de streams extraídos para liberar RAM o forzar enlaces nuevos.
 */
app.post('/api/cache/clear', (_req, res) => {
  const cleared = clearVideoCache();
  res.json({ status: 'ok', cleared });
});

/**
 * 4. GET /api/video/:id
 * Devuelve metadatos completos y URLs directas de stream (video con audio y solo audio).
 */
app.get('/api/video/:id', async (req, res, next) => {
  try {
    const video = await getVideoDetails(req.params.id);
    res.json(video);
  } catch (err) {
    next(err);
  }
});

/**
 * 5. POST /api/update-engine
 * Ejecuta `pip install -U yt-dlp` y devuelve la nueva versión instalada.
 */
app.post('/api/update-engine', async (_req, res, next) => {
  if (isUpdatingEngine) {
    return res.status(409).json({
      error: 'Ya hay una actualización de yt-dlp en curso.',
    });
  }

  isUpdatingEngine = true;
  try {
    const result = await updateYtdlpEngine();
    res.json({
      status: 'ok',
      ytdlpVersion: result.version,
      output: result.output,
    });
  } catch (err) {
    next(err);
  } finally {
    isUpdatingEngine = false;
  }
});

/**
 * Streaming de YouTube por bloques (chunked Range), igual que yt-dlp (http_chunk_size).
 * Google limita/corta las conexiones de rango abierto en archivos grandes, lo que rompe
 * el adelantar/retroceder en la línea de tiempo. Respondemos siempre bloques de máx. 8 MB
 * con 206 Partial Content: cada salto es una petición pequeña, rápida e independiente.
 */
const STREAM_CHUNK_BYTES = 8 * 1024 * 1024;

function parseRangeHeader(header) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m) return null;
  return {
    start: m[1] === '' ? null : Number(m[1]),
    end: m[2] === '' ? null : Number(m[2]),
  };
}

function pickStreamObject(video, mode) {
  if (mode === 'video') {
    return video.streams?.videoWithAudio?.protocol === 'https'
      ? video.streams.videoWithAudio
      : video.streams?.audioOnly || null;
  }
  return video.streams?.audioOnly || video.streams?.videoWithAudio || null;
}

async function resolveStream(id, mode, signal, skipCache = false) {
  const video = await getVideoDetails(id, { skipCache });
  const streamObj = pickStreamObject(video, mode);
  const url = streamObj?.url || (mode === 'video' ? video.videoUrl : video.audioUrl);
  if (!url) return { video, streamObj, url: null };

  // Respetar `available_at` (~5s en videos oficiales / VEVO)
  if (streamObj?.availableAt) {
    const waitMs = streamObj.availableAt * 1000 - Date.now() + 300;
    if (waitMs > 0 && waitMs < 15000 && !signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  return { video, streamObj, url };
}

function fetchUpstreamRange(resolved, rangeValue, signal) {
  return fetch(resolved.url, {
    signal,
    headers: {
      ...(resolved.streamObj?.httpHeaders || { 'User-Agent': 'Mozilla/5.0' }),
      Range: rangeValue,
    },
  });
}

async function writeWebBody(body, res, signal) {
  let written = 0;
  for await (const chunk of body) {
    if (signal.aborted || res.destroyed) break;
    written += chunk.length;
    if (!res.write(chunk)) {
      await once(res, 'drain');
    }
  }
  return written;
}

/**
 * Abre un rango contra Google reintentando una vez con URL fresca si expiró (403/410).
 */
async function openRangeWithRetry(id, mode, rangeValue, signal, state) {
  if (!state.resolved) {
    state.resolved = await resolveStream(id, mode, signal, false);
  }
  if (!state.resolved.url) return { noUrl: true };
  if (signal.aborted) return { aborted: true };

  let upstream = await fetchUpstreamRange(state.resolved, rangeValue, signal);
  if (upstream.status === 403 || upstream.status === 410) {
    upstream.body?.cancel().catch(() => {});
    invalidateVideoCache(id);
    state.resolved = await resolveStream(id, mode, signal, true);
    if (!state.resolved.url) return { noUrl: true };
    if (signal.aborted) return { aborted: true };
    upstream = await fetchUpstreamRange(state.resolved, rangeValue, signal);
  }
  return { upstream };
}

function formatFfmpegHeaders(headersObj) {
  const h = headersObj && typeof headersObj === 'object' ? headersObj : { 'User-Agent': 'Mozilla/5.0' };
  return Object.entries(h)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\r\n') + '\r\n';
}

/**
 * Remuxing al vuelo en 720p / 1080p usando ffmpeg -c copy (sin recodificar, mínimo CPU en Termux).
 */
async function streamHdWithFfmpeg(req, res, next, quality) {
  let aborted = false;
  let ffProc = null;
  res.on('close', () => {
    aborted = true;
    if (ffProc && !ffProc.killed) {
      try { ffProc.kill('SIGKILL'); } catch {}
    }
  });

  try {
    const startSec = Math.max(0, Number(req.query.start) || 0);
    const video = await getVideoDetails(req.params.id, { skipCache: false });
    const hdVideo =
      quality === '1080'
        ? (video.streams?.video1080 || video.streams?.video720)
        : (video.streams?.video720 || video.streams?.video1080);
    const audio = video.streams?.audioOnly;

    if (!hdVideo?.url || !audio?.url) {
      return false; // Indicar fallback automático a 360p progresivo
    }

    const latestAvailableAt = Math.max(hdVideo.availableAt || 0, audio.availableAt || 0);
    if (latestAvailableAt > 0) {
      const waitMs = latestAvailableAt * 1000 - Date.now() + 300;
      if (waitMs > 0 && waitMs < 15000 && !aborted) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
    if (aborted) return true;

    const vHeaders = formatFfmpegHeaders(hdVideo.httpHeaders);
    const aHeaders = formatFfmpegHeaders(audio.httpHeaders);

    const ffArgs = [
      '-hide_banner',
      '-loglevel', 'error',
      '-reconnect', '1',
      '-reconnect_streamed', '1',
      '-reconnect_delay_max', '3',
      ...(startSec > 0 ? ['-ss', String(startSec)] : []),
      '-headers', vHeaders,
      '-i', hdVideo.url,
      '-reconnect', '1',
      '-reconnect_streamed', '1',
      '-reconnect_delay_max', '3',
      ...(startSec > 0 ? ['-ss', String(startSec)] : []),
      '-headers', aHeaders,
      '-i', audio.url,
      '-map', '0:v:0',
      '-map', '1:a:0',
      '-c', 'copy',
      '-f', 'mp4',
      '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
      'pipe:1',
    ];

    res.status(200);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Cache-Control', 'no-store');

    ffProc = spawn('ffmpeg', ffArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    ffProc.stdout.pipe(res);

    ffProc.stderr.on('data', (chunk) => {
      const msg = chunk.toString().trim();
      if (msg && !aborted) console.error('[VidHub ffmpeg]:', msg);
    });

    ffProc.on('error', (err) => {
      if (!aborted && !res.headersSent) next(err);
      else if (!res.writableEnded) res.end();
    });

    ffProc.on('close', () => {
      if (!res.writableEnded) res.end();
    });

    return true;
  } catch (err) {
    if (!aborted && !res.headersSent) next(err);
    return true;
  }
}

/**
 * 6. GET /api/stream/:id?type=video|audio&quality=360|720|1080&start=segundos
 * Reproducción con soporte completo para adelantar/retroceder (206 por bloques) y HD 720p/1080p con ffmpeg -c copy.
 */
app.get('/api/stream/:id', async (req, res, next) => {
  const mode = req.query.type === 'audio' ? 'audio' : 'video';
  const quality = String(req.query.quality || '360');

  if (mode === 'video' && (quality === '720' || quality === '1080') && req.method !== 'HEAD') {
    const hasFf = await checkFfmpegAvailable();
    if (hasFf) {
      const handled = await streamHdWithFfmpeg(req, res, next, quality);
      if (handled) return;
    }
  }

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const parsed = parseRangeHeader(req.headers.range);

    let upstreamRange;
    if (!parsed) {
      upstreamRange = `bytes=0-${STREAM_CHUNK_BYTES - 1}`;
    } else if (parsed.start === null) {
      upstreamRange = req.headers.range; // rango sufijo (bytes=-N)
    } else {
      const maxEnd = parsed.start + STREAM_CHUNK_BYTES - 1;
      const end = parsed.end === null ? maxEnd : Math.min(parsed.end, maxEnd);
      upstreamRange = `bytes=${parsed.start}-${end}`;
    }

    const state = {};
    const result = await openRangeWithRetry(req.params.id, mode, upstreamRange, controller.signal, state);
    if (result.aborted) return;
    if (result.noUrl) {
      return res.status(404).json({ error: 'No se encontró un stream compatible para este video.' });
    }

    const { upstream } = result;

    if (upstream.status === 416) {
      upstream.body?.cancel().catch(() => {});
      const cr = upstream.headers.get('content-range');
      if (cr) res.setHeader('Content-Range', cr);
      return res.status(416).end();
    }

    if (upstream.status !== 206 && upstream.status !== 200) {
      upstream.body?.cancel().catch(() => {});
      return res.status(502).json({ error: `Error obteniendo stream desde origen (${upstream.status}).` });
    }

    res.status(206);
    res.setHeader(
      'Content-Type',
      upstream.headers.get('content-type') || (mode === 'video' ? 'video/mp4' : 'audio/mp4')
    );
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);
    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (req.method === 'HEAD') {
      upstream.body?.cancel().catch(() => {});
      return res.end();
    }

    if (upstream.body) {
      await writeWebBody(upstream.body, res, controller.signal);
    }
    if (!res.writableEnded && !res.destroyed) res.end();
  } catch (err) {
    if (err.name === 'AbortError' || controller.signal.aborted) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    next(err);
  }
});

/**
 * 7. GET /api/download/:id?type=audio|video
 * Descarga completa por bloques secuenciales (evita cortes de Google en archivos grandes).
 */
app.get('/api/download/:id', async (req, res, next) => {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const mode = req.query.type === 'video' ? 'video' : 'audio';
    const state = {};
    let start = 0;
    let total = null;

    while (total === null || start < total) {
      const rangeValue = `bytes=${start}-${start + STREAM_CHUNK_BYTES - 1}`;
      const result = await openRangeWithRetry(req.params.id, mode, rangeValue, controller.signal, state);
      if (result.aborted) return;
      if (result.noUrl) {
        return res.status(404).json({ error: 'No se encontró un stream descargable para este video.' });
      }

      const { upstream } = result;
      if (upstream.status !== 206 && upstream.status !== 200) {
        upstream.body?.cancel().catch(() => {});
        if (!res.headersSent) {
          return res.status(502).json({ error: `Error obteniendo stream (${upstream.status}).` });
        }
        res.destroy();
        return;
      }

      if (total === null) {
        const cr = upstream.headers.get('content-range');
        const m = /\/(\d+)$/.exec(cr || '');
        total = m ? Number(m[1]) : Number(upstream.headers.get('content-length') || 0);

        const ext = mode === 'video' ? 'mp4' : 'm4a';
        const safeTitle =
          String(state.resolved?.video?.title || req.params.id)
            .replace(/[^\w\s.-]/g, '')
            .trim()
            .slice(0, 80) || req.params.id;

        res.status(200);
        res.setHeader(
          'Content-Type',
          upstream.headers.get('content-type') || (mode === 'video' ? 'video/mp4' : 'audio/mp4')
        );
        if (total > 0) res.setHeader('Content-Length', String(total));
        res.setHeader('Content-Disposition', `attachment; filename="${safeTitle}.${ext}"`);
      }

      const written = upstream.body ? await writeWebBody(upstream.body, res, controller.signal) : 0;
      if (controller.signal.aborted) return;
      if (written === 0) break; // evitar bucle infinito si el origen no entrega datos
      start += written;
      if (upstream.status === 200) break; // el origen entregó el archivo completo de una vez
    }

    if (!res.writableEnded && !res.destroyed) res.end();
  } catch (err) {
    if (err.name === 'AbortError' || controller.signal.aborted) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    next(err);
  }
});

/**
 * 8. POST /api/prefetch
 * Pre-carga en caché los siguientes videos de la cola para que el cambio de canción/video sea casi instantáneo.
 */
app.post('/api/prefetch', (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
  prefetchVideos(ids);
  res.status(202).json({ status: 'queued', count: Math.min(2, ids.length) });
});

/**
 * 9. GET /api/library y PUT /api/library
 * Sincroniza Favoritos, Colecciones, Canales, Notas e Historial entre dispositivos (PC / Celular Tailscale).
 */
app.get('/api/library', (_req, res) => {
  try {
    if (!fs.existsSync(LIBRARY_FILE)) {
      return res.json({ exists: false, data: null });
    }
    const raw = fs.readFileSync(LIBRARY_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    res.json({ exists: true, data: parsed });
  } catch {
    res.json({ exists: false, data: null });
  }
});

app.put('/api/library', (req, res, next) => {
  try {
    const payload = req.body;
    if (!payload || typeof payload !== 'object') {
      return res.status(400).json({ error: 'Datos de biblioteca inválidos.' });
    }
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const updatedAt = Date.now();
    const tmpFile = `${LIBRARY_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify({ ...payload, updatedAt }, null, 2), 'utf8');
    fs.renameSync(tmpFile, LIBRARY_FILE);
    res.json({ status: 'ok', updatedAt });
  } catch (err) {
    next(err);
  }
});

/**
 * 10. GET /api/iptv?url=...
 * Descarga y parsea una lista IPTV legal (.m3u) evitando bloqueos CORS en el navegador.
 */
const DEFAULT_IPTV_URL = 'https://iptv-org.github.io/iptv/languages/spa.m3u';

function parseM3uPlaylist(text) {
  const lines = String(text || '').split(/\r?\n/);
  const channels = [];
  let current = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('#EXTINF')) {
      const logoMatch = /tvg-logo="([^"]*)"/i.exec(line);
      const groupMatch = /group-title="([^"]*)"/i.exec(line);
      const commaIdx = line.lastIndexOf(',');
      const name = commaIdx !== -1 ? line.slice(commaIdx + 1).trim() : 'Canal en vivo';

      current = {
        name: name || 'Canal en vivo',
        logo: logoMatch && logoMatch[1] ? logoMatch[1] : null,
        group: groupMatch && groupMatch[1] ? groupMatch[1].split(';')[0].trim() : 'General',
      };
    } else if (!line.startsWith('#') && /^https?:\/\//i.test(line)) {
      if (current) {
        channels.push({
          id: `iptv-${channels.length + 1}`,
          name: current.name,
          logo: current.logo,
          group: current.group || 'General',
          url: line,
        });
        current = null;
        if (channels.length >= 450) break;
      }
    }
  }

  const groupSet = new Set(channels.map((c) => c.group));
  return {
    count: channels.length,
    groups: Array.from(groupSet).sort((a, b) => a.localeCompare(b)),
    channels,
  };
}

app.get('/api/iptv', async (req, res, next) => {
  try {
    const targetUrl = String(req.query.url || DEFAULT_IPTV_URL).trim();
    if (!/^https?:\/\//i.test(targetUrl)) {
      return res.status(400).json({ error: 'La URL de la lista .m3u debe comenzar con http:// o https://' });
    }
    const upstream = await fetch(targetUrl, {
      headers: { 'User-Agent': 'VidHub/1.0' },
      signal: AbortSignal.timeout(15000),
    });
    if (!upstream.ok) {
      return res.status(502).json({ error: `No se pudo descargar la lista IPTV (${upstream.status}).` });
    }
    const text = await upstream.text();
    const parsed = parseM3uPlaylist(text);
    res.json({ sourceUrl: targetUrl, ...parsed });
  } catch (err) {
    next(err);
  }
});

/**
 * 11. GET /api/local-movies y GET /api/local-stream/:filename
 * Sirve películas locales guardadas en ~/storage/movies (Termux) o backend/movies con soporte Range 206.
 */
function resolveMoviesDir() {
  if (process.env.VIDHUB_MOVIES_DIR && fs.existsSync(process.env.VIDHUB_MOVIES_DIR)) {
    return process.env.VIDHUB_MOVIES_DIR;
  }
  const termuxMovies = path.join(os.homedir(), 'storage', 'movies');
  if (fs.existsSync(termuxMovies)) return termuxMovies;
  return path.join(__dirname, '../movies');
}

const LOCAL_VIDEO_EXTS = new Set(['.mp4', '.mkv', '.webm', '.mov', '.m4v']);

app.get('/api/local-movies', (_req, res) => {
  const dir = resolveMoviesDir();
  if (!fs.existsSync(dir)) {
    return res.json({ folder: dir, movies: [] });
  }
  try {
    const files = fs.readdirSync(dir);
    const movies = files
      .filter((f) => LOCAL_VIDEO_EXTS.has(path.extname(f).toLowerCase()))
      .map((filename) => {
        const stat = fs.statSync(path.join(dir, filename));
        const ext = path.extname(filename);
        const title = path.basename(filename, ext).replace(/[._]+/g, ' ').trim();
        return {
          id: `local-${encodeURIComponent(filename)}`,
          filename,
          title,
          ext: ext.replace('.', '').toUpperCase(),
          sizeMb: Math.round(stat.size / (1024 * 1024)),
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title));

    res.json({ folder: dir, movies });
  } catch {
    res.json({ folder: dir, movies: [] });
  }
});

app.get('/api/local-stream/:filename', (req, res) => {
  const safeName = path.basename(String(req.params.filename || ''));
  const dir = resolveMoviesDir();
  const filePath = path.join(dir, safeName);

  if (!safeName || !LOCAL_VIDEO_EXTS.has(path.extname(safeName).toLowerCase()) || !fs.existsSync(filePath)) {
    return res.status(404).json({ error: 'Película local no encontrada.' });
  }

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const ext = path.extname(safeName).toLowerCase();
  const contentType =
    ext === '.webm' ? 'video/webm' : ext === '.mkv' ? 'video/x-matroska' : 'video/mp4';

  const parsed = parseRangeHeader(req.headers.range);
  if (parsed && parsed.start !== null) {
    const start = parsed.start;
    const end = parsed.end !== null ? Math.min(parsed.end, fileSize - 1) : Math.min(start + STREAM_CHUNK_BYTES - 1, fileSize - 1);
    if (start >= fileSize) {
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      return res.status(416).end();
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', String(end - start + 1));
    res.setHeader('Content-Type', contentType);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.status(200);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', String(fileSize));
    res.setHeader('Content-Type', contentType);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(filePath).pipe(res);
  }
});

// Servir frontend compilado automáticamente si existe (modo Todo-en-Uno en Termux)
const frontendDist = path.join(__dirname, '../../frontend/dist');
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
}

// Rutas no encontradas
app.use((req, res) => {
  res.status(404).json({
    error: `Ruta no encontrada: ${req.method} ${req.originalUrl}`,
  });
});

// Manejador centralizado de errores para operación continua 24/7
app.use((err, _req, res, _next) => {
  const statusCode = err.statusCode || (err.code === 'ENOENT' ? 503 : 500);
  const message =
    err.code === 'ENOENT'
      ? 'No se encontró el binario "yt-dlp" o "pip" en el PATH del sistema.'
      : err.message || 'Error interno del servidor.';

  console.error(`[VidHub Error] (${statusCode}):`, message);
  res.status(statusCode).json({ error: message });
});

const server = app.listen(PORT, HOST, () => {
  console.log(`[VidHub Backend] Escuchando en http://${HOST}:${PORT}`);
});

// Auto-actualización programada silenciosa de yt-dlp (Diaria o Semanal a las 4:00 AM)
const AUTO_CHECK_MS = 30 * 60 * 1000; // Revisar cada 30 minutos
const TWENTY_HOURS_MS = 20 * 60 * 60 * 1000;
const SIX_DAYS_MS = 6 * 24 * 60 * 60 * 1000;

const autoUpdateTimer = setInterval(async () => {
  const schedule = engineState.autoUpdateSchedule || 'weekly';
  if (schedule === 'off' || isUpdatingEngine) return;

  const now = new Date();
  if (now.getHours() !== 4) return;

  const lastRun = engineState.lastAutoUpdate ? Number(engineState.lastAutoUpdate) : 0;
  const elapsed = Date.now() - lastRun;
  const shouldRun =
    schedule === 'daily'
      ? elapsed > TWENTY_HOURS_MS
      : now.getDay() === 0 && elapsed > SIX_DAYS_MS;

  if (shouldRun) {
    isUpdatingEngine = true;
    console.log(`[VidHub Auto-Update] Iniciando actualización (${schedule}) de yt-dlp...`);
    try {
      const res = await updateYtdlpEngine();
      engineState = { ...engineState, lastAutoUpdate: Date.now() };
      writeEngineState(engineState);
      console.log(`[VidHub Auto-Update] yt-dlp actualizado a ${res.version}`);
    } catch (err) {
      console.error('[VidHub Auto-Update] Error actualizando yt-dlp:', err.message);
    } finally {
      isUpdatingEngine = false;
    }
  }
}, AUTO_CHECK_MS);
autoUpdateTimer.unref();

// Cierre limpio en Termux (Ctrl+C / kill) y prevención de caídas silenciosas 24/7
function shutdown(signal) {
  console.log(`\n[VidHub Backend] Señal ${signal} recibida, cerrando servidor...`);
  server.close(() => {
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  console.error('[VidHub Backend] Promesa rechazada no manejada:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[VidHub Backend] Excepción no capturada:', err);
});
