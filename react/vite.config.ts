import {
  cpSync,
  createReadStream,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execSync } from 'node:child_process';
import { extname, join, resolve, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { computeSourceFingerprint } from './tools/check_dist.mjs';

// Self-contained web games that live in the `web/` folder and are
// shown in an iframe, plus PWA metadata/icons and service worker.
const WEB_FOLDERS = ['table_tennis'];
const PWA_FILES = [
  'manifest.json',
  'manifest_screen.json',
  'favicon.png',
  'firebase-messaging-sw.js',
  'embed.html',
  'embed.js',
];
const webRoot = resolve(__dirname, '../web');
const pkgPath = resolve(__dirname, 'package.json');

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
};

function readAppBuildStamp(): string {
  let version = '0.0.0';
  if (existsSync(pkgPath)) {
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
    if (parsed.version) version = parsed.version.trim();
  }
  let sha = 'local';
  try {
    sha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
  } catch {
    // ignore if git unavailable
  }
  return `${version}-${sha}`;
}

function buildServiceWorkerSource(buildStamp: string, precacheUrls: string[]): string {
  const precacheList = JSON.stringify(['/index.html', '/manifest.json', ...precacheUrls]);
  return `// BUILD=${buildStamp}
const SHELL = "${buildStamp}-SHELL-v1";
const OFFLINE_PHOTOS = "everglow-offline-photos-v1";
const OFFLINE_MEDIA = "everglow-offline-media-v1";
const OFFLINE_MANGA = "everglow-offline-manga-v1";
const MEDIA_IMG_CACHE = "everglow-media-img-v2";
const MANGA_IMG_CACHE = "everglow-manga-img-v1";
const PRIVATE_MEDIA_CACHE = "everglow-private-media-v1";
const PRESERVED = new Set([SHELL, OFFLINE_PHOTOS, OFFLINE_MEDIA, OFFLINE_MANGA, MEDIA_IMG_CACHE, MANGA_IMG_CACHE, PRIVATE_MEDIA_CACHE]);
const MANGA_PROXY_HOSTS = new Set([
  "us-central1-everglow-1c6db.cloudfunctions.net",
  "everglow-stream.khentplaysmoba.workers.dev",
]);
const MANGA_PROXY_IMG_PATHS = new Set([
  "/proxyMangaKatana",
  "/proxyMangaImage",
  "/proxyMangaKakalotImage",
  "/proxyScanlation",
]);
const PUBLIC_IMG_HOSTS = new Set([
  "image.tmdb.org",
  "s4.anilist.co",
  "cdn.myanimelist.net",
  "covers.openlibrary.org",
  "i.scdn.co",
  "lastfm.freetls.fastly.net",
  "books.google.com",
]);
const PRIVATE_IMG_HOSTS = new Set([
  "firebasestorage.googleapis.com",
  "res.cloudinary.com",
]);
async function trimCache(cache, maxEntries) {
  try {
    const keys = await cache.keys();
    if (keys.length <= maxEntries) return;
    const drop = keys.slice(0, keys.length - maxEntries);
    await Promise.all(drop.map((k) => cache.delete(k)));
  } catch {
    // ignore cache trim errors
  }
}
function stripTokenKey(reqUrl) {
  try {
    const u = new URL(reqUrl);
    // Media-proxy URLs rotate ?t=; direct Storage URLs rotate ?token=.
    // Strip both so a rotated credential reuses the cached image.
    u.searchParams.delete("t");
    u.searchParams.delete("_r");
    u.searchParams.delete("token");
    return u.toString();
  } catch {
    return reqUrl;
  }
}
function canonicalImageKey(reqUrl) {
  try {
    const stripped = stripTokenKey(reqUrl);
    const u = new URL(stripped);
    // Unify Edge Worker, same-origin /api/v2, and us-central1 Functions proxy
    // URLs onto the legacy us-central1 key so offline downloads (OFFLINE_MANGA,
    // OFFLINE_PHOTOS) and cross-proxy fallbacks always hit the same cache entry.
    const host = u.hostname.toLowerCase();
    if (u.pathname.endsWith("/proxyGalleryImage")) {
      return "https://us-central1-everglow-1c6db.cloudfunctions.net/proxyGalleryImage" + u.search;
    }
    if (MANGA_PROXY_HOSTS.has(host) && MANGA_PROXY_IMG_PATHS.has(u.pathname)) {
      return "https://us-central1-everglow-1c6db.cloudfunctions.net" + u.pathname + u.search;
    }
    return stripped;
  } catch {
    return reqUrl;
  }
}
async function matchCachedKeys(cache, keys, req) {
  for (const k of keys) {
    if (!k) continue;
    const hit = await cache.match(k);
    if (hit) return hit;
  }
  return cache.match(req);
}
let imagePutCounter = 0;
async function serveCachedImage(cacheName, req, maxEntries, cacheKey, allowOpaque = true) {
  const cache = await caches.open(cacheName);
  const key = cacheKey || req;
  const hit = await cache.match(key);
  if (hit && !(req.mode === "cors" && hit.type === "opaque")) return hit;
  try {
    const res = await fetch(req);
    const ct = (res.headers.get("content-type") || "").toLowerCase();
    const cacheable = res && ((allowOpaque && res.type === "opaque") || (res.ok && res.type !== "opaque" && !ct.includes("text/html")));
    if (cacheable) {
      await cache.put(key, res.clone()).catch(() => undefined);
      imagePutCounter++;
      if (imagePutCounter % 50 === 1) void trimCache(cache, maxEntries);
    }
    return res;
  } catch {
    return (hit && !(req.mode === "cors" && hit.type === "opaque") ? hit : null) || Response.error();
  }
}
const PRECACHE = ${precacheList};
const isCorePrecache = (url) =>
  url === "/index.html" ||
  (url.startsWith("/assets/") &&
    (url.endsWith(".js") || url.endsWith(".css")) &&
    (url.startsWith("/assets/index-") ||
      url.startsWith("/assets/react-vendor-") ||
      url.startsWith("/assets/firebase-core-")));
const NO_STORE = new Set(["/", "/index.html", "/version.json", "/sw.js", "/firebase-messaging-sw.js", "/manifest.json", "/manifest_screen.json"]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(SHELL).then(async (cache) => {
      const core = PRECACHE.filter(isCorePrecache);
      const extra = PRECACHE.filter((url) => !isCorePrecache(url));
      // Core entries must all land before activating: a failed core entry
      // (deploy-window 404, quota) means this build's shell cannot boot, so
      // throw and let the old worker keep serving instead of claiming
      // clients with a broken shell. Extras stay best-effort.
      const coreResults = await Promise.allSettled(core.map((url) => cache.add(url)));
      const failedCore = coreResults.filter((r) => r.status === "rejected");
      if (failedCore.length > 0) {
        throw new Error("core precache failed: " + failedCore.length + " entries");
      }
      await Promise.allSettled(extra.map((url) => cache.add(url)));
      await self.skipWaiting();
    })
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    Promise.all([
      caches.keys().then((keys) =>
        Promise.all(
          keys.map((key) => (PRESERVED.has(key) ? undefined : caches.delete(key)))
        )
      ),
      self.registration && self.registration.navigationPreload ? self.registration.navigationPreload.enable().catch(() => {}) : Promise.resolve(),
    ]).then(() => self.clients.claim()).catch(() => {})
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.pathname.endsWith("/proxyGalleryImage")) {
    const normalizedKey = canonicalImageKey(req.url);
    const strippedKey = stripTokenKey(req.url);
    const lookupKeys = strippedKey !== normalizedKey ? [normalizedKey, strippedKey] : [normalizedKey];
    event.respondWith(
      caches.open(OFFLINE_PHOTOS).then(async (cache) => {
        const hit = await matchCachedKeys(cache, lookupKeys, req);
        if (hit) return hit;
        const priv = await caches.open(PRIVATE_MEDIA_CACHE);
        const cached = await matchCachedKeys(priv, lookupKeys, req);
        if (cached) return cached;
        if (!url.searchParams.has("t") && !req.headers.get("authorization")) {
          return new Response(null, { status: 401, statusText: "Token pending" });
        }
        return serveCachedImage(PRIVATE_MEDIA_CACHE, req, 220, normalizedKey);
      })
    );
    return;
  }
  if (url.origin !== self.location.origin) {
    const host = url.hostname.toLowerCase();
    if (MANGA_PROXY_HOSTS.has(host) && MANGA_PROXY_IMG_PATHS.has(url.pathname)) {
      const normalizedKey = canonicalImageKey(req.url);
      const strippedKey = stripTokenKey(req.url);
      const lookupKeys = strippedKey !== normalizedKey ? [normalizedKey, strippedKey] : [normalizedKey];
      event.respondWith(
        caches.open(OFFLINE_MANGA).then(async (offlineCache) => {
          const offlineHit = await matchCachedKeys(offlineCache, lookupKeys, req);
          if (offlineHit) return offlineHit;
          const imgCache = await caches.open(MANGA_IMG_CACHE);
          const cached = await matchCachedKeys(imgCache, lookupKeys, req);
          if (cached && !(req.mode === "cors" && cached.type === "opaque")) return cached;
          if (!url.searchParams.has("t") && !req.headers.get("authorization")) {
            return new Response(null, { status: 401, statusText: "Token pending" });
          }
          return serveCachedImage(MANGA_IMG_CACHE, req, 1200, normalizedKey, false);
        })
      );
      return;
    }
    if (PUBLIC_IMG_HOSTS.has(host) && (req.destination === "image" || req.destination === "")) {
      event.respondWith(serveCachedImage(MEDIA_IMG_CACHE, req, 260));
      return;
    }
    if (PRIVATE_IMG_HOSTS.has(host) && (req.destination === "image" || url.pathname.includes("/o/"))) {
      // Direct Storage URLs carry a signed ?token=: canonicalize so a
      // rotated token reuses the cached image instead of duplicating it.
      event.respondWith(serveCachedImage(PRIVATE_MEDIA_CACHE, req, 220, canonicalImageKey(req.url)));
      return;
    }
    return;
  }
  const path = url.pathname;
  if (
    path.startsWith("/api/") ||
    path === "/version.json" ||
    path === "/sw.js" ||
    path === "/firebase-messaging-sw.js" ||
    path === "/embed.html" ||
    path === "/embed.js" ||
    path.startsWith("/table_tennis/")
  ) {
    return;
  }

  if (path.startsWith("/assets/") || path.startsWith("/icons/") || /\\.(wasm|ttf|otf|woff2?|mp3|webp|png|jpg)$/.test(path)) {
    event.respondWith(
      caches.open(SHELL).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        try {
          const res = await fetch(req);
          const ct = (res.headers.get("content-type") || "").toLowerCase();
          if (res && res.ok && !ct.includes("text/html")) {
            // A full or blocked Cache Storage must never take the response with
            // it: the fetch already succeeded, so a failed write only means the
            // next load hits the network again.
            await cache.put(req, res.clone()).catch(() => undefined);
            return res;
          }
          if (ct.includes("text/html")) {
            return Response.error();
          }
          return res;
        } catch {
          return hit || Response.error();
        }
      })
    );
    return;
  }

  if (req.mode === "navigate" && req.destination !== "iframe" && !path.startsWith("/table_tennis/")) {
    event.respondWith(
      caches.open(SHELL).then(async (cache) => {
        const cachedShell = await cache.match("/index.html");
        if (cachedShell) {
          // Stale-while-revalidate: SHELL atomically precaches /index.html alongside its exact
          // entry chunks before activation, so serving cachedShell is instant (~2 ms) and cannot
          // reference missing hashed chunks. Trigger SW update check in the background so deploys
          // install a fresh versioned SHELL without overwriting this build's matched /index.html.
          const bg = [];
          if (event.preloadResponse) {
            bg.push(Promise.resolve(event.preloadResponse).catch(() => undefined));
          }
          if (typeof navigator === "undefined" || navigator.onLine !== false) {
            if (self.registration && typeof self.registration.update === "function") {
              bg.push(self.registration.update().catch(() => undefined));
            }
          }
          if (bg.length > 0) event.waitUntil?.(Promise.all(bg));
          return cachedShell;
        }
        try {
          const preloaded = await event.preloadResponse;
          if (preloaded) {
            if (preloaded.ok) {
              event.waitUntil?.(cache.put("/index.html", preloaded.clone()).catch(() => undefined));
            }
            return preloaded;
          }
        } catch {
          // fall through to the raced fetch
        }
        try {
          const fetchPromise = fetch(req);
          const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error("nav timeout")), 3000));
          const res = await Promise.race([fetchPromise, timeoutPromise]);
          if (res && res.ok) {
            event.waitUntil?.(cache.put("/index.html", res.clone()).catch(() => undefined));
          }
          return res;
        } catch {
          return Response.error();
        }
      })
    );
    return;
  }

  if (!NO_STORE.has(path)) {
    event.respondWith(
      fetch(req).catch(async () => (await caches.match(req)) || Response.error())
    );
  }
});

try {
  importScripts("/assets/firebase-app-compat.js");
  importScripts("/assets/firebase-messaging-compat.js");
  firebase.initializeApp({
    apiKey: "AIzaSyBMk0z4e-k_SAYzaLypYKJn3euwfx0fW5c",
    authDomain: "everglow-1c6db.firebaseapp.com",
    projectId: "everglow-1c6db",
    storageBucket: "everglow-1c6db.firebasestorage.app",
    messagingSenderId: "220334592353",
    appId: "1:220334592353:web:6b31555509529613647520",
  });
  const messaging = firebase.messaging();
  messaging.onBackgroundMessage(function(payload) {
    const title = (payload.notification && payload.notification.title) || "Everglow";
    const body = (payload.notification && payload.notification.body) || "";
    const data = payload.data || {};
    self.registration.showNotification(title, {
      body,
      icon: "/icons/Icon-192.png",
      badge: "/icons/Icon-192.png",
      data,
      tag: data.type || "everglow",
    });
  });
} catch {
  // Push unavailable when offline or CDN unreachable.
}

const NOTIF_ROUTES = {
  chat_message: "/sanctuary",
  mood_update: "/dashboard",
  milestone: "/dashboard",
  special_day: "/dashboard",
  special_day_upcoming: "/dashboard",
  mood_checkin: "/dashboard",
  watch_party_invite: "/watch-party",
  starlight_drop: "/starlight",
  watchlist_update: "/cinema",
  motchi_note: "/motchi",
  daily_digest: "/motchi-today",
  night_recap: "/motchi-today",
  gallery_photo: "/gallery",
  manga_update: "/manga",
};

self.addEventListener("notificationclick", function(event) {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const basePath = NOTIF_ROUTES[data.type] || "/";
  const roomId = data.type === "watch_party_invite" && typeof data.roomId === "string" ? data.roomId.trim() : "";
  let targetPath = roomId ? \`\${basePath}?room=\${encodeURIComponent(roomId)}\` : basePath;
  if (data.type === "manga_update") {
    const slug = typeof data.slug === "string" ? data.slug.trim() : "";
    const chapterId = typeof data.chapterId === "string" ? data.chapterId.trim() : "";
    if (slug && chapterId) targetPath = "/manga/series/" + encodeURIComponent(slug) + "/" + encodeURIComponent(chapterId);
    else if (slug) targetPath = "/manga/series/" + encodeURIComponent(slug);
  }
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then(function(clientList) {
      for (const client of clientList) {
        if ("focus" in client) {
          if (targetPath !== "/" && "navigate" in client) {
            return client.navigate(targetPath).then(() => client.focus()).catch(() => client.focus());
          }
          return client.focus();
        }
      }
      return clients.openWindow(targetPath);
    })
  );
});
`;
}

