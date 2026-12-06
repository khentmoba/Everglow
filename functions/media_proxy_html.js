'use strict';

const common = require('./common.js');
const {
  applyCors,
  cappedHttps,
  enforceRateLimit,
  getAdmin,
  _getExternalCache,
  _setExternalCache,
} = common;
const { resolveKatanaServerCookie } = require('./media_proxy_core.js');
const { resolveRasterImageStream, streamMediaBody } = require('./stream_media_body');

const HTML_PROXY_CACHE_TTL_MS = 3 * 60 * 1000;
const HTML_CHAPTER_CACHE_TTL_MS = 5 * 60 * 1000;
const HTML_PROXY_MAX_CACHE_BYTES = 512 * 1024;
const IMAGE_PROXY_CACHE_CONTROL = 'public, max-age=604800, stale-while-revalidate=2592000';
const htmlInFlight = new Map();
const IMAGE_PROXY_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const proxyScanlation = cappedHttps(30, async (req, res) => {
  applyCors(req, res, 'GET, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Only GET is accepted' });
    return;
  }
  if (enforceRateLimit(req, res, { endpoint: 'proxyScanlation', limit: 240, windowMs: 60000 })) return;
  const header = req.get('Authorization') || req.headers.authorization || '';
  const idToken = header ? String(header).replace(/^Bearer\s+/i, '') : '';
  if (idToken) {
    try {
      await getAdmin().auth().verifyIdToken(idToken, true);
    } catch (e) {
      res.status(401).json({ error: 'Invalid or expired auth token' });
      return;
    }
  }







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
    '.asurascans.com',
    '.asuracomic.net',
    '.reaperscans.com',
    '.reapercomics.com',
    '.arcanescans.com',
    '.flamescans.org',
    '.flamecomics.com',
    '.luminousscans.com',
    '.void-scans.com',
    '.rizzcomic.com',
    '.comick.io',
    '.comick.pictures',
    '.comick.dev',
    '.bato.to',
    '.bato.si',
    '.img.bato.to',
    '.mbimg.org',
    '.mangasee123.com',
    '.scans-hot.xyz',
    '.mangakatana.com',
    '.mangakatana.net',
    '.blogspot.com',
    '.bp.blogspot.com',
    '.googleusercontent.com',
    '.wp.com',
    '.wordpress.com',
  ];
  const isAllowedScanlationUrl = (u) =>
    u.protocol === 'https:' &&
    !u.port &&
    allowedSuffixes.some((s) => u.hostname === s.slice(1) || u.hostname.endsWith(s));
  if (!isAllowedScanlationUrl(parsed)) {
    res.status(400).json({ error: 'Host not allowed' });
    return;
  }

  try {
    const upstream = await common.fetchPublicUrl(targetUrl, {
      headers: {
        'Accept': 'image/avif,image/webp,image/*,*/*;q=0.8',
        'Referer': parsed.origin + '/',
        'User-Agent': IMAGE_PROXY_USER_AGENT,
      },
      signal: AbortSignal.timeout(12000),
      httpsOnly: true,
      isAllowedUrl: isAllowedScanlationUrl,
    });
    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => {});
      res
        .status(upstream.status)
        .json({ error: `Upstream returned ${upstream.status}` });
      return;
    }
    const resolved = await resolveRasterImageStream(upstream);
    if (!resolved) {
      res.status(415).json({ error: 'Upstream did not return a supported image' });
      return;
    }
    res.set('Content-Type', resolved.contentType);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    res.set('Cache-Control', IMAGE_PROXY_CACHE_CONTROL);
    await streamMediaBody(resolved.body, res);
  } catch (e) {
    console.warn(`proxyScanlation failed (${targetUrl}):`, e.message);
    if (res.headersSent || res.destroyed) {
      if (!res.destroyed) res.destroy(e);
      return;
    }
    res.status(502).json({ error: 'Upstream fetch failed' });
  }
});

