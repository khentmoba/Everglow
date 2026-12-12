'use strict';

const common = require('./common.js');
const { streamMediaBody } = require('./stream_media_body.js');

function normalizeTmdbPath(value) {
  return String(value || '')
    .split('/')
    .filter(Boolean)
    .join('/');
}

function isAllowedTmdbPath(value) {
  const raw = String(value || '');
  if (/[?#\\]/.test(raw)) return false;
  const path = normalizeTmdbPath(raw);
  if (path.length === 0 || path.includes('..') || path.includes('//')) return false;
  for (const segment of path.split('/')) {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return false;
    }
    if (!decoded || decoded === '.' || decoded === '..' || /[/?#\\]/.test(decoded)) {
      return false;
    }
  }
  return true;
}

function buildTmdbUpstream(path, query = {}, apiKey = '') {
  if (!isAllowedTmdbPath(path)) throw new Error('Invalid TMDB path');
  let upstream;
  try {
    upstream = new URL(`https://api.themoviedb.org/3/${normalizeTmdbPath(path)}`);
  } catch (err) {
    throw new Error('Invalid TMDB path', { cause: err });
  }
  if (upstream.origin !== 'https://api.themoviedb.org' || !upstream.pathname.startsWith('/3/')) {
    throw new Error('Invalid TMDB path');
  }
  for (const [key, value] of Object.entries(query)) {
    const name = key.toLowerCase();
    if (name === 'api_key' || name === 'access_token' || name === '__auth') continue;
    upstream.searchParams.set(key, String(value));
  }
  upstream.searchParams.set('api_key', apiKey);
  return upstream;
}

const LASTFM_METHOD_PATTERN =
  /^(user\.get(?:recenttracks|toptracks|topartists|topalbums|lovedtracks|artisttracks|trackscrobbles|info)|track\.getinfo|artist\.(?:search|getinfo|gettoptracks))$/i;

function isAllowedLastfmMethod(method) {
  return LASTFM_METHOD_PATTERN.test(String(method || ''));
}

function buildLastfmUpstream(query = {}, apiKey = '') {
  if (!isAllowedLastfmMethod(query.method)) {
    throw new Error('Last.fm method not allowed');
  }
  let upstream;
  try {
    upstream = new URL('https://ws.audioscrobbler.com/2.0/');
  } catch (err) {
    throw new Error('Failed to create Last.fm upstream URL', { cause: err });
  }
  for (const [key, value] of Object.entries(query)) {
    if (key.toLowerCase() === 'api_key' || key.toLowerCase() === '__auth') continue;
    upstream.searchParams.set(key, String(value));
  }
  upstream.searchParams.set('format', 'json');
  upstream.searchParams.set('api_key', apiKey);
  return upstream;
}

function parseProjectStorageUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch (err) {
    throw new Error('Invalid imageUrl', { cause: err });
  }
  const match = parsed.pathname.match(/^\/v0\/b\/([^/]+)\/o\/(.+)$/);
  const buckets = ['everglow-1c6db.firebasestorage.app', 'everglow-1c6db.appspot.com'];
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'firebasestorage.googleapis.com' ||
      parsed.port || parsed.username || parsed.password || !match || !buckets.includes(match[1])) {
    throw new Error('URL must be from the project Storage bucket');
  }
  return parsed;
}

function resolveGalleryDeletePath(imageUrl) {
  if (typeof imageUrl !== 'string' || imageUrl.length === 0) {
    throw new Error('Missing imageUrl');
  }
  const parsed = parseProjectStorageUrl(imageUrl);
  const marker = '/o/';
  const at = parsed.pathname.indexOf(marker);
  if (at < 0) throw new Error('Not a Storage download URL');
  let objectPath;
  try {
    objectPath = decodeURIComponent(parsed.pathname.slice(at + marker.length));
  } catch (err) {
    throw new Error('Invalid imageUrl', { cause: err });
  }
  if (!objectPath || !objectPath.startsWith('gallery/')) {
    throw new Error('Only gallery files can be deleted here');
  }
  if (objectPath.includes('..')) throw new Error('Invalid path');
  return objectPath;
}

/** Origin + path only — never log a full URL that may carry a signed query. */
function safeUrlPath(raw) {
  try {
    const u = new URL(String(raw));
    return u.origin + u.pathname;
  } catch {
    return '<invalid-url>';
  }
}

/**
 * Joins a caller-supplied `?path=` onto an API base URL, rejecting traversal,
 * absolute/scheme URLs, encoded separators, and overlong paths. Shared by the
 * manga and catalog proxies; they differ only in the path-length cap and in
 * the post-join checks each applies to the returned URL.
 */
