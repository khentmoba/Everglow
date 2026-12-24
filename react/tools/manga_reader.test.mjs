import assert from 'node:assert/strict';
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import test, { after, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import {
  adjacentChapter,
  buildGuidedPanels,
  buildSpreads,
  clampZoomPan,
  computeGuidedPanelTransform,
  computePinchAnchoredPan,
  computeTapAnchoredPan,
  detectChapterGap,
  DOUBLE_TAP_WINDOW_MS,
  findSpreadIndexForPage,
  isWideAspect,
  resolveEffectiveReadingMode,
  resolveTapZoneAction,
  setLruEntry,
  SINGLE_TAP_DELAY_MS,
} from '../src/features/manga/readerSpread.ts';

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

async function serveDist() {
  const server = createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?')[0];
    const target = join(DIST, pathname === '/' ? 'index.html' : pathname);
    const file = existsSync(target) && statSync(target).isFile() ? target : join(DIST, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

function createScopedBrowser(browser) {
  const created = new Set();
  const trackContext = (ctx) => {
    created.add(ctx);
    ctx.once('close', () => created.delete(ctx));
    return ctx;
  };
  return new Proxy(browser, {
    get(target, prop, receiver) {
      if (prop === 'newContext') {
        return async (...args) => trackContext(await target.newContext(...args));
      }
      if (prop === 'newPage') {
        return async (...args) => {
          const page = await target.newPage(...args);
          trackContext(page.context());
          return page;
        };
      }
      if (prop === 'contexts') return () => [...created];
      const val = Reflect.get(target, prop, receiver);
      return typeof val === 'function' ? val.bind(target) : val;
    },
  });
}

let sharedHarnessPromise = null;
async function getSharedHarness(executablePath) {
  if (!sharedHarnessPromise) {
    sharedHarnessPromise = (async () => {
      const { server, baseUrl } = await serveDist();
      try {
        const browser = await chromium.launch({ executablePath, headless: true, args: ['--mute-audio', '--no-sandbox'] });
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

test('buildSpreads pairs double-page spreads with cover offset and keeps wide spreads solo', () => {
  const wide = new Set([3]);
  const spreads = buildSpreads(6, 'double-rtl', true, wide, true, false);
  assert.deepEqual(spreads, [
    [{ pageIndex: 0 }],
    [{ pageIndex: 1 }, { pageIndex: 2 }],
    [{ pageIndex: 3 }],
    [{ pageIndex: 4 }, { pageIndex: 5 }],
  ]);
  assert.equal(findSpreadIndexForPage(spreads, 2), 1);
  assert.equal(findSpreadIndexForPage(spreads, 3), 2);
});

test('buildGuidedPanels orders panels in RTL/LTR reading order and computeGuidedPanelTransform zooms safely', () => {
  const rtl = buildGuidedPanels(0.7, true);
  const ltr = buildGuidedPanels(0.7, false);
  assert.equal(rtl.length, 6);
  assert.ok(rtl[0].x > rtl[1].x, 'RTL starts on right column');
  assert.ok(ltr[0].x < ltr[1].x, 'LTR starts on left column');
  const tf = computeGuidedPanelTransform(rtl[0], 430, 932, 430, 620);
  assert.ok(tf.zoom >= 1.45 && tf.zoom <= 2.6, `zoom in bounds: ${tf.zoom}`);
  assert.ok(tf.pan.x < 0, 'right-side panel pans left');
});

test('adjacentChapter skips duplicate chapter numbers and filtered-out chapters', () => {
  const list = [
    { id: 'c3-a', num: '3', title: 'Chapter 3 (Group A)' },
    { id: 'c2-b', num: '2', title: 'Chapter 2 (Group B)' },
    { id: 'c2-a', num: '2', title: 'Chapter 2 (Group A)' },
    { id: 'c1-a', num: '1', title: 'Chapter 1 (Group A)' },
  ];
  const nextNoDup = adjacentChapter(list, 'c2-a', 'next', { skipDuplicate: true });
  assert.equal(nextNoDup?.id, 'c3-a');
  const nextFiltered = adjacentChapter(list, 'c1-a', 'next', {
    allowedIds: new Set(['c1-a', 'c2-b', 'c3-a']),
  });
  assert.equal(nextFiltered?.id, 'c2-b');
});

test('buildSpreads splits wide pages in reading order when splitWidePages is enabled', () => {
  const wide = new Set([1]);
  const rtl = buildSpreads(3, 'paged-rtl', true, wide, true, true);
  assert.deepEqual(rtl, [
    [{ pageIndex: 0 }],
    [{ pageIndex: 1, cropHalf: 'right' }],
    [{ pageIndex: 1, cropHalf: 'left' }],
    [{ pageIndex: 2 }],
  ]);

  const ltr = buildSpreads(3, 'paged-ltr', true, wide, true, true);
  assert.deepEqual(ltr, [
    [{ pageIndex: 0 }],
    [{ pageIndex: 1, cropHalf: 'left' }],
    [{ pageIndex: 1, cropHalf: 'right' }],
    [{ pageIndex: 2 }],
  ]);
});

test('resolveTapZoneAction respects RTL, LTR, layouts, and inversion', () => {
  assert.equal(resolveTapZoneAction(0.15, 0.5, 'standard', true, false), 'next');
  assert.equal(resolveTapZoneAction(0.85, 0.5, 'standard', true, false), 'prev');
  assert.equal(resolveTapZoneAction(0.5, 0.5, 'standard', true, false), 'toggle-ui');
  assert.equal(resolveTapZoneAction(0.15, 0.5, 'standard', true, true), 'prev');
  assert.equal(resolveTapZoneAction(0.15, 0.5, 'standard', false, false), 'prev');
  assert.equal(resolveTapZoneAction(0.5, 0.1, 'kindle', false, false), 'toggle-ui');
  assert.equal(resolveTapZoneAction(0.5, 0.6, 'kindle', false, false), 'next');
  assert.equal(resolveTapZoneAction(0.1, 0.6, 'kindle', false, false), 'prev');
  assert.equal(resolveTapZoneAction(0.1, 0.5, 'disabled', true, false), 'toggle-ui');
});

test('adjacentChapter navigates newest-first chapter lists and skips read chapters when requested', () => {
  const chapters = [
    { id: 'c4', num: '4', title: 'Ch 4' },
    { id: 'c3', num: '3', title: 'Ch 3' },
    { id: 'c2', num: '2', title: 'Ch 2' },
    { id: 'c1', num: '1', title: 'Ch 1' },
  ];
  assert.equal(adjacentChapter(chapters, 'c2', 'next')?.id, 'c3');
  assert.equal(adjacentChapter(chapters, 'c2', 'prev')?.id, 'c1');
  assert.equal(adjacentChapter(chapters, 'c4', 'next'), null);
  assert.equal(
    adjacentChapter(chapters, 'c1', 'next', { skipRead: true, readIds: new Set(['c2', 'c3']) })?.id,
    'c4',
  );
  assert.equal(detectChapterGap(chapters[3], chapters[2]), 0);
  assert.equal(detectChapterGap({ id: 'c10', num: '10', title: '' }, { id: 'c13', num: '13', title: '' }), 2);
  assert.equal(detectChapterGap({ id: 'c10', num: '10', title: '' }, { id: 'c10.5', num: '10.5', title: '' }), 0);
});

test('tap timing, zoom bounds, tap-anchored pan, and finger-anchored pinch pan behave accurately', () => {
  assert.ok(SINGLE_TAP_DELAY_MS > DOUBLE_TAP_WINDOW_MS, 'single-tap delay must exceed double-tap window');
  assert.equal(isWideAspect(1400, 960), true);
  assert.equal(isWideAspect(800, 1200), false);
  assert.deepEqual(computeTapAnchoredPan(0.5, 0.5, 400, 800, 2), { x: 0, y: 0 });
  const topLeft = computeTapAnchoredPan(0.1, 0.1, 400, 800, 2);
  assert.ok(topLeft.x > 0 && topLeft.y > 0);
  // Original-fit oversized content allows full edge panning even at zoom 1.5
  const bigPan = clampZoomPan(500, 600, 1200, 1600, 400, 800, 1.5);
  assert.ok(bigPan.x === 500 && bigPan.y === 600);
  const pinch = computePinchAnchoredPan({ x: 0, y: 0 }, 1, 2, 0.2, 0.25, 400, 800);
  assert.ok(pinch.x > 0 && pinch.y > 0);
});

test('resolveEffectiveReadingMode auto-detects webtoons and switches phone portrait vs tablet landscape', () => {
  assert.equal(resolveEffectiveReadingMode('auto-rtl', 430, 932, 0.38), 'webtoon');
  assert.equal(resolveEffectiveReadingMode('auto-ltr', 1024, 768, 0.45), 'webtoon');
  assert.equal(resolveEffectiveReadingMode('auto-rtl', 430, 932, 0.68), 'paged-rtl');
  assert.equal(resolveEffectiveReadingMode('auto-rtl', 1024, 768, 0.68), 'double-rtl');
  assert.equal(resolveEffectiveReadingMode('auto-ltr', 768, 1024, 0.7), 'paged-ltr');
  assert.equal(resolveEffectiveReadingMode('auto-ltr', 1180, 820, 0.7), 'double-ltr');
  assert.equal(resolveEffectiveReadingMode('webtoon', 1180, 820, 0.7), 'webtoon');
});

test('l-shaped tap zones and true LRU map eviction behave accurately', () => {
  assert.equal(resolveTapZoneAction(0.5, 0.1, 'l-shaped', true, false), 'prev');
  assert.equal(resolveTapZoneAction(0.5, 0.5, 'l-shaped', true, false), 'toggle-ui');
  assert.equal(resolveTapZoneAction(0.5, 0.85, 'l-shaped', true, false), 'next');

  const cache = new Map();
  setLruEntry(cache, 'a', 1, 2);
  setLruEntry(cache, 'b', 2, 2);
  setLruEntry(cache, 'a', 10, 2); // refresh 'a'
  setLruEntry(cache, 'c', 3, 2); // should evict 'b', not 'a'
  assert.deepEqual(Array.from(cache.keys()), ['a', 'c']);
  assert.equal(cache.get('a'), 10);
});

const INTRA_CONCURRENCY = Number(process.env.EVERGLOW_INTRA_CONCURRENCY) || (process.env.CI ? 2 : 4);
describe('manga reader browser', { concurrency: INTRA_CONCURRENCY }, () => {
test('Celestial manga reader works end-to-end in Chrome on phone and tablet', async (t) => {
  const executablePath = findChrome();
  if (!executablePath || !existsSync(join(DIST, 'index.html'))) {
    t.skip('Chrome or react/dist not available');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(executablePath);
  try {
    const page = await browser.newPage({ viewport: { width: 430, height: 932 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[aria-label^="Manga reader:"]', { timeout: 10000 });
    await page.waitForSelector('img[alt="Page 2"]', { timeout: 10000 });

    // Demo resumes to page 2. One position control by default: the bottom slider.
    // The right-edge scrubber is opt-in (Reader settings -> edge scrubber), so it must not
    // float over the artwork or sit in the page-turn tap zone unless the reader asks for it.
    const jumpBtn = page.locator('button[aria-label*="Tap to type a page number"]');
    await jumpBtn.waitFor({ timeout: 5000 });
    assert.match(await jumpBtn.textContent(), /2 \/ 6/);
    assert.equal(await page.locator('input[aria-label="Vertical page scrubber"]').count(), 0);

    // Direct Page Jump dialog jumps to page 5
    await jumpBtn.click();
    await page.fill('input[aria-label="Page number"]', '5');
    await page.getByRole('button', { name: 'Go', exact: true }).click();
    assert.match(await jumpBtn.textContent(), /5 \/ 6/);

    // Bookmark current page & verify in Chapters / Pages / Saved drawer
    await page.click('button[aria-label="Bookmark current page"]');
    await page.click('button[aria-label="Open chapters and bookmarks"]');
    await page.click('button[role="tab"]:has-text("Pages")');
    await page.waitForSelector('img[alt="Thumbnail page 5"]', { timeout: 5000 });
    await page.click('button[role="tab"]:has-text("Saved")');
    await page.waitForSelector('text=Page 5', { timeout: 5000 });
    await page.keyboard.press('Escape');

    // Quick Display popover opens from bottom HUD and closes on Escape
    await page.click('button[aria-label="Quick brightness and display"]');
    await page.waitForSelector('input[aria-label="Quick brightness"]', { timeout: 5000 });
    await page.keyboard.press('Escape');

    // Settings sheet: switch to right-to-left paging & enable Crop Scan Borders without breaking images
    await page.click('button[aria-label="Reader settings"]');
    // Last match: preset cards share the label, the Reading Mode grid comes after them.
    await page.locator('[role="dialog"][aria-label="Reader settings"] button[aria-label="Reading mode: Manga, right to left"]').last().click();
    await page.click('button[role="tab"]:has-text("Display")');
    await page.click('button[role="switch"]:has-text("Crop scan borders")');
    await page.keyboard.press('Escape');

    await page.waitForSelector('img[alt="Page 5"]', { timeout: 5000 });
    await page.waitForFunction(
      () => {
        const img = document.querySelector('img[alt="Page 5"]');
        if (!img || !img.complete || img.naturalWidth <= 0) return false;
        return Number.parseFloat(getComputedStyle(img).opacity || '0') >= 0.99;
      },
      null,
      { timeout: 3000 },
    );

    // RTL keyboard navigation: ArrowLeft advances forward (5 -> 6), ArrowRight goes back (6 -> 5), Space advances (5 -> 6)
    await page.keyboard.press('ArrowLeft');
    assert.match(await jumpBtn.textContent(), /6 \/ 6/);
    await page.keyboard.press('ArrowRight');
    assert.match(await jumpBtn.textContent(), /5 \/ 6/);
    await page.keyboard.press('Space');
    assert.match(await jumpBtn.textContent(), /6 \/ 6/);

    // Dismiss first-time tap-zone hint overlay if shown
    const hintText = page.locator('text=Tap Center for Menu');
    if (await hintText.isVisible()) {
      await hintText.click();
    }

    // Instant RTL tap-zone navigation using viewport ratios (no 265ms lag!)
    const vp = page.viewportSize();
    await page.mouse.click(Math.round(vp.width * 0.85), Math.round(vp.height * 0.5));
    assert.match(await jumpBtn.textContent(), /5 \/ 6/);
    await page.mouse.click(Math.round(vp.width * 0.15), Math.round(vp.height * 0.5));
    assert.match(await jumpBtn.textContent(), /6 \/ 6/);

    // Double-tap zoom in center shows Reset pill, clicking Reset returns to 1x
    await page.mouse.click(Math.round(vp.width * 0.5), Math.round(vp.height * 0.5));
    await page.waitForTimeout(70);
    await page.mouse.click(Math.round(vp.width * 0.5), Math.round(vp.height * 0.5));
    const resetPill = page.locator('button:has-text("Reset")');
    await resetPill.waitFor({ timeout: 3000 });
    await resetPill.click();
    await resetPill.waitFor({ state: 'detached', timeout: 3000 });

    // Continuous Horizontal Strip mode renders all pages horizontally
    await page.click('button[aria-label="Reader settings"]');
    await page.locator('[role="dialog"][aria-label="Reader settings"] button[aria-label="Reading mode: Strip, right to left"]').last().click();
    await page.click('button[aria-label="Close Reader Settings"]');
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 5000 });

    // Compact 360px phone layout check: zero horizontal overflow in HUD
    await page.setViewportSize({ width: 360, height: 780 });
    await page.waitForTimeout(150);
    const overflow360 = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow360, false, '360px phone viewport must have zero horizontal overflow');

    // Tablet landscape auto-spread + Quick Profile preset check
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.click('button[aria-label="Reader settings"]');
    await page.click('button:has-text("Tablet Spread")');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);

    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Webtoon 3-chapter seamless scroll keeps earlier chapters mounted so next chapter stays anchored at page 1', async (t) => {
  const chrome = findChrome();
  if (!chrome) {
    t.skip('No Chromium/Chrome executable found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  try {
    const page = await browser.newPage({ viewport: { width: 412, height: 892 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });

    // Start on Chapter 41 so scrolling through 41 -> 42 -> 43 reaches 3 segments without evicting c41
    await page.locator('button[aria-label="Previous chapter"]').click();
    await page.waitForFunction(
      () => /Chapter 41/.test(document.querySelector('div[aria-live="polite"]')?.textContent ?? ''),
      null,
      { timeout: 5000 },
    );
    await page.waitForTimeout(250);

    // Disable CSS scroll anchoring on the scroller to emulate iOS/iPadOS Safari
    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 500 && getComputedStyle(d).overflowY === 'auto',
      );
      if (scroller) scroller.style.overflowAnchor = 'none';
    });

    // Scroll to end of Chapter 41 -> seamlessly appends Chapter 42
    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 500 && getComputedStyle(d).overflowY === 'auto',
      );
      if (scroller) scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 200;
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-chapter-id="c42"]').length > 0, null, { timeout: 5000 });

    // Advance into Chapter 42 and scroll to its end -> seamlessly appends Chapter 43 ([c41, c42, c43])
    await page.evaluate(() => {
      document.querySelector('[data-chapter-id="c42"][data-page-idx="1"]')?.scrollIntoView({ block: 'center' });
    });
    await page.waitForFunction(
      () => /Chapter 42/.test(document.querySelector('div[aria-live="polite"]')?.textContent ?? ''),
      null,
      { timeout: 5000 },
    );
    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 500 && getComputedStyle(d).overflowY === 'auto',
      );
      if (scroller) scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 200;
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-chapter-id="c43"]').length > 0, null, { timeout: 5000 });

    // Enter Chapter 43 page 0 while c41 remains mounted above (no top-of-container eviction)
    await page.evaluate(() => {
      document.querySelector('[data-chapter-id="c43"][data-page-idx="0"]')?.scrollIntoView({ block: 'start' });
    });
    await page.waitForFunction(
      () => /Chapter 43.*1 \/ 6/.test(document.querySelector('div[aria-live="polite"]')?.textContent ?? ''),
      null,
      { timeout: 5000 },
    );
    await page.waitForTimeout(350);

    const state = await page.evaluate(() => {
      const live = document.querySelector('div[aria-live="polite"]')?.textContent ?? '';
      const p0 = document.querySelector('[data-chapter-id="c43"][data-page-idx="0"]');
      return {
        live,
        c41Count: document.querySelectorAll('[data-chapter-id="c41"]').length,
        p0Top: Math.round(p0?.getBoundingClientRect().top ?? -9999),
      };
    });
    assert.ok(state.c41Count > 0, 'Expected c41 to remain mounted to avoid iOS scrollTop jump during momentum');
    assert.match(state.live, /Chapter 43.*1 \/ 6/, `Expected Chapter 43 page 1 / 6, got: ${state.live}`);
    assert.ok(Math.abs(state.p0Top) <= 80, `Expected Chapter 43 page 1 anchored near top, got p0Top=${state.p0Top}`);
    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Webtoon scroll-up keeps HUD hidden without resizing viewport, tap toggles HUD, and next chapter resets to top', async (t) => {
  const chrome = findChrome();
  if (!chrome) {
    t.skip('No Chromium/Chrome executable found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  try {
    const page = await browser.newPage({ viewport: { width: 412, height: 892 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });
    await page.waitForTimeout(350);

    const readState = () =>
      page.evaluate(() => {
        const scroller = Array.from(document.querySelectorAll('div')).find(
          (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
        );
        const closeBtn = document.querySelector('button[aria-label="Close reader"]');
        const hudOpacity = closeBtn && closeBtn.parentElement ? getComputedStyle(closeBtn.parentElement).opacity : 'none';
        const footer = Array.from(document.querySelectorAll('div'))
          .reverse()
          .find((d) => (d.firstElementChild?.textContent ?? '').includes('End of Chapter'));
        const footerAnchor = footer ? getComputedStyle(footer).overflowAnchor : 'none';
        return {
          scrollTop: scroller?.scrollTop ?? -1,
          clientHeight: scroller?.clientHeight ?? -1,
          hudOpacity,
          footerAnchor,
          c43Count: document.querySelectorAll('[data-chapter-id="c43"]').length,
          live: document.querySelector('div[aria-live="polite"]')?.textContent ?? '',
        };
      });

    // 1. Advancing to next chapter from a scrolled position when c43 is NOT yet appended resets scrollTop to 0 (page 1)
    const beforeNext = await readState();
    assert.ok(beforeNext.scrollTop > 0, `expected scrolled initial position, got ${beforeNext.scrollTop}`);
    assert.equal(beforeNext.c43Count, 0, 'expected c43 not yet appended before clicking Next chapter');
    assert.equal(beforeNext.footerAnchor, 'none', 'end-of-chapter footer must disable CSS scroll anchoring');

    await page.locator('button[aria-label="Next chapter"]').click();
    await page.waitForFunction(
      () => /Chapter 43.*1 \/ 6/.test(document.querySelector('div[aria-live="polite"]')?.textContent ?? ''),
      null,
      { timeout: 5000 },
    );
    await page.waitForTimeout(300);
    const afterNext = await readState();
    assert.equal(afterNext.scrollTop, 0, `expected Chapter 43 to start at scrollTop 0, got ${afterNext.scrollTop}`);
    assert.match(afterNext.live, /Chapter 43.*1 \/ 6/);

    // 2. Scroll down hides HUD; scroll up must NOT reveal HUD; clientHeight never resizes
    const initialHeight = afterNext.clientHeight;
    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
      );
      if (scroller) scroller.scrollTop = 700;
    });
    await page.waitForTimeout(350);
    const afterScrollDown = await readState();
    assert.equal(afterScrollDown.hudOpacity, '0', 'scrolling down should hide HUD');
    assert.equal(afterScrollDown.clientHeight, initialHeight, 'hiding HUD must not resize webtoon scroller');

    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
      );
      if (scroller) scroller.scrollTop = 300;
    });
    await page.waitForTimeout(350);
    const afterScrollUp = await readState();
    assert.equal(afterScrollUp.hudOpacity, '0', 'scrolling up must NOT reveal HUD');
    assert.equal(afterScrollUp.clientHeight, initialHeight, 'scrolling up must not resize webtoon scroller');

    // 3. Tapping the reader stage reveals HUD without resizing the scroll viewport
    await page.mouse.click(206, 446);
    await page.waitForFunction(
      () => {
        const closeBtn = document.querySelector('button[aria-label="Close reader"]');
        return Boolean(closeBtn?.parentElement && Number(getComputedStyle(closeBtn.parentElement).opacity) >= 0.99);
      },
      null,
      { timeout: 3000 },
    );
    const afterTap = await readState();
    assert.ok(Number(afterTap.hudOpacity) >= 0.99, `tapping the reader should reveal HUD, got ${afterTap.hudOpacity}`);
    assert.equal(afterTap.clientHeight, initialHeight, 'showing HUD via tap must not resize webtoon scroller');

    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Webtoon Next chapter button advances even after seamless next-chapter append, and Currently Reading removal works', async (t) => {
  const chrome = findChrome();
  if (!chrome) {
    t.skip('No Chromium/Chrome executable found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  try {
    const page = await browser.newPage({ viewport: { width: 412, height: 892 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // 1. Open webtoon reader on Chapter 42
    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });
    const liveStatus = page.locator('div[aria-live="polite"]').first();
    assert.match(await liveStatus.textContent(), /Chapter 42/);

    // Scroll near the bottom of Chapter 42 so seamless append loads Chapter 43 below it
    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 500 && getComputedStyle(d).overflowY === 'auto',
      );
      if (scroller) scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 300;
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-chapter-id="c43"]').length > 0, null, { timeout: 5000 });

    // Show HUD if scroll hid it, then click Next chapter
    await page.waitForTimeout(250);
    const hudHidden = await page.evaluate(() => {
      const closeBtn = document.querySelector('button[aria-label="Close reader"]');
      return !closeBtn?.parentElement || getComputedStyle(closeBtn.parentElement).pointerEvents === 'none';
    });
    if (hudHidden) {
      await page.mouse.click(206, 446);
      await page.waitForFunction(
        () => {
          const closeBtn = document.querySelector('button[aria-label="Close reader"]');
          if (!closeBtn?.parentElement) return false;
          const style = getComputedStyle(closeBtn.parentElement);
          return style.pointerEvents === 'auto' && Number(style.opacity) >= 0.99;
        },
        null,
        { timeout: 3000 },
      );
    }
    await page.locator('button[aria-label="Next chapter"]').click();
    await page.waitForFunction(
      () => /Chapter 43.*1 \/ 6/.test(document.querySelector('div[aria-live="polite"]')?.textContent ?? ''),
      null,
      { timeout: 5000 },
    );
    // Confirm it stays on Chapter 43 and does not bounce back to Chapter 42
    await page.waitForTimeout(300);
    assert.match(await liveStatus.textContent(), /Chapter 43.*1 \/ 6/);

    // Clicking Previous chapter returns to Chapter 42 cleanly, and scrolling seamlessly into Chapter 43 advances active chapter
    await page.locator('button[aria-label="Previous chapter"]').click();
    await page.waitForFunction(
      () => /Chapter 42/.test(document.querySelector('div[aria-live="polite"]')?.textContent ?? ''),
      null,
      { timeout: 5000 },
    );
    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 500 && getComputedStyle(d).overflowY === 'auto',
      );
      if (scroller) scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 200;
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-chapter-id="c43"]').length > 0, null, { timeout: 5000 });
    await page.evaluate(() => {
      const target = document.querySelector('[data-chapter-id="c43"][data-page-idx="1"]');
      if (target) target.scrollIntoView({ block: 'center' });
    });
    await page.waitForFunction(
      () => /Chapter 43/.test(document.querySelector('div[aria-live="polite"]')?.textContent ?? ''),
      null,
      { timeout: 5000 },
    );

    // 2. Mangacelestia Currently Reading removal removes the item immediately
    await page.goto(`${baseUrl}/manga?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Currently Reading', { timeout: 10000 });
    await page.click('button:has-text("View all")');
    await page.waitForSelector('text=Fictional Starlight Manga', { timeout: 5000 });
    const removeBtn = page.locator('button[aria-label="Remove Fictional Starlight Manga from reading"]');
    await removeBtn.waitFor({ timeout: 5000 });
    await removeBtn.click();
    await page.waitForSelector('text=Fictional Starlight Manga', { state: 'detached', timeout: 5000 });

    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Webtoon explicit chapter switch from page 46 remounts scroll container at page 1 without carrying over prior scroll or resume state', async (t) => {
  const chrome = findChrome();
  if (!chrome || !existsSync(join(DIST, 'index.html'))) {
    t.skip('No Chromium/Chrome executable or react/dist found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  try {
    const page = await browser.newPage({ viewport: { width: 412, height: 892 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[aria-label^="Manga reader:"]', { timeout: 10000 });

    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
      const makePage = (ch, idx) =>
        `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
          `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1600"><rect width="800" height="1600" fill="#141422"/><text x="400" y="800" text-anchor="middle" fill="#fff" font-size="40">${ch} P${idx + 1}</text></svg>`,
        )}`;
      for (const ch of ['c2', 'c3']) {
        const pages = Array.from({ length: 46 }, (_, i) => makePage(ch, i));
        sessionStorage.setItem(`eg_kchap_v1:test-46p-carryover|${ch}|`, JSON.stringify({ savedAt: Date.now(), value: pages }));
      }
      const params = {
        slug: 'test-46p-carryover',
        chapterId: 'c2',
        mangaTitle: 'Carryover Test Webtoon',
        coverUrl: '',
        chapters: [
          { id: 'c3', num: '3', title: 'Chapter 3' },
          { id: 'c2', num: '2', title: 'Chapter 2' },
        ],
        initialPage: 1,
        mangaStatus: 'ongoing',
        finalChapterId: 'c3',
        seriesFormat: 'webtoon',
      };
      window.history.replaceState({ usr: params, key: 'carryover-46', idx: 0 }, '', '/manga/reader?agent=1&hud=0');
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-chapter-id="c2"][data-page-idx="45"]', { timeout: 10000 });

    // Scroll to the end of Chapter 2 (page 46) and tag the scroll container DOM node
    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 500 && getComputedStyle(d).overflowY === 'auto',
      );
      if (scroller) {
        scroller.dataset.prevChapterScroller = '1';
        scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 150;
      }
    });
    await page.waitForFunction(
      () => /Chapter 2, page 46 \/ 46/.test(document.querySelector('div[aria-live="polite"]')?.textContent ?? ''),
      null,
      { timeout: 5000 },
    );
    await page.waitForFunction(() => document.querySelectorAll('[data-chapter-id="c3"]').length === 46, null, { timeout: 5000 });

    const hudHidden = await page.evaluate(() => {
      const closeBtn = document.querySelector('button[aria-label="Close reader"]');
      return !closeBtn?.parentElement || getComputedStyle(closeBtn.parentElement).pointerEvents === 'none';
    });
    if (hudHidden) {
      await page.mouse.click(206, 446);
      await page.waitForFunction(
        () => {
          const closeBtn = document.querySelector('button[aria-label="Close reader"]');
          return Boolean(closeBtn?.parentElement && getComputedStyle(closeBtn.parentElement).pointerEvents === 'auto');
        },
        null,
        { timeout: 3000 },
      );
    }

    await page.locator('button[aria-label="Next chapter"]').click();
    await page.waitForFunction(
      () => /Chapter 3, page 1 \/ 46/.test(document.querySelector('div[aria-live="polite"]')?.textContent ?? ''),
      null,
      { timeout: 5000 },
    );
    await page.waitForTimeout(500);

    const after = await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 500 && getComputedStyle(d).overflowY === 'auto',
      );
      const live = document.querySelector('div[aria-live="polite"]')?.textContent ?? '';
      return {
        reusedOldScroller: scroller?.dataset.prevChapterScroller === '1',
        scrollTop: Math.round(scroller?.scrollTop ?? -1),
        live,
      };
    });

    assert.equal(after.reusedOldScroller, false, 'Expected explicit chapter switch to mount a fresh scroll container');
    assert.equal(after.scrollTop, 0, `Expected Chapter 3 to start at scrollTop 0, got ${after.scrollTop}`);
    assert.match(after.live, /Chapter 3, page 1 \/ 46/);
    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

test('Appended next chapter eager-loads page 1 first and stays pinned to page 1 with short top pages', async (t) => {
  const chrome = findChrome();
  if (!chrome || !existsSync(join(DIST, 'index.html'))) {
    t.skip('No Chromium/Chrome executable or react/dist found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  const context = await browser.newContext({ viewport: { width: 412, height: 892 } });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });
    await page.waitForTimeout(250);

    // Scroll to the end of Chapter 42 so Chapter 43 is seamlessly appended below it
    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
      );
      if (scroller) scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - 200;
    });
    await page.waitForFunction(() => document.querySelectorAll('[data-chapter-id="c43"]').length > 0, null, { timeout: 5000 });
    await page.waitForTimeout(200);

    const loadingAttrs = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-chapter-id="c43"]')).map((el) => ({
        pageIdx: Number(el.dataset.pageIdx),
        loading: el.querySelector('img')?.getAttribute('loading'),
      })),
    );
    assert.equal(loadingAttrs[0]?.loading, 'eager', 'Appended next chapter page 1 must be eager-loaded');
    assert.equal(loadingAttrs[1]?.loading, 'eager', 'Appended next chapter page 2 must be eager-loaded');
    assert.equal(loadingAttrs[2]?.loading, 'eager', 'Appended next chapter page 3 must be eager-loaded');
    assert.equal(loadingAttrs[5]?.loading, 'lazy', 'Appended next chapter tail page must stay lazy');

    // Reveal HUD if hidden, advance to Chapter 43, and verify short top pages at scrollTop=0 stay pinned to page 1
    const hudHidden = await page.evaluate(() => {
      const closeBtn = document.querySelector('button[aria-label="Close reader"]');
      return !closeBtn?.parentElement || getComputedStyle(closeBtn.parentElement).pointerEvents === 'none';
    });
    if (hudHidden) {
      await page.mouse.click(206, 446);
      await page.waitForFunction(
        () => {
          const closeBtn = document.querySelector('button[aria-label="Close reader"]');
          return Boolean(closeBtn?.parentElement && getComputedStyle(closeBtn.parentElement).pointerEvents === 'auto');
        },
        null,
        { timeout: 3000 },
      );
    }

    await page.locator('button[aria-label="Next chapter"]').click();
    await page.waitForFunction(
      () => /Chapter 43.*1 \/ 6/.test(document.querySelector('div[aria-live="polite"]')?.textContent ?? ''),
      null,
      { timeout: 5000 },
    );
    await page.evaluate(() => {
      for (const idx of [0, 1]) {
        const el = document.querySelector(`[data-chapter-id="c43"][data-page-idx="${idx}"]`);
        if (el) {
          el.style.height = '120px';
          el.style.overflow = 'hidden';
        }
      }
    });
    await page.waitForTimeout(350);

    const state = await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
      );
      return {
        scrollTop: Math.round(scroller?.scrollTop ?? -1),
        live: document.querySelector('div[aria-live="polite"]')?.textContent ?? '',
      };
    });
    assert.equal(state.scrollTop, 0, `Expected Chapter 43 to stay at scrollTop 0, got ${state.scrollTop}`);
    assert.match(state.live, /Chapter 43.*1 \/ 6/, `Expected Chapter 43 page 1 / 6 with short top pages, got: ${state.live}`);
    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    await context.close().catch(() => {});
  }
});

test('Webtoon slider jump to page 1-5 lands accurately without smooth-scroll drift', async (t) => {
  const chrome = findChrome();
  if (!chrome || !existsSync(join(DIST, 'index.html'))) {
    t.skip('No Chromium/Chrome executable or react/dist found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  try {
    const page = await browser.newPage({ viewport: { width: 412, height: 892 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });
    await page.waitForTimeout(250);

    // Jump to page 5 via range slider, then back to page 1
    await page.evaluate(() => {
      const slider = document.querySelector('input[aria-label="Jump to page"]');
      if (!slider) return;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(slider, '5');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForTimeout(150);
    const atPage5 = await page.evaluate(() => ({
      live: document.querySelector('div[aria-live="polite"]')?.textContent ?? '',
    }));
    assert.match(atPage5.live, /Chapter 42.*5 \/ 6/, `Expected slider jump to land on page 5, got: ${atPage5.live}`);

    await page.evaluate(() => {
      const slider = document.querySelector('input[aria-label="Jump to page"]');
      if (!slider) return;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(slider, '1');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForTimeout(150);
    const atPage1 = await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
      );
      return {
        scrollTop: Math.round(scroller?.scrollTop ?? -1),
        live: document.querySelector('div[aria-live="polite"]')?.textContent ?? '',
      };
    });
    assert.equal(atPage1.scrollTop, 0, `Expected slider jump to page 1 to reset scrollTop to 0, got ${atPage1.scrollTop}`);
    assert.match(atPage1.live, /Chapter 42.*1 \/ 6/, `Expected slider jump to land on page 1, got: ${atPage1.live}`);
    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

// Regression for the chapter-seam teleport: late-resizing pages (real
// image loads landing with a taller true aspect than the guessed reserve)
// above — and of — the reading page near a chapter's end must not move the
// reading position. Settles are driven through the real <img> load path
// (swapping src to a tall-aspect SVG data URI), not raw DOM height forcing,
// because only the load path fires onDimensions like production.
test('Late page settles near chapter end do not teleport the reading page', async (t) => {
  const chrome = findChrome();
  if (!chrome || !existsSync(join(DIST, 'index.html'))) {
    t.skip('No Chromium/Chrome executable or react/dist found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  try {
    const page = await browser.newPage({ viewport: { width: 412, height: 892 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // Emulate a browser WITHOUT native scroll anchoring (the app gates its
    // manual anchor on CSS.supports, so stub that, not just the element).
    await page.addInitScript(() => {
      const orig = CSS.supports.bind(CSS);
      try {
        CSS.supports = (prop, value) =>
          prop === 'overflow-anchor' ? false : value === undefined ? orig(prop) : orig(prop, value);
      } catch {
        /* non-writable: fall back to element-level disable below */
      }
    });

    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });
    await page.waitForTimeout(300);

    // Belt-and-braces if the CSS.supports stub could not be installed.
    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
      );
      if (scroller) scroller.style.overflowAnchor = 'none';
    });
    // Move past the cold-open resume so the manual anchor path is armed.
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(400);

    const tallSvg = (w, h) =>
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#888888"/></svg>`,
      )}`;
    const readState = () =>
      page.evaluate(() => {
        const el = document.querySelector('[data-chapter-id="c42"][data-page-idx="4"]');
        const scroller = Array.from(document.querySelectorAll('div')).find(
          (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
        );
        const rect = el?.getBoundingClientRect();
        const cRect = scroller?.getBoundingClientRect();
        const probeY = cRect ? cRect.top + cRect.height * 0.35 : 0;
        return {
          top: rect ? rect.top : -99999,
          height: el ? el.offsetHeight : 0,
          probeRatio: rect && rect.height > 0 ? (probeY - rect.top) / rect.height : -1,
          live: document.querySelector('div[aria-live="polite"]')?.textContent ?? '',
          scrollTop: scroller ? Math.round(scroller.scrollTop) : -1,
        };
      });
    const settlePage = async (idx, w, h) => {
      await page.evaluate(
        ({ key, uri }) => {
          window.__readerSetPageSrc?.(key, uri);
        },
        { key: `c42:${idx}`, uri: tallSvg(w, h) },
      );
      await page.waitForTimeout(700);
    };

    // Land on page 5 of 6 (near the end) and record the reading position.
    await page.evaluate(() => {
      const el = document.querySelector('[data-chapter-id="c42"][data-page-idx="4"]');
      if (el) el.scrollIntoView({ block: 'start' });
    });
    await page.waitForTimeout(400);
    const before = await readState();
    assert.match(before.live, /Chapter 42.*5 \/ 6/, `Expected to be reading Chapter 42 page 5/6, got: ${before.live}`);

    // Two sequential settles ABOVE the reading line (taller true aspect).
    await settlePage(0, 200, 1000);
    const afterFirst = await readState();
    const drift1 = Math.abs(afterFirst.top - before.top);
    assert.ok(drift1 <= 4, `Reading page teleported by ${drift1}px after page 1 settle (scrollTop ${before.scrollTop} -> ${afterFirst.scrollTop})`);
    assert.match(afterFirst.live, /Chapter 42.*5 \/ 6/, `Expected still Chapter 42 page 5/6 after first settle, got: ${afterFirst.live}`);

    await settlePage(2, 200, 1000);
    const afterSecond = await readState();
    const drift2 = Math.abs(afterSecond.top - before.top);
    assert.ok(drift2 <= 4, `Reading page teleported by ${drift2}px after page 3 settle (scrollTop ${before.scrollTop} -> ${afterSecond.scrollTop})`);
    assert.match(afterSecond.live, /Chapter 42.*5 \/ 6/, `Expected still Chapter 42 page 5/6 after second settle, got: ${afterSecond.live}`);

    // SELF settle: the active page itself grows taller. Its top stays, but
    // the reading-line fraction within it must be preserved (otherwise the
    // tracked page flips — the "teleports to a different page" symptom).
    await settlePage(4, 200, 1400);
    const afterSelf = await readState();
    assert.ok(afterSelf.height > before.height * 1.5, `Expected active page to actually grow (${before.height} -> ${afterSelf.height})`);
    const ratioDrift = Math.abs(afterSelf.probeRatio - before.probeRatio);
    assert.ok(
      ratioDrift <= 0.03,
      `Reading-line fraction teleported by ${ratioDrift.toFixed(3)} after active-page settle (ratio ${before.probeRatio.toFixed(3)} -> ${afterSelf.probeRatio.toFixed(3)})`,
    );
    assert.match(afterSelf.live, /Chapter 42.*5 \/ 6/, `Expected still Chapter 42 page 5/6 after self settle, got: ${afterSelf.live}`);

    // Manual scroll while a settle anchor is pending must not be fought:
    // the user wheels down during an above-anchor settle, and the reader
    // must stay where the user put it (rebase sign: baseline moves with
    // the scroll, so the anchor corrects layout shift only). Snapshot
    // right before the wheel so only the wheel delta counts, not the
    // intervening settle corrections.
    await page.evaluate((uri) => {
      window.__readerSetPageSrc?.('c42:1', uri);
    }, tallSvg(200, 1000));
    await page.waitForTimeout(120);
    const preWheel = await readState();
    await page.mouse.wheel(0, 350);
    await page.waitForTimeout(900);
    const afterManual = await readState();
    const wheelDrift = afterManual.scrollTop - preWheel.scrollTop;
    assert.ok(
      wheelDrift > 250,
      `Expected manual wheel scroll to move the reader forward during a pending settle (scrollTop ${preWheel.scrollTop} -> ${afterManual.scrollTop})`,
    );
    assert.match(afterManual.live, /Chapter 42.*5 \/ 6/, `Expected still Chapter 42 page 5/6 after manual scroll during settle, got: ${afterManual.live}`);
    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

// Regression for the seam identity flip (swarm H4): during a slow drag the
// IntersectionObserver batch often lacks the page actually holding the probe
// line, and the old nearest-center fallback stamped the entering neighbor —
// identity ran a page (or chapter) ahead of the pixels, which then poisoned
// the settle anchor's page and persisted wrong progress ("teleports to the
// next chapter, same page"). Identity must only stamp a page whose rect
// contains the 35% probe; ground truth is sampled in-page every 25ms while
// slow-stepping across the c42->c43 seam, exactly the finger-drag shape.
test('Slow webtoon drag across chapter seam never stamps identity ahead of the probe page', async (t) => {
  const chrome = findChrome();
  if (!chrome || !existsSync(join(DIST, 'index.html'))) {
    t.skip('No Chromium/Chrome executable or react/dist found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  try {
    const page = await browser.newPage({ viewport: { width: 412, height: 892 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });
    await page.waitForTimeout(300);

    // Seat near the bottom of c42 page 6, the last page before the seam.
    await page.evaluate(() => {
      const el = document.querySelector('[data-chapter-id="c42"][data-page-idx="5"]');
      el?.scrollIntoView({ block: 'end' });
    });
    await page.waitForTimeout(400);
    const seated = await page.evaluate(() => document.querySelector('div[aria-live="polite"]')?.textContent ?? '');
    assert.match(seated, /Chapter 42.*6 \/ 6/, `Expected seated on Chapter 42 page 6/6, got: ${seated}`);

    // Ground truth: page whose rect contains the 35% probe line. Sampled
    // at SETTLED points (after each step's pause) — the user-visible
    // invariant is "whenever reading pauses, identity = probe page, never
    // ahead, never stuck". Mid-motion frames are invisible while dragging.
    const readGroundTruth = () =>
      page.evaluate(() => {
        const scroller = Array.from(document.querySelectorAll('div')).find(
          (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
        );
        if (!scroller) return { live: '', gt: null, scrollTop: -1 };
        const cRect = scroller.getBoundingClientRect();
        const probeY = cRect.top + cRect.height * 0.35;
        let gt = null;
        for (const el of document.querySelectorAll('[data-chapter-id][data-page-idx]')) {
          const r = el.getBoundingClientRect();
          if (probeY >= r.top && probeY <= r.bottom) {
            gt = `${el.dataset.chapterId}:${el.dataset.pageIdx}`;
            break;
          }
        }
        return {
          live: document.querySelector('div[aria-live="polite"]')?.textContent ?? '',
          gt,
          scrollTop: Math.round(scroller.scrollTop),
        };
      });

    // Slow 60px steps into Chapter 43 (finger-drag shape, not a fling);
    // after each step's pause, identity must equal the probe page.
    const mismatches = [];
    let settledSamples = 0;
    for (let i = 0; i < 26; i++) {
      await page.mouse.wheel(0, 60);
      await page.waitForTimeout(160);
      const s = await readGroundTruth();
      if (!s.gt) continue;
      settledSamples += 1;
      const [ch, idx] = s.gt.split(':');
      const chapNum = ch.replace('c', '');
      if (!s.live.includes(`Chapter ${chapNum}`) || !s.live.includes(`page ${Number(idx) + 1} /`)) {
        mismatches.push({ step: i, ...s });
      }
    }
    await page.waitForTimeout(500);
    assert.equal(
      mismatches.length,
      0,
      `Identity differed from the probe page at ${mismatches.length} settled point(s), e.g. ${JSON.stringify(mismatches[0] ?? null)} (of ${settledSamples} settled samples)`,
    );

    const rest = await page.evaluate(() => document.querySelector('div[aria-live="polite"]')?.textContent ?? '');
    assert.match(rest, /Chapter 43/, `Expected to end reading in Chapter 43, got: ${rest}`);
    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

// iOS/WebKit teleport regression (both directions): webtoon page wrappers
// used bare `content-visibility: auto` with no intrinsic-size reserve. On
// WebKit-class engines (iPhone PWA) skipped content does not reliably
// reserve its aspect box, so rect measurements near a chapter seam read
// wrong heights and identity flips to the neighboring chapter at the same
// page in either direction — while Chrome (what the rest of this suite
// runs on) reserves correctly and never showed it. The contract locked
// here: wrappers only enable content-visibility where the engine reports
// support, always paired with a contain-intrinsic-size reserve.
test('Webtoon wrappers never use bare content-visibility without an intrinsic reserve, and never on unsupported engines', async (t) => {
  const chrome = findChrome();
  if (!chrome || !existsSync(join(DIST, 'index.html'))) {
    t.skip('No Chromium/Chrome executable or react/dist found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  try {
    // Engine WITHOUT content-visibility support (the iPhone PWA shape):
    // wrappers must not enable it at all.
    const page = await browser.newPage({ viewport: { width: 430, height: 932 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const orig = CSS.supports.bind(CSS);
      try {
        CSS.supports = (prop, value) =>
          prop && prop.includes('content-visibility') ? false : value === undefined ? orig(prop) : orig(prop, value);
      } catch {
        /* non-writable: the reserve assertions below still discriminate */
      }
    });
    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });
    await page.waitForTimeout(300);
    const unsupported = await page.evaluate(() => {
      const wrappers = Array.from(document.querySelectorAll('[data-chapter-id][data-page-idx] > div'));
      return wrappers.map((w) => {
        const cs = getComputedStyle(w);
        return { cv: cs.contentVisibility ?? '', cis: cs.containIntrinsicSize ?? '' };
      });
    });
    const enabledUnsupported = unsupported.filter((w) => w.cv === 'auto');
    assert.equal(
      enabledUnsupported.length,
      0,
      `Expected NO webtoon wrapper to use content-visibility on an engine without support (iPhone PWA shape), got ${enabledUnsupported.length}/${unsupported.length} enabled`,
    );
    await page.close().catch(() => {});

    // Engine WITH support: every enabled wrapper must carry an intrinsic
    // reserve so skipped content keeps its true height.
    const page2 = await browser.newPage({ viewport: { width: 430, height: 932 } });
    page2.on('pageerror', (e) => errors.push(e.message));
    await page2.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page2.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });
    await page2.waitForTimeout(300);
    const supported = await page2.evaluate(() => {
      const wrappers = Array.from(document.querySelectorAll('[data-chapter-id][data-page-idx] > div'));
      return wrappers.map((w) => {
        const cs = getComputedStyle(w);
        return { cv: cs.contentVisibility ?? '', cis: cs.containIntrinsicSize ?? '' };
      });
    });
    const enabled = supported.filter((w) => w.cv === 'auto');
    const bare = enabled.filter((w) => !w.cis || w.cis === 'none');
    assert.equal(bare.length, 0, `Expected every content-visibility wrapper to carry a contain-intrinsic-size reserve, got ${bare.length} bare of ${enabled.length} enabled`);
    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

// Horizontal strip overlap regression: the per-chapter segment wrapper had
// display:flex with no flexShrink: 0, so after a seamless append the stage
// shrank every chapter block and drew them ON TOP of each other,
// index-aligned — chapter N+1 page 23 sat at the same scroll position as
// chapter N page 23, and the probe/observer stamped whichever chapter won.
// Chapters must lay out sequentially: segment boxes must never overlap.
test('Horizontal strip lays appended chapters out sequentially without overlap', async (t) => {
  const chrome = findChrome();
  if (!chrome || !existsSync(join(DIST, 'index.html'))) {
    t.skip('No Chromium/Chrome executable or react/dist found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  try {
    const page = await browser.newPage({ viewport: { width: 430, height: 932 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });
    await page.waitForTimeout(300);
    // Switch to a continuous horizontal strip mode through the mode button
    // (no seamless append in paged modes, so the overlap shape needs strip
    // + append). The demo opens in webtoon; cycle until the strip lands.
    let switched = false;
    for (let i = 0; i < 10 && !switched; i++) {
      const label = await page.evaluate(() => document.querySelector('button[aria-label^="Reading mode"]')?.getAttribute('aria-label') ?? '');
      if (/^Reading mode: Strip/i.test(label)) { switched = true; break; }
      await page.evaluate(() => document.querySelector('button[aria-label^="Reading mode"]')?.click());
      await page.waitForTimeout(350);
    }
    assert.ok(switched, 'Expected to reach a Strip reading mode via the mode button');
    // Scroll to the last page of the first chapter to trigger the append.
    await page.evaluate(() => { document.querySelector('[data-chapter-id="c42"][data-page-idx="5"]')?.scrollIntoView({ inline: 'end' }); });
    await page.waitForTimeout(1500);
    const overlap = await page.evaluate(() => {
      const segs = new Map();
      for (const el of document.querySelectorAll('[data-chapter-id][data-page-idx]')) {
        const ch = el.dataset.chapterId;
        const r = el.getBoundingClientRect();
        const cur = segs.get(ch);
        if (!cur) segs.set(ch, { min: r.left, max: r.right });
        else { cur.min = Math.min(cur.min, r.left); cur.max = Math.max(cur.max, r.right); }
      }
      const boxes = Array.from(segs.entries()).map(([ch, b]) => ({ ch, ...b })).sort((a, b) => a.min - b.min);
      let overlapped = null;
      for (let i = 1; i < boxes.length; i++) {
        if (boxes[i].min < boxes[i - 1].max - 1) overlapped = `${boxes[i - 1].ch} [${Math.round(boxes[i - 1].min)},${Math.round(boxes[i - 1].max)}] overlaps ${boxes[i].ch} [${Math.round(boxes[i].min)},${Math.round(boxes[i].max)}]`;
      }
      return { segments: boxes.length, overlapped };
    });
    assert.ok(overlap.segments >= 2, `Expected at least 2 mounted segments after append, got ${overlap.segments} (strip switch worked: ${switched})`);
    assert.equal(overlap.overlapped, null, `Expected chapter blocks laid out sequentially with no overlap, got: ${overlap.overlapped}`);
    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

// Backward teleport shape (user report #2): reading in chapter N+1, late
// settles in the PREVIOUS chapter above the reading line must not flip
// identity back to chapter N at the same page. Seated in c43 page 3,
// previous-segment pages settle taller; identity and probe page must stay
// c43 page 3. Runs on the manual-anchor path (iPhone PWA has no native
// overflow anchoring): CSS.supports stubbed false + element native off.
test('Previous-chapter tall settles while parked in next chapter never flip identity backward', async (t) => {
  const chrome = findChrome();
  if (!chrome || !existsSync(join(DIST, 'index.html'))) {
    t.skip('No Chromium/Chrome executable or react/dist found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  try {
    const page = await browser.newPage({ viewport: { width: 430, height: 932 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const orig = CSS.supports.bind(CSS);
      try {
        CSS.supports = (prop, value) =>
          prop === 'overflow-anchor' ? false : value === undefined ? orig(prop) : orig(prop, value);
      } catch {
        /* non-writable: fall back to element-level disable below */
      }
    });
    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });
    await page.waitForTimeout(300);
    const scrollerDisable = () =>
      page.evaluate(() => {
        const scroller = Array.from(document.querySelectorAll('div')).find(
          (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
        );
        if (scroller) scroller.style.overflowAnchor = 'none';
      });
    await scrollerDisable();
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(400);
    // Append c43 (scroll near the bottom triggers the seamless append),
    // then seat on c43 page 3 (idx 2).
    await page.evaluate(() => { document.querySelector('[data-chapter-id="c42"][data-page-idx="5"]')?.scrollIntoView({ block: 'end' }); });
    await page.waitForTimeout(600);
    await page.mouse.wheel(0, 500);
    await page.waitForTimeout(1200);
    await page.evaluate(() => { document.querySelector('[data-chapter-id="c43"][data-page-idx="2"]')?.scrollIntoView({ block: 'center' }); });
    await page.waitForTimeout(500);
    const tallSvg = (w, h) =>
      `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#888888"/></svg>`,
      )}`;
    const readState = () =>
      page.evaluate(() => {
        const scroller = Array.from(document.querySelectorAll('div')).find(
          (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
        );
        const cRect = scroller?.getBoundingClientRect();
        const probeY = cRect ? cRect.top + cRect.height * 0.35 : 0;
        let gt = null;
        for (const el of document.querySelectorAll('[data-chapter-id][data-page-idx]')) {
          const r = el.getBoundingClientRect();
          if (probeY >= r.top && probeY <= r.bottom) { gt = `${el.dataset.chapterId}:${Number(el.dataset.pageIdx) + 1}`; break; }
        }
        return {
          live: document.querySelector('div[aria-live="polite"]')?.textContent ?? '',
          gt,
          scrollTop: scroller ? Math.round(scroller.scrollTop) : -1,
        };
      });
    const seated = await readState();
    assert.match(seated.live, /Chapter 43.*3 \/ 6/, `Expected seated on Chapter 43 page 3/6, got: ${seated.live}`);
    assert.equal(seated.gt, 'c43:3', `Expected probe page c43:3, got: ${seated.gt}`);
    // Previous-chapter pages above the reading line settle MUCH taller
    // (guessed ~618px reserved, true ~2050px). The reading line must hold.
    for (const key of ['c42:4', 'c42:5']) {
      await page.evaluate(({ key, uri }) => window.__readerSetPageSrc?.(key, uri), { key, uri: tallSvg(200, 1600) });
      await page.waitForTimeout(700);
      const s = await readState();
      assert.match(s.live, /Chapter 43.*3 \/ 6/, `Expected still Chapter 43 page 3/6 after ${key} settle, got: ${s.live} (probe ${s.gt}, scrollTop ${s.scrollTop})`);
      assert.equal(s.gt, 'c43:3', `Expected probe page still c43:3 after ${key} settle, got: ${s.gt}`);
    }
    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

// Seamless-trim double-correction regression (native anchoring ON — the
// production Chrome path every prior trim-adjacent test stubbed away):
// when an append evicts an old chapter above the viewport, Chrome's native
// overflow anchoring already compensates scrollTop; the manual trim anchor
// must NOT apply its correction a second time. Before the fix the rebase
// treated the browser's compensation as user scrolling, measured the same
// shift again as drift, and wrote it again — throwing the reader ~one
// chapter at a similar page number ("teleports to chapter 6 page 23", and
// backward "chapter 6 page 23 -> chapter 5 page 23").
// Shape (measured against the old code): mount [c40, c41, c42] on a short
// viewport so the append arms late, seat mid-chapter in c42, then wheel in
// small steps under a 25ms in-page sampler until the append+evict lands.
// Legitimate reading is monotonic; the defect shows as a backward chapter
// jump (c42 -> c41) or a discontinuous forward jump with ~no wheel input.
test('Seamless trim with native anchoring on never double-corrects the reading line', async (t) => {
  const chrome = findChrome();
  if (!chrome || !existsSync(join(DIST, 'index.html'))) {
    t.skip('No Chromium/Chrome executable or react/dist found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  try {
    const page = await browser.newPage({ viewport: { width: 412, height: 520 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // NOTE: no overflow-anchor stubs here — native anchoring stays ON.
    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });
    await page.waitForTimeout(300);
    const readState = () =>
      page.evaluate(() => {
        const scroller = Array.from(document.querySelectorAll('div')).find(
          (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
        );
        const cRect = scroller?.getBoundingClientRect();
        const probeY = cRect ? cRect.top + cRect.height * 0.35 : 0;
        let gt = null;
        for (const el of document.querySelectorAll('[data-chapter-id][data-page-idx]')) {
          const r = el.getBoundingClientRect();
          if (probeY >= r.top && probeY <= r.bottom) { gt = `${el.dataset.chapterId}:${Number(el.dataset.pageIdx) + 1}`; break; }
        }
        const mounted = Array.from(new Set(Array.from(document.querySelectorAll('[data-chapter-id]')).map((el) => el.dataset.chapterId)));
        return {
          live: document.querySelector('div[aria-live="polite"]')?.textContent ?? '',
          gt,
          scrollTop: scroller ? Math.round(scroller.scrollTop) : -1,
          mounted,
        };
      });
    // Prepend c41, then c40, so three segments are mounted [c40, c41, c42].
    for (let round = 0; round < 2; round++) {
      await page.evaluate(() => {
        const scroller = Array.from(document.querySelectorAll('div')).find(
          (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
        );
        if (scroller) scroller.scrollTop = 0;
      });
      await page.mouse.wheel(0, -400);
      await page.waitForTimeout(1200);
    }
    const mounted3 = await readState();
    assert.ok(
      mounted3.mounted.includes('c40') && mounted3.mounted.includes('c41') && mounted3.mounted.includes('c42'),
      `Expected [c40, c41, c42] mounted before the trim, got: ${JSON.stringify(mounted3.mounted)}`,
    );
    // Seat mid-chapter on c42 page 4 (idx 3). On this short viewport the
    // append trigger (remaining < 1.4 viewports ≈ 728px) is NOT armed yet:
    // pages 5+6+footer below are ~1300px away, so nothing appends while
    // seating.
    await page.evaluate(() => { document.querySelector('[data-chapter-id="c42"][data-page-idx="3"]')?.scrollIntoView({ block: 'center' }); });
    // Poll until identity settles: on slow runners the HUD stamp can lag
    // the probe by a frame or two after scrollIntoView (CI showed
    // live=Chapter 41 while probe=c42:4). The probe must be in c42 and the
    // HUD must agree before wheeling starts.
    let seated = await readState();
    for (let i = 0; i < 40 && !(/Chapter 42/.test(seated.live) && seated.gt && seated.gt.startsWith('c42:')); i++) {
      await page.waitForTimeout(250);
      seated = await readState();
    }
    assert.match(seated.live, /Chapter 42.*[45] \/ 6/, `Expected seated in Chapter 42 around page 4-5, got: ${seated.live} (probe ${seated.gt})`);
    assert.ok(seated.gt && seated.gt.startsWith('c42:'), `Expected probe page in c42, got: ${seated.gt}`);
    // Instrument every programmatic scroll entry point (scrollTop setter,
    // scrollTo, scrollIntoView): each call lands in __scrollWrites with a
    // stack snippet, so a teleport frame names its writer. Wheel input and
    // the browser's native overflow-anchoring compensation bypass all
    // three — an empty log at a jump frame means the browser moved it.
    await page.evaluate(() => {
      window.__scrollWrites = [];
      const note = (kind, detail) => {
        const stack = (new Error()).stack.split('\n').slice(2, 7).join(' | ');
        window.__scrollWrites.push({ kind, detail, stack });
        if (window.__scrollWrites.length > 200) window.__scrollWrites.splice(0, 100);
      };
      const proto = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTop');
      if (proto && proto.set) {
        Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
          configurable: true,
          enumerable: proto.enumerable,
          get() { return proto.get.call(this); },
          set(v) {
            note('scrollTop=', Math.round(v));
            return proto.set.call(this, v);
          },
        });
      }
      const origScrollTo = Element.prototype.scrollTo;
      Element.prototype.scrollTo = function (...args) {
        note('scrollTo(top=', args[0] && typeof args[0] === 'object' ? Math.round(args[0].top ?? -1) : args[0]);
        return origScrollTo.apply(this, args);
      };
      const origSIV = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (...args) {
        note('scrollIntoView(', `${this.getAttribute?.('data-chapter-id') ?? ''}:${this.getAttribute?.('data-page-idx') ?? ''}`);
        return origSIV.apply(this, args);
      };
    });
    // 25ms in-page sampler: live identity, probe ground truth, scrollTop.
    await page.evaluate(() => {
      window.__trimSamples = [];
      window.__trimStop = false;
      const tick = () => {
        if (window.__trimStop) return;
        const scroller = Array.from(document.querySelectorAll('div')).find(
          (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
        );
        if (scroller) {
          const cRect = scroller.getBoundingClientRect();
          const probeY = cRect.top + cRect.height * 0.35;
          let gt = null;
          for (const el of document.querySelectorAll('[data-chapter-id][data-page-idx]')) {
            const r = el.getBoundingClientRect();
            if (probeY >= r.top && probeY <= r.bottom) { gt = `${el.dataset.chapterId}:${Number(el.dataset.pageIdx) + 1}`; break; }
          }
          const live = document.querySelector('div[aria-live="polite"]')?.textContent ?? '';
          const m = /Chapter (\d+).*?page (\d+) \/ (\d+)/.exec(live);
          const mountedNow = Array.from(new Set(Array.from(document.querySelectorAll('[data-chapter-id]')).map((el) => el.dataset.chapterId))).sort().join(',');
          window.__trimSamples.push({ liveKey: m ? `c${m[1]}:${m[2]}` : null, gt, scrollTop: Math.round(scroller.scrollTop), scrollHeight: scroller.scrollHeight, mounted: mountedNow });
          if (window.__trimSamples.length > 3000) window.__trimSamples.splice(0, 500);
        }
        window.__trimTimer = window.setTimeout(tick, 25);
      };
      tick();
    });
    // Wheel in small steps until the c43 append (and c40 eviction) lands.
    let appended = false;
    for (let i = 0; i < 40 && !appended; i++) {
      await page.mouse.wheel(0, 60);
      await page.waitForTimeout(120);
      const s = await readState();
      appended = s.mounted.includes('c43');
    }
    assert.ok(appended, 'Expected c43 to append while wheeling through c42 (trim precondition)');
    await page.waitForTimeout(800);
    const trace = await page.evaluate(() => {
      window.__trimStop = true;
      if (window.__trimTimer) clearTimeout(window.__trimTimer);
      return { samples: window.__trimSamples ?? [], writes: window.__scrollWrites ?? [] };
    });
    const { samples, writes } = trace;
    assert.ok(samples.length > 20, `Expected a useful sampler trace, got ${samples.length} samples`);
    const chapterNum = (key) => (key ? Number(key.split(':')[0].replace('c', '')) : null);
    const violations = [];
    let lastGtChapter = null;
    // Monotonicity is only meaningful once the reader has seated in c42 and
    // is moving forward; the sampler's first frames still include the
    // tail of the prepend/seating positioning, which legitimately passes
    // through earlier chapters. Seed from the first c42 frame.
    let seeded = false;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.liveKey && s.gt && s.liveKey !== s.gt) {
        violations.push(`frame ${i}: live ${s.liveKey} != probe ${s.gt} (scrollTop ${s.scrollTop})`);
      }
      const ch = chapterNum(s.gt);
      if (!seeded && ch === 42) { seeded = true; lastGtChapter = 42; continue; }
      if (!seeded) continue;
      if (ch != null && ch < lastGtChapter) {
        violations.push(`frame ${i}: probe chapter jumped BACKWARD ${lastGtChapter} -> ${ch} (gt ${s.gt}, scrollTop ${s.scrollTop})`);
      }
      if (ch != null) lastGtChapter = ch;
    }
    assert.ok(seeded, 'Expected the sampler trace to reach Chapter 42 (seating precondition)');
    if (violations.length > 0) {
      const around = samples.slice(Math.max(0, 36), 56).map((s, i) => `#${36 + i} live=${s.liveKey} gt=${s.gt} scrollTop=${s.scrollTop} sh=${s.scrollHeight} mounted=${s.mounted}`).join('\n');
      const bigWrites = writes.slice(-16).map((w, i) => `write#${i} ${w.kind}${w.detail} :: ${w.stack}`).join('\n');
      console.log(`TRACE around violations:\n${around}\nSCROLLTOP WRITES (last 12):\n${bigWrites}`);
    }
    const rest = await readState();
    assert.deepEqual(
      violations,
      [],
      `Expected no identity/probe mismatch and no backward chapter jump across the trim, got:\n${violations.slice(0, 8).join('\n')}\nrest live=${rest.live} probe=${rest.gt}`,
    );
    assert.match(rest.live, /Chapter 4[23]/, `Expected to rest in Chapter 42 or 43 after the trim, got: ${rest.live}`);
    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});

