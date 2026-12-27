// E2E verification of the Netflix-style Smart TV remote experience in Cinema and Gateway.
import assert from 'node:assert/strict';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const FIREBASE_CONFIG = JSON.parse(readFileSync(fileURLToPath(new URL('../../firebase.json', import.meta.url)), 'utf8'));
const PROD_CSP =
  FIREBASE_CONFIG.hosting?.headers
    ?.find((entry) => entry.source === '**')
    ?.headers?.find((header) => header.key === 'Content-Security-Policy')?.value ?? '';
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

function startStaticServer() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const reqPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      let filePath = join(DIST, reqPath === '/' ? 'index.html' : reqPath);
      if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
        filePath = join(DIST, 'index.html');
      }
      const headers = { 'Content-Type': TYPES[extname(filePath)] ?? 'application/octet-stream' };
      if (extname(filePath) === '.html' && PROD_CSP) {
        headers['Content-Security-Policy'] = PROD_CSP;
      }
      res.writeHead(200, headers);
      createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

test('Cinema TV mode supports full Netflix-style D-pad remote flow without a mouse', async () => {
  const { server, url } = await startStaticServer();
  const browser = await chromium.launch({
    executablePath: findChrome(),
    headless: true,
    args: ['--mute-audio', '--no-sandbox'],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();

    await page.goto(`${url}/?agent=cinema&hud=0&tv=1`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-tv-sidebar="true"]', { timeout: 15_000 });
    await page.waitForSelector('button.tv-poster-card', { timeout: 15_000 });

    const initialState = await page.evaluate(() => ({
      tvAttr: document.documentElement.dataset.tvMode,
      hasSidebar: Boolean(document.querySelector('[data-tv-sidebar="true"]')),
      hasLegacyTvHeader: Boolean(document.querySelector('nav[aria-label="TV Media Navigation"]')),
      hasWatchTogether: Boolean(document.querySelector('[data-tv-sidebar="true"] button[aria-label="Watch Together"]')),
      hasDashboard: Boolean(document.querySelector('[data-tv-sidebar="true"] button[aria-label="Dashboard"]')),
      activeText: document.activeElement?.textContent?.trim() ?? '',
    }));

    assert.equal(initialState.tvAttr, '1', 'html[data-tv-mode] must be enabled');
    assert.equal(initialState.hasSidebar, true, 'Cinema TV left rail must render');
    assert.equal(initialState.hasLegacyTvHeader, false, 'legacy top TV header must not overlap Cinema TV layout');
    assert.equal(initialState.hasWatchTogether, false, 'cinema-only TV profile must not see Watch Together');
    assert.equal(initialState.hasDashboard, false, 'cinema-only TV profile must not see Dashboard');
    assert.match(initialState.activeText, /(Play|Resume)$/, `initial focus should land on Play/Resume, got "${initialState.activeText}"`);

    // Move Down from hero billboard into the first poster rail.
    await page.keyboard.press('ArrowDown');
    const firstCardLabel = await page.evaluate(() => {
      const el = document.activeElement;
      return el?.classList.contains('tv-poster-card') ? el.getAttribute('aria-label') : null;
    });
    assert.ok(firstCardLabel, 'ArrowDown from billboard must focus a poster card');

    // Move Right within the rail to the second poster card.
    await page.keyboard.press('ArrowRight');
    const secondCardLabel = await page.evaluate(() => {
      const el = document.activeElement;
      return el?.classList.contains('tv-poster-card') ? el.getAttribute('aria-label') : null;
    });
    assert.ok(secondCardLabel && secondCardLabel !== firstCardLabel, 'ArrowRight must advance to the next poster card');

    // Open Title Details drawer via OK/Enter on the focused poster card.
    await page.keyboard.press('Enter');
    await page.waitForSelector('[aria-modal="true"]', { timeout: 10_000 });
    await page.waitForFunction(
      () => {
        const active = document.activeElement;
        const modal = document.querySelector('[aria-modal="true"]');
        return Boolean(modal && active && modal.contains(active) && /Play|Resume/.test(active.textContent ?? ''));
      },
      null,
      { timeout: 5_000 },
    );

    // Simulate VIDAA/CE-HTML hardware Back key (keyCode 461) to close the drawer.
    await page.evaluate(() => {
      const ev = new KeyboardEvent('keydown', { key: 'GoBack', bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'keyCode', { get: () => 461 });
      window.dispatchEvent(ev);
    });
    await page.waitForFunction(() => !document.querySelector('[aria-modal="true"]'), null, { timeout: 5_000 });

    // Move Left back to first poster, then Left again to open the Netflix TV Left Sidebar Rail.
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    const inSidebar = await page.evaluate(() => Boolean(document.activeElement?.closest('[data-tv-sidebar="true"]')));
    assert.equal(inSidebar, true, 'ArrowLeft from leftmost poster must enter the TV left sidebar rail');

    // Navigate up to Search in the sidebar and open it via Enter.
    await page.keyboard.press('ArrowUp');
    const onSearchNav = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'));
    assert.equal(onSearchNav, 'Search', 'ArrowUp from Home in sidebar must focus Search');
    await page.keyboard.press('Enter');

    await page.waitForSelector('[aria-label="On-screen TV keyboard"]', { timeout: 10_000 });
    await page.waitForFunction(
      () => document.activeElement?.textContent?.trim().toLowerCase() === 'a',
      null,
      { timeout: 5_000 },
    );
    await page.keyboard.press('Enter');
    const searchVal = await page.locator('input[aria-label="Search movie and TV titles"]').inputValue();
    assert.equal(searchVal, 'a', 'pressing OK on the TV on-screen keyboard must type into search');

    // Pressing Back from Search returns cleanly to Home.
    await page.keyboard.press('Escape');
    await page.waitForSelector('button.tv-poster-card', { timeout: 10_000 });

    // Launch Cinema playback via OK on Play -> opens immediately 100% fullscreen with clean playback (no duplicate HUD).
    await page.waitForFunction(
      () => /(Play|Resume)$/.test(document.activeElement?.textContent?.trim() ?? ''),
      null,
      { timeout: 5_000 },
    );
    const scaleMetrics = await page.evaluate(() => ({
      playHeight: Math.round(document.activeElement?.getBoundingClientRect().height ?? 0),
      scrollW: document.documentElement.scrollWidth,
      innerW: window.innerWidth,
    }));
    assert.ok(scaleMetrics.playHeight >= 60, `TV 10-foot scale must enlarge hero buttons (got ${scaleMetrics.playHeight}px)`);
    assert.ok(scaleMetrics.scrollW <= scaleMetrics.innerW, `TV 10-foot scale must not horizontally overflow (${scaleMetrics.scrollW} > ${scaleMetrics.innerW})`);
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/cinema\/video\//, { timeout: 10_000 });
    await page.waitForSelector('[data-testid="tv-player-overlay"]', { timeout: 10_000 });
    const iframeBox = await page.locator('iframe').first().boundingBox();
    assert.ok(
      iframeBox && iframeBox.width <= 1920 && iframeBox.height <= 1080 && iframeBox.width >= 1900,
      `Fullscreen TV player iframe must fill exact 1920x1080 viewport without zoom overflow (got ${JSON.stringify(iframeBox)})`,
    );
    const menuHiddenInitially = await page.locator('[data-testid="tv-player-menu"]').getAttribute('data-visible');
    assert.equal(menuHiddenInitially, 'false', 'TV player quick menu must stay hidden on playback start');

    // Seeking with remote Left/Right must NOT pop up a second player overlay.
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowLeft');
    const menuHiddenAfterSeek = await page.locator('[data-testid="tv-player-menu"]').getAttribute('data-visible');
    assert.equal(menuHiddenAfterSeek, 'false', 'Seeking via remote must not open a second player overlay');

    // Pressing Down opens the compact top TV Quick Bar without overlapping the bottom seek bar.
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(
      () => document.querySelector('[data-testid="tv-player-menu"]')?.getAttribute('data-visible') === 'true',
      null,
      { timeout: 5_000 },
    );
    const menuBox = await page.locator('[data-testid="tv-player-menu"]').boundingBox();
    assert.ok(menuBox && menuBox.y + menuBox.height < 260, 'TV Quick Bar must stay at top and never cover bottom seek bar');
    const toolbarFocused = await page.evaluate(() =>
      Boolean(document.activeElement?.closest('[aria-label="TV Player Controls"]')),
    );
    assert.equal(toolbarFocused, true, 'ArrowDown in TV fullscreen player must focus TV Player Controls toolbar');
    // Open Switch Server sheet from the Quick Bar and verify D-pad Down moves between providers.
    for (let i = 0; i < 5; i++) {
      const lbl = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
      if (lbl.includes('Switch Server')) break;
      await page.keyboard.press('ArrowRight');
    }
    await page.keyboard.press('Enter');
    await page.waitForSelector('[role="dialog"]', { timeout: 5_000 });
    await page.waitForFunction(
      () => Boolean(document.activeElement?.closest('[role="dialog"]')),
      null,
      { timeout: 5_000 },
    );
    const beforeProvider = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
    await page.keyboard.press('ArrowDown');
    const afterProvider = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? '');
    assert.ok(
      afterProvider && afterProvider !== beforeProvider,
      `ArrowDown inside Switch Provider popup must move focus to next server (before="${beforeProvider}", after="${afterProvider}")`,
    );
    // Close Switch Provider popup, then Back returns straight to Cinema.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), null, { timeout: 5_000 });
    await page.keyboard.press('Escape');
    await page.waitForURL(/\/cinema(\?|$)/, { timeout: 10_000 });

    // Switch to Anime TV mode: verify only Cinema & Anime links exist, D-pad poster nav & fullscreen Anime playback work.
    await page.goto(`${url}/anime?agent=cinema&hud=0&tv=1`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-tv-sidebar="true"]', { timeout: 15_000 });
    await page.waitForSelector('[data-animex-card="poster"]', { timeout: 15_000 });
    const animeState = await page.evaluate(() => ({
      hasCinemaLink: Boolean(document.querySelector('[data-tv-sidebar="true"] button[aria-label="Cinema"]')),
      hasBooksLink: Boolean(document.querySelector('[data-tv-sidebar="true"] button[aria-label="Books"]')),
      hasMangaLink: Boolean(document.querySelector('[data-tv-sidebar="true"] button[aria-label="MangaCelestia"]')),
      hasLegacyTvHeader: Boolean(document.querySelector('nav[aria-label="TV Media Navigation"]')),
    }));
    assert.equal(animeState.hasCinemaLink, true, 'Anime TV sidebar must include Cinema link');
    assert.equal(animeState.hasBooksLink, false, 'TV mode must only expose Cinema and Anime');
    assert.equal(animeState.hasMangaLink, false, 'TV mode must only expose Cinema and Anime');
    assert.equal(animeState.hasLegacyTvHeader, false, 'Anime TV mode must use left rail instead of legacy top header');

    await page.keyboard.press('ArrowDown');
    const focusedAnimeCard = await page.evaluate(() => {
      const kind = document.activeElement?.getAttribute('data-animex-card');
      return kind === 'poster' || kind === 'continue';
    });
    assert.equal(focusedAnimeCard, true, 'ArrowDown in Anime TV mode must focus an anime card');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-testid="anime-tv-fullscreen-player"]', { timeout: 15_000 });
    await page.waitForSelector('[data-testid="tv-player-overlay"]', { timeout: 10_000 });
    await page.keyboard.press('ArrowRight');
    const animeMenuAfterSeek = await page.locator('[data-testid="tv-player-menu"]').getAttribute('data-visible');
    assert.equal(animeMenuAfterSeek, 'false', 'Seeking in Anime TV mode must not open a second player overlay');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-testid="anime-tv-fullscreen-player"]'), null, {
      timeout: 5_000,
    });

    // Verify Gateway ?tv=1&account=1 opens directly on Account Sign In with username auto-focused.
    await page.goto(`${url}/?tv=1&account=1`, { waitUntil: 'networkidle' });
    await page.waitForSelector('input[autocomplete="username"]', { timeout: 10_000 });
    await page.waitForFunction(
      () => document.activeElement?.getAttribute('autocomplete') === 'username',
      null,
      { timeout: 5_000 },
    );
    // Verify normal ?tv=1 does NOT mount the opt-in TV debug bridge.
    const debugInactive = await page.evaluate(() => Boolean(window.__everglowTvDebug));
    assert.equal(debugInactive, false, 'TV debug bridge must remain disabled unless explicitly opted in');

    // Verify opt-in ?tv=1&debug=1 activates the self-vision telemetry bridge and records keys/focus/bounds.
    await page.goto(`${url}/cinema?agent=cinema&hud=0&tv=1&debug=1`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => Boolean(window.__everglowTvDebug), null, { timeout: 10_000 });
    await page.keyboard.press('ArrowDown');
    const debugSnap = await page.evaluate(() => window.__everglowTvDebug.capture('test'));
    assert.equal(debugSnap.tvMode, '1');
    assert.equal(debugSnap.route, '/cinema');
    assert.ok(debugSnap.viewport.width === 1920 && debugSnap.viewport.height === 1080);
    assert.ok(debugSnap.activeElement && debugSnap.activeElement.rect.w > 0, 'TV debug snapshot must report focused element bounds');
    assert.ok(debugSnap.visibleInteractive.length > 0, 'TV debug snapshot must list visible interactive elements');
    assert.ok(debugSnap.recentKeys.some((k) => k.key === 'ArrowDown'), 'TV debug snapshot must capture recent remote key events');

    // Verify production CSP permits AniList GraphQL so Anime catalog loads directly.
    const connectSrc = PROD_CSP.split(';').find((d) => d.trim().startsWith('connect-src')) ?? '';
    assert.ok(
      connectSrc.includes('https://graphql.anilist.co'),
      'firebase.json connect-src CSP must allow https://graphql.anilist.co for Anime catalog fetches',
    );
  } finally {
    await browser.close();
    server.close();
  }
});
