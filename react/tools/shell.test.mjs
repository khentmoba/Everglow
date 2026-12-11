// Verifies built web shell artifacts, SW offline fallback, update prompt banner,
// and push notification routing parity.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { chromium } from 'playwright-core';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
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
  const dirs = existsSync(base)
    ? readdirSync(base).filter((d) => d.startsWith('chromium_headless_shell-')).sort().reverse()
    : [];
  for (const d of dirs) {
    for (const sub of readdirSync(join(base, d))) {
      const exe = join(base, d, sub, 'chrome-headless-shell.exe');
      if (existsSync(exe)) return exe;
    }
  }
  return undefined;
}

test('dist shell outputs include version.json, sw.js, manifests, and FCM sw', () => {
  for (const name of ['index.html', 'version.json', 'sw.js', 'manifest.json', 'manifest_screen.json', 'firebase-messaging-sw.js', 'favicon.png']) {
    assert.ok(existsSync(join(DIST, name)), `missing ${name} in react/dist`);
  }
  const ver = JSON.parse(readFileSync(join(DIST, 'version.json'), 'utf8'));
  assert.match(ver.build, /^\d+\.\d+\.\d+-[0-9a-f]{7,}$/, `version.json build "${ver.build}" should be "<semver>-<git-sha>"`);
  assert.ok(typeof ver.core === 'string' && ver.core.startsWith('/assets/index-'), 'version.json core points to main entry chunk');

  const sw = readFileSync(join(DIST, 'sw.js'), 'utf8');
  for (const cache of ['everglow-offline-photos-v1', 'everglow-offline-media-v1', 'everglow-offline-manga-v1']) {
    assert.ok(sw.includes(cache), `sw.js must preserve ${cache}`);
  }
  assert.ok(sw.includes('onBackgroundMessage') && sw.includes('notificationclick'), 'sw.js handles background push notifications');

  const precacheMatch = /const PRECACHE = (\[[\s\S]*?\]);/.exec(sw);
  assert.ok(precacheMatch, 'sw.js must define PRECACHE array');
  const precache = JSON.parse(precacheMatch[1]);
  assert.ok(precache.includes('/index.html'), 'PRECACHE must include /index.html');
  assert.ok(precache.includes(ver.core), `PRECACHE must include core entry chunk ${ver.core}`);
  const jsChunks = precache.filter((u) => u.startsWith('/assets/') && u.endsWith('.js'));
  assert.ok(
    jsChunks.length >= 3,
    `PRECACHE must include dynamic JS chunks (got ${jsChunks.length}: ${jsChunks.join(', ')})`,
  );
  for (const url of precache) {
    assert.ok(existsSync(join(DIST, url.replace(/^\//, ''))), `PRECACHE entry ${url} missing from react/dist`);
  }
});

test('browser registers service worker, shows update prompt on new version.json, and boots offline', async () => {
  const initialVersion = readFileSync(join(DIST, 'version.json'), 'utf8');
  const parsed = JSON.parse(initialVersion);
  let servedVersion = initialVersion;

  const server = await new Promise((done) => {
    const s = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (path === '/version.json') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(servedVersion);
        return;
      }
      let file = join(DIST, path);
      if (!existsSync(file) || !statSync(file).isFile()) file = join(DIST, 'index.html');
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      createReadStream(file).pipe(res);
    });
    s.listen(0, '127.0.0.1', () => done(s));
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, executablePath: findChrome(), args: ['--mute-audio', '--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto(`${baseUrl}/dashboard?agent=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 10_000 });

    // Serve a new version and fire an `online` re-check event to trigger AppUpdatePrompt.
    servedVersion = JSON.stringify({ ...parsed, build: `${parsed.build}-next`, core: parsed.core });
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForSelector('text=A fresh Everglow update is ready', { timeout: 10_000 });
    const restartVisible = await page.isVisible('text=Restart');
    assert.ok(restartVisible, 'AppUpdatePrompt Restart button should be visible');

    // Verify SW does not hijack standalone /embed.html iframe navigations with SPA index.html.
    const embedFrameOk = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const iframe = document.createElement('iframe');
          iframe.src = '/embed.html?tmdbId=82684&type=tv&s=4&e=23&start=290';
          iframe.onload = () => {
            try {
              const doc = iframe.contentDocument;
              resolve({
                title: doc?.title ?? '',
                hasUpstream: Boolean(doc?.getElementById('upstream')),
                bodyText: (doc?.body?.innerText ?? '').slice(0, 120),
              });
            } catch (e) {
              resolve({ error: String(e) });
            } finally {
              iframe.remove();
            }
          };
          document.body.appendChild(iframe);
        }),
    );
    assert.equal(embedFrameOk.title, 'Everglow Player', `expected standalone embed.html inside iframe, got ${JSON.stringify(embedFrameOk)}`);
    assert.equal(embedFrameOk.hasUpstream, true, 'embed.html iframe should mount #upstream instead of SPA NotFoundPage');

    // Switch context offline and verify cached SPA reload succeeds with SW controller intact.
    await context.setOffline(true);
    await page.goto(`${baseUrl}/dashboard?agent=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Together', { timeout: 10_000 });
    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
});

test('update prompt waits for the newest build core when a build lands mid-warm', async () => {
  const parsed = JSON.parse(readFileSync(join(DIST, 'version.json'), 'utf8'));
  let servedVersion = readFileSync(join(DIST, 'version.json'), 'utf8');
  let versionDelayMs = 0;
  const warmRequests = [];

  const server = await new Promise((done) => {
    const s = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (path === '/version.json') {
        const body = servedVersion;
        const send = () => {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(body);
        };
        if (versionDelayMs > 0) setTimeout(send, versionDelayMs);
        else send();
        return;
      }
      if (path === '/__warm_build2.js' || path === '/__warm_build3.js') {
        warmRequests.push(path);
        const delay = path.endsWith('build2.js') ? 2500 : 2000;
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'text/javascript' });
          res.end('/* warm core */');
        }, delay);
        return;
      }
      let file = join(DIST, path);
      if (!existsSync(file) || !statSync(file).isFile()) file = join(DIST, 'index.html');
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      createReadStream(file).pipe(res);
    });
    s.listen(0, '127.0.0.1', () => done(s));
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, executablePath: findChrome(), args: ['--mute-audio', '--no-sandbox'] });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/dashboard?agent=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 10_000 });

    servedVersion = JSON.stringify({ build: `${parsed.build}-next2`, core: '/__warm_build2.js' });
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(400);
    servedVersion = JSON.stringify({ build: `${parsed.build}-next3`, core: '/__warm_build3.js' });
    versionDelayMs = 2000;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));

    await page.waitForTimeout(1200);
    assert.equal(await page.locator('text=A fresh Everglow update is ready').count(), 0, 'prompt showed while build2 core was still warming');
    await page.waitForTimeout(1700);
    assert.equal(await page.locator('text=A fresh Everglow update is ready').count(), 0, 'prompt showed for the superseded build before the queued recheck discovered the newest build');

    await page.waitForSelector('text=A fresh Everglow update is ready', { timeout: 15_000 });
    assert.ok(warmRequests.includes('/__warm_build2.js'), 'build2 core was never warmed');
    assert.ok(warmRequests.includes('/__warm_build3.js'), 'build3 core was never warmed before the prompt showed');
    assert.ok(
      warmRequests.indexOf('/__warm_build3.js') > warmRequests.indexOf('/__warm_build2.js'),
      `warm order wrong: ${warmRequests.join(', ')}`,
    );
    await context.close();
  } finally {
    await browser.close();
    server.close();
  }
});

test('notification routing covers all Flutter notification types', () => {
  const src = readFileSync(new URL('../src/core/services/notifications.ts', import.meta.url), 'utf8');
  const expected = {
    chat_message: '/sanctuary',
    mood_update: '/dashboard',
    milestone: '/dashboard',
    special_day: '/dashboard',
    special_day_upcoming: '/dashboard',
    mood_checkin: '/dashboard',
    watch_party_invite: '/watch-party',
    starlight_drop: '/starlight',
    watchlist_update: '/cinema',
    motchi_note: '/motchi',
    daily_digest: '/motchi-today',
    night_recap: '/motchi-today',
    gallery_photo: '/gallery',
  };
  for (const [type, route] of Object.entries(expected)) {
    assert.ok(src.includes(`case '${type}'`), `missing notification type ${type}`);
    assert.ok(src.includes(`return '${route}'`), `missing notification route ${route}`);
  }
  const swSrc = readFileSync(new URL('../dist/sw.js', import.meta.url), 'utf8');
  assert.ok(swSrc.includes('watch_party_invite: "/watch-party"'), 'sw.js should route watch_party_invite to /watch-party');
  assert.ok(swSrc.includes('?room='), 'sw.js should deep-link watch_party_invite roomId when present');
});

/** Loads the built SW with stubbed worker globals and returns its `fetch` listener. */
function loadServiceWorkerFetchHandler(cachePut) {
  const listeners = new Map();
  const source = readFileSync(join(DIST, 'sw.js'), 'utf8');
  const origin = 'https://everglow.test';
  runInNewContext(source, {
    self: {
      addEventListener: (type, fn) => listeners.set(type, fn),
      location: { origin },
      registration: { showNotification: async () => {} },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
    caches: {
      open: async () => ({ match: async () => undefined, put: cachePut, add: async () => {} }),
      keys: async () => [],
      delete: async () => true,
      match: async () => undefined,
    },
    clients: { claim: async () => {}, matchAll: async () => [], openWindow: async () => {} },
    registration: { showNotification: async () => {} },
    importScripts: () => {
      throw new Error('compat scripts are not available in this test');
    },
    firebase: {},
    fetch: async () => new Response('poster-bytes', { status: 200, headers: { 'content-type': 'image/png' } }),
    Request,
    Response,
    URL,
    console,
  }, { filename: 'sw.js' });
  const handler = listeners.get('fetch');
  assert.ok(handler, 'sw.js must register a fetch listener');
  return handler;
}

async function requestAssetThroughServiceWorker(cachePut) {
  const handler = loadServiceWorkerFetchHandler(cachePut);
  let respondWith;
  handler({
    request: new Request('https://everglow.test/assets/poster-abc123.png'),
    respondWith: (p) => {
      respondWith = p;
    },
  });
  assert.ok(respondWith, 'the asset branch must respond');
  return await respondWith;
}

test('a full Cache Storage does not break the asset it failed to cache', async () => {
  const res = await requestAssetThroughServiceWorker(async () => {
    throw new Error('QuotaExceededError: the quota has been exceeded.');
  });
  assert.equal(res.status, 200, 'a failed cache write must not replace the fetched response');
  assert.equal(await res.text(), 'poster-bytes');
});

test('a successful cache write still returns the asset', async () => {
  const written = [];
  const res = await requestAssetThroughServiceWorker(async (key) => {
    written.push(key.url);
  });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'poster-bytes');
  assert.deepEqual(written, ['https://everglow.test/assets/poster-abc123.png']);
});

test('service worker bypasses standalone /embed.html and /table_tennis/ navigations', async () => {
  const listeners = new Map();
  const source = readFileSync(join(DIST, 'sw.js'), 'utf8');
  const origin = 'https://everglow.test';
  runInNewContext(source, {
    self: {
      addEventListener: (type, fn) => listeners.set(type, fn),
      location: { origin },
      registration: { showNotification: async () => {} },
      skipWaiting: async () => {},
      clients: { claim: async () => {} },
    },
    caches: {
      open: async () => ({
        match: async (req) =>
          req === '/index.html'
            ? new Response('<html>SPA SHELL</html>', { status: 200, headers: { 'content-type': 'text/html' } })
            : undefined,
        put: async () => {},
        add: async () => {},
      }),
      keys: async () => [],
      delete: async () => true,
      match: async () => undefined,
    },
    clients: { claim: async () => {}, matchAll: async () => [], openWindow: async () => {} },
    registration: { showNotification: async () => {} },
    importScripts: () => {
      throw new Error('compat scripts are not available in this test');
    },
    firebase: {},
    fetch: async () => new Response('<html>NETWORK</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
    Request,
    Response,
    URL,
    console,
  }, { filename: 'sw.js' });
  const handler = listeners.get('fetch');
  assert.ok(handler, 'sw.js must register a fetch listener');

  for (const [path, destination] of [
    ['/embed.html?tmdbId=82684&type=tv&s=4&e=23&start=290', 'iframe'],
    ['/embed.html?tmdbId=82684&type=tv&s=4&e=23&start=290', 'document'],
    ['/table_tennis/assets/index.typed.html?v=1', 'iframe'],
  ]) {
    let responded = false;
    handler({
      request: { method: 'GET', url: `${origin}${path}`, mode: 'navigate', destination },
      respondWith: () => {
        responded = true;
      },
    });
    assert.equal(responded, false, `SW must bypass standalone ${path} (${destination})`);
  }

  let spaResponse;
  handler({
    request: { method: 'GET', url: `${origin}/anime/watch/123`, mode: 'navigate', destination: 'document' },
    respondWith: (p) => {
      spaResponse = p;
    },
  });
  assert.ok(spaResponse, 'top-level SPA navigation must still be served by SW');
  // Stale-while-revalidate: the cached shell serves immediately; the fresh
  // copy lands in the cache in the background for the next navigation.
  assert.equal(await (await spaResponse).text(), '<html>SPA SHELL</html>');
});
