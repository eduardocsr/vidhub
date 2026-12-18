const path = require('path');
const fs = require('fs');
const { once } = require('events');
const express = require('express');
const cors = require('cors');
const {
  getYtdlpVersion,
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

  res.json({
    status: 'ok',
    ytdlpVersion,
    uptime: Math.floor(process.uptime()),
    memoryMb,
    cachedVideos,
  });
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

/**
 * 6. GET /api/stream/:id?type=video|audio
 * Reproducción con soporte completo para adelantar y retroceder (206 por bloques).
 */
app.get('/api/stream/:id', async (req, res, next) => {
  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const mode = req.query.type === 'audio' ? 'audio' : 'video';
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
