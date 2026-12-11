'use strict';

const common = require('./common.js');
const {
  applyCors,
  authorizeMediaRequest,
  cappedHttps,
  enforceRateLimit,
  requireAuth,
  _getExternalCache,
  _setExternalCache,
} = common;
const { resolveRasterImageStream, streamMediaBody } = require('./stream_media_body');
const { safeUrlPath } = require('./media_proxy_core.js');

const SANDBOX_CSP = "default-src 'none'; sandbox";
const MANGA_API_CACHE_TTL_MS = 10 * 60 * 1000;
const MANGA_API_MAX_CACHE_BYTES = 1024 * 1024;
const IMAGE_PROXY_CACHE_CONTROL = 'private, max-age=604800, stale-while-revalidate=2592000';
const IMAGE_MEM_CACHE_TTL_MS = 30 * 60 * 1000;
const IMAGE_MEM_CACHE_MAX_ITEM_BYTES = 256 * 1024;
const IMAGE_MEM_CACHE_MAX_TOTAL_BYTES = 32 * 1024 * 1024;
const IMAGE_MEM_CACHE_MAX_ENTRIES = 250;
const mangaApiInFlight = new Map();
const _mangaImageCache = new Map();
let _mangaImageCacheBytes = 0;
const _mangaImageInFlight = new Map();

function getCachedMangaImage(key) {
  const entry = _mangaImageCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    _mangaImageCache.delete(key);
    _mangaImageCacheBytes = Math.max(0, _mangaImageCacheBytes - entry.buffer.length);
    return null;
  }
  _mangaImageCache.delete(key);
  _mangaImageCache.set(key, entry);
  return entry;
}

function setCachedMangaImage(key, contentType, buffer) {
  if (!buffer || buffer.length === 0 || buffer.length > IMAGE_MEM_CACHE_MAX_ITEM_BYTES) return;
  const prev = _mangaImageCache.get(key);
  if (prev) {
    _mangaImageCache.delete(key);
    _mangaImageCacheBytes = Math.max(0, _mangaImageCacheBytes - prev.buffer.length);
  }
  while (
    _mangaImageCache.size >= IMAGE_MEM_CACHE_MAX_ENTRIES ||
    _mangaImageCacheBytes + buffer.length > IMAGE_MEM_CACHE_MAX_TOTAL_BYTES
  ) {
    const oldestKey = _mangaImageCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = _mangaImageCache.get(oldestKey);
    _mangaImageCache.delete(oldestKey);
    if (oldest) _mangaImageCacheBytes = Math.max(0, _mangaImageCacheBytes - oldest.buffer.length);
  }
  _mangaImageCache.set(key, {
    contentType,
    buffer,
    expiresAt: Date.now() + IMAGE_MEM_CACHE_TTL_MS,
  });
  _mangaImageCacheBytes += buffer.length;
}

function endWritable(res) {
  if (typeof res.once === 'function' && !res.writableFinished) {
    return new Promise((resolve) => {
      res.once('finish', resolve);
      res.once('close', resolve);
      res.end();
    });
  }
  res.end();
  return Promise.resolve();
}

/**
 * Serves a raster image from bounded RAM cache (for <= 256 KB covers/pages) with
 * in-flight coalescing. On cache miss, streams chunks immediately to `res` without
 * buffering delay while teeing <= 256 KB images into the RAM cache on completion.
 */
