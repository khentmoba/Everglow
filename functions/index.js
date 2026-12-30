'use strict';

// Lazy per-target loader: on Cloud Functions cold starts, FUNCTION_TARGET /
// FUNCTION_NAME is set to the single function being booted, so we only load
// that function's module instead of eagerly importing both firebase-functions/v1
// and v2/https plus all 50 sibling handlers. When unset (deploy discovery,
// emulator, tests), every function is exported identically.
function asGen2Asia(loadV1, opts = {}) {
  const { onRequest } = require('firebase-functions/v2/https');
  const v1Fn = loadV1();
  return onRequest(
    {
      invoker: 'public',
      region: 'asia-southeast1',
      concurrency: 80,
      maxInstances: 10,
      memory: '256MiB',
      timeoutSeconds: 60,
      ...opts,
    },
    v1Fn._routeHandler || v1Fn,
  );
}

const TARGET_LOADERS = {
  proxyGalleryImageV2: () => asGen2Asia(() => require('./media_proxy_gallery.js').proxyGalleryImage),
  proxyFetchHtmlV2: () => asGen2Asia(() => require('./media_proxy_html.js').proxyFetchHtml),
  proxyMangaDexV2: () => asGen2Asia(() => require('./media_proxy_manga.js').proxyMangaDex),
  proxyComickV2: () => asGen2Asia(() => require('./media_proxy_manga.js').proxyComick),
  proxyBookText: () => require('./media_proxy_books.js').proxyBookText,
  proxyBookFile: () => require('./media_proxy_books.js').proxyBookFile,
  proxyMangaImage: () => require('./media_proxy_manga.js').proxyMangaImage,
  proxyMangaKakalotImage: () => require('./media_proxy_manga.js').proxyMangaKakalotImage,
  proxyMangaKatana: () => require('./media_proxy_manga.js').proxyMangaKatana,
  proxyComick: () => require('./media_proxy_manga.js').proxyComick,
  proxyMangaDex: () => require('./media_proxy_manga.js').proxyMangaDex,
  proxyAnimeImage: () => require('./media_proxy_anime.js').proxyAnimeImage,
  proxyLastfmImage: () => require('./media_proxy_music.js').proxyLastfmImage,
  proxyGalleryImage: () => require('./media_proxy_gallery.js').proxyGalleryImage,
  cleanupGallery: () => require('./media_proxy_gallery.js').cleanupGallery,
  deleteGalleryPhoto: () => require('./media_proxy_gallery.js').deleteGalleryPhoto,
  proxyScanlation: () => require('./media_proxy_html.js').proxyScanlation,
  proxyFetchHtml: () => require('./media_proxy_html.js').proxyFetchHtml,
  proxyWatchStream: () => require('./media_proxy_video.js').proxyWatchStream,
  proxyCatalog: () => require('./media_proxy_catalog.js').proxyCatalog,
  onNewChatMessage: () => require('./triggers.js').onNewChatMessage,
  onNewMood: () => require('./triggers.js').onNewMood,
  onNewStarDrop: () => require('./triggers.js').onNewStarDrop,
  onNewWatchlistItem: () => require('./triggers.js').onNewWatchlistItem,
  onNewGalleryPhoto: () => require('./triggers.js').onNewGalleryPhoto,
  onNewMilestone: () => require('./triggers.js').onNewMilestone,
  proxySpotifySearch: () => require('./spotify.js').proxySpotifySearch,
  spotifyExchange: () => require('./spotify.js').spotifyExchange,
  spotifyRefresh: () => require('./spotify.js').spotifyRefresh,
  spotifyCurrentlyPlaying: () => require('./spotify.js').spotifyCurrentlyPlaying,
  spotifyDisconnect: () => require('./spotify.js').spotifyDisconnect,
  verifyPasscode: () => require('./passcode.js').verifyPasscode,
  registerAccount: () => require('./accounts.js').registerAccount,
  loginAccount: () => require('./accounts.js').loginAccount,
  manageAccounts: () => require('./accounts.js').manageAccounts,
  communityWatchPartyAccess: () => require('./accounts.js').communityWatchPartyAccess,
  health: () => require('./system_functions.js').health,
  sweepStalePresence: () => require('./system_functions.js').sweepStalePresence,
  pruneCanvasStrokes: () => require('./system_functions.js').pruneCanvasStrokes,
  proxyTmdb: () => require('./catalog.js').proxyTmdb,
  proxyLastfm: () => require('./catalog.js').proxyLastfm,
  notifyDiscordWatch: () => require('./discord_functions.js').notifyDiscordWatch,
  discordInteractions: () => require('./discord_functions.js').discordInteractions,
  sweepStaleDiscordWatch: () => require('./discord_functions.js').sweepStaleDiscordWatch,
  motchiStats: () => require('./motchi_stats.js').motchiStats,
  sweepApiUsageAnomalies: () => require('./usage_alerts.js').sweepApiUsageAnomalies,
  motchiDailyDigest: () => require('./motchi_schedules.js').motchiDailyDigest,
  motchiNightRecap: () => require('./motchi_schedules.js').motchiNightRecap,
  motchiMoodCheckIn: () => require('./motchi_schedules.js').motchiMoodCheckIn,
  motchiSmartNudge: () => require('./motchi_schedules.js').motchiSmartNudge,
  motchiWeeklyRecap: () => require('./motchi_schedules.js').motchiWeeklyRecap,
  motchiSpecialDayNudge: () => require('./motchi_schedules.js').motchiSpecialDayNudge,
  motchiReminderChecker: () => require('./motchi_schedules.js').motchiReminderChecker,
  motchiMemorySweep: () => require('./motchi_schedules.js').motchiMemorySweep,
  // Single endpoint: v1 proxyAI was superseded by v2 (client calls
  // AI_PROXY_URL = proxyaiv2 only). Keeping v1 deployed doubled the surface
  // for no caller.
  proxyAIv2: () => {
    const { onRequest } = require('firebase-functions/v2/https');
    const { handleProxyAI } = require('./motchi_chat.js');
    return onRequest(
      { invoker: 'public', minInstances: 0, maxInstances: 10, timeoutSeconds: 300, memory: '512MiB' },
      handleProxyAI,
    );
  },
  generateStudySet: () => {
    const { cappedHttps } = require('./common.js');
    const { handleGenerateStudySet } = require('./motchi_study.js');
    return cappedHttps(10, handleGenerateStudySet, { timeoutSeconds: 90, memory: '256MB' });
  },
};

const rawTarget = (process.env.FUNCTION_TARGET || process.env.FUNCTION_NAME || '').trim();
if (rawTarget && Object.prototype.hasOwnProperty.call(TARGET_LOADERS, rawTarget)) {
  module.exports = { [rawTarget]: TARGET_LOADERS[rawTarget]() };
} else {
  const all = {};
  for (const [name, load] of Object.entries(TARGET_LOADERS)) all[name] = load();
  module.exports = all;
}
