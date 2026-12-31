import assert from 'node:assert/strict';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import test, { after, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const ASSETS_DATA = fileURLToPath(new URL('../../assets/data/', import.meta.url));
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

async function startDistServer() {
  const server = await new Promise((done) => {
    const s = createServer((req, res) => {
      const reqPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      let file = join(DIST, reqPath);
      if (!existsSync(file) || !statSync(file).isFile()) {
        if (reqPath.startsWith('/data/')) {
          const assetFile = join(ASSETS_DATA, reqPath.slice('/data/'.length));
          if (existsSync(assetFile) && statSync(assetFile).isFile()) file = assetFile;
          else file = join(DIST, 'index.html');
        } else {
          file = join(DIST, 'index.html');
        }
      }
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      createReadStream(file).pipe(res);
    });
    s.listen(0, '127.0.0.1', () => done(s));
  });
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

function createScopedBrowser(browser) {
  const created = new Set();
  return new Proxy(browser, {
    get(target, prop, receiver) {
      if (prop === 'newContext') {
        return async (...args) => {
          const ctx = await target.newContext(...args);
          created.add(ctx);
          ctx.once('close', () => created.delete(ctx));
          return ctx;
        };
      }
      if (prop === 'contexts') return () => [...created];
      const val = Reflect.get(target, prop, receiver);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  });
}

let sharedHarnessPromise = null;
async function getSharedHarness() {
  if (!sharedHarnessPromise) {
    sharedHarnessPromise = (async () => {
      const { server, baseUrl } = await startDistServer();
      try {
        const browser = await chromium.launch({ headless: true, executablePath: findChrome(), args: ['--mute-audio'] });
        return { server, baseUrl, browser };
      } catch (err) {
        server.closeAllConnections?.();
        server.close();
        sharedHarnessPromise = null;
        throw err;
      }
    })();
  }
  const harness = await sharedHarnessPromise;
  return { server: harness.server, baseUrl: harness.baseUrl, browser: createScopedBrowser(harness.browser) };
}

after(async () => {
  const pending = sharedHarnessPromise;
  sharedHarnessPromise = null;
  if (!pending) return;
  const harness = await pending.catch(() => null);
  if (!harness) return;
  await harness.browser.close().catch(() => {});
  harness.server.closeAllConnections?.();
  harness.server.close();
});

async function collapseHud(page) {
  const btn = page.locator('button[aria-label="Collapse HUD (clean screenshot mode)"]');
  if (await btn.isVisible().catch(() => false)) {
    await btn.click();
  }
}

const INTRA_CONCURRENCY = Number(process.env.EVERGLOW_INTRA_CONCURRENCY) || (process.env.CI ? 2 : 4);
describe('regressions browser', { concurrency: INTRA_CONCURRENCY }, () => {
test('Dashboard RandomizerCard toggles AI mode, spins roulette, and renders CelebrationDialog', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/dashboard?agent=1`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Jump to Play' }).click();
    await page.waitForSelector('text=Digital Roulette', { timeout: 10_000 });
    await collapseHud(page);

    await page.getByRole('button', { name: 'Random', exact: true }).click();
    await page.waitForSelector('text=AI Powered', { timeout: 3_000 });
    await page.getByRole('button', { name: 'AI Powered', exact: true }).click();
    await page.waitForSelector('text=Random', { timeout: 3_000 });

    await page.getByRole('button', { name: 'Spin date roulette' }).click();
    await page.waitForSelector('text=You should...', { timeout: 5_000 });
    await page.getByRole('button', { name: 'Perfect!', exact: true }).click();
    await page.waitForFunction(() => !document.body.innerText.includes('You should...'), null, { timeout: 3_000 });

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Dashboard mood check-in stays manual, emoji font guards COLRv1, timeline modal stays bounded, and Starlight Jar animates on phone', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // lowend=0: CI runners report <=4 hardwareConcurrency, which the jar's
    // low-end gate (correctly) treats as a slow device. Force a normal
    // device so this test proves the jar animates on a regular phone.
    await page.goto(`${baseUrl}/dashboard?agent=1&hud=0&lowend=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Quick Access', { timeout: 10_000 });
    await page.waitForTimeout(300);

    assert.equal(
      await page.getByText('How is your heart today?').count(),
      0,
      'mood check-in must not auto-open on Dashboard mount',
    );

    await page.goto(`${baseUrl}/sanctuary?agent=1&hud=0&lowend=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(250);
    await page.goto(`${baseUrl}/dashboard?agent=1&hud=0&lowend=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Quick Access', { timeout: 10_000 });
    await page.waitForTimeout(300);

    assert.equal(
      await page.getByText('How is your heart today?').count(),
      0,
      'mood check-in must not auto-open after returning from Sanctuary',
    );

    await page.getByRole('button', { name: 'Open mood picker' }).click();
    await page.getByRole('region', { name: /How is your heart today/ }).waitFor({ state: 'visible', timeout: 5_000 });
    const moodCount = await page.locator('button[aria-label*="mood,"]').count();
    assert.equal(moodCount, 5, 'all 5 mood buttons must render');

    const emojiBoxes = await page.locator('button[aria-label*="mood,"] span').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { width: r.width, height: r.height, fontFamily: getComputedStyle(el).fontFamily };
      }),
    );
    assert.equal(emojiBoxes.length, 5, 'all 5 mood emoji spans must exist');
    for (const box of emojiBoxes) {
      assert.ok(box.width > 10 && box.height > 10, `mood emoji must render with non-zero size, got ${box.width}x${box.height}`);
      assert.match(box.fontFamily, /^['"]?Apple Color Emoji/, 'mood emoji must prefer native Apple Color Emoji before Everglow Emoji');
    }

    await page.getByRole('button', { name: 'Open Sanctuary chat' }).click();
    await page.waitForURL(/\/sanctuary/, { timeout: 5_000 });
    await page.waitForFunction(() => !document.body.innerText.includes('How is your heart today?'), null, { timeout: 5_000 });
    await page.goBack();
    await page.waitForFunction(() => new URLSearchParams(location.search).get('lowend') === '0', null, { timeout: 5_000 });
    await page.waitForSelector('text=Quick Access', { timeout: 10_000 });
    await page.waitForTimeout(300);
    assert.equal(
      await page.getByText('How is your heart today?').count(),
      0,
      'mood check-in must not stay open after SPA navigation away and back',
    );

    await page.getByRole('button', { name: 'Open mood picker' }).click();
    await page.getByRole('region', { name: /How is your heart today/ }).waitFor({ state: 'visible', timeout: 5_000 });

    const fontCheck = await page.evaluate(() => {
      const bodyFont = getComputedStyle(document.documentElement).getPropertyValue('--font-body');
      const sheets = Array.from(document.styleSheets);
      let hasColrGuard = false;
      for (const sheet of sheets) {
        try {
          for (const rule of Array.from(sheet.cssRules)) {
            if (rule.cssText.includes('Everglow Emoji') && /color-colrv1/i.test(rule.cssText)) {
              hasColrGuard = true;
            }
          }
        } catch {
          // ignore cross-origin sheets
        }
      }
      return { bodyFont, hasColrGuard };
    });
    assert.equal(fontCheck.hasColrGuard, true, 'Everglow Emoji @font-face must gate on tech(color-COLRv1)');
    assert.match(fontCheck.bodyFont, /Apple Color Emoji/, '--font-body must include Apple Color Emoji fallback');

    await page.getByRole('button', { name: 'Dismiss mood picker' }).click();

    const jarButton = page.getByRole('button', { name: 'Glass jar containing gratitude notes' });
    // Lower zones mount lazily on scroll (IntersectionObserver); scroll the
    // dashboard scroller the way a user would until the jar exists.
    for (let i = 0; i < 25 && (await jarButton.count()) === 0; i++) {
      await page.evaluate(() => {
        const els = [...document.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 50);
        const sc = els.sort((a, b) => b.scrollHeight - b.clientHeight - (a.scrollHeight - a.clientHeight))[0];
        if (sc) sc.scrollTop += 600;
        window.scrollBy(0, 600);
      });
      await page.waitForTimeout(200);
    }
    await jarButton.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);

    const jarCanvas = jarButton.locator('..').locator('canvas');
    const jarFrames = await jarCanvas.evaluate(async (canvas) => {
      if (!canvas) return { changed: false, missing: true };
      const first = canvas.toDataURL();
      await new Promise((r) => setTimeout(r, 250));
      const second = canvas.toDataURL();
      return { changed: first !== second, missing: false };
    });
    assert.equal(jarFrames.missing, false, 'Starlight Jar canvas must be present');
    assert.equal(jarFrames.changed, true, 'Starlight Jar canvas must animate on phone viewport');

    const timelineTitle = page.getByText('little moments, kept for Clair');
    await timelineTitle.scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    const milestoneBtn = page.locator('button').filter({ hasText: /by (Khent|Clair)/i }).first();
    await milestoneBtn.click();
    const dialog = page.getByRole('dialog');
    await dialog.waitFor({ state: 'visible', timeout: 5_000 });

    const modalMetrics = await dialog.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return {
        top: rect.top,
        bottom: rect.bottom,
        vh: window.innerHeight,
      };
    });
    assert.ok(modalMetrics.top >= 16, `timeline modal top (${modalMetrics.top}) must stay clear of top edge`);
    assert.ok(modalMetrics.bottom <= modalMetrics.vh - 16, `timeline modal bottom (${modalMetrics.bottom}) must stay inside viewport`);

    await page.getByRole('button', { name: 'Close memory' }).click();
    assert.equal(await dialog.count(), 0, 'Close memory button must dismiss timeline modal');

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Desktop App page uses the bridge Everglow-Desktop injects', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    // Same shape as Everglow-Desktop's src-tauri/src/website_bridge.rs script.
    await context.addInitScript(() => {
      Object.defineProperty(window, '__everglowDesktopVersion', { value: '0.3.0' });
      Object.defineProperty(window, '__everglowCheckForUpdates', {
        value: () => { window.__updateChecks = (window.__updateChecks ?? 0) + 1; },
      });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/desktop-app?agent=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Everglow Desktop 0.3.0', { timeout: 10_000 });
    const pagesBefore = context.pages().length;
    await page.getByRole('button', { name: 'Check for desktop updates' }).click();
    assert.equal(await page.evaluate(() => window.__updateChecks), 1);
    assert.equal(context.pages().length, pagesBefore, 'update check must not open the download link');

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Welcome gift covers the app for Clair until Continue, and only for Clair', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const gift = page.getByRole('dialog', { name: 'A gift for you' });
    const proceed = page.getByRole('button', { name: 'Continue to Everglow' });

    await page.goto(`${baseUrl}/dashboard?agent=clair&gift=1`, { waitUntil: 'domcontentloaded' });
    await gift.waitFor({ state: 'visible', timeout: 10_000 });
    assert.equal(await proceed.count(), 0, 'Continue stays hidden until the letter ends');
    const readOn = page.frameLocator('iframe[title="A gift for you"]').getByRole('button', { name: 'Read on' });
    await readOn.waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(300);
    await readOn.click();
    try {
      await proceed.waitFor({ state: 'visible', timeout: 5_000 });
    } catch {
      // Synthetic coordinate clicks into the srcdoc iframe can be lost while
      // dashboard zones mount and shift layout; a DOM click still exercises
      // the full flow (iframe message -> finished -> Continue).
      await page.frameLocator('iframe[title="A gift for you"]').locator('#next').evaluate((el) => el.click());
      await proceed.waitFor({ state: 'visible', timeout: 5_000 });
    }
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await proceed.click();
    await gift.waitFor({ state: 'detached', timeout: 5_000 });

    for (const route of ['/dashboard?agent=clair', '/dashboard?agent=khent&gift=1']) {
      const other = await context.newPage();
      await other.goto(`${baseUrl}${route}`, { waitUntil: 'domcontentloaded' });
      await other.waitForSelector('text=Quick Access', { timeout: 10_000 });
      await other.waitForTimeout(500);
      assert.equal(await other.getByRole('dialog', { name: 'A gift for you' }).count(), 0, `${route} must not show the gift`);
      await other.close();
    }

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Anime Downloads tab and Manga Genres portal, Genres grid, Reading toggle, Downloads, and Reader work', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.route('https://us-central1-everglow-1c6db.cloudfunctions.net/proxyFetchHtml**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'text/plain; charset=utf-8',
        body: `
          <html><body>
            <div id="hot_update"></div>
            <div>Latest Updates</div>
            <div>Hot Manga</div>
            <div class="genres">
              <a href="https://mangakatana.com/genre/action">Action</a> <span>(1240)</span>
              <a href="https://mangakatana.com/genre/romance">Romance</a> <span>(980)</span>
              <a href="https://mangakatana.com/genre/fantasy">Fantasy</a> <span>(750)</span>
            </div>
          </body></html>
        `,
      });
    });

    await page.goto(`${baseUrl}/anime?agent=1`, { waitUntil: 'domcontentloaded' });
    // Downloads left the phone bottom bar (5 items now) for the header button.
    const downloadsButton = page.getByRole('button', { name: 'Downloads', exact: true }).first();
    await downloadsButton.waitFor({ timeout: 10_000 });
    await collapseHud(page);
    await downloadsButton.click();
    await page.waitForSelector('text=Offline storage used', { timeout: 5_000 });
    await page.waitForSelector("text=Frieren: Beyond Journey's End", { timeout: 5_000 });

    await page.goto(`${baseUrl}/manga?agent=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Action', { timeout: 10_000 });
    await collapseHud(page);
    await page.getByRole('button', { name: /Genres/ }).first().click();
    await page.waitForSelector('text=Browse all genres', { timeout: 5_000 });
    const dropdownBox = await page.getByText('Browse all genres').boundingBox();
    assert.ok(dropdownBox && dropdownBox.height > 10 && dropdownBox.y >= 0, 'Genres dropdown must portal outside header overflow');
    await page.getByText('Browse all genres').click();
    await page.waitForSelector('text=/\\d+ genres/', { timeout: 5_000 });

    await page.getByRole('button', { name: /Currently Reading/ }).first().click();
    await page.waitForSelector('text=Mine', { timeout: 5_000 });
    await page.getByRole('button', { name: 'Clair', exact: true }).click();
    await page.getByRole('button', { name: 'Mine', exact: true }).click();

    await page.getByRole('button', { name: /Downloads/ }).first().click();
    await page.waitForSelector('text=Downloads are using', { timeout: 5_000 });
    await page.waitForSelector('text=/offline/i', { timeout: 5_000 });

    await page.locator('button:has-text("Ready offline")').first().click();
    await page.waitForFunction(
      () => [...document.querySelectorAll('img')].some((img) => img.src.includes('/images/demo/') && img.complete && img.naturalWidth > 0),
      null,
      { timeout: 10_000 },
    );
    // Manga now opens in Auto RTL paged mode by default, so no mode switch is needed.
    await page.waitForSelector('text=1 / 3', { timeout: 5_000 });
    await page.keyboard.press('ArrowLeft');
    await page.waitForSelector('text=2 / 3', { timeout: 5_000 });
    await page.waitForTimeout(450);
    await page.getByRole('button', { name: 'Close reader' }).click();
    await page.waitForSelector('text=Downloads are using', { timeout: 5_000 });
    await page.locator('button:has-text("Ready offline")').first().click();
    await page.waitForSelector('text=2 / 3', { timeout: 5_000 });

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('BookReaderPage splits chapters with TOC/TTS and direct-entry canPop back buttons stay in app', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const errors = [];
    const consoleErrors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await page.route('https://us-central1-everglow-1c6db.cloudfunctions.net/proxyCatalog**', async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('base') === 'archive') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ files: [{ name: 'frankenstein.txt', format: 'Text' }] }),
        });
      } else if (url.searchParams.get('path')?.includes('works/')) {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ description: 'Classic novel.', subjects: ['Gothic'] }),
        });
      } else if (url.searchParams.get('base') === 'gutendex') {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            count: 1,
            results: [{
              id: 84,
              title: 'Frankenstein',
              authors: [{ name: 'Shelley, Mary' }],
              subjects: ['Gothic'],
              languages: ['en'],
              download_count: 1000,
              formats: {
                'text/plain; charset=utf-8': 'https://www.gutenberg.org/cache/epub/84/pg84.txt',
                'application/epub+zip': 'https://www.gutenberg.org/ebooks/84.epub.noimages',
              },
            }],
          }),
        });
      } else {
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ docs: [], numFound: 0 }),
        });
      }
    });
    await page.route('https://everglow-1c6db.web.app/api/proxyBookText**', async (route) => {
      const fullText = [
        '*** START OF THE PROJECT GUTENBERG EBOOK FRANKENSTEIN ***',
        '',
        'CHAPTER I',
        'You will rejoice to hear that no disaster has accompanied the commencement of an enterprise.',
        '',
        'CHAPTER II',
        'I am already far north of London, and as I walk in the streets of Petersburgh, I feel a cold northern breeze.',
        '',
        '*** END OF THE PROJECT GUTENBERG EBOOK FRANKENSTEIN ***',
      ].join('\n');
      const splitAt = fullText.indexOf('CHAPTER II');
      const firstPart = fullText.slice(0, splitAt);
      const secondPart = fullText.slice(splitAt);
      const usedUrl = 'https://www.gutenberg.org/files/84/84-0.txt';
      const body = JSON.parse(route.request().postData() || '{}');
      const offset = Number(body.offset || 0);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          offset === 0
            ? { usedUrl, text: firstPart, nextOffset: firstPart.length, length: fullText.length }
            : offset === firstPart.length
              ? { usedUrl, text: secondPart }
              : { usedUrl: '', text: '', error: 'bad offset' },
        ),
      });
    });

    await page.goto(`${baseUrl}/books?agent=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button[aria-label="Search"]', { timeout: 10_000 });
    await collapseHud(page);
    await page.locator('button[aria-label="Search"]').click();
    const searchInput = page.locator('input').first();
    await searchInput.waitFor({ state: 'visible', timeout: 5_000 });
    await searchInput.fill('Frankenstein');
    await searchInput.press('Enter');
    await page.waitForSelector('text=Frankenstein', { timeout: 5_000 });
    await page.getByText('Frankenstein').first().click();
    await page.waitForSelector('text=Mary Shelley', { timeout: 5_000 });
    await page.waitForSelector('button:has-text("Listen")', { timeout: 5_000 });
    await page.locator('button:has-text("Read")').first().click();

    await page.waitForSelector('text=CHAPTER I', { timeout: 10_000 });
    await page.waitForSelector('text=Next →', { timeout: 5_000 });
    await page.locator('button[aria-label="Reading menu"]').click();
    const chaptersMenu = page.getByRole('dialog', { name: 'Reading menu' });
    await chaptersMenu.waitFor({ state: 'visible', timeout: 5_000 });
    await chaptersMenu.getByText('CHAPTER II', { exact: true }).click();
    await page.waitForSelector('text=I am already far north of London', { timeout: 5_000 });

    // The reader reflows text into paragraphs set in the dedicated reading font.
    const bodyFont = await page.locator('article p').first().evaluate((el) => getComputedStyle(el).fontFamily);
    assert.match(bodyFont, /DM Sans/, `reader body should use the reading font, got ${bodyFont}`);

    // Reading settings live in a sheet, can be changed, and close with Escape.
    await page.locator('button[aria-label="Reading settings"]').click();
    await page.waitForSelector('[role="dialog"][aria-label="Reading settings"]', { timeout: 5_000 });
    await page.locator('button[aria-label="Increase Text size"]').click();
    const bodySize = await page.locator('article p').first().evaluate((el) => getComputedStyle(el).fontSize);
    assert.equal(bodySize, '19px', `text size should grow from 18px to 19px, got ${bodySize}`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('[role="dialog"][aria-label="Reading settings"]', { state: 'detached', timeout: 5_000 });

    // Bookmarks and in-book search live in the single Reading menu.
    await page.locator('button[aria-label="Reading menu"]').click();
    const readingMenu = page.getByRole('dialog', { name: 'Reading menu' });
    await readingMenu.waitFor({ state: 'visible', timeout: 5_000 });
    await readingMenu.getByRole('button', { name: /Bookmark/ }).first().click();
    await readingMenu.getByRole('button', { name: /Bookmarked/ }).first().waitFor({ timeout: 5_000 });
    await readingMenu.getByRole('button', { name: /Search in book/ }).first().click();
    await page.waitForSelector('[role="dialog"][aria-label="Search in book"]', { timeout: 5_000 });
    await page.locator('input[aria-label="Search in book"]').fill('north');
    await page.waitForSelector('text=I am already far north of London', { timeout: 5_000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[role="dialog"][aria-label="Search in book"]', { state: 'detached', timeout: 5_000 });

    // A book with saved progress shows a one-tap Continue reading card on Home.
    await page.goto(`${baseUrl}/books?agent=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=CONTINUE READING', { timeout: 10_000 });

    for (const [routePath, backSelector, expectedTarget] of [
      ['/motchi-minis?agent=1', 'button[aria-label="Back"]', '/motchi'],
      ['/desktop-app?agent=1', 'button[aria-label="Go back"]', '/dashboard'],
      ['/our-books?agent=1', 'button:has-text("arrow_back")', '/books'],
    ]) {
      const fresh = await context.newPage();
      fresh.on('pageerror', (e) => errors.push(`${routePath}: ${e.message}`));
      fresh.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(`${routePath}: ${msg.text()}`);
      });
      await fresh.goto(`${baseUrl}${routePath}`, { waitUntil: 'domcontentloaded' });
      const backBtn = fresh.locator(backSelector).first();
      await backBtn.waitFor({ state: 'visible', timeout: 10_000 });
      await backBtn.click();
      await fresh.waitForFunction((p) => window.location.pathname === p, expectedTarget, { timeout: 5_000 });
      await fresh.close();
    }

    for (const demoRoute of ['/academy?agent=1', '/motchi?agent=1', '/study?agent=1']) {
      await page.goto(`${baseUrl}${demoRoute}`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(500);
    }

    const firebaseErrs = consoleErrors.filter((t) => /permission-denied|firebase|insufficient permissions/i.test(t));
    assert.deepEqual(firebaseErrs, [], `unexpected Firebase errors in demo mode: ${firebaseErrs.join('; ')}`);
    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Dashboard Mangacelestia shelf shows each reader’s chapter and a Finished reading row', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/dashboard?agent=1`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Jump to Play' }).click();
    await page.waitForSelector('text=where each of us is reading', { timeout: 10_000 });
    await page.waitForSelector('text=Khent ch 42 · Clair ch 12', { state: 'attached', timeout: 5_000 });
    await page.waitForSelector('text=finished reading', { state: 'attached', timeout: 5_000 });
    await page.waitForSelector('text=Demo Paper Moon', { state: 'attached', timeout: 5_000 });

    const shelf = page.locator('[data-shelf="mangacelestia"]');
    await shelf.scrollIntoViewIfNeeded();
    await page.waitForFunction(
      () => {
        const imgs = [...document.querySelectorAll('[data-shelf="mangacelestia"] img')].filter((img) => {
          const r = img.getBoundingClientRect();
          return r.width > 0 && r.left >= 0 && r.right <= window.innerWidth;
        });
        return imgs.length > 0 && imgs.every((img) => img.complete && img.naturalWidth > 0);
      },
      undefined,
      { timeout: 5_000 },
    );
    const srcs = await shelf.locator('img').evaluateAll((imgs) => imgs.map((i) => i.getAttribute('src') ?? ''));
    assert.ok(srcs.length > 0, 'expected Mangacelestia cover images');
    assert.ok(srcs.every((s) => !s.includes('image.tmdb.org')), `Mangacelestia covers should not be rewritten to TMDB: ${srcs[0]}`);

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Restored Flutter features: Creator Studio, Jukebox insights, TV nav, Slow-network banner, Watch Party controls', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/dashboard?agent=1&hud=0&network=slow`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Slow connection', { timeout: 10_000 });
    await page.locator('button[aria-label="Open creator tools"]').click();
    await page.waitForSelector('text=Creator Studio', { timeout: 5_000 });
    for (const tabName of ['Memories', 'Surprises', 'Accounts', 'System', 'Letters']) {
      await page.getByRole('tab', { name: tabName }).click();
    }
    await page.locator('button[aria-label="Close Creator Studio"]').click();

    await page.goto(`${baseUrl}/jukebox?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=On This Day in Your Music', { timeout: 10_000 });
    await page.waitForSelector('text=Loved Tracks', { timeout: 5_000 });
    await page.getByRole('button', { name: 'Feb 14' }).click();
    await page.waitForSelector('text=Anniversary Soundtrack', { timeout: 5_000 });

    await page.goto(`${baseUrl}/cinema?agent=1&hud=0&tv=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('nav[aria-label="Cinema TV Navigation"]', { timeout: 10_000 });
    await page.waitForSelector('nav[aria-label="Cinema TV Navigation"] button[aria-label="Anime"]', { timeout: 5_000 });

    await page.goto(`${baseUrl}/watch-party?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Create a room', { timeout: 10_000 });
    await page.getByRole('tab', { name: 'Watch Party Hub' }).click();
    await page.waitForSelector('text=Host a Watch Party', { timeout: 10_000 });
    await page.getByRole('tab', { name: 'Just Us Rooms' }).click();
    await page.waitForSelector('text=Create a room', { timeout: 10_000 });
    const firstRoom = page.locator('button:has-text("LIVE"), button:has-text("IDLE")').first();
    if (await firstRoom.isVisible().catch(() => false)) {
      await firstRoom.click();
      await page.waitForSelector('[title*="Everglow Server"]', { timeout: 8_000 });
    }

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Stale Flutter session stays on Gateway instead of broken Cinema, and Cinema exit button respects safe-area inset', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    await context.addInitScript(() => {
      localStorage.setItem('flutter.current_user_name', JSON.stringify('khentsgdz'));
      localStorage.setItem('flutter.route_memory:last_location', JSON.stringify('/cinema'));
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=TV Mode', { timeout: 10_000 });
    assert.equal(new URL(page.url()).pathname, '/', 'stale localStorage session must stay on Gateway');
    assert.ok(!(await page.locator('text=The catalogue could not load.').isVisible().catch(() => false)));

    await page.goto(`${baseUrl}/cinema`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=TV Mode', { timeout: 10_000 });
    const bounced = new URL(page.url());
    assert.equal(bounced.pathname, '/', 'direct /cinema visit without Firebase session must redirect to Gateway');
    assert.equal(bounced.searchParams.get('from'), '/cinema');

    await page.goto(`${baseUrl}/cinema?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    const backBtn = page.locator('button[aria-label="Exit Cinema"]');
    await backBtn.waitFor({ state: 'visible', timeout: 10_000 });
    const parentStyle = await backBtn.evaluate((el) => el.parentElement?.getAttribute('style') ?? '');
    assert.ok(parentStyle.includes('safe-area-inset-top'), `expected safe-area-inset-top on Cinema mobile back button, got: ${parentStyle}`);
    await backBtn.click();
    await page.waitForURL('**/dashboard*', { timeout: 10_000 });

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Mobile polish: Dashboard Quick Access 8+More, Cinema tab URL/Back sync, and zoomable viewport', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/dashboard?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Quick Access', { timeout: 10_000 });

    const viewportContent = await page.locator('meta[name="viewport"]').getAttribute('content');
    assert.ok(viewportContent && !/user-scalable\s*=\s*no/i.test(viewportContent) && !/maximum-scale\s*=\s*1(\.0)?/i.test(viewportContent),
      `viewport should allow mobile zoom, got: ${viewportContent}`);

    await page.waitForSelector('button[aria-label="Cinema"]', { timeout: 5_000 });
    assert.equal(await page.locator('button[aria-label="Desktop App"]').count(), 0);
    await page.getByRole('button', { name: /More spaces \(9\)/ }).click();
    await page.waitForSelector('button[aria-label="Capsule"]', { timeout: 5_000 });
    await page.waitForSelector('button[aria-label="Desktop App"]', { timeout: 5_000 });
    await page.getByRole('button', { name: 'Show less' }).click();
    assert.equal(await page.locator('button[aria-label="Desktop App"]').count(), 0);

    await page.goto(`${baseUrl}/cinema?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button:has-text("Search")', { timeout: 10_000 });
    await page.locator('button:has-text("Search")').first().click();
    await page.waitForFunction(() => new URL(location.href).searchParams.get('tab') === '1', null, { timeout: 5_000 });
    await page.goBack();
    await page.waitForFunction(() => location.pathname === '/cinema' && !new URL(location.href).searchParams.has('tab'), null, { timeout: 5_000 });

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('AI conversation memory is erased on logout, including the visible assistant transcript', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(/proxyaiv2-6pr4gqobxa-uc\.a\.run\.app/, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: 'data: {"content":"PRIVATECHATMARKER"}\n\n',
      }),
    );

    await page.goto(`${baseUrl}/motchi?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    const input = page.getByPlaceholder('Message Motchi…');
    await input.waitFor({ timeout: 10_000 });
    await input.fill('Remember this private test message.');
    const proxyResponse = page.waitForResponse(
      (response) => response.url().includes('proxyaiv2-6pr4gqobxa-uc.a.run.app'),
      { timeout: 10_000 },
    );
    await page.getByRole('button', { name: 'Send message' }).click();
    await proxyResponse;
    try {
      await page.getByText('PRIVATECHATMARKER', { exact: true }).waitFor({ timeout: 10_000 });
    } catch (error) {
      throw new Error(`Mock reply did not render. Proxy status: ${(await proxyResponse).status()}. Body: ${(await page.locator('body').innerText()).slice(-1200)}; page errors: ${errors.join('; ')}`, { cause: error });
    }

    await page.evaluate(() => window.dispatchEvent(new Event('everglow:logout')));
    await page.getByText('PRIVATECHATMARKER', { exact: true }).waitFor({ state: 'detached', timeout: 5_000 });
    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Journal search waits for typing to settle before it scans', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/journal?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=The Magic of Ordinary Days', { timeout: 10_000 });

    const input = page.getByPlaceholder('Search memories, tags, dreams...');
    await input.click();
    await page.keyboard.type('coffee');

    // A scan per keystroke would already have painted the match here.
    await page.waitForTimeout(140);
    assert.equal(
      await page.getByText('The Magic of Ordinary Days').count(),
      0,
      'search ran before the typing settled',
    );

    await page.waitForSelector('text=The Magic of Ordinary Days', { timeout: 3_000 });

    await input.fill('zzzznomatch');
    await page.waitForSelector('text=No matching entries', { timeout: 3_000 });

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Startup skips route restoration and always opens Dashboard at the top', async () => {
  const { startupLandingRedirect } = await import('../src/core/router/routeHelpers.ts');
  assert.equal(startupLandingRedirect('/', true, true, false), '/dashboard');
  assert.equal(startupLandingRedirect('/', true, true, true), '/cinema');
  assert.equal(startupLandingRedirect('/', false, true, false), null);
  assert.equal(startupLandingRedirect('/', true, false, false), null);
  assert.equal(startupLandingRedirect('/cinema', true, true, false), null);

  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    await context.addInitScript(() => {
      if (!sessionStorage.getItem('seeded_stale_startup_state')) {
        sessionStorage.setItem('seeded_stale_startup_state', '1');
        localStorage.setItem('flutter.scroll:dashboard', JSON.stringify('480'));
        localStorage.setItem('flutter.route_memory:last_location', JSON.stringify('/cinema'));
      }
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/dashboard?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Quick Access', { timeout: 10_000 });
    await page.waitForTimeout(300);

    const state = await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => getComputedStyle(d).overflowY === 'auto' && d.scrollHeight > d.clientHeight,
      );
      return {
        scrollTop: scroller ? scroller.scrollTop : -1,
        routeMemory: localStorage.getItem('flutter.route_memory:last_location'),
        scrollPref: localStorage.getItem('flutter.scroll:dashboard'),
      };
    });
    assert.equal(state.scrollTop, 0, `expected Dashboard to open at top, got scrollTop=${state.scrollTop}`);
    assert.equal(state.routeMemory, null, 'stale route memory must be cleared');
    assert.equal(state.scrollPref, null, 'stale dashboard scroll offset must be cleared');

    await page.goto(`${baseUrl}/cinema?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button[aria-label="Exit Cinema"]', { timeout: 10_000 });
    const afterCinema = await page.evaluate(() => localStorage.getItem('flutter.route_memory:last_location'));
    assert.equal(afterCinema, null, 'visiting /cinema must not write route memory');

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Dashboard restores scroll position after returning from Cinema and shelf hover does not clip', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/dashboard?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    // Lower zones mount lazily as they approach the viewport; scroll the
    // dashboard the way a user would until the Cinema Vault shelf exists.
    for (let i = 0; i < 30 && (await page.locator('[data-shelf="cinema-vault"]').count()) === 0; i++) {
      await page.evaluate(() => {
        const els = [...document.querySelectorAll('*')].filter((e) => e.scrollHeight > e.clientHeight + 50);
        const sc = els.sort((a, b) => b.scrollHeight - b.clientHeight - (a.scrollHeight - a.clientHeight))[0];
        if (sc) sc.scrollTop += 600;
        window.scrollBy(0, 600);
      });
      await page.waitForTimeout(200);
    }
    await page.waitForSelector('[data-shelf="cinema-vault"]', { timeout: 15_000 });
    await page.waitForTimeout(400);

    const viewAll = page.locator('[data-shelf="cinema-vault"] button', { hasText: 'View All' });
    await viewAll.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);

    const beforeScrollTop = await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => getComputedStyle(d).overflowY === 'auto' && d.scrollHeight > d.clientHeight,
      );
      return scroller ? scroller.scrollTop : -1;
    });
    assert.ok(beforeScrollTop > 2000, `expected Cinema Vault to be far down Dashboard, got scrollTop=${beforeScrollTop}`);

    const card = page.locator('[data-shelf="cinema-vault"] button').nth(1);
    await card.hover({ force: true });
    await page.waitForTimeout(350);
    const clip = await card.evaluate((btn) => {
      let marquee = btn.parentElement;
      while (marquee && getComputedStyle(marquee).overflow !== 'hidden') marquee = marquee.parentElement;
      const cardRect = btn.getBoundingClientRect();
      const marqueeRect = marquee.getBoundingClientRect();
      return { cardTop: cardRect.top, marqueeTop: marqueeRect.top };
    });
    assert.ok(
      clip.cardTop >= clip.marqueeTop,
      `hovered ShelfCard top (${clip.cardTop}) must not clip above marquee top (${clip.marqueeTop})`,
    );

    await viewAll.click();
    await page.waitForSelector('button[aria-label="Exit Cinema"]', { timeout: 15_000 });
    await page.waitForTimeout(200);
    await page.locator('button[aria-label="Exit Cinema"]').click();
    await page.waitForSelector('text=Quick Access', { timeout: 15_000 });
    await page.waitForTimeout(800);

    const afterScrollTop = await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => getComputedStyle(d).overflowY === 'auto' && d.scrollHeight > d.clientHeight,
      );
      return scroller ? scroller.scrollTop : -1;
    });
    assert.ok(
      Math.abs(afterScrollTop - beforeScrollTop) <= 80,
      `expected Dashboard to restore near scrollTop=${beforeScrollTop}, got ${afterScrollTop}`,
    );

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Everglow 2026 Wrapped opens from Dashboard, steps through story slides, and stays couple-only', async () => {
  const { baseUrl, browser } = await getSharedHarness();
  try {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/dashboard?agent=clair&hud=0`, { waitUntil: 'domcontentloaded' });
    const card = page.locator('button[aria-label="Open Everglow 2026 Wrapped"]');
    await card.waitFor({ timeout: 15_000 });
    await card.click();

    await page.waitForSelector('text=2026 Wrapped', { timeout: 15_000 });
    const nextBtn = page.locator('button', { hasText: 'Next' });
    await nextBtn.click();
    await page.waitForSelector('text=days of us in 2026', { timeout: 5_000 });
    await nextBtn.click();
    await page.waitForSelector('text=messages in our sanctuary', { timeout: 5_000 });
    await nextBtn.click();
    await page.waitForSelector('text=Movies, Shows & Anime', { timeout: 5_000 });
    await nextBtn.click();
    await page.waitForSelector('text=songs across both playlists', { timeout: 5_000 });
    await page.locator('button', { hasText: 'Khent' }).click();
    await page.waitForSelector("text=Khent's Top Tracks", { timeout: 5_000 });

    const tabs = page.locator('[role="tab"]');
    const tabCount = await tabs.count();
    assert.ok(tabCount >= 12, `expected full 2026 Wrapped deck with archetype slide, got ${tabCount} slides`);
    await tabs.nth(tabCount - 2).click();
    await page.waitForSelector('text=Your 2026 Archetype', { timeout: 5_000 });
    await page.locator('button[aria-label="Send love reaction"]').click();
    await tabs.nth(tabCount - 1).click();
    await page.waitForSelector('text=Everglow 2026 Keepsake', { timeout: 5_000 });
    await page.waitForSelector('button:has-text("Save Keepsake Poster")', { timeout: 5_000 });
    await page.locator('button', { hasText: 'Replay' }).click();
    await page.waitForSelector('text=Our very first year together', { timeout: 5_000 });

    await page.goto(`${baseUrl}/wrapped?agent=cinema&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForURL(/\/cinema/, { timeout: 15_000 });

    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});
});