async function serveCachedMangaRasterImage(cacheKey, fetchUpstream, res) {
  const hit = getCachedMangaImage(cacheKey);
  if (hit) {
    res.set('Content-Type', hit.contentType);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', SANDBOX_CSP);
    res.set('Cache-Control', IMAGE_PROXY_CACHE_CONTROL);
    res.set('X-Cache', 'HIT');
    res.write(hit.buffer);
    await endWritable(res);
    return;
  }

  const inflight = _mangaImageInFlight.get(cacheKey);
  if (inflight) {
    const shared = await inflight;
    if (shared && shared.kind === 'buffered') {
      res.set('Content-Type', shared.contentType);
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Content-Security-Policy', SANDBOX_CSP);
      res.set('Cache-Control', IMAGE_PROXY_CACHE_CONTROL);
      res.set('X-Cache', 'HIT');
      res.write(shared.buffer);
      await endWritable(res);
      return;
    }
    if (shared && shared.kind === 'error') {
      res.status(shared.status).json({ error: shared.error });
      return;
    }
  }

  let resolveInflight;
  const pending = new Promise((resolve) => {
    resolveInflight = resolve;
  });
  _mangaImageInFlight.set(cacheKey, pending);
  let settled = false;
  const finishInflight = (outcome) => {
    if (settled) return;
    settled = true;
    if (_mangaImageInFlight.get(cacheKey) === pending) {
      _mangaImageInFlight.delete(cacheKey);
    }
    resolveInflight(outcome);
  };

  try {
    const upstream = await fetchUpstream();
    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => {});
      const errMsg = `Upstream returned ${upstream.status}`;
      finishInflight({ kind: 'error', status: upstream.status, error: errMsg });
      res.status(upstream.status).json({ error: errMsg });
      return;
    }
    const resolved = await resolveRasterImageStream(upstream);
    if (!resolved) {
      const errMsg = 'Upstream did not return a raster image';
      finishInflight({ kind: 'error', status: 415, error: errMsg });
      res.status(415).json({ error: errMsg });
      return;
    }
    const contentLength = Number(upstream.headers?.get?.('content-length')) || 0;
    const canCache = contentLength === 0 || contentLength <= IMAGE_MEM_CACHE_MAX_ITEM_BYTES;
    res.set('Content-Type', resolved.contentType);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', SANDBOX_CSP);
    res.set('Cache-Control', IMAGE_PROXY_CACHE_CONTROL);
    res.set('X-Cache', canCache ? 'MISS' : 'BYPASS');

    if (!canCache) {
      finishInflight({ kind: 'streamed' });
      await streamMediaBody(resolved.body, res);
      return;
    }

    const reader = resolved.body.getReader();
    const chunks = [];
    let total = 0;
    let cacheable = true;
    try {
      while (true) {
        const { done, value } = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('Upstream body idle timeout')), 15000);
          if (typeof timer.unref === 'function') timer.unref();
          reader.read().then(
            (result) => {
              clearTimeout(timer);
              resolve(result);
            },
            (error) => {
              clearTimeout(timer);
              reject(error);
            },
          );
        });
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
        if (cacheable) {
          if (total + buf.length <= IMAGE_MEM_CACHE_MAX_ITEM_BYTES) {
            chunks.push(buf);
            total += buf.length;
          } else {
            cacheable = false;
            chunks.length = 0;
            finishInflight({ kind: 'streamed' });
          }
        }
        res.write(buf);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      try {
        reader.releaseLock();
      } catch (_) {
        // ignore
      }
    }

    await endWritable(res);
    if (cacheable && total > 0) {
      const fullBuffer = Buffer.concat(chunks, total);
      setCachedMangaImage(cacheKey, resolved.contentType, fullBuffer);
      finishInflight({ kind: 'buffered', contentType: resolved.contentType, buffer: fullBuffer });
    } else {
      finishInflight({ kind: 'streamed' });
    }
  } catch (e) {
    finishInflight(null);
    throw e;
  }
}
const IMAGE_PROXY_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MANGADEX_USER_AGENT = 'Everglow/1.0 (https://github.com/everglow)';