function resolveApiPath(base, pathParam, maxPathLength) {
  if (typeof pathParam !== 'string' || pathParam.length === 0) {
    throw new Error('Missing ?path=<api path> query param');
  }
  if (/(^|\/)\.\.(\/|$)/.test(pathParam)) throw new Error('Invalid path');
  const qIndex = pathParam.indexOf('?');
  const rawPath = qIndex === -1 ? pathParam : pathParam.slice(0, qIndex);
  const rawQuery = qIndex === -1 ? '' : pathParam.slice(qIndex + 1);
  if (/^[a-z][a-z0-9+.-]*:/i.test(rawPath) || /[\\#]/.test(rawPath) || rawPath.startsWith('//')) {
    throw new Error('Invalid path');
  }
  const safePath = rawPath.replace(/^\/+/, '');
  if (safePath.length === 0 || safePath.length > maxPathLength || safePath.includes('//')) {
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
  return { url: new URL(safePath, base), rawQuery };
}

const SANDBOX_CSP = "default-src 'none'; sandbox";

/** Safe JSON content type for proxied API payloads: keep json/text, else plain text. */
function jsonContentType(raw, fallback = 'text/plain') {
  const base = String(raw || 'application/json').split(';')[0].trim().toLowerCase();
  return base === 'application/json' || base === 'text/plain' ? `${base}; charset=utf-8` : `${fallback}; charset=utf-8`;
}

function setSandboxHeaders(res, contentType) {
  res.set('Content-Type', contentType);
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Content-Security-Policy', SANDBOX_CSP);
}

const RASTER_IMAGE_RE = /^image\/(jpeg|jpg|png|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)(?:;|$)/i;

/**
 * Shared handler shell for the plain raster-image proxies (anime, Last.fm):
 * parse + allow-list the `?url=` target, fetch through the public-URL guard,
 * reject non-raster content types, and stream the bytes with sandbox headers.
 * Per-proxy knobs: the host predicate, the Cache-Control value, the 415 error
 * text (callers' existing messages differ), and the time-to-headers signal —
 * each proxy file creates its own ttfbSignal so the budget stays visible
 * where the proxy is defined (see audit_sweep_ttfb_cache.test.js).
 */
function makeImageProxyHandler({
  endpoint, isAllowed, cacheControl, unsupportedError, normalizeContentType, makeTtfb,
}) {
  return async (req, res) => {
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

    const ttfb = makeTtfb();
    try {
      let upstream;
      try {
        upstream = await common.fetchPublicUrl(targetUrl, {
          headers: { 'Accept': 'image/*,*/*;q=0.8' },
          signal: ttfb.signal,
          httpsOnly: true,
          isAllowedUrl: isAllowed,
        });
      } finally {
        ttfb.clear();
      }
      if (!upstream.ok) {
        await upstream.body?.cancel().catch(() => {});
        res
          .status(upstream.status)
          .json({ error: `Upstream returned ${upstream.status}` });
        return;
      }
      const rawCt = (upstream.headers.get('content-type') || '').trim();
      const contentType = normalizeContentType ? normalizeContentType(rawCt) : rawCt;
      if (!contentType || !RASTER_IMAGE_RE.test(contentType)) {
        await upstream.body?.cancel().catch(() => {});
        res.status(415).json({ error: unsupportedError });
        return;
      }
      setSandboxHeaders(res, contentType);
      res.set('Cache-Control', cacheControl);
      await streamMediaBody(upstream.body, res);
    } catch (e) {
      console.warn(`${endpoint} failed (${safeUrlPath(targetUrl)}):`, e.message);
      if (res.headersSent || res.destroyed) {
        if (!res.destroyed) res.destroy(e);
        return;
      }
      res.status(502).json({ error: 'Upstream fetch failed' });
    }
  };
}

function resolveKatanaServerCookie(hostname, cookieParam) {
  const host = String(hostname || '');
  const hostOk =
    host === 'mangakatana.com' || host.endsWith('.mangakatana.com');
  if (!hostOk) return '';
  return cookieParam === 's_r=sv2' || cookieParam === 's_r=sv3'
    ? cookieParam
    : '';
}

module.exports = {
  buildLastfmUpstream,
  buildTmdbUpstream,
  isAllowedLastfmMethod,
  isAllowedTmdbPath,
  jsonContentType,
  makeImageProxyHandler,
  normalizeTmdbPath,
  parseProjectStorageUrl,
  resolveApiPath,
  resolveGalleryDeletePath,
  resolveKatanaServerCookie,
  safeUrlPath,
  SANDBOX_CSP,
  setSandboxHeaders,
};