function webShellPlugin(): Plugin {
  return {
    name: 'everglow-web-shell',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        let path: string;
        try {
          path = decodeURIComponent((req.url ?? '').split('?')[0]);
        } catch {
          res.statusCode = 400;
          res.end('Bad Request');
          return;
        }
        if (/(^|\/)env\.txt$/i.test(path) || /(^|\/)\.env(\.|$)/i.test(path)) {
          res.statusCode = 404;
          res.end('Not Found');
          return;
        }
        const allowed =
          WEB_FOLDERS.some((f) => path.startsWith(`/${f}/`)) ||
          path.startsWith('/icons/') ||
          PWA_FILES.some((f) => path === `/${f}`);
        if (!allowed) return next();
        const file = resolve(webRoot, `.${path}`);
        if (!file.startsWith(webRoot + sep) || !existsSync(file) || !statSync(file).isFile()) return next();
        res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      const distRoot = resolve(__dirname, 'dist');
      for (const entry of existsSync(distRoot) ? readdirSync(distRoot) : []) {
        if (/^env\.txt$/i.test(entry) || /^\.env(\.|$)/i.test(entry)) {
          rmSync(join(distRoot, entry), { force: true });
        }
      }
      // Remove legacy Flutter raw .ttf fonts copied via publicDir while preserving font license files.
      const distGoogleFonts = join(distRoot, 'google_fonts');
      if (existsSync(distGoogleFonts)) {
        for (const entry of readdirSync(distGoogleFonts)) {
          if (/\.ttf$/i.test(entry)) rmSync(join(distGoogleFonts, entry), { force: true });
        }
      }
      for (const f of WEB_FOLDERS) {
        const src = join(webRoot, f);
        if (existsSync(src)) cpSync(src, join(distRoot, f), { recursive: true });
      }
      if (existsSync(join(webRoot, 'icons'))) {
        cpSync(join(webRoot, 'icons'), join(distRoot, 'icons'), { recursive: true });
      }
      for (const f of PWA_FILES) {
        const src = join(webRoot, f);
        if (existsSync(src)) cpSync(src, join(distRoot, f));
      }

      const assetsDir = join(distRoot, 'assets');
      const assetFiles = existsSync(assetsDir) ? readdirSync(assetsDir) : [];
      const mainEntry = assetFiles.find((n) => /^index-.*\.js$/.test(n));
      const mainCss = assetFiles.find((n) => /^index-.*\.css$/.test(n));
      const parts = assetFiles.filter((n) => n.endsWith('.js') && n !== mainEntry).sort();
      const build = readAppBuildStamp();
      const core = mainEntry ? `/assets/${mainEntry}` : '/index.html';

      writeFileSync(
        join(distRoot, 'version.json'),
        `${JSON.stringify({ build, core, parts })}\n`,
        'utf8',
      );
      writeFileSync(
        join(distRoot, '.source-fingerprint'),
        `${computeSourceFingerprint(__dirname)}\n`,
        'utf8',
      );
      const indexHtmlPath = join(distRoot, 'index.html');
      let indexHtml = existsSync(indexHtmlPath) ? readFileSync(indexHtmlPath, 'utf8') : '';
      const htmlAssets = [
        ...indexHtml.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g),
      ].map((m) => m[1]);
      // Inline the small global stylesheet to eliminate the render-blocking CSS round-trip on cold loads,
      // and inject a tiny route-chunk modulepreload script so the active page chunk downloads in parallel
      // with index.js instead of waiting for a serial JS waterfall.
      if (indexHtml) {
        if (mainCss && existsSync(join(assetsDir, mainCss))) {
          const cssText = readFileSync(join(assetsDir, mainCss), 'utf8').replace(/<\/style>/gi, '<\\/style>');
          const linkRe = new RegExp(`<link[^>]+href="/assets/${mainCss.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`);
          if (linkRe.test(indexHtml)) {
            indexHtml = indexHtml.replace(linkRe, `<style>${cssText}</style>`);
          }
        }
        const routeChunkPrefixes: Record<string, string> = {
          '/': 'GatewayPage-',
          '/dashboard': 'DashboardPage-',
          '/cinema': 'CinemaPage-',
          '/anime': 'AnimePage-',
          '/manga': 'MangaPage-',
          '/manga/reader': 'MangaReaderPage-',
          '/books': 'BooksPage-',
          '/books/reader': 'BookReaderPage-',
          '/novels': 'NovelsPage-',
          '/novels/detail': 'NovelDetailPage-',
          '/novels/reader': 'NovelReaderPage-',
          '/global-chat': 'GlobalChatPage-',
          '/sanctuary': 'SanctuaryPage-',
          '/gallery': 'GalleryPage-',
          '/journal': 'JournalPage-',
          '/jukebox': 'JukeboxPage-',
          '/motchi': 'MotchiPage-',
          '/watch-party': 'WatchPartyPage-',
        };
        const routeChunkMap: Record<string, string> = {};
        for (const [route, prefix] of Object.entries(routeChunkPrefixes)) {
          const hit = assetFiles.find((n) => n.startsWith(prefix) && n.endsWith('.js'));
          if (hit) routeChunkMap[route] = `/assets/${hit}`;
        }
        const preloadScript = `<script>window.__EVERGLOW_BUILD__=${JSON.stringify(build)};</script><script>(function(){var m=${JSON.stringify(routeChunkMap)};var p=location.pathname;var q=new URLSearchParams(location.search);var a=(q.get('agent')||q.get('demo')||'').toLowerCase().trim();if(p==='/'&&a&&m['/'+a])p='/'+a;var h=m[p];if(!h)return;var l=document.createElement('link');l.rel='modulepreload';l.href=h;document.head.appendChild(l);})();</script>`;
        const criticalFonts = assetFiles.filter((n) => /^(?:Outfit-(?:Medium|SemiBold|Bold)|material-icons-round|material-icons-outlined)-.*\.woff2$/.test(n));
        const fontPreloads = criticalFonts
          .map((n) => `<link rel="preload" as="font" type="font/woff2" href="/assets/${n}" crossorigin>`)
          .join('\n    ');
        indexHtml = indexHtml.replace('</head>', `${fontPreloads ? `${fontPreloads}\n    ` : ''}${preloadScript}\n  </head>`);
        writeFileSync(indexHtmlPath, indexHtml, 'utf8');
      }
      const firebaseCompatFiles = ['firebase-app-compat.js', 'firebase-messaging-compat.js'];
      const firebasePkgDir = resolve(__dirname, 'node_modules/firebase');
      for (const f of firebaseCompatFiles) {
        const src = join(firebasePkgDir, f);
        if (existsSync(src)) cpSync(src, join(assetsDir, f));
      }
      // Precache the entry shell + Dashboard chunks and their static imports
      // (excluding dynamic import(...) of unrelated lazy route chunks) so
      // offline reload of /dashboard works without downloading the whole app.
      const primaryFont = assetFiles.find((n) => /^Outfit-Medium-.*\.woff2$/.test(n));
      const dashboardImages = ['/images/logo.webp', '/images/motchi_avatar.webp', '/images/guardian_cat.webp'].filter((p) =>
        existsSync(join(distRoot, p.slice(1))),
      );
      const precacheSet = new Set<string>([
        ...(mainEntry ? [`/assets/${mainEntry}`] : []),
        ...(mainCss ? [`/assets/${mainCss}`] : []),
        ...(primaryFont ? [`/assets/${primaryFont}`] : []),
        ...dashboardImages,
        // Firebase compat files (~80 KB) are importScripts'd by sw.js and
        // fetched on first push subscription; precaching them on every
        // install costs mobile data for a path most opens never take.
        ...htmlAssets,
      ]);
      const dashChunks = assetFiles.filter((n) => /^(?:DashboardPage|DashboardLowerZones)-.*\.js$/.test(n));
      // Depth-1 only: the transitive walk pulled warm-route chunks (Manga,
      // Jukebox, Spotify) into the offline precache, so every deploy
      // re-downloaded far more than the dashboard needs on mobile data.
      // Lower zones already degrade to a retry card when their chunk is
      // missing offline, so depth-1 keeps the Today zone fully offline.
      const PRECACHE_SKIP = /^(?:katanaService|JukeboxPage|SpotifyCallbackPage|StarlightPage)-.*\.js$/;
      if (dashChunks.length > 0) {
        for (const name of dashChunks) {
          precacheSet.add(`/assets/${name}`);
        }
        for (const name of dashChunks) {
          const src = readFileSync(join(assetsDir, name), 'utf8');
          for (const m of src.matchAll(/\bfrom\s*["']\.\/([^"']+\.js)["']/g)) {
            if (existsSync(join(assetsDir, m[1])) && m[1] !== mainEntry && !PRECACHE_SKIP.test(m[1])) {
              precacheSet.add(`/assets/${m[1]}`);
            }
          }
        }
      }
      writeFileSync(join(distRoot, 'sw.js'), buildServiceWorkerSource(build, [...precacheSet]), 'utf8');
    },
  };
}

