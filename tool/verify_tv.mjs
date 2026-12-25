#!/usr/bin/env node
// Repeatable Smart TV E2E & visual verification runner for Everglow TV (Cinema + Anime).
// Usage:
//   node tool/verify_tv.mjs --mode local [--out <dir>]
//   TV_USERNAME=... TV_PASSWORD=... node tool/verify_tv.mjs --mode live [--url https://everglow-1c6db.web.app] [--out <dir>]
import assert from 'node:assert/strict';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIST = join(ROOT, 'react', 'dist');
const requireFromReact = createRequire(join(ROOT, 'react', 'package.json'));
const { chromium } = requireFromReact('playwright-core');

const VIDAA_UA =
  'Mozilla/5.0 (Linux; VIDAA/6.0; Toshiba SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Safari/537.36';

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

function parseArgs(argv) {
  const opts = { mode: 'local', url: 'https://everglow-1c6db.web.app', out: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) opts.mode = argv[++i];
    else if (a === '--url' && argv[i + 1]) opts.url = argv[++i].replace(/\/$/, '');
    else if (a === '--out' && argv[i + 1]) opts.out = resolve(argv[++i]);
  }
  return opts;
}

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

function loadProdCsp() {
  const cfg = JSON.parse(readFileSync(join(ROOT, 'firebase.json'), 'utf8'));
  return (
    cfg.hosting?.headers
      ?.find((entry) => entry.source === '**')
      ?.headers?.find((header) => header.key === 'Content-Security-Policy')?.value ?? ''
  );
}

