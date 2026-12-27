// Phone and low-end devices must not run the dashboard's continuous ambient
// hero animations; tablets retain them.
import assert from 'node:assert/strict';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

function findChrome() {
  for (const candidate of [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/opt/google/chrome/chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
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

function startDistServer() {
  return new Promise((done) => {
    const s = createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      let file = join(DIST, urlPath === '/' ? 'index.html' : urlPath);
      if (!existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
      createReadStream(file).pipe(res);
    });
    s.listen(0, '127.0.0.1', () => done({ server: s, origin: `http://127.0.0.1:${s.address().port}` }));
  });
}

async function inspectHero(browser, origin, width, height, query = '') {
  const context = await browser.newContext({ viewport: { width, height } });
  try {
    const page = await context.newPage();
    await page.goto(`${origin}/dashboard?agent=1&hud=0${query}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button[aria-label*="together"]', { timeout: 15_000 });
    return await page.evaluate(() => {
      const hero = document.querySelector('button[aria-label*="together"]');
      return {
        aura: !!hero?.querySelector('.days-hero-aura'),
        shimmer: !!hero?.querySelector('.days-hero-shimmer'),
        sparkle: !!hero?.querySelector('.days-hero-sparkle'),
        anims: [...new Set([...document.getAnimations()].map((a) => a.animationName).filter(Boolean))]
          .filter((n) => n.startsWith('days-')),
      };
    });
  } finally {
    await context.close();
  }
}

async function inspectMarquee(browser, origin, width, height, query = '') {
  const context = await browser.newContext({ viewport: { width, height } });
  try {
    const page = await context.newPage();
    await page.goto(`${origin}/dashboard?agent=1&hud=0${query}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button[aria-label*="together"]', { timeout: 15_000 });
    await page.evaluate(() => {
      const scroller = [...document.querySelectorAll('div')].find(
        (d) => d.scrollHeight > d.clientHeight + 500 && d.clientHeight > 400 && getComputedStyle(d).overflowY !== 'visible',
      );
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    });
    await page.getByText('Watching Now').first().waitFor({ timeout: 15_000 });
    return await page.evaluate(() => {
      const tracks = [...document.querySelectorAll('div')].filter(
        (d) => getComputedStyle(d).willChange === 'transform' && d.getBoundingClientRect().height > 150,
      );
      const runningAnims = [...document.getAnimations()]
        .filter((a) => a.playState === 'running')
        .map((a) => a.animationName)
        .filter(Boolean);
      return { tracks: tracks.length, runningAnims };
    });
  } finally {
    await context.close();
  }
}

test('dashboard hero ambient animations respect the phone and low-end motion gate', async () => {
  const { server, origin } = await startDistServer();
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: findChrome(),
      args: ['--mute-audio', '--no-sandbox', '--disable-dev-shm-usage'],
    });
  } catch (err) {
    server.closeAllConnections?.();
    server.close();
    throw err;
  }
  try {
    const phone = await inspectHero(browser, origin, 430, 932, '&lowend=0');
    assert.equal(phone.aura, false, 'phone must not mount the breathing aura');
    assert.equal(phone.shimmer, false, 'phone must not run the shimmering numeral');
    assert.equal(phone.sparkle, false, 'phone must not mount twinkling sparkles');
    assert.deepEqual(phone.anims, [], 'phone must have no continuous days-* animation');

    const lowEnd = await inspectHero(browser, origin, 820, 1080, '&lowend=1');
    assert.equal(lowEnd.aura, false, 'low-end device must not mount the breathing aura');
    assert.deepEqual(lowEnd.anims, [], 'low-end device must have no continuous days-* animation');

    const tablet = await inspectHero(browser, origin, 820, 1080, '&lowend=0');
    assert.equal(tablet.aura, true, 'tablet keeps the breathing aura');
    assert.ok(tablet.anims.includes('days-aura-breathe'), 'tablet keeps ambient hero motion');

    const phoneMarquee = await inspectMarquee(browser, origin, 430, 932, '&lowend=0');
    assert.equal(phoneMarquee.tracks, 0, 'phone must not mount the rAF marquee track');
    for (const name of ['stats-shimmer', 'sparkle-pulse', 'vinyl-spin']) {
      assert.ok(!phoneMarquee.runningAnims.includes(name), `phone must not run the ${name} ambient loop`);
    }
    const tabletMarquee = await inspectMarquee(browser, origin, 820, 1080, '&lowend=0');
    assert.ok(tabletMarquee.tracks > 0, 'tablet keeps the rAF marquee track');
    assert.ok(tabletMarquee.runningAnims.includes('stats-shimmer'), 'tablet keeps the stats shimmer');
    assert.ok(tabletMarquee.runningAnims.includes('vinyl-spin'), 'tablet keeps the vinyl spin');
  } finally {
    await browser.close();
    server.close();
  }
});
