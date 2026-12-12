'use strict';

const common = require('./common.js');
const { httpRoute, ttfbSignal } = common;
const { makeImageProxyHandler } = require('./media_proxy_core.js');

const allowedSuffixes = ['.crunchyroll.com', '.funimation.com'];
const isAllowedAnimeImage = (u) =>
  !u.port && allowedSuffixes.some((s) => u.hostname.toLowerCase().endsWith(s));

const proxyAnimeImage = httpRoute(
  {
    maxInstances: 30,
    methods: ['GET'],
    rateLimit: { endpoint: 'proxyAnimeImage', limit: 240, windowMs: 60000 },
    auth: 'media',
    varyAuth: true,
  },
  makeImageProxyHandler({
    endpoint: 'proxyAnimeImage',
    isAllowed: isAllowedAnimeImage,
    cacheControl: 'public, max-age=600',
    unsupportedError: 'Upstream did not return a supported image',
    normalizeContentType: (rawCt) => rawCt || 'image/jpeg',
    makeTtfb: () => ttfbSignal(20000),
  }),
);

module.exports = { proxyAnimeImage };