function resolveMangaApiUrl(origin, pathParam) {
  if (typeof pathParam !== 'string' || pathParam.length === 0) {
    throw new Error('Missing ?path=<api path> query param');
  }
  if (/(^|\/)\.\.(\/|$)/.test(pathParam)) {
    throw new Error('Invalid path');
  }
  const qIndex = pathParam.indexOf('?');
  const rawPath = qIndex === -1 ? pathParam : pathParam.slice(0, qIndex);
  const rawQuery = qIndex === -1 ? '' : pathParam.slice(qIndex + 1);
  if (/^[a-z][a-z0-9+.-]*:/i.test(rawPath) || /[\\#]/.test(rawPath) || rawPath.startsWith('//')) {
    throw new Error('Invalid path');
  }
  const safePath = rawPath.replace(/^\/+/, '');
  if (safePath.length === 0 || safePath.length > 400 || safePath.includes('//')) {
    throw new Error('Invalid path');
  }
  for (const segment of safePath.replace(/\/+$/, '').split('/')) {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new Error('Invalid path');
    }
    if (!decoded || decoded === '.' || decoded === '..' || /[/?#\\]/.test(decoded)) {
      throw new Error('Invalid path');
    }
  }
  const baseUrl = new URL(`${origin}/`);
  const targetUrl = new URL(safePath, baseUrl);
  if (targetUrl.origin !== baseUrl.origin) {
    throw new Error('Invalid path');
  }
  if (rawQuery) targetUrl.search = rawQuery;
  return targetUrl.toString();
}

function safeJsonContentType(raw) {
  const base = String(raw || 'application/json').split(';')[0].trim().toLowerCase();
  return base === 'application/json' || base === 'text/plain'
    ? `${base}; charset=utf-8`
    : 'text/plain; charset=utf-8';
}

const proxyMangaImage = cappedHttps(30, async (req, res) => {
  applyCors(req, res, 'GET, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Only GET is accepted' });
    return;
  }
  if (enforceRateLimit(req, res, { endpoint: 'proxyMangaImage', limit: 480, windowMs: 60000 })) return;
  const mediaAuth = await authorizeMediaRequest(req, res);
  if (!mediaAuth) return;







  const targetUrl = req.query.url;
  if (typeof targetUrl !== 'string' || targetUrl.length === 0) {
    res.status(400).json({ error: 'Missing ?url=<image url> query param' });
    return;
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (_) {
    res.status(400).json({ error: 'Invalid url' });
    return;
  }
  const allowedHosts = new Set([
    'uploads.mangadex.org',
  ]);
  const allowedSuffixes = ['.mangadex.network', '.mangadex.org'];
  const isAllowedMangaDex = (u) => {
    const h = u.hostname.toLowerCase();
    return !u.port && (allowedHosts.has(h) || allowedSuffixes.some((s) => h.endsWith(s)));
  };
  if (parsed.protocol !== 'https:' || !isAllowedMangaDex(parsed)) {
    res.status(400).json({ error: 'Host not allowed' });
    return;
  }

  const ttfb = common.ttfbSignal(12000);
  try {
    await serveCachedMangaRasterImage(
      `mangadex:img:${targetUrl}`,
      async () => {
        try {
          return await common.fetchPublicUrl(targetUrl, {
            headers: {
              'Accept': 'image/avif,image/webp,image/*,*/*;q=0.8',
              'User-Agent': MANGADEX_USER_AGENT,
            },
            signal: ttfb.signal,
            httpsOnly: true,
            isAllowedUrl: isAllowedMangaDex,
          });
        } finally {
          ttfb.clear();
        }
      },
      res,
    );
  } catch (e) {
    console.warn(`proxyMangaImage failed (${safeUrlPath(targetUrl)}):`, e.message);
    if (res.headersSent || res.destroyed) {
      if (!res.destroyed) res.destroy(e);
      return;
    }
    res.status(502).json({ error: 'Upstream fetch failed' });
  }
});

const proxyMangaKakalotImage = cappedHttps(30, async (req, res) => {
  applyCors(req, res, 'GET, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Only GET is accepted' });
    return;
  }
  if (enforceRateLimit(req, res, { endpoint: 'proxyMangaKakalotImage', limit: 480, windowMs: 60000 })) return;
  const mediaAuth = await authorizeMediaRequest(req, res);
  if (!mediaAuth) return;







  const targetUrl = req.query.url;
  if (typeof targetUrl !== 'string' || targetUrl.length === 0) {
    res.status(400).json({ error: 'Missing ?url=<image url> query param' });
    return;
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (_) {
    res.status(400).json({ error: 'Invalid url' });
    return;
  }

  const allowedSuffixes = [
    '.mangakakalot.com',
    '.mkklcdnv6temp.com',
  ];
  const isAllowedKakalot = (u) => {
    const h = u.hostname.toLowerCase();
    return !u.port && allowedSuffixes.some((s) => h.endsWith(s));
  };
  if (parsed.protocol !== 'https:' || !isAllowedKakalot(parsed)) {
    res.status(400).json({ error: 'Host not allowed' });
    return;
  }

  const ttfb = common.ttfbSignal(12000);
  try {
    await serveCachedMangaRasterImage(
      `kakalot:img:${targetUrl}`,
      async () => {
        try {
          return await common.fetchPublicUrl(targetUrl, {
            headers: {
              'Accept': 'image/avif,image/webp,image/*,*/*;q=0.8',
              'Referer': 'https://mangakakalot.com/',
              'User-Agent': IMAGE_PROXY_USER_AGENT,
            },
            signal: ttfb.signal,
            httpsOnly: true,
            isAllowedUrl: isAllowedKakalot,
          });
        } finally {
          ttfb.clear();
        }
      },
      res,
    );
  } catch (e) {
    console.warn(`proxyMangaKakalotImage failed (${safeUrlPath(targetUrl)}):`, e.message);
    if (res.headersSent || res.destroyed) {
      if (!res.destroyed) res.destroy(e);
      return;
    }
    res.status(502).json({ error: 'Upstream fetch failed' });
  }
});