// Regression for the iPhone 15 Pro Max PWA webtoon teleport ("on the last page
// of chapter N, automatically teleports to chapter N+1 on the same page"):
// On iOS WebKit, UIScrollView momentum/touch-drag ignores or overwrites JS
// scrollTop mutations. Deleting an older chapter from the top of the DOM
// during appendNextChapterSegment shifts everything up by ~1 chapter; if
// UIScrollView keeps the pre-eviction scrollTop, the reader lands ~1 chapter
// forward at the same page number of the next chapter. Collapsing old chapters
// in-place to their exact measured height frees all <img>/page nodes with 0px
// shift above the viewport and zero scrollTop writes.
test('Webtoon append-trim collapses old chapter in place with zero scrollTop shift (iOS UIScrollView safe) and uncollapses on scroll-up', async (t) => {
  const chrome = findChrome();
  if (!chrome || !existsSync(join(DIST, 'index.html'))) {
    t.skip('No Chromium/Chrome executable or react/dist found');
    return;
  }
  const { baseUrl, browser } = await getSharedHarness(chrome);
  try {
    // Use 412x520 so c42 page 4 is above the 1.4-viewport append trigger
    const page = await browser.newPage({ viewport: { width: 412, height: 520 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${baseUrl}/manga/reader?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.waitForSelector('img[alt="Page 1"]', { timeout: 10000 });
    await page.waitForTimeout(300);

    const readState = () =>
      page.evaluate(() => {
        const scroller = Array.from(document.querySelectorAll('div')).find(
          (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
        );
        const cRect = scroller?.getBoundingClientRect();
        const probeY = cRect ? cRect.top + cRect.height * 0.35 : 0;
        let gt = null;
        for (const el of document.querySelectorAll('[data-chapter-id][data-page-idx]')) {
          const r = el.getBoundingClientRect();
          if (probeY >= r.top && probeY <= r.bottom) {
            gt = `${el.dataset.chapterId}:${Number(el.dataset.pageIdx) + 1}`;
            break;
          }
        }
        const mounted = Array.from(
          new Set(Array.from(document.querySelectorAll('[data-chapter-id]')).map((el) => el.dataset.chapterId)),
        );
        return {
          live: document.querySelector('div[aria-live="polite"]')?.textContent ?? '',
          gt,
          scrollTop: scroller ? Math.round(scroller.scrollTop) : -1,
          mounted,
        };
      });

    // Mount [c40, c41, c42] by prepending c41 then c40
    for (let round = 0; round < 2; round++) {
      await page.evaluate(() => {
        const scroller = Array.from(document.querySelectorAll('div')).find(
          (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
        );
        if (scroller) scroller.scrollTop = 0;
      });
      await page.mouse.wheel(0, -400);
      await page.waitForTimeout(1200);
    }
    const mounted3 = await readState();
    assert.ok(
      mounted3.mounted.includes('c40') && mounted3.mounted.includes('c41') && mounted3.mounted.includes('c42'),
      `Expected [c40, c41, c42] mounted before trim, got: ${JSON.stringify(mounted3.mounted)}`,
    );

    // Seat in c42 page 4 (before c43 append triggers)
    await page.evaluate(() => {
      document.querySelector('[data-chapter-id="c42"][data-page-idx="3"]')?.scrollIntoView({ block: 'center' });
    });
    let seated = await readState();
    for (let i = 0; i < 40 && !(/Chapter 42/.test(seated.live) && seated.gt && seated.gt.startsWith('c42:')); i++) {
      await page.waitForTimeout(250);
      seated = await readState();
    }
    assert.match(seated.live, /Chapter 42/, `Expected seated in Chapter 42, got: ${seated.live} (probe ${seated.gt})`);

    // Simulate iOS WebKit UIScrollView active momentum/drag lock: ignore large
    // backward JS scrollTop writes (>500px) and record every JS scrollTop write.
    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
      );
      window.__iosBlockedWrites = [];
      window.__iosAllWrites = [];
      if (!scroller) return;
      const proto = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
      if (!proto?.get || !proto?.set) return;
      Object.defineProperty(scroller, 'scrollTop', {
        configurable: true,
        get() {
          return proto.get.call(this);
        },
        set(v) {
          const cur = proto.get.call(this);
          window.__iosAllWrites.push({ cur: Math.round(cur), next: Math.round(v) });
          if (v < cur - 500) {
            // iOS UIScrollView ignores/overwrites backward JS scrollTop jumps during active scroll
            window.__iosBlockedWrites.push({ cur: Math.round(cur), next: Math.round(v) });
            return;
          }
          proto.set.call(this, v);
        },
      });
    });

    // Gently wheel toward the last page of c42 until c43 appends & c40 trims
    let appended = false;
    for (let i = 0; i < 40 && !appended; i++) {
      await page.mouse.wheel(0, 60);
      await page.waitForTimeout(120);
      const s = await readState();
      appended = s.mounted.includes('c43');
    }
    assert.ok(appended, 'Expected c43 to append while scrolling to end of c42');
    await page.waitForTimeout(600);

    const afterAppend = await readState();
    const iosTelemetry = await page.evaluate(() => ({
      blocked: window.__iosBlockedWrites ?? [],
      all: window.__iosAllWrites ?? [],
    }));

    // c40's page DOM must be unmounted (memory bounded), and zero large backward
    // scrollTop jump should have been attempted (0px shift above viewport).
    assert.ok(
      !afterAppend.mounted.includes('c40'),
      `Expected c40 page nodes to be unmounted after trim, got: ${JSON.stringify(afterAppend.mounted)}`,
    );
    assert.equal(
      iosTelemetry.blocked.length,
      0,
      `Append-trim attempted large backward scrollTop jump(s) that iOS UIScrollView fights: ${JSON.stringify(iosTelemetry.blocked)}`,
    );
    // Must stay in Chapter 42 (not teleported to Chapter 43 page 5/6!)
    assert.ok(
      afterAppend.gt && afterAppend.gt.startsWith('c42:'),
      `Teleported out of c42 under iOS scrollTop lock! probe=${afterAppend.gt}, live=${afterAppend.live}, blocked=${JSON.stringify(iosTelemetry.blocked)}`,
    );

    // Restore real scrollTop setter and verify scrolling back up into c41 uncollapses c40
    await page.evaluate(() => {
      const scroller = Array.from(document.querySelectorAll('div')).find(
        (d) => d.scrollHeight > d.clientHeight + 200 && getComputedStyle(d).overflowY === 'auto',
      );
      if (scroller) delete scroller.scrollTop;
      document.querySelector('[data-chapter-id="c41"][data-page-idx="0"]')?.scrollIntoView({ block: 'start' });
    });
    await page.mouse.wheel(0, -120);
    let uncollapsed = false;
    for (let i = 0; i < 25 && !uncollapsed; i++) {
      await page.waitForTimeout(150);
      const s = await readState();
      uncollapsed = s.mounted.includes('c40');
    }
    assert.ok(uncollapsed, 'Expected c40 to uncollapse when scrolling back up to the top of c41');
    assert.deepEqual(errors, [], `Expected zero page errors, got: ${errors.join('; ')}`);
  } finally {
    for (const c of browser.contexts()) await c.close().catch(() => {});
  }
});
});