const proxyFetchHtml = cappedHttps(20, async (req, res) => {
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
  const decoded = await common.requireAuth(req, res);
  if (!decoded) return;
  if (enforceRateLimit(req, res, { endpoint: 'proxyFetchHtml', limit: 60, windowMs: 60000, uid: decoded.uid })) return;







  const targetUrl = req.query.url;
  if (typeof targetUrl !== 'string' || targetUrl.length === 0) {
    res.status(400).json({ error: 'Missing ?url=<page url> query param' });
    return;
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (_) {
    res.status(400).json({ error: 'Invalid url' });
    return;
  }

  const allowedExactHosts = new Set([
    'everglow-1c6db.web.app',
  ]);
  const allowedSuffixes = [
    '.mangakakalot.com',
    '.mangakatana.com',
    '.bato.to',
    '.mangasee123.com',
    '.vidlink.pro',
    '.megaplay.buzz',
    '.megaplays.se',
    '.megaplay.su',
    '.anixo.buzz',
    '.megavid.buzz',
    '.tryembed.us.cc',
    '.vidcore.org',
    '.rivestream.us',
    '.fmov.my',
    '.asurascans.com',
    '.asuracomic.net',
    '.reaperscans.com',
    '.reapercomics.com',
    '.arcanescans.com',
    '.flamescans.org',
    '.flamecomics.com',
    '.luminousscans.com',
    '.void-scans.com',
    '.rizzcomic.com',
  ];
  const isAllowedHtmlUrl = (u) =>
    u.protocol === 'https:' &&
    !u.port &&
    (allowedExactHosts.has(u.hostname) ||
      allowedSuffixes.some((s) => u.hostname === s.slice(1) || u.hostname.endsWith(s)));
  if (!isAllowedHtmlUrl(parsed)) {
    res.status(400).json({ error: 'Host not allowed' });
    return;
  }

  const serverCookie = resolveKatanaServerCookie(
    parsed.hostname,
    req.query.cookie,
  );

  const isChapterUrl = /\/manga\/[^/]+\/(?:(?:v\d+)?c[^/]+|fc)(?:\/|$|\?)/i.test(parsed.pathname);
  const cacheTtlMs = isChapterUrl ? HTML_CHAPTER_CACHE_TTL_MS : HTML_PROXY_CACHE_TTL_MS;
  const cacheKey = serverCookie ? `html:proxy:${serverCookie}:${targetUrl}` : `html:proxy:${targetUrl}`;
  const cached = _getExternalCache(cacheKey, cacheTtlMs);
  if (cached) {
    res.status(200);
    res.set('Content-Type', 'text/plain; charset=utf-8');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    res.set('Cache-Control', isChapterUrl ? 'private, max-age=300' : 'private, max-age=180');
    res.set('X-Cache', 'HIT');
    res.send(cached.body);
    return;
  }

  try {
    let pending = htmlInFlight.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        let body = '';
        let status = 502;
        for (let attempt = 0; attempt < 2; attempt++) {
          const upstream = await common.fetchPublicUrl(targetUrl, {
            headers: {
              'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
              Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
              Referer: parsed.origin + '/',
              ...(serverCookie ? { Cookie: serverCookie } : {}),
            },
            signal: AbortSignal.timeout(10000),
            httpsOnly: true,
            isAllowedUrl: isAllowedHtmlUrl,
          });
          body = await common.readLimitedText(upstream.body, 4 * 1024 * 1024);
          status = upstream.status;
          if (status !== 200 || body.length > 0) break;
          await new Promise((r) => setTimeout(r, 150));
        }
        if (status === 200 && body.length > 0 && Buffer.byteLength(body, 'utf8') <= HTML_PROXY_MAX_CACHE_BYTES) {
          _setExternalCache(cacheKey, { body });
        }
        return { status, body };
      })();
      htmlInFlight.set(cacheKey, pending);
      const cleanup = () => {
        if (htmlInFlight.get(cacheKey) === pending) htmlInFlight.delete(cacheKey);
      };
      pending.then(cleanup, cleanup);
    }
    const { status, body } = await pending;
    res.status(status);
    res.set('Content-Type', 'text/plain; charset=utf-8');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    res.set('Cache-Control', body.length > 0 ? (isChapterUrl ? 'private, max-age=300' : 'private, max-age=180') : 'private, no-store');
    res.set('X-Cache', 'MISS');
    res.send(body);
  } catch (e) {
    console.warn(`proxyFetchHtml failed (${targetUrl}):`, e.message);
    res.status(502).json({ error: 'Upstream fetch failed' });
  }
});

module.exports = { proxyScanlation, proxyFetchHtml };