// The Flutter app and this one share one `assets/` folder, so fonts and
// images live in a single place until the move is finished.
export default defineConfig({
  plugins: [react(), webShellPlugin()],
  publicDir: '../assets',
  build: {
    rollupOptions: {
      output: {
        // Keep the number of tiny helper requests down without letting Rollup
        // absorb whole shared widget chunks into a route entry. At 12 KB the
        // dashboard's chunk graph swallowed katanaService and four page chunks.
        experimentalMinChunkSize: 3_000,
        manualChunks(id) {
          if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/') || id.includes('node_modules/scheduler') || id.includes('node_modules/react-router')) {
            return 'react-vendor';
          }
          if (
            id.includes('node_modules/firebase/firestore/lite') ||
            id.includes('node_modules/@firebase/firestore/dist/lite') ||
            id.includes('node_modules/@firebase/firestore/lite')
          ) {
            return 'firestore-lite';
          }
          if (id.includes('node_modules/firebase/firestore') || id.includes('node_modules/@firebase/firestore')) {
            return 'firebase-firestore';
          }
          if (id.includes('node_modules/firebase/messaging') || id.includes('node_modules/@firebase/messaging')) {
            return 'firebase-messaging';
          }
          if (id.includes('node_modules/firebase/storage') || id.includes('node_modules/@firebase/storage')) {
            return 'firebase-storage';
          }
          if (id.includes('node_modules/firebase/') || id.includes('node_modules/@firebase/')) {
            return 'firebase-core';
          }
          return undefined;
        },
      },
    },
  },
  server: { open: false },
  preview: { open: false },
});