const proxyMangaKatana = cappedHttps(30, async (req, res) => {
  applyCors(req, res, 'GET, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Only GET is accepted' });
    return;
  }
  if (enforceRateLimit(req, res, { endpoint: 'proxyMangaKatana', limit: 480, windowMs: 60000 })) return;
  const mediaAuth = await authorizeMediaRequest(req, res);
  if (!mediaAuth) return;







  const targetUrl = req.query.url;
  if (typeof targetUrl !== 'string' || targetUrl.length === 0) {
    res.status(400).json({ error: 'Missing ?url=<image url> query param' });
    return;
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (_) {
    res.status(400).json({ error: 'Invalid url' });
    return;
  }

  const allowedSuffixes = [
    '.mangakatana.com',
    '.mangakakalot.com',
    '.mkklcdnv6temp.com',
    '.catmanga.org',
  ];
  const isAllowedKatana = (u) => {
    const h = u.hostname.toLowerCase();
    return !u.port && (h === 'mangakatana.com' || allowedSuffixes.some((s) => h.endsWith(s)));
  };
  if (parsed.protocol !== 'https:' || !isAllowedKatana(parsed)) {
    res.status(400).json({ error: 'Host not allowed' });
    return;
  }

  const ttfb = common.ttfbSignal(12000);
  try {
    await serveCachedMangaRasterImage(
      `katana:img:${targetUrl}`,
      async () => {
        try {
          return await common.fetchPublicUrl(targetUrl, {
            headers: {
              'Accept': 'image/avif,image/webp,image/*,*/*;q=0.8',
              'Referer': 'https://mangakatana.com/',
              'User-Agent': IMAGE_PROXY_USER_AGENT,
            },
            signal: ttfb.signal,
            httpsOnly: true,
            isAllowedUrl: isAllowedKatana,
          });
        } finally {
          ttfb.clear();
        }
      },
      res,
    );
  } catch (e) {
    console.warn(`proxyMangaKatana failed (${safeUrlPath(targetUrl)}):`, e.message);
    if (res.headersSent || res.destroyed) {
      if (!res.destroyed) res.destroy(e);
      return;
    }
    res.status(502).json({ error: 'Upstream fetch failed' });
  }
});

const proxyComick = cappedHttps(30, async (req, res) => {
  applyCors(req, res, 'GET, OPTIONS');
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Origin, Authorization');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Only GET is accepted' });
    return;
  }
  const decoded = await requireAuth(req, res);
  if (!decoded) return;
  if (enforceRateLimit(req, res, { endpoint: 'proxyComick', limit: 240, windowMs: 60000, uid: decoded.uid })) return;







  let targetUrl;
  try {
    targetUrl = resolveMangaApiUrl('https://api.comick.dev', req.query.path);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Invalid path' });
    return;
  }

  const cacheKey = `comick:proxy:${targetUrl}`;
  const cached = _getExternalCache(cacheKey, MANGA_API_CACHE_TTL_MS);
  if (cached) {
    res.status(cached.status);
    res.set('Content-Type', cached.contentType);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', SANDBOX_CSP);
    res.set('Cache-Control', 'private, max-age=180');
    res.set('X-Cache', 'HIT');
    res.send(cached.body);
    return;
  }

  try {
    let pending = mangaApiInFlight.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        const ttfb = common.ttfbSignal(14000);
        let upstream;
        try {
          upstream = await common.fetchPublicUrl(targetUrl, {
            headers: {
              'User-Agent': 'Everglow/1.0 (https://github.com/everglow)',
              'Accept': 'application/json',
            },
            signal: ttfb.signal,
            httpsOnly: true,
            isAllowedUrl: (u) => u.hostname.toLowerCase() === 'api.comick.dev',
          });
        } finally {
          ttfb.clear();
        }
        const body = await common.readLimitedText(upstream.body, 2 * 1024 * 1024);
        const contentType = safeJsonContentType(upstream.headers.get('content-type'));
        if (upstream.status === 200 && Buffer.byteLength(body, 'utf8') <= MANGA_API_MAX_CACHE_BYTES) {
          _setExternalCache(cacheKey, { status: 200, contentType, body });
        }
        return { status: upstream.status, contentType, body };
      })();
      mangaApiInFlight.set(cacheKey, pending);
      const cleanup = () => {
        if (mangaApiInFlight.get(cacheKey) === pending) mangaApiInFlight.delete(cacheKey);
      };
      pending.then(cleanup, cleanup);
    }
    const { status, contentType, body } = await pending;
    res.status(status);
    res.set('Content-Type', contentType);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', SANDBOX_CSP);
    res.set('Cache-Control', status === 200 ? 'private, max-age=180' : 'private, no-store');
    res.set('X-Cache', 'MISS');
    res.send(body);
  } catch (e) {
    console.warn(`proxyComick failed (${safeUrlPath(targetUrl)}):`, e.message);
    res.status(502).json({ error: 'Upstream fetch failed' });
  }
});

