// E2E regression test for SW offline manga/gallery cache key unification across
// Edge Worker, /api/v2, and us-central1 Functions, plus tokenless 401 guard.
import assert from 'node:assert/strict';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

function findChrome() {
  for (const candidate of [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/opt/google/chrome/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean)) {
    if (existsSync(candidate)) return candidate;
  }
  const base = join(homedir(), 'AppData', 'Local', 'ms-playwright');
  if (existsSync(base)) {
    for (const dir of readdirSync(base)) {
      if (!dir.startsWith('chromium')) continue;
      for (const rel of ['chrome-win/chrome.exe', 'chrome-win64/chrome.exe']) {
        const p = join(base, dir, rel);
        if (existsSync(p)) return p;
      }
    }
  }
  return undefined;
}

function serveDist() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const pathOnly = decodeURIComponent((req.url || '/').split('?')[0]);
      if (pathOnly.startsWith('/api/')) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }
      let file = join(DIST, pathOnly === '/' ? 'index.html' : pathOnly);
      if (!existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
      createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

let browser;
let server;
let baseUrl;

async function ensureEnv() {
  if (!server) {
    const s = await serveDist();
    server = s.server;
    baseUrl = s.url;
  }
  if (!browser) {
    browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--mute-audio'] });
  }
}

after(async () => {
  await browser?.close();
  server?.close();
});

test('SW offline manga & gallery cache keys unify Edge, /api/v2, and us-central1 Functions', async () => {
  await ensureEnv();
  const context = await browser.newContext();
  const page = await context.newPage();

  // Fail any real network request to the edge worker or functions so a 200 proves SW cache hit.
  await page.route('https://everglow-stream.khentplaysmoba.workers.dev/**', (route) => route.abort('failed'));
  await page.route('https://us-central1-everglow-1c6db.cloudfunctions.net/**', (route) => route.abort('failed'));

  await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
  const result = await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
    }

    // 1. Seed OFFLINE_MANGA under legacy us-central1 key (what offlineMedia.ts writes).
    const mangaCache = await caches.open('everglow-offline-manga-v1');
    const targetImg = encodeURIComponent('https://i1.mangakatana.com/t/offline-demo.webp');
    await mangaCache.put(
      `https://us-central1-everglow-1c6db.cloudfunctions.net/proxyMangaKatana?url=${targetImg}`,
      new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );
    // Fetch via the new Edge Worker URL with a rotated ?t= token.
    const edgeResp = await fetch(
      `https://everglow-stream.khentplaysmoba.workers.dev/proxyMangaKatana?url=${targetImg}&t=fresh-token`,
    );

    // 2. Seed OFFLINE_PHOTOS under BOTH the legacy us-central1 key and the real
    // OfflinePhotos.save key (tokenless /api/v2/proxyGalleryImage) and fetch with &t=.
    const photoCache = await caches.open('everglow-offline-photos-v1');
    const legacyPhoto = encodeURIComponent('https://firebasestorage.googleapis.com/v0/b/everglow-1c6db/o/legacy.jpg');
    await photoCache.put(
      `https://us-central1-everglow-1c6db.cloudfunctions.net/proxyGalleryImage?url=${legacyPhoto}`,
      new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );
    const v2LegacyHit = await fetch(`${window.location.origin}/api/v2/proxyGalleryImage?url=${legacyPhoto}&t=fresh`);

    const savedPhoto = encodeURIComponent('https://firebasestorage.googleapis.com/v0/b/everglow-1c6db/o/saved-v2.jpg');
    await photoCache.put(
      `${window.location.origin}/api/v2/proxyGalleryImage?url=${savedPhoto}`,
      new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers: { 'Content-Type': 'image/png' } }),
    );
    const v2SavedHit = await fetch(`${window.location.origin}/api/v2/proxyGalleryImage?url=${savedPhoto}&t=fresh`);

    // 3. Uncached tokenless /api/v2/proxyGalleryImage must short-circuit with 401 Token pending.
    const uncachedPhoto = encodeURIComponent('https://firebasestorage.googleapis.com/v0/b/everglow-1c6db/o/miss.jpg');
    const tokenlessResp = await fetch(`${window.location.origin}/api/v2/proxyGalleryImage?url=${uncachedPhoto}`);

    await reg.unregister();
    return {
      edgeStatus: edgeResp.status,
      edgeType: edgeResp.headers.get('content-type') || '',
      v2LegacyStatus: v2LegacyHit.status,
      v2LegacyType: v2LegacyHit.headers.get('content-type') || '',
      v2SavedStatus: v2SavedHit.status,
      v2SavedType: v2SavedHit.headers.get('content-type') || '',
      tokenlessStatus: tokenlessResp.status,
    };
  });

  assert.equal(result.edgeStatus, 200, 'Edge Worker manga URL must hit legacy us-central1 OFFLINE_MANGA cache');
  assert.equal(result.edgeType, 'image/png', 'Edge Worker hit must return cached PNG bytes');
  assert.equal(result.v2LegacyStatus, 200, '/api/v2/proxyGalleryImage must hit legacy us-central1 OFFLINE_PHOTOS cache');
  assert.equal(result.v2LegacyType, 'image/png', 'legacy gallery hit must return cached PNG bytes');
  assert.equal(result.v2SavedStatus, 200, '/api/v2/proxyGalleryImage with ?t= must hit OfflinePhotos.save tokenless /api/v2 cache');
  assert.equal(result.v2SavedType, 'image/png', 'saved /api/v2 gallery hit must return cached PNG bytes');
  assert.equal(result.tokenlessStatus, 401, 'Uncached tokenless /proxyGalleryImage must short-circuit 401 during boot');
  await context.close();
});
