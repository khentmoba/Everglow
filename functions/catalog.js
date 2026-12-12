'use strict';

const common = require('./common.js');
const {
  httpRoute,
  readLimitedText,
  _getExternalCache,
  _setExternalCache,
  _EXTERNAL_CACHE_TTLS,
} = common;
const {
  buildLastfmUpstream,
  buildTmdbUpstream,
  jsonContentType,
  setSandboxHeaders,
} = require('./media_proxy_core.js');

const CATALOG_MAX_BYTES = 2 * 1024 * 1024;
const CATALOG_MAX_CACHE_BYTES = 256 * 1024;
const CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
const _inFlight = new Map();

function sendCatalogResponse(res, entry, maxAgeSeconds = Math.floor(CATALOG_CACHE_TTL_MS / 1000)) {
  res.status(entry.status);
  setSandboxHeaders(res, entry.contentType);
  if (maxAgeSeconds !== null) {
    res.set('Cache-Control', entry.status === 200 ? `private, max-age=${maxAgeSeconds}` : 'private, no-store');
  }
  res.send(entry.body);
}

async function fetchCatalogEntry(cacheKey, fetcher, shouldCache) {
  const cached = _getExternalCache(cacheKey, CATALOG_CACHE_TTL_MS);
  if (cached) return { entry: cached, cacheHit: true };
  let task = _inFlight.get(cacheKey);
  if (!task) {
    task = (async () => {
      const entry = await fetcher();
      if (shouldCache(entry) && Buffer.byteLength(entry.body, 'utf8') <= CATALOG_MAX_CACHE_BYTES) {
        _setExternalCache(cacheKey, entry);
      }
      return entry;
    })();
    _inFlight.set(cacheKey, task);
    try {
      const entry = await task;
      return { entry, cacheHit: false };
    } finally {
      if (_inFlight.get(cacheKey) === task) _inFlight.delete(cacheKey);
    }
  }
  const entry = await task;
  return { entry, cacheHit: false };
}

async function fetchCatalogSingleflight(cacheKey, upstream, shouldCache) {
  const { entry } = await fetchCatalogEntry(cacheKey, async () => {
    const ttfb = common.ttfbSignal(12000);
    let response;
    try {
      response = await common.fetchPublicUrl(upstream.toString(), {
        signal: ttfb.signal,
        httpsOnly: true,
        isAllowedUrl: (u) =>
          u.protocol === 'https:' &&
          (u.hostname === upstream.hostname || u.hostname.endsWith(`.${upstream.hostname}`)),
      });
    } finally {
      ttfb.clear();
    }
    const body = await readLimitedText(response.body, CATALOG_MAX_BYTES);
    const contentType = jsonContentType(response.headers.get('content-type'), 'application/json');
    return { status: response.status, contentType, body };
  }, shouldCache);
  return entry;
}

function externalCacheKey(prefix, upstream) {
  const query = [...upstream.searchParams.entries()]
    .filter(([name]) => name !== 'api_key')
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
  return `${prefix}${upstream.pathname}?${query}`;
}

function lastfmCacheTtlMs(method, period) {
  const m = String(method || '').toLowerCase();
  const p = String(period || 'overall').toLowerCase();
  if (m === 'user.getrecenttracks') return 30 * 1000;
  if (m === 'artist.getinfo' || m === 'artist.gettoptracks') return 30 * 60 * 1000;
  if (
    m === 'user.gettoptracks' ||
    m === 'user.gettopartists' ||
    m === 'user.gettopalbums'
  ) {
    return p === 'overall' ? 30 * 60 * 1000 : _EXTERNAL_CACHE_TTLS.lastfm;
  }
  return _EXTERNAL_CACHE_TTLS.lastfm;
}

function createCatalogProxy({
  endpoint,
  limit,
  auth = 'auth',
  coupleError,
  envKey,
  label,
  cachePrefix,
  buildUpstream,
  badPathError,
  getTtlMs,
  shouldCache,
  maxAgeSeconds = null,
}) {
  return httpRoute(
    {
      maxInstances: 20,
      methods: ['GET'],
      cache: 'private, no-store',
      varyAuth: true,
      auth,
      coupleError,
      rateLimit: { endpoint, limit, windowMs: 60000, byUid: true },
    },
    async (req, res) => {
      const apiKey = (process.env[envKey] || '').trim();
      if (!apiKey) { res.status(503).json({ error: `${label} is not configured` }); return; }

      let upstream;
      try {
        upstream = buildUpstream(req, apiKey);
      } catch (e) {
        res.status(400).json({ error: badPathError || e.message });
        return;
      }

      const cacheKey = externalCacheKey(cachePrefix, upstream);
      const cached = _getExternalCache(cacheKey, getTtlMs(req));
      if (cached) {
        res.set('X-Cache', 'HIT');
        sendCatalogResponse(res, cached, maxAgeSeconds);
        return;
      }

      try {
        const result = await fetchCatalogSingleflight(cacheKey, upstream, shouldCache);
        res.set('X-Cache', 'MISS');
        sendCatalogResponse(res, result, maxAgeSeconds);
      } catch (e) {
        console.warn(`[${endpoint}] failed:`, e.message);
        res.status(502).json({ error: `${label} request failed` });
      }
    },
  );
}

const proxyTmdb = createCatalogProxy({
  endpoint: 'proxyTmdb',
  limit: 300,
  envKey: 'TMDB_API_KEY',
  label: 'TMDB',
  cachePrefix: 'tmdb:proxy:',
  buildUpstream: (req, apiKey) => buildTmdbUpstream(req.path, req.query, apiKey),
  badPathError: 'Invalid TMDB path',
  getTtlMs: () => _EXTERNAL_CACHE_TTLS.tmdb,
  shouldCache: (entry) => entry.status === 200,
  maxAgeSeconds: 300,
});

const proxyLastfm = createCatalogProxy({
  endpoint: 'proxyLastfm',
  limit: 120,
  auth: 'couple',
  coupleError: 'Last.fm is only available to couple accounts',
  envKey: 'LASTFM_API_KEY',
  label: 'Last.fm',
  cachePrefix: 'lastfm:proxy:',
  buildUpstream: (req, apiKey) => buildLastfmUpstream(req.query, apiKey),
  getTtlMs: (req) => lastfmCacheTtlMs(req.query.method, req.query.period),
  shouldCache: (entry) => entry.status === 200 && !entry.body.includes('"error":'),
});

module.exports = {
  proxyTmdb,
  proxyLastfm,
  lastfmCacheTtlMs,
  externalCacheKey,
  fetchCatalogEntry,
  sendCatalogResponse,
};
