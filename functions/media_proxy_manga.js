'use strict';

const common = require('./common.js');
const {
  httpRoute,
  _getExternalCache,
  _setExternalCache,
} = common;
const { resolveRasterImageStream, streamMediaBody } = require('./stream_media_body');
const {
  jsonContentType,
  resolveApiPath,
  safeUrlPath,
  setSandboxHeaders,
} = require('./media_proxy_core.js');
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

function sendCachedImageBuffer(res, contentType, buffer) {
  setSandboxHeaders(res, contentType);
  res.set('Cache-Control', IMAGE_PROXY_CACHE_CONTROL);
  res.set('X-Cache', 'HIT');
  res.write(buffer);
  return endWritable(res);
}

/**
 * Serves a raster image from bounded RAM cache (for <= 256 KB covers/pages) with
 * in-flight coalescing. On cache miss, streams chunks immediately to `res` without
 * buffering delay while teeing <= 256 KB images into the RAM cache on completion.
 */
async function serveCachedMangaRasterImage(cacheKey, fetchUpstream, res) {
  const hit = getCachedMangaImage(cacheKey);
  if (hit) {
    await sendCachedImageBuffer(res, hit.contentType, hit.buffer);
    return;
  }

  const inflight = _mangaImageInFlight.get(cacheKey);
  if (inflight) {
    const shared = await inflight;
    if (shared && shared.kind === 'buffered') {
      await sendCachedImageBuffer(res, shared.contentType, shared.buffer);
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
    setSandboxHeaders(res, resolved.contentType);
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
  const baseUrl = new URL(`${origin}/`);
  const { url: targetUrl, rawQuery } = resolveApiPath(baseUrl, pathParam, 400);
  if (targetUrl.origin !== baseUrl.origin) {
    throw new Error('Invalid path');
  }
  if (rawQuery) targetUrl.search = rawQuery;
  return targetUrl.toString();
}

function createMangaImageProxy({ endpoint, cachePrefix, isAllowed, headers }) {
  return httpRoute(
    {
      maxInstances: 30,
      methods: ['GET'],
      rateLimit: { endpoint, limit: 480, windowMs: 60000 },
      auth: 'media',
      varyAuth: true,
    },
    async (req, res) => {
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
      if (parsed.protocol !== 'https:' || !isAllowed(parsed)) {
        res.status(400).json({ error: 'Host not allowed' });
        return;
      }

      const ttfb = common.ttfbSignal(12000);
      try {
        await serveCachedMangaRasterImage(
          `${cachePrefix}${targetUrl}`,
          async () => {
            try {
              return await common.fetchPublicUrl(targetUrl, {
                headers: typeof headers === 'function' ? headers(parsed) : headers,
                signal: ttfb.signal,
                httpsOnly: true,
                isAllowedUrl: isAllowed,
              });
            } finally {
              ttfb.clear();
            }
          },
          res,
        );
      } catch (e) {
        console.warn(`${endpoint} failed (${safeUrlPath(targetUrl)}):`, e.message);
        if (res.headersSent || res.destroyed) {
          if (!res.destroyed) res.destroy(e);
          return;
        }
        res.status(502).json({ error: 'Upstream fetch failed' });
      }
    },
  );
}

const IMAGE_ACCEPT_HEADER = 'image/avif,image/webp,image/*,*/*;q=0.8';

const proxyMangaImage = createMangaImageProxy({
  endpoint: 'proxyMangaImage',
  cachePrefix: 'mangadex:img:',
  isAllowed: (u) => {
    const h = u.hostname.toLowerCase();
    return !u.port && (h === 'uploads.mangadex.org' || h.endsWith('.mangadex.network') || h.endsWith('.mangadex.org'));
  },
  headers: { 'Accept': IMAGE_ACCEPT_HEADER, 'User-Agent': MANGADEX_USER_AGENT },
});

const proxyMangaKakalotImage = createMangaImageProxy({
  endpoint: 'proxyMangaKakalotImage',
  cachePrefix: 'kakalot:img:',
  isAllowed: (u) => {
    const h = u.hostname.toLowerCase();
    return !u.port && (h.endsWith('.mangakakalot.com') || h.endsWith('.mkklcdnv6temp.com'));
  },
  headers: {
    'Accept': IMAGE_ACCEPT_HEADER,
    'Referer': 'https://mangakakalot.com/',
    'User-Agent': IMAGE_PROXY_USER_AGENT,
  },
});

const proxyMangaKatana = createMangaImageProxy({
  endpoint: 'proxyMangaKatana',
  cachePrefix: 'katana:img:',
  isAllowed: (u) => {
    const h = u.hostname.toLowerCase();
    return !u.port && (
      h === 'mangakatana.com' ||
      h.endsWith('.mangakatana.com') ||
      h.endsWith('.mangakakalot.com') ||
      h.endsWith('.mkklcdnv6temp.com') ||
      h.endsWith('.catmanga.org')
    );
  },
  headers: {
    'Accept': IMAGE_ACCEPT_HEADER,
    'Referer': 'https://mangakatana.com/',
    'User-Agent': IMAGE_PROXY_USER_AGENT,
  },
});

function createMangaApiProxy({ endpoint, origin, hostname, cachePrefix }) {
  return httpRoute(
    {
      maxInstances: 30,
      methods: ['GET'],
      cache: 'private, no-store',
      varyAuth: true,
      auth: 'auth',
      rateLimit: { endpoint, limit: 240, windowMs: 60000, byUid: true },
    },
    async (req, res) => {
      let targetUrl;
      try {
        targetUrl = resolveMangaApiUrl(origin, req.query.path);
      } catch (err) {
        res.status(400).json({ error: err.message || 'Invalid path' });
        return;
      }

      const sendApiResponse = (status, contentType, body, cacheStatus) => {
        res.status(status);
        setSandboxHeaders(res, contentType);
        res.set('Cache-Control', status === 200 ? 'private, max-age=180' : 'private, no-store');
        res.set('X-Cache', cacheStatus);
        res.send(body);
      };

      const cacheKey = `${cachePrefix}${targetUrl}`;
      const cached = _getExternalCache(cacheKey, MANGA_API_CACHE_TTL_MS);
      if (cached) {
        sendApiResponse(cached.status, cached.contentType, cached.body, 'HIT');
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
                headers: { 'User-Agent': MANGADEX_USER_AGENT, 'Accept': 'application/json' },
                signal: ttfb.signal,
                httpsOnly: true,
                isAllowedUrl: (u) => u.hostname.toLowerCase() === hostname,
              });
            } finally {
              ttfb.clear();
            }
            const body = await common.readLimitedText(upstream.body, 2 * 1024 * 1024);
            const contentType = jsonContentType(upstream.headers.get('content-type'));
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
        sendApiResponse(status, contentType, body, 'MISS');
      } catch (e) {
        console.warn(`${endpoint} failed (${safeUrlPath(targetUrl)}):`, e.message);
        res.status(502).json({ error: 'Upstream fetch failed' });
      }
    },
  );
}

const proxyComick = createMangaApiProxy({
  endpoint: 'proxyComick',
  origin: 'https://api.comick.dev',
  hostname: 'api.comick.dev',
  cachePrefix: 'comick:proxy:',
});

const proxyMangaDex = createMangaApiProxy({
  endpoint: 'proxyMangaDex',
  origin: 'https://api.mangadex.org',
  hostname: 'api.mangadex.org',
  cachePrefix: 'mangadex:proxy:',
});

module.exports = {
  proxyMangaImage,
  proxyMangaKakalotImage,
  proxyMangaKatana,
  proxyComick,
  proxyMangaDex,
  resolveMangaApiUrl,
  serveCachedMangaRasterImage,
  createMangaImageProxy,
  IMAGE_PROXY_USER_AGENT,
  IMAGE_ACCEPT_HEADER,
};
