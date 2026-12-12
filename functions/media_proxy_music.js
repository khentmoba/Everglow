'use strict';

const common = require('./common.js');
const { httpRoute, ttfbSignal } = common;
const { makeImageProxyHandler } = require('./media_proxy_core.js');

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

const isAllowedLastfmImage = (u) =>
  isAllowedLastfmImageUrl(u.toString()) && u.protocol === 'https:' && !u.port;

const proxyLastfmImage = httpRoute(
  {
    maxInstances: 30,
    methods: ['GET'],
    rateLimit: { endpoint: 'proxyLastfmImage', limit: 240, windowMs: 60000 },
    auth: 'media',
    varyAuth: true,
  },
  makeImageProxyHandler({
    endpoint: 'proxyLastfmImage',
    isAllowed: isAllowedLastfmImage,
    cacheControl: 'public, max-age=31536000, immutable',
    unsupportedError: 'Upstream did not return a raster image',
    normalizeContentType: (rawCt) =>
      (rawCt || 'image/jpeg').split(';')[0].trim().toLowerCase(),
    makeTtfb: () => ttfbSignal(20000),
  }),
);

module.exports = { proxyLastfmImage, isAllowedLastfmImageUrl };
