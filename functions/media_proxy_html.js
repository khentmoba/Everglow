'use strict';

const common = require('./common.js');
const { httpRoute, _getExternalCache, _setExternalCache } = common;
const { resolveKatanaServerCookie, safeUrlPath } = require('./media_proxy_core.js');
const {
  createMangaImageProxy,
  IMAGE_PROXY_USER_AGENT,
  IMAGE_ACCEPT_HEADER,
} = require('./media_proxy_manga.js');

const HTML_PROXY_CACHE_TTL_MS = 5 * 60 * 1000;
const HTML_CHAPTER_CACHE_TTL_MS = 30 * 60 * 1000;
const HTML_PROXY_MAX_CACHE_BYTES = 1536 * 1024;
const htmlInFlight = new Map();

const SCANLATION_SUFFIXES = [
  '.asurascans.com', '.asuracomic.net', '.reaperscans.com', '.reapercomics.com',
  '.arcanescans.com', '.flamescans.org', '.flamecomics.com', '.luminousscans.com',
  '.void-scans.com', '.rizzcomic.com', '.comick.io', '.comick.pictures',
  '.comick.dev', '.bato.to', '.bato.si', '.img.bato.to', '.mbimg.org',
  '.mangasee123.com', '.scans-hot.xyz', '.mangakatana.com', '.mangakatana.net',
  '.blogspot.com', '.bp.blogspot.com', '.googleusercontent.com', '.wp.com', '.wordpress.com',
];

const proxyScanlation = createMangaImageProxy({
  endpoint: 'proxyScanlation',
  cachePrefix: 'scanlation:img:',
  isAllowed: (u) =>
    u.protocol === 'https:' &&
    !u.port &&
    SCANLATION_SUFFIXES.some((s) => u.hostname === s.slice(1) || u.hostname.endsWith(s)),
  headers: (parsed) => ({
    'Accept': IMAGE_ACCEPT_HEADER,
    'Referer': parsed.origin + '/',
    'User-Agent': IMAGE_PROXY_USER_AGENT,
  }),
});

const HTML_EXACT_HOSTS = new Set(['everglow-1c6db.web.app']);
const HTML_SUFFIXES = [
  '.mangakakalot.com', '.mangakatana.com', '.bato.to', '.mangasee123.com',
  '.vidlink.pro', '.megaplay.buzz', '.megaplays.se', '.megaplay.su',
  '.anixo.buzz', '.megavid.buzz', '.tryembed.us.cc', '.vidcore.org',
  '.rivestream.us', '.fmov.my', '.asurascans.com', '.asuracomic.net',
  '.reaperscans.com', '.reapercomics.com', '.arcanescans.com', '.flamescans.org',
  '.flamecomics.com', '.luminousscans.com', '.void-scans.com', '.rizzcomic.com',
  '.novelfull.net', '.freewebnovel.com',
];

const isAllowedHtmlUrl = (u) =>
  u.protocol === 'https:' &&
  !u.port &&
  (HTML_EXACT_HOSTS.has(u.hostname) ||
    HTML_SUFFIXES.some((s) => u.hostname === s.slice(1) || u.hostname.endsWith(s)));

const proxyFetchHtml = httpRoute(
  {
    maxInstances: 20,
    methods: ['GET'],
    cache: 'private, no-store',
    varyAuth: true,
    auth: 'auth',
    rateLimit: { endpoint: 'proxyFetchHtml', limit: 120, windowMs: 60000, byUid: true },
  },
  async (req, res) => {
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
    if (!isAllowedHtmlUrl(parsed)) {
      res.status(400).json({ error: 'Host not allowed' });
      return;
    }

    const serverCookie = resolveKatanaServerCookie(parsed.hostname, req.query.cookie);
    const isChapterUrl = /\/manga\/[^/]+\/(?:(?:v\d+)?c[^/]+|fc)(?:\/|$|\?)/i.test(parsed.pathname);
    const cacheTtlMs = isChapterUrl ? HTML_CHAPTER_CACHE_TTL_MS : HTML_PROXY_CACHE_TTL_MS;
    const cacheKey = serverCookie ? `html:proxy:${serverCookie}:${targetUrl}` : `html:proxy:${targetUrl}`;
    const sendHtml = (status, body, cacheStatus) => {
      res.status(status);
      res.set('Content-Type', 'text/plain; charset=utf-8');
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Content-Security-Policy', "default-src 'none'; sandbox");
      res.set(
        'Cache-Control',
        body.length > 0 ? (isChapterUrl ? 'private, max-age=1800' : 'private, max-age=180') : 'private, no-store',
      );
      res.set('X-Cache', cacheStatus);
      res.send(body);
    };

    const cached = _getExternalCache(cacheKey, cacheTtlMs);
    if (cached) {
      sendHtml(200, cached.body, 'HIT');
      return;
    }

    try {
      let pending = htmlInFlight.get(cacheKey);
      if (!pending) {
        pending = (async () => {
          let body = '';
          let status = 502;
          for (let attempt = 0; attempt < 2; attempt++) {
            const ttfb = common.ttfbSignal(10000);
            let upstream;
            try {
              upstream = await common.fetchPublicUrl(targetUrl, {
                headers: {
                  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                  Referer: parsed.origin + '/',
                  ...(serverCookie ? { Cookie: serverCookie } : {}),
                },
                signal: ttfb.signal,
                httpsOnly: true,
                isAllowedUrl: isAllowedHtmlUrl,
              });
            } finally {
              ttfb.clear();
            }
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
      sendHtml(status, body, 'MISS');
    } catch (e) {
      console.warn(`proxyFetchHtml failed (${safeUrlPath(targetUrl)}):`, e.message);
      res.status(502).json({ error: 'Upstream fetch failed' });
    }
  },
);

module.exports = { proxyScanlation, proxyFetchHtml };
