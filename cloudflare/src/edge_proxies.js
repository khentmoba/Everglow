const IMAGE_ACCEPT_HEADER = 'image/avif,image/webp,image/*,*/*;q=0.8';
const IMAGE_PROXY_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MANGADEX_USER_AGENT = 'Everglow/6.4 (https://everglow-1c6db.web.app)';

const CATALOG_BASES = {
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
const CATALOG_NO_STORE_BASES = new Set(['opentdb']);

const SCANLATION_SUFFIXES = [
  '.asurascans.com', '.asuracomic.net', '.reaperscans.com', '.reapercomics.com',
  '.arcanescans.com', '.flamescans.org', '.flamecomics.com', '.luminousscans.com',
  '.void-scans.com', '.rizzcomic.com', '.comick.io', '.comick.pictures',
  '.comick.dev', '.bato.to', '.bato.si', '.img.bato.to', '.mbimg.org',
  '.mangasee123.com', '.scans-hot.xyz', '.mangakatana.com', '.mangakatana.net',
  '.blogspot.com', '.bp.blogspot.com', '.googleusercontent.com', '.wp.com', '.wordpress.com',
];

const EDGE_CACHE_ORIGIN = 'https://edge-cache.everglow.internal';
const CATALOG_TTL_SECONDS = 300;
const IMAGE_TTL_SECONDS = 604800;
const UPSTREAM_TIMEOUT_MS = 12_000;

export const EDGE_PROXY_PATHS = new Set([
  '/proxyTmdb',
  '/proxyCatalog',
  '/proxyMangaImage',
  '/proxyMangaKatana',
  '/proxyScanlation',
]);

function normalizePath(value) {
  return String(value || '')
    .split('/')
    .filter(Boolean)
    .join('/');
}

export function isAllowedTmdbPath(value) {
  const raw = String(value || '');
  if (/[?#\\]/.test(raw)) return false;
  const path = normalizePath(raw);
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

export function buildTmdbUpstream(path, searchParams, apiKey) {
  if (!isAllowedTmdbPath(path)) throw new Error('Invalid TMDB path');
  const upstream = new URL(`https://api.themoviedb.org/3/${normalizePath(path)}`);
  if (upstream.origin !== 'https://api.themoviedb.org' || !upstream.pathname.startsWith('/3/')) {
    throw new Error('Invalid TMDB path');
  }
  for (const [key, value] of searchParams.entries()) {
    const name = key.toLowerCase();
    if (name === 'path' || name === 't' || name === 'api_key' || name === 'access_token' || name === '__auth') continue;
    upstream.searchParams.set(key, value);
  }
  upstream.searchParams.set('api_key', apiKey);
  return upstream;
}

export function resolveCatalogUpstream(baseKey, pathParam) {
  const upstreamBase = CATALOG_BASES[String(baseKey || '').toLowerCase()];
  if (!upstreamBase) {
    throw new Error('base must be openlibrary, jikan, itunes, aniskip, opentdb, gutendex, archive, anizip, or torrentio');
  }
  const raw = String(pathParam || '').trim();
  if (!raw || raw.length > 500 || raw.startsWith('/') || raw.includes('\\') || raw.includes('#')) {
    throw new Error('Invalid path');
  }
  const qIdx = raw.indexOf('?');
  const pathOnly = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
  const rawQuery = qIdx >= 0 ? raw.slice(qIdx + 1) : '';
  if (!pathOnly || pathOnly.length > 200 || pathOnly.includes('..') || pathOnly.includes('//')) {
    throw new Error('Invalid path');
  }
  for (const seg of pathOnly.split('/')) {
    if (!seg) continue;
    let decoded;
    try {
      decoded = decodeURIComponent(seg);
    } catch {
      throw new Error('Invalid path');
    }
    if (decoded === '.' || decoded === '..' || /[/?#\\]/.test(decoded)) {
      throw new Error('Invalid path');
    }
  }
  const baseUrl = new URL(upstreamBase);
  const targetUrl = new URL(pathOnly, baseUrl);
  if (targetUrl.origin !== baseUrl.origin || !targetUrl.pathname.startsWith(baseUrl.pathname)) {
    throw new Error('Invalid path');
  }
  if (rawQuery) {
    const forwarded = new URLSearchParams(rawQuery);
    for (const k of ['api_key', 'access_token', '__auth']) forwarded.delete(k);
    targetUrl.search = forwarded.toString();
  }
  if (targetUrl.search.length > 300) throw new Error('Invalid path');
  return targetUrl;
}

const IMAGE_PROXIES = {
  '/proxyMangaImage': {
    isAllowed: (u) => {
      const h = u.hostname.toLowerCase();
      return !u.port && (h === 'uploads.mangadex.org' || h.endsWith('.mangadex.network') || h.endsWith('.mangadex.org'));
    },
    headers: () => ({ Accept: IMAGE_ACCEPT_HEADER, 'User-Agent': MANGADEX_USER_AGENT }),
  },
  '/proxyMangaKatana': {
    isAllowed: (u) => {
      const h = u.hostname.toLowerCase();
      return (
        !u.port &&
        (h === 'mangakatana.com' ||
          h.endsWith('.mangakatana.com') ||
          h.endsWith('.mangakakalot.com') ||
          h.endsWith('.mkklcdnv6temp.com') ||
          h.endsWith('.catmanga.org'))
      );
    },
    headers: () => ({
      Accept: IMAGE_ACCEPT_HEADER,
      Referer: 'https://mangakatana.com/',
      'User-Agent': IMAGE_PROXY_USER_AGENT,
    }),
  },
  '/proxyScanlation': {
    isAllowed: (u) =>
      u.protocol === 'https:' &&
      !u.port &&
      SCANLATION_SUFFIXES.some((s) => u.hostname === s.slice(1) || u.hostname.endsWith(s)),
    headers: (parsed) => ({
      Accept: IMAGE_ACCEPT_HEADER,
      Referer: `${parsed.origin}/`,
      'User-Agent': IMAGE_PROXY_USER_AGENT,
    }),
  },
};

function isRasterImageContentType(raw) {
  const ct = String(raw || '').split(';')[0].trim().toLowerCase();
  if (!ct.startsWith('image/')) return false;
  if (ct === 'image/svg+xml') return false;
  return true;
}

function extractToken(request, url) {
  const authHeader = request.headers.get('authorization') || '';
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const queryToken = String(url.searchParams.get('t') || '').trim();
  return bearer || queryToken;
}

function buildCanonicalCacheRequest(pathname, params) {
  const keyUrl = new URL(`${EDGE_CACHE_ORIGIN}${pathname}`);
  const entries = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
  for (const [k, v] of entries) keyUrl.searchParams.append(k, v);
  return new Request(keyUrl.toString(), { method: 'GET' });
}

function sandboxHeaders(cors, contentType, cacheControl, cacheStatus) {
  return {
    ...cors,
    'Content-Type': contentType,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'X-Edge-Cache': cacheStatus,
  };
}

async function fetchWithTimeout(targetUrl, init, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(targetUrl, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function handleEdgeProxy(request, env, ctx, deps) {
  const { verifyWorkerToken, corsHeaders, jsonResponse, getEdgeCache, cachePut, isAllowedOriginUrl } = deps;
  const cors = corsHeaders(request);
  if (request.method === 'OPTIONS') {
    return new Response('', { status: 204, headers: cors });
  }
  if (request.method !== 'GET') {
    return jsonResponse({ error: 'GET only' }, 405, request);
  }

  const url = new URL(request.url);
  const { pathname } = url;
  const reqOrigin = request.headers.get('origin');
  if (reqOrigin && !isAllowedOriginUrl(reqOrigin, url.origin)) {
    return jsonResponse({ error: 'Forbidden origin' }, 403, request);
  }

  const token = extractToken(request, url);
  const authed = token ? await verifyWorkerToken(token) : false;
  if (!authed) {
    return jsonResponse({ error: 'Authentication required' }, 401, request);
  }

  const edgeCache = getEdgeCache();

  if (pathname === '/proxyTmdb') {
    const apiKey = String(env?.TMDB_API_KEY || '').trim();
    if (!apiKey) return jsonResponse({ error: 'TMDB not configured' }, 503, request);
    const pathParam = url.searchParams.get('path') || '';
    let upstreamUrl;
    try {
      upstreamUrl = buildTmdbUpstream(pathParam, url.searchParams, apiKey);
    } catch {
      return jsonResponse({ error: 'Invalid TMDB path' }, 400, request);
    }
    const cacheParams = new URLSearchParams();
    cacheParams.set('path', normalizePath(pathParam));
    for (const [k, v] of upstreamUrl.searchParams.entries()) {
      if (k !== 'api_key') cacheParams.set(k, v);
    }
    const cacheReq = edgeCache ? buildCanonicalCacheRequest('/proxyTmdb', cacheParams) : null;
    if (edgeCache && cacheReq) {
      const hit = await edgeCache.match(cacheReq).catch(() => null);
      if (hit) {
        return new Response(hit.body, {
          status: hit.status,
          headers: sandboxHeaders(cors, hit.headers.get('content-type') || 'application/json; charset=utf-8', `private, max-age=${CATALOG_TTL_SECONDS}`, 'HIT'),
        });
      }
    }
    let upstream;
    try {
      upstream = await fetchWithTimeout(upstreamUrl.toString(), {
        headers: { Accept: 'application/json' },
        redirect: 'error',
      });
    } catch {
      return jsonResponse({ error: 'Upstream fetch failed' }, 502, request);
    }
    const body = await upstream.text();
    const ct = upstream.headers.get('content-type') || 'application/json; charset=utf-8';
    const isOk = upstream.status === 200;
    if (isOk && edgeCache && cacheReq && body.length <= 512 * 1024) {
      cachePut(
        ctx,
        edgeCache,
        cacheReq,
        new Response(body, {
          status: 200,
          headers: { 'Content-Type': ct, 'Cache-Control': `public, max-age=${CATALOG_TTL_SECONDS}` },
        }),
      );
    }
    return new Response(body, {
      status: upstream.status,
      headers: sandboxHeaders(cors, ct, isOk ? `private, max-age=${CATALOG_TTL_SECONDS}` : 'private, no-store', 'MISS'),
    });
  }

  if (pathname === '/proxyCatalog') {
    const baseKey = String(url.searchParams.get('base') || '').toLowerCase();
    const pathParam = url.searchParams.get('path') || '';
    let upstreamUrl;
    try {
      upstreamUrl = resolveCatalogUpstream(baseKey, pathParam);
    } catch (e) {
      return jsonResponse({ error: e?.message || 'Invalid catalog request' }, 400, request);
    }
    const noStore = CATALOG_NO_STORE_BASES.has(baseKey);
    const cacheParams = new URLSearchParams();
    cacheParams.set('base', baseKey);
    cacheParams.set('u', upstreamUrl.toString());
    const cacheReq = !noStore && edgeCache ? buildCanonicalCacheRequest('/proxyCatalog', cacheParams) : null;
    if (edgeCache && cacheReq) {
      const hit = await edgeCache.match(cacheReq).catch(() => null);
      if (hit) {
        return new Response(hit.body, {
          status: hit.status,
          headers: sandboxHeaders(cors, hit.headers.get('content-type') || 'application/json; charset=utf-8', `private, max-age=${CATALOG_TTL_SECONDS}`, 'HIT'),
        });
      }
    }
    let upstream;
    try {
      upstream = await fetchWithTimeout(upstreamUrl.toString(), {
        headers: { Accept: 'application/json', 'User-Agent': MANGADEX_USER_AGENT },
        redirect: 'follow',
      });
    } catch {
      return jsonResponse({ error: 'Upstream fetch failed' }, 502, request);
    }
    const body = await upstream.text();
    const ct = upstream.headers.get('content-type') || 'application/json; charset=utf-8';
    const isOk = upstream.status === 200;
    if (isOk && !noStore && edgeCache && cacheReq && body.length <= 512 * 1024) {
      cachePut(
        ctx,
        edgeCache,
        cacheReq,
        new Response(body, {
          status: 200,
          headers: { 'Content-Type': ct, 'Cache-Control': `public, max-age=${CATALOG_TTL_SECONDS}` },
        }),
      );
    }
    return new Response(body, {
      status: upstream.status,
      headers: sandboxHeaders(
        cors,
        ct,
        isOk && !noStore ? `private, max-age=${CATALOG_TTL_SECONDS}` : 'private, no-store',
        noStore ? 'BYPASS' : 'MISS',
      ),
    });
  }

  const imgSpec = IMAGE_PROXIES[pathname];
  if (imgSpec) {
    const targetRaw = url.searchParams.get('url') || '';
    let parsed;
    try {
      parsed = new URL(targetRaw);
    } catch {
      return jsonResponse({ error: 'Invalid url' }, 400, request);
    }
    if (parsed.protocol !== 'https:' || !imgSpec.isAllowed(parsed)) {
      return jsonResponse({ error: 'Host not allowed' }, 400, request);
    }
    const cacheParams = new URLSearchParams();
    cacheParams.set('url', parsed.toString());
    const cacheReq = edgeCache ? buildCanonicalCacheRequest(pathname, cacheParams) : null;
    if (edgeCache && cacheReq) {
      const hit = await edgeCache.match(cacheReq).catch(() => null);
      if (hit) {
        return new Response(hit.body, {
          status: 200,
          headers: sandboxHeaders(
            cors,
            hit.headers.get('content-type') || 'image/jpeg',
            `private, max-age=${IMAGE_TTL_SECONDS}, stale-while-revalidate=2592000`,
            'HIT',
          ),
        });
      }
    }
    let upstream;
    try {
      upstream = await fetchWithTimeout(parsed.toString(), {
        headers: imgSpec.headers(parsed),
        redirect: 'follow',
      });
    } catch {
      return jsonResponse({ error: 'Upstream fetch failed' }, 502, request);
    }
    if (!upstream.ok) {
      await upstream.body?.cancel?.().catch(() => {});
      return jsonResponse({ error: `Upstream returned ${upstream.status}` }, upstream.status, request);
    }
    const ct = upstream.headers.get('content-type') || '';
    if (!isRasterImageContentType(ct)) {
      await upstream.body?.cancel?.().catch(() => {});
      return jsonResponse({ error: 'Upstream did not return a raster image' }, 415, request);
    }
    const outHeaders = sandboxHeaders(
      cors,
      ct,
      `private, max-age=${IMAGE_TTL_SECONDS}, stale-while-revalidate=2592000`,
      'MISS',
    );
    if (edgeCache && cacheReq && upstream.body) {
      const [forClient, forCache] = upstream.body.tee();
      cachePut(
        ctx,
        edgeCache,
        cacheReq,
        new Response(forCache, {
          status: 200,
          headers: { 'Content-Type': ct, 'Cache-Control': `public, max-age=${IMAGE_TTL_SECONDS}` },
        }),
      );
      return new Response(forClient, { status: 200, headers: outHeaders });
    }
    return new Response(upstream.body, { status: 200, headers: outHeaders });
  }

  return jsonResponse({ error: 'Not found' }, 404, request);
}
