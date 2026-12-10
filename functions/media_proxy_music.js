'use strict';

const common = require('./common.js');
const { httpRoute } = common;
const { streamMediaBody } = require('./stream_media_body');
const { safeUrlPath } = require('./media_proxy_core.js');

const LASTFM_IMAGE_HOSTS = new Set([
  'lastfm-img.freetls.fastly.net',
  'lastfm.freetls.fastly.net',
]);

function isAllowedLastfmImageUrl(targetUrl) {
  if (typeof targetUrl !== 'string' || targetUrl.length === 0) return false;
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (_) {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    !parsed.port &&
    !parsed.username &&
    !parsed.password &&
    LASTFM_IMAGE_HOSTS.has(parsed.hostname.toLowerCase())
  );
}

const proxyLastfmImage = httpRoute(
  {
    maxInstances: 30,
    methods: ['GET'],
    rateLimit: { endpoint: 'proxyLastfmImage', limit: 240, windowMs: 60000 },
    auth: 'media',
    varyAuth: true,
  },
  async (req, res) => {

  const targetUrl = req.query.url;
  if (typeof targetUrl !== 'string' || targetUrl.length === 0) {
    res.status(400).json({ error: 'Missing ?url=<image url> query param' });
    return;
  }

  if (!isAllowedLastfmImageUrl(targetUrl)) {
    res.status(400).json({ error: 'Host not allowed' });
    return;
  }

  const ttfb = common.ttfbSignal(20000);
  try {
    let upstream;
    try {
      upstream = await common.fetchPublicUrl(targetUrl, {
        method: 'GET',
        headers: { 'Accept': 'image/*,*/*;q=0.8' },
        signal: ttfb.signal,
        httpsOnly: true,
        isAllowedUrl: (u) => isAllowedLastfmImageUrl(u.toString()),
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
    const rawCt = (upstream.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (!/^image\/(jpeg|jpg|png|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)$/.test(rawCt)) {
      await upstream.body?.cancel().catch(() => {});
      res.status(415).json({ error: 'Upstream did not return a raster image' });
      return;
    }
    res.set('Content-Type', rawCt);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    await streamMediaBody(upstream.body, res);
  } catch (e) {
    console.warn(`proxyLastfmImage failed (${safeUrlPath(targetUrl)}):`, e.message);
    if (res.headersSent || res.destroyed) {
      if (!res.destroyed) res.destroy(e);
      return;
    }
    res.status(502).json({ error: 'Upstream fetch failed' });
  }
});

module.exports = { proxyLastfmImage, isAllowedLastfmImageUrl };