const proxyMangaDex = cappedHttps(30, async (req, res) => {
  applyCors(req, res, 'GET, OPTIONS');
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Origin, Authorization');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Only GET is accepted' });
    return;
  }
  const decoded = await requireAuth(req, res);
  if (!decoded) return;
  if (enforceRateLimit(req, res, { endpoint: 'proxyMangaDex', limit: 240, windowMs: 60000, uid: decoded.uid })) return;







  let targetUrl;
  try {
    targetUrl = resolveMangaApiUrl('https://api.mangadex.org', req.query.path);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Invalid path' });
    return;
  }

  const cacheKey = `mangadex:proxy:${targetUrl}`;
  const cached = _getExternalCache(cacheKey, MANGA_API_CACHE_TTL_MS);
  if (cached) {
    res.status(cached.status);
    res.set('Content-Type', cached.contentType);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', SANDBOX_CSP);
    res.set('Cache-Control', 'private, max-age=180');
    res.set('X-Cache', 'HIT');
    res.send(cached.body);
    return;
  }

  try {
    let pending = mangaApiInFlight.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        const ttfb = common.ttfbSignal(14000);
        let upstream;
        try {
          upstream = await common.fetchPublicUrl(targetUrl, {
            headers: {
              'User-Agent': MANGADEX_USER_AGENT,
              'Accept': 'application/json',
            },
            signal: ttfb.signal,
            httpsOnly: true,
            isAllowedUrl: (u) => u.hostname.toLowerCase() === 'api.mangadex.org',
          });
        } finally {
          ttfb.clear();
        }
        const body = await common.readLimitedText(upstream.body, 2 * 1024 * 1024);
        const contentType = safeJsonContentType(upstream.headers.get('content-type'));
        if (upstream.status === 200 && Buffer.byteLength(body, 'utf8') <= MANGA_API_MAX_CACHE_BYTES) {
          _setExternalCache(cacheKey, { status: 200, contentType, body });
        }
        return { status: upstream.status, contentType, body };
      })();
      mangaApiInFlight.set(cacheKey, pending);
      const cleanup = () => {
        if (mangaApiInFlight.get(cacheKey) === pending) mangaApiInFlight.delete(cacheKey);
      };
      pending.then(cleanup, cleanup);
    }
    const { status, contentType, body } = await pending;
    res.status(status);
    res.set('Content-Type', contentType);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', SANDBOX_CSP);
    res.set('Cache-Control', status === 200 ? 'private, max-age=180' : 'private, no-store');
    res.set('X-Cache', 'MISS');
    res.send(body);
  } catch (e) {
    console.warn(`proxyMangaDex failed (${safeUrlPath(targetUrl)}):`, e.message);
    res.status(502).json({ error: 'Upstream fetch failed' });
  }
});

module.exports = {
  proxyMangaImage,
  proxyMangaKakalotImage,
  proxyMangaKatana,
  proxyComick,
  proxyMangaDex,
  resolveMangaApiUrl,
  serveCachedMangaRasterImage,
};