function startLocalServer(csp) {
  return new Promise((resolveServer) => {
    const server = createServer((req, res) => {
      const reqPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      let filePath = join(DIST, reqPath === '/' ? 'index.html' : reqPath);
      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        filePath = join(DIST, 'index.html');
      }
      const headers = { 'Content-Type': TYPES[extname(filePath)] ?? 'application/octet-stream' };
      if (extname(filePath) === '.html' && csp) headers['Content-Security-Policy'] = csp;
      res.writeHead(200, headers);
      createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolveServer({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

async function shot(page, outDir, name) {
  if (!outDir) return;
  mkdirSync(outDir, { recursive: true });
  const file = join(outDir, name);
  await page.screenshot({ path: file });
  console.log(`SHOT: ${file}`);
}

async function run() {
  const opts = parseArgs(process.argv.slice(2));
  const csp = loadProdCsp();
  let server = null;
  let baseUrl = opts.url;

  if (opts.mode === 'local') {
    assert.ok(existsSync(join(DIST, 'index.html')), 'react/dist is missing — run `npm --prefix react run build` first');
    const started = await startLocalServer(csp);
    server = started.server;
    baseUrl = started.url;
  }

  const browser = await chromium.launch({
    headless: true,
    executablePath: findChrome(),
    args: ['--mute-audio'],
  });
  const pageErrors = [];
  const cspErrors = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      userAgent: VIDAA_UA,
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error' && msg.text().toLowerCase().includes('content security policy')) {
        cspErrors.push(msg.text());
      }
    });

    if (opts.mode === 'live') {
      const username = process.env.TV_USERNAME || '';
      const password = process.env.TV_PASSWORD || '';
      assert.ok(username && password, 'Set TV_USERNAME and TV_PASSWORD env vars for --mode live');
      await page.goto(`${baseUrl}/?tv=1&account=1`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
      await page.waitForSelector('input[type="password"]', { timeout: 25_000 });
      await page.locator('input[type="text"], input:not([type="password"])').first().fill(username);
      await page.locator('input[type="password"]').first().fill(password);
      await page.keyboard.press('Enter');
      await page.waitForSelector('nav[aria-label="Cinema TV Navigation"]', { timeout: 30_000 });
    } else {
      await page.goto(`${baseUrl}/cinema?agent=cinema&hud=0&tv=1`, { waitUntil: 'networkidle', timeout: 30_000 });
      await page.waitForSelector('nav[aria-label="Cinema TV Navigation"]', { timeout: 20_000 });
    }

    const tvModeAttr = await page.evaluate(() => document.documentElement.getAttribute('data-tv-mode'));
    assert.equal(tvModeAttr, '1', 'html[data-tv-mode="1"] must be active in TV mode');
    const cinemaRail = await page.locator('nav[aria-label="Cinema TV Navigation"] button').evaluateAll((els) =>
      els.map((e) => (e.getAttribute('aria-label') || e.textContent || '').trim()).filter(Boolean),
    );
    assert.ok(cinemaRail.includes('Anime'), 'Cinema TV rail must link to Anime');
    for (const forbidden of ['Books', 'Novels', 'MangaCelestia', 'Chat', 'Dashboard']) {
      assert.ok(!cinemaRail.includes(forbidden), `TV mode must not expose ${forbidden}`);
    }
    await shot(page, opts.out, '01_cinema_home.png');

    // Launch Cinema playback (in live mode test a real Celestia/CineSrc title to verify real seeking too).
    if (opts.mode === 'live') {
      await page.goto(
        `${baseUrl}/cinema/video/224377?type=tv&title=Harry+Potter&anime=false&season=1&episode=1&lang=en&tv=1`,
        { waitUntil: 'domcontentloaded', timeout: 30_000 },
      );
      await page.evaluate(() => {
        window.__tvSeekEvents = [];
        window.addEventListener('message', (e) => {
          if (e.data && typeof e.data === 'object' && e.data.type === 'cinesrc:seeked') {
            window.__tvSeekEvents.push(e.data.currentTime);
          }
        });
      });
      await page.waitForSelector('[data-testid="tv-player-overlay"]', { timeout: 25_000 });
      await page.waitForTimeout(7000);
    } else {
      const playBtn = page.locator('button:has-text("Play"), button:has-text("Resume")').first();
      await playBtn.waitFor({ state: 'visible', timeout: 15_000 });
      await playBtn.focus();
      await page.keyboard.press('Enter');
      await page.waitForURL(/\/cinema\/video\//, { timeout: 15_000 });
      await page.waitForSelector('[data-testid="tv-player-overlay"]', { timeout: 15_000 });
    }

    assert.equal(
      await page.locator('[data-testid="tv-player-menu"]').getAttribute('data-visible'),
      'false',
      'No second player menu may cover video on playback start',
    );
    await shot(page, opts.out, '02_cinema_playing.png');

    // Remote Right x2 (+20s) -> must seek without opening a second player overlay!
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(250);
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(opts.mode === 'live' ? 1800 : 250);
    assert.equal(
      await page.locator('[data-testid="tv-player-menu"]').getAttribute('data-visible'),
      'false',
      'Seeking with remote arrows must never open a second player overlay',
    );
    if (opts.mode === 'live') {
      const seekEvents = await page.evaluate(() => window.__tvSeekEvents || []);
      console.log('LIVE_SEEK_EVENTS:', JSON.stringify(seekEvents));
      assert.ok(seekEvents.some((t) => typeof t === 'number' && t >= 10), 'Remote seek must actually advance live stream time');
    }
    await shot(page, opts.out, '03_cinema_after_seek.png');

    // Remote Down -> opens compact top TV Quick Bar without overlapping the bottom seeker.
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="tv-player-menu"]')?.getAttribute('data-visible') === 'true',
      null,
      { timeout: 5_000 },
    );
    await page.waitForTimeout(260);
    const menuBox = await page.locator('[data-testid="tv-player-menu"]').boundingBox();
    assert.ok(menuBox && menuBox.y + menuBox.height < 260, `TV Quick Bar must stay at top (got bottom=${menuBox?.y + menuBox?.height})`);
    await shot(page, opts.out, '04_cinema_quick_menu.png');

    // Back hides menu, second Back returns to Cinema.
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
    await page.waitForSelector('nav[aria-label="Cinema TV Navigation"]', { timeout: 15_000 });

    // Switch to Anime via left rail.
    const animeNav = page.locator('nav[aria-label="Cinema TV Navigation"] [aria-label="Anime"]').first();
    await animeNav.focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => location.pathname.startsWith('/anime'), null, { timeout: 20_000 });
    await page.waitForSelector('[data-animex-card="poster"]', { timeout: 25_000 });
    await page.waitForTimeout(600);
    await shot(page, opts.out, '05_anime_home.png');

    for (let i = 0; i < 10; i++) {
      const kind = await page.evaluate(() => document.activeElement?.getAttribute('data-animex-card'));
      if (kind === 'poster' || kind === 'continue') break;
      await page.keyboard.press(i < 2 ? 'ArrowRight' : 'ArrowDown');
      await page.waitForTimeout(150);
    }
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="anime-tv-fullscreen-player"]', { timeout: 25_000 });
    await page.waitForSelector('[data-testid="tv-player-overlay"]', { timeout: 15_000 });
    await page.waitForTimeout(opts.mode === 'live' ? 3000 : 400);

    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(400);
    assert.equal(
      await page.locator('[data-testid="tv-player-menu"]').getAttribute('data-visible'),
      'false',
      'Seeking in Anime TV mode must never open a second player overlay',
    );
    await shot(page, opts.out, '06_anime_after_seek.png');

    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="tv-player-menu"]')?.getAttribute('data-visible') === 'true',
      null,
      { timeout: 5_000 },
    );
    await page.waitForTimeout(260);
    await shot(page, opts.out, '07_anime_quick_menu.png');

    assert.deepEqual(cspErrors, [], `Unexpected CSP errors: ${cspErrors.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
    console.log(`VERIFY_TV_OK mode=${opts.mode} url=${baseUrl}`);
  } finally {
    await browser.close();
    server?.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
