// Regression tests for Living Archive photos, Jukebox artwork, Dashboard
// carousels & scroll memory, Cinema/Anime hover details, and Anime Continue Watching.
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

let sharedHarnessPromise = null;
function getSharedHarness() {
  if (!sharedHarnessPromise) {
    sharedHarnessPromise = (async () => {
      const server = await new Promise((done) => {
        const s = createServer((req, res) => {
          const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
          let file = join(DIST, path);
          if (!existsSync(file) || !statSync(file).isFile()) file = join(DIST, 'index.html');
          res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
          createReadStream(file).pipe(res);
        });
        s.listen(0, '127.0.0.1', () => done(s));
      });
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      try {
        const browser = await chromium.launch({ headless: true, executablePath: findChrome(), args: ['--mute-audio', '--no-sandbox'] });
        return { server, baseUrl, browser };
      } catch (err) {
        server.closeAllConnections?.();
        server.close();
        sharedHarnessPromise = null;
        throw err;
      }
    })();
  }
  return sharedHarnessPromise;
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

async function withDistServer(fn) {
  const { baseUrl, browser } = await getSharedHarness();
  const created = new Set();
  const scopedBrowser = new Proxy(browser, {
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
  try {
    await fn(baseUrl, scopedBrowser);
  } finally {
    await Promise.all([...created].map((c) => c.close().catch(() => {})));
  }
}

test('Dashboard: Living Archive images, Jukebox artwork, carousels, and scroll restoration work', async () => {
  await withDistServer(async (baseUrl, browser) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto(`${baseUrl}/dashboard?agent=1&lowend=1`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Jump to Together' }).click();
    await page.waitForSelector('text=LIVING ARCHIVE', { timeout: 10_000 });

    // Living Archive renders real milestone images with non-zero naturalWidth and sliding inner photo tracks.
    await page.waitForFunction(() => {
      const imgs = [...document.querySelectorAll('button[aria-label^="Open memory "] img')];
      return imgs.filter((img) => img.complete && img.naturalWidth > 0).length >= 2;
    }, null, { timeout: 10_000 });
    const archiveImgs = await page.evaluate(() => {
      const imgs = [...document.querySelectorAll('button[aria-label^="Open memory "] img')];
      return imgs.map((img) => ({ complete: img.complete, w: img.naturalWidth }));
    });
    assert.ok(archiveImgs.length >= 2, `expected Living Archive photos, got ${archiveImgs.length}`);
    // The carousel auto-advances and mounts neighbour photos lazily, so only
    // require loaded images to exist and none to be broken (complete but 0px).
    assert.ok(
      archiveImgs.filter((img) => img.complete && img.w > 0).length >= 2,
      `expected loaded Living Archive images: ${JSON.stringify(archiveImgs)}`,
    );
    assert.ok(
      !archiveImgs.some((img) => img.complete && img.w === 0),
      `Living Archive image failed to load: ${JSON.stringify(archiveImgs)}`,
    );
    const innerTrackBefore = await page.locator('[data-archive-photo-track]').first().evaluate((el) => el.style.transform);
    assert.ok(innerTrackBefore.startsWith('translate3d(0%'), `expected inner archive photo track at slide 0, got ${innerTrackBefore}`);
    await page.locator('button[aria-label^="Show photo 2 of "]').first().click();
    const innerTrackAfter = await page.locator('[data-archive-photo-track]').first().evaluate((el) => el.style.transform);
    assert.ok(innerTrackAfter.startsWith('translate3d(-100%'), `expected inner archive photo track to slide to photo 2, got ${innerTrackAfter}`);

    // Low-end devices skip the 3D cat entirely (the unified reduceAmbientMotion gate);
    // on a capable desktop, EverglowGuardian lazy-loads model-viewer on hover/interaction.
    await page.waitForTimeout(2_000);
    assert.equal(
      await page.locator('script[data-everglow-model-viewer], model-viewer').count(),
      0,
      'low-end device must not load the 3D model-viewer',
    );
    await page.goto(`${baseUrl}/dashboard?agent=1&lowend=0`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Jump to Together' }).click();
    await page.waitForSelector('text=LIVING ARCHIVE', { timeout: 10_000 });
    await page.getByRole('button', { name: 'Everglow Guardian Cat' }).hover({ force: true });
    await page.waitForSelector('script[data-everglow-model-viewer], model-viewer', { state: 'attached', timeout: 5_000 });

    // Jukebox Top 10, Recently Heard, and Artist Showdown render album artwork.
    await page.getByRole('button', { name: 'Jump to Play' }).click();
    await page.waitForSelector("text=Khent's Top 10", { timeout: 10_000 });
    await page.waitForSelector('text=Demo Track One', { timeout: 10_000 });
    await page.waitForSelector('text=Demo Ballad One', { timeout: 10_000 });
    const jukeboxImgs = await page.evaluate(() => {
      const imgs = [...document.querySelectorAll('img')].filter((i) => i.src.includes('/images/demo/poster-'));
      return imgs.filter((i) => i.complete && i.naturalWidth > 0).length;
    });
    assert.ok(jukeboxImgs >= 8, `expected artwork images across Living Archive & Jukebox, got ${jukeboxImgs}`);

    // Scroll Cinema Vault into view so IntersectionObserver marks it visible, then verify its marquee animates.
    await page.locator('text=Cinema Vault').scrollIntoViewIfNeeded();
    await page.waitForTimeout(150);
    const t1 = await page.evaluate(() => {
      const tracks = [...document.querySelectorAll('div[style*="will-change: transform"]')];
      return tracks.map((t) => t.style.transform);
    });
    assert.ok(t1.length >= 3, `expected marquee tracks on dashboard, got ${t1.length}`);
    await page.waitForTimeout(300);
    const t2 = await page.evaluate(() => {
      const tracks = [...document.querySelectorAll('div[style*="will-change: transform"]')];
      return tracks.map((t) => t.style.transform);
    });
    assert.ok(
      t1.some((v, idx) => v !== t2[idx]),
      `expected visible dashboard carousel to advance (${JSON.stringify(t1)} vs ${JSON.stringify(t2)})`,
    );

    // Scroll down Dashboard, navigate to Cinema, then return and verify scroll position is preserved.
    await page.locator('text=Cinema Vault').scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    const savedScroll = await page.evaluate(() => {
      const scroller = [...document.querySelectorAll('div')].find(
        (d) => getComputedStyle(d).overflowY === 'auto' && d.scrollHeight > d.clientHeight + 200,
      );
      return scroller ? scroller.scrollTop : 0;
    });
    assert.ok(savedScroll >= 800, `expected Dashboard to be scrolled down before navigating, got ${savedScroll}`);
    await page.locator('button:has-text("View All")').nth(1).click();
    await page.waitForSelector('text=Trending Now', { timeout: 10_000 });
    await page.locator('button:has-text("Everglow")').first().click();
    await page.waitForSelector('text=LIVING ARCHIVE', { timeout: 10_000 });
    const readScroll = () => {
      const scroller = [...document.querySelectorAll('div')].find(
        (d) => getComputedStyle(d).overflowY === 'auto' && d.scrollHeight > d.clientHeight + 200,
      );
      return scroller ? scroller.scrollTop : 0;
    };
    // Restore keeps retrying while async sections grow the page; slow runners need more than a fixed sleep.
    await page.waitForFunction(`(${readScroll})() >= 800`, null, { timeout: 5_000 }).catch(() => {});
    const restoredScroll = await page.evaluate(readScroll);
    assert.ok(restoredScroll >= 800, `expected Dashboard scrollTop to restore near ${savedScroll}, got ${restoredScroll}`);
    assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    await context.close();
  });
});

test('Dashboard: Watching Now splits by owner with elapsed time while Cinema Vault keeps K/C badges', async () => {
  await withDistServer(async (baseUrl, browser) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/dashboard?agent=1&lowend=1`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Jump to Play' }).click();
    await page.waitForSelector('[data-shelf="watching-now"]', { timeout: 10_000 });
    await page.waitForSelector('[data-shelf="cinema-vault"]', { timeout: 10_000 });

    const shelfState = await page.evaluate(() => {
      const watchingCard = document.querySelector('[data-shelf="watching-now"]');
      const vaultCard = document.querySelector('[data-shelf="cinema-vault"]');
      const watchingOwnerBadges = watchingCard ? watchingCard.querySelectorAll('span[aria-label="Khent"], span[aria-label="Clair"]').length : -1;
      const vaultOwnerBadges = vaultCard ? vaultCard.querySelectorAll('span[aria-label="Khent"], span[aria-label="Clair"]').length : -1;
      const watchingText = watchingCard?.textContent ?? '';
      return { watchingText, watchingOwnerBadges, vaultOwnerBadges };
    });

    assert.ok(shelfState.watchingText.includes('Khent'), 'expected Khent row in Watching Now');
    assert.ok(shelfState.watchingText.includes('Clair'), 'expected Clair row in Watching Now');
    assert.match(shelfState.watchingText, /\d+\s+days?\s+ago|Just now|\d+[mh]\s+ago/, 'expected elapsed time subtitle in Watching Now');
    assert.equal(shelfState.watchingOwnerBadges, 0, 'expected no K/C corner badges in Watching Now');
    assert.ok(shelfState.vaultOwnerBadges >= 2, `expected K/C corner badges in Cinema Vault, got ${shelfState.vaultOwnerBadges}`);

    const coverState = await page.evaluate(() => {
      const shelfImgs = [...document.querySelectorAll('[data-shelf] img')];
      const missingNoReferrer = shelfImgs.filter((img) => img.getAttribute('referrerpolicy') !== 'no-referrer').length;
      const novelsShelf = document.querySelector('[data-shelf="novels"]');
      const novelsHeaderIcon = novelsShelf?.querySelector('.material-icons-outlined');
      return {
        imgCount: shelfImgs.length,
        missingNoReferrer,
        novelsHeaderIconText: novelsHeaderIcon?.textContent?.trim() ?? '',
      };
    });
    assert.ok(coverState.imgCount > 0, 'expected dashboard shelf cover images');
    assert.equal(coverState.missingNoReferrer, 0, 'expected dashboard shelf images to set referrerpolicy="no-referrer"');
    assert.equal(coverState.novelsHeaderIconText, 'local_library', 'expected Novels shelf header icon');

    await context.close();
  });
});

test('Dashboard: stale TMDB cover photo recovers from TMDB details when stored poster 404s', async () => {
  await withDistServer(async (baseUrl, browser) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    const page = await context.newPage();
    let failedHits = 0;
    const okPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    await page.route('**/images/demo/poster-2.jpg', (route) => {
      failedHits += 1;
      return route.fulfill({ status: 404, body: '' });
    });
    await page.route('**/image.tmdb.org/t/p/w342/xlaY2zyzMfkhk0HSC5VUwzoZPU1.jpg', (route) =>
      route.fulfill({ status: 200, contentType: 'image/png', body: okPng }),
    );
    await page.goto(`${baseUrl}/dashboard?agent=1&lowend=1`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Jump to Play' }).click();
    await page.waitForSelector('[data-shelf="cinema-vault"]', { timeout: 10_000 });
    await page.locator('[data-shelf="cinema-vault"]').scrollIntoViewIfNeeded();

    const ok = await page
      .waitForFunction(
        () => {
          const img = document.querySelector('[data-shelf="cinema-vault"] img[alt="Demo Sunset Story"]');
          return Boolean(
            img &&
              img.getAttribute('src')?.includes('xlaY2zyzMfkhk0HSC5VUwzoZPU1.jpg') &&
              img.complete &&
              img.naturalWidth > 0,
          );
        },
        null,
        { timeout: 10_000 },
      )
      .then(() => true)
      .catch(() => false);
    const diag = await page.evaluate(() => {
      const shelf = document.querySelector('[data-shelf="cinema-vault"]');
      const img = shelf?.querySelector('img[alt="Demo Sunset Story"]');
      return {
        src: img?.getAttribute('src') ?? null,
        complete: img?.complete ?? null,
        naturalWidth: img?.naturalWidth ?? null,
        text: shelf?.textContent?.slice(0, 120) ?? '',
      };
    });
    assert.ok(
      ok,
      `expected Cinema Vault card to recover fresh TMDB cover after 404 (hits=${failedHits}): ${JSON.stringify(diag)}`,
    );

    await context.close();
  });
});

test('Cinema & Anime: hover details appear and Anime Continue Watching excludes finished series', async () => {
  await withDistServer(async (baseUrl, browser) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    // Cinema hover details popover.
    await page.goto(`${baseUrl}/cinema?agent=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Trending Now', { timeout: 10_000 });
    const cinemaCard = page.locator('button[aria-label^="Details for "]').first();
    await cinemaCard.hover();
    await page.waitForTimeout(360);
    // Scope to the popover: the hero billboard prints a TMDB score too, so an
    // unscoped `.first()` passed even when the popover never opened.
    const preview = page.locator('[data-testid="cinema-hover-preview"]').first();
    const popoverVisible = await preview.isVisible();
    const matchVisible = popoverVisible && (await preview.locator('text=/TMDB [0-9]+[.][0-9]/').isVisible());
    assert.ok(matchVisible, 'expected Cinema hover details popover with the TMDB score on desktop hover');

    // Anime Continue Watching excludes watched/finished anime and shows 280x200 landscape cards.
    await page.goto(`${baseUrl}/anime?agent=1&lowend=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Continue Watching', { timeout: 10_000 });
    await page.waitForSelector('text=Trending This Week', { timeout: 10_000 });

    const continueSectionText = await page.evaluate(() => {
      const headings = [...document.querySelectorAll('div')];
      const cw = headings.find((el) => el.textContent?.trim() === 'Continue Watching');
      const section = cw?.closest('div[style*="margin-bottom: 40px"]');
      return section?.textContent ?? '';
    });
    assert.ok(continueSectionText.includes('Demo Anime Adventure'), `expected ongoing anime in Continue Watching, got: ${continueSectionText}`);
    assert.ok(continueSectionText.includes('EP 5/12'), `expected EP 5/12 badge on Continue Watching card, got: ${continueSectionText}`);
    assert.ok(!continueSectionText.includes('Demo Finished Quest'), `completed anime must not appear in Continue Watching: ${continueSectionText}`);

    const animeCard = page.locator('[data-animex-card="poster"]').first();
    await animeCard.scrollIntoViewIfNeeded();
    await animeCard.hover();
    await page.waitForSelector('text=Watch / More Info', { timeout: 5_000 });
    const watchHintVisible = await page.locator('text=Watch / More Info').isVisible();
    assert.ok(watchHintVisible, 'expected Anime hover details popover with Watch / More Info on desktop hover');

    await context.close();
  });
});

test('Cinema: Top 10 shows 1-10 at 2:3 aspect, hover preview allows wheel scroll, and header has no bottom hairline', async () => {
  await withDistServer(async (baseUrl, browser) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();

    await page.goto(`${baseUrl}/cinema?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('text=Top 10 in the Philippines', { timeout: 10_000 });

    const topTenCheck = await page.evaluate(() => {
      const heading = [...document.querySelectorAll('h3')].find((el) =>
        el.textContent?.includes('Top 10 in the Philippines'),
      );
      const section = heading?.closest('section');
      if (!section) return null;
      const scroller = section.querySelector('.no-scrollbar');
      const cards = [...section.querySelectorAll('button[aria-label^="Details for "]')];
      const ranks = [...section.querySelectorAll('div[aria-hidden="true"]')]
        .map((el) => el.textContent?.trim() ?? '')
        .filter((t) => /^\d+$/.test(t));
      const firstRect = cards[0]?.getBoundingClientRect();
      const scrollerStyle = scroller ? window.getComputedStyle(scroller) : null;
      return {
        cardCount: cards.length,
        ranks,
        width: firstRect ? Math.round(firstRect.width) : 0,
        height: firstRect ? Math.round(firstRect.height) : 0,
        overflowY: scrollerStyle?.overflowY ?? '',
      };
    });

    assert.ok(topTenCheck, 'expected Top 10 in the Philippines section');
    assert.deepEqual(
      topTenCheck.ranks,
      ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'],
      `expected consecutive ranks 1..10, got ${JSON.stringify(topTenCheck.ranks)}`,
    );
    assert.equal(topTenCheck.cardCount, 10, `expected 10 cards in Top 10, got ${topTenCheck.cardCount}`);
    const aspect = topTenCheck.width / Math.max(1, topTenCheck.height);
    assert.ok(
      aspect >= 0.6 && aspect <= 0.72,
      `expected ~2:3 poster aspect ratio for Top 10 card, got ${topTenCheck.width}x${topTenCheck.height} (${aspect.toFixed(2)})`,
    );
    assert.equal(topTenCheck.overflowY, 'hidden', 'expected horizontal row scroller to lock overflowY: hidden');

    // Hover a card until the hover preview opens, then wheel-scroll over the preview.
    const firstCard = page.locator('button[aria-label^="Details for "]').first();
    await firstCard.scrollIntoViewIfNeeded();
    await firstCard.hover();
    const preview = page.locator('[data-testid="cinema-hover-preview"]').first();
    await preview.waitFor({ state: 'visible', timeout: 5_000 });
    const previewBox = await preview.boundingBox();
    assert.ok(previewBox, 'expected visible hover preview bounding box');

    const beforeScrollTop = await page.evaluate(() => {
      const scroller = [...document.querySelectorAll('.no-scrollbar')].find(
        (el) => window.getComputedStyle(el).overflowY === 'auto' && el.scrollHeight > el.clientHeight,
      );
      return scroller ? scroller.scrollTop : -1;
    });
    assert.ok(beforeScrollTop >= 0, 'expected Cinema page vertical scroll container');

    await page.mouse.move(previewBox.x + previewBox.width / 2, previewBox.y + previewBox.height / 2);
    await page.mouse.wheel(0, 260);
    await page.waitForTimeout(150);

    const afterState = await page.evaluate(() => {
      const scroller = [...document.querySelectorAll('.no-scrollbar')].find(
        (el) => window.getComputedStyle(el).overflowY === 'auto' && el.scrollHeight > el.clientHeight,
      );
      const header = document.querySelector('header');
      const headerStyle = header ? window.getComputedStyle(header) : null;
      return {
        scrollTop: scroller ? scroller.scrollTop : -1,
        borderBottomWidth: headerStyle?.borderBottomWidth ?? '',
        previewStillOpen: Boolean(document.querySelector('[data-testid="cinema-hover-preview"]')),
      };
    });

    assert.ok(
      afterState.scrollTop > beforeScrollTop,
      `expected wheel scroll over hover preview to scroll page (${beforeScrollTop} -> ${afterState.scrollTop})`,
    );
    assert.equal(afterState.previewStillOpen, false, 'expected wheel scroll to dismiss hover preview');
    assert.equal(afterState.borderBottomWidth, '0px', `expected no header bottom hairline when scrolled, got ${afterState.borderBottomWidth}`);

    // Line-mode wheel (Firefox deltaMode === 1) should scale lines into pixels.
    await firstCard.scrollIntoViewIfNeeded();
    await firstCard.hover();
    await preview.waitFor({ state: 'visible', timeout: 5_000 });
    const lineDeltaScroll = await page.evaluate(() => {
      const scroller = [...document.querySelectorAll('.no-scrollbar')].find(
        (el) => window.getComputedStyle(el).overflowY === 'auto' && el.scrollHeight > el.clientHeight,
      );
      const pop = document.querySelector('[data-testid="cinema-hover-preview"]');
      if (!scroller || !pop) return -1;
      const start = scroller.scrollTop;
      pop.dispatchEvent(new WheelEvent('wheel', { deltaY: 3, deltaMode: 1, bubbles: true }));
      return scroller.scrollTop - start;
    });
    assert.ok(
      lineDeltaScroll >= 80,
      `expected line-mode wheel (deltaMode=1, deltaY=3) to scroll >= 80px, got ${lineDeltaScroll}`,
    );

    // Browse tab: Type pills must not clip or collide with the Filters button below.
    await page.goto(`${baseUrl}/cinema?browse=collection-movies&agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button[aria-label="Filters"]', { timeout: 10_000 });
    const browseGap = await page.evaluate(() => {
      const moviesPill = [...document.querySelectorAll('button[aria-pressed]')].find(
        (el) => el.textContent?.trim() === 'Movies',
      );
      const filtersBtn = document.querySelector('button[aria-label="Filters"]');
      if (!moviesPill || !filtersBtn) return null;
      const pr = moviesPill.getBoundingClientRect();
      const fr = filtersBtn.getBoundingClientRect();
      const row = moviesPill.parentElement;
      const rr = row?.getBoundingClientRect();
      return {
        gap: Math.round(fr.top - pr.bottom),
        pillClippedBottom: rr ? pr.bottom > rr.bottom : true,
      };
    });
    assert.ok(browseGap, 'expected Movies pill and Filters button on Browse tab');
    assert.ok(browseGap.gap >= 10, `expected >= 10px gap between Type pills and Filters button, got ${browseGap.gap}px`);
    assert.equal(browseGap.pillClippedBottom, false, 'expected Type pill bottom border not clipped by scroller');

    await context.close();
  });
});

test('Cinema: billboard and poster cards fall back when primary TMDB cover fails', async () => {
  await withDistServer(async (baseUrl, browser) => {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 }, serviceWorkers: 'block' });
    const page = await context.newPage();

    // Fail the first hero backdrop (/xJHokMbljvjADYdit5fK5VQsXEG.jpg or any w780/w300 backdrop)
    // and Dune's w342/w185 poster so both billboard and poster card must fall back.
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=',
      'base64',
    );
    await page.route('https://image.tmdb.org/**', async (route) => {
      const url = route.request().url();
      if (url.includes('/t/p/w780/') || url.includes('/t/p/w300/')) {
        // Fail backdrop requests for the billboard, allow Dune's backdrop fallback for the poster card.
        if (url.includes('eZ239CUp1d6OryZEBPnO2n87gMG')) {
          await route.fulfill({ status: 200, contentType: 'image/png', body: tinyPng });
          return;
        }
        await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
        return;
      }
      if (url.includes('6izwz7rsy95ARzTR3poZ8H6c5pp')) {
        await route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'image/png', body: tinyPng });
    });

    await page.goto(`${baseUrl}/cinema?agent=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('button[aria-label^="Details for "]', { timeout: 15_000 });

    await page.waitForFunction(
      () => {
        const heroImg = document.querySelector('img[fetchpriority="high"]');
        const duneImg = document.querySelector('button[aria-label="Details for Dune: Part Two"] img');
        return Boolean(
          heroImg &&
            heroImg.complete &&
            heroImg.naturalWidth > 0 &&
            duneImg &&
            duneImg.complete &&
            duneImg.naturalWidth > 0,
        );
      },
      null,
      { timeout: 10_000 },
    );

    const srcs = await page.evaluate(() => ({
      hero: document.querySelector('img[fetchpriority="high"]')?.getAttribute('src') ?? '',
      dune: document.querySelector('button[aria-label="Details for Dune: Part Two"] img')?.getAttribute('src') ?? '',
    }));
    assert.ok(
      srcs.hero.includes('/t/p/w500/') || srcs.hero.includes('/t/p/w342/') || srcs.hero.includes('/t/p/w185/'),
      `expected billboard to fall back to poster image, got ${srcs.hero}`,
    );
    assert.ok(
      srcs.dune.includes('eZ239CUp1d6OryZEBPnO2n87gMG'),
      `expected Dune poster card to fall back to backdrop image, got ${srcs.dune}`,
    );

    await context.close();
  });
});
