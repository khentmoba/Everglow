'use strict';

const common = require('./common.js');
const {
  httpRoute,
} = common;
const { fetchCatalogEntry, sendCatalogResponse } = require('./catalog.js');
const { jsonContentType, resolveApiPath, safeUrlPath } = require('./media_proxy_core.js');

const CATALOG_MAX_BYTES = 2 * 1024 * 1024;

const _catalogBases = {
  openlibrary: 'https://openlibrary.org/',
  jikan: 'https://api.jikan.moe/v4/',
  itunes: 'https://itunes.apple.com/',
  aniskip: 'https://api.aniskip.com/',
  opentdb: 'https://opentdb.com/',
  gutendex: 'https://gutendex.com/',
  archive: 'https://archive.org/',
  anizip: 'https://api.ani.zip/',
  torrentio: 'https://torrentio.strem.fun/',
};

const _catalogNoStoreBases = new Set(['opentdb']);

function resolveCatalogUpstream(baseKey, pathParam) {
  const upstreamBase = _catalogBases[String(baseKey || '').toLowerCase()];
  if (!upstreamBase) throw new Error('base must be openlibrary, jikan, itunes, aniskip, opentdb, gutendex, archive, anizip, or torrentio');
  const baseUrl = new URL(upstreamBase);
  const { url: targetUrl, rawQuery } = resolveApiPath(baseUrl, pathParam, 200);
  if (targetUrl.origin !== baseUrl.origin || !targetUrl.pathname.startsWith(baseUrl.pathname)) {
    throw new Error('Invalid path');
  }
  if (rawQuery) {
    const forwarded = new URLSearchParams(rawQuery);
    const credentialParams = new Set(['api_key', 'access_token', '__auth']);
    for (const key of new Set(forwarded.keys())) {
      if (credentialParams.has(key.toLowerCase())) forwarded.delete(key);
    }
    targetUrl.search = forwarded.toString();
  }
  if (targetUrl.search.length > 300) throw new Error('Invalid path');
  return targetUrl;
}

const proxyCatalog = httpRoute(
  {
    maxInstances: 20,
    methods: ['GET'],
    rateLimit: { endpoint: 'proxyCatalog', limit: 120, windowMs: 60000 },
    auth: 'media',
    varyAuth: true,
  },
  async (req, res) => {

  let targetUrl;
  try {
    targetUrl = resolveCatalogUpstream(req.query.base, req.query.path);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Invalid path' });
    return;
  }

  const noStore = _catalogNoStoreBases.has(String(req.query.base || '').toLowerCase());
  const cacheKey = `catalog:proxy:${targetUrl.toString()}`;
  const fetchUpstream = async () => {
    const ttfb = common.ttfbSignal(20000);
    let upstream;
    try {
      upstream = await common.fetchPublicUrl(targetUrl.toString(), {
        headers: {
          'User-Agent': 'Everglow/1.0 (https://github.com/everglow)',
          'Accept': 'application/json',
        },
        signal: ttfb.signal,
        httpsOnly: true,
        isAllowedUrl: (u) =>
          u.protocol === 'https:' &&
          (u.hostname === targetUrl.hostname || u.hostname.endsWith(`.${targetUrl.hostname}`)),
      });
    } finally {
      ttfb.clear();
    }
    const body = await common.readLimitedText(upstream.body, CATALOG_MAX_BYTES);
    const contentType = jsonContentType(upstream.headers.get('content-type'));
    return { status: upstream.status, contentType, body };
  };
  try {
    if (noStore) {
      const entry = await fetchUpstream();
      res.set('X-Cache', 'MISS');
      res.set('Cache-Control', 'private, no-store');
      sendCatalogResponse(res, entry, null);
      return;
    }
    const { entry, cacheHit } = await fetchCatalogEntry(cacheKey, fetchUpstream, (e) => e.status === 200);
    res.set('X-Cache', cacheHit ? 'HIT' : 'MISS');
    sendCatalogResponse(res, entry);
  } catch (e) {
    console.warn(`proxyCatalog failed (${safeUrlPath(targetUrl)}):`, e.message);
    res.status(502).json({ error: 'Upstream fetch failed' });
  }
});

module.exports = { proxyCatalog, resolveCatalogUpstream };
