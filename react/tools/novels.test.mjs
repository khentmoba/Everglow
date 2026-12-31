// End-to-end browser verification for the Novels section (browse, search, detail, reader, progress, and guest guard).
import assert from 'node:assert/strict';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { extname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const FIREBASE_JSON = fileURLToPath(new URL('../../firebase.json', import.meta.url));
const PROD_CSP =
  JSON.parse(readFileSync(FIREBASE_JSON, 'utf8'))
    .hosting?.headers?.find((h) => h.source === '**')
    ?.headers?.find((h) => h.key === 'Content-Security-Policy')?.value ?? '';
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

async function withDistServer(fn) {
  const server = await new Promise((done) => {
    const s = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      let file = join(DIST, path);
      if (!existsSync(file) || !statSync(file).isFile()) file = join(DIST, 'index.html');
      res.writeHead(200, {
        'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
        ...(PROD_CSP ? { 'Content-Security-Policy': PROD_CSP } : {}),
      });
      createReadStream(file).pipe(res);
    });
    s.listen(0, '127.0.0.1', () => done(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true, executablePath: findChrome(), args: ['--mute-audio', '--no-sandbox'] });
  try {
    await fn(baseUrl, browser);
  } finally {
    await browser.close();
    server.close();
  }
}

test('Novels: browse, open detail, read chapters, search, keep progress, and guard cinema-only guests', async () => {
  await withDistServer(async (baseUrl, browser) => {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    await page.goto(`${baseUrl}/novels?agent=khentsgdz&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Latest updates').waitFor({ timeout: 15_000 });
    assert.equal(await page.getByText(/Paste URL|Import by link|Add a story by link/i).count(), 0);

    // Couple user sees Novels in the section switcher menu.
    await page.getByLabel('Switch section').click();
    assert.equal(await page.getByRole('button', { name: 'Novels', exact: true }).isVisible(), true);
    await page.getByLabel('Switch section').click();

    // Open a novel, toggle chapter order, read Chapter 1, customize theme, advance to Chapter 2, and open the chapter drawer.
    await page.getByRole('button', { name: 'The Lantern Keeper' }).first().click();
    await page.getByText('Start reading').waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: /Oldest first/ }).click();
    assert.match((await page.getByRole('button', { name: /Chapter \d+:/ }).first().textContent()) ?? '', /Chapter 24:/);
    await page.getByRole('button', { name: /Latest first/ }).click();
    assert.match((await page.getByRole('button', { name: /Chapter \d+:/ }).first().textContent()) ?? '', /Chapter 1:/);
    await page.getByText('Start reading').click();
    await page.getByText(/Chapter 1 of 24/).waitFor({ timeout: 10_000 });

    await page.getByLabel('Text size').click();
    await page.getByRole('dialog', { name: 'Reading settings' }).waitFor({ timeout: 5_000 });
    const sepiaBtn = page.getByRole('button', { name: /Sepia/ });
    const serifBtn = page.getByRole('button', { name: 'Serif' });
    await sepiaBtn.click();
    await serifBtn.click();
    assert.equal(await sepiaBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(await serifBtn.getAttribute('aria-pressed'), 'true');
    await page.getByLabel('Close settings').click();

    await page.getByRole('button', { name: /Next chapter/ }).click();
    await page.getByText(/Chapter 2 of 24/).waitFor({ timeout: 10_000 });

    // Scroll partway down Chapter 2 so progress is saved, then confirm resume restores scroll position.
    const scrolledTo = await page.evaluate(() => {
      const article = document.querySelector('article');
      let node = article?.parentElement;
      while (node && node.scrollHeight <= node.clientHeight + 24) node = node.parentElement;
      if (!node) return 0;
      const target = Math.round((node.scrollHeight - node.clientHeight) * 0.45);
      node.scrollTop = target;
      node.dispatchEvent(new Event('scroll'));
      return target;
    });
    if (scrolledTo > 24) {
      // Tap prose to ensure chrome is visible if downward scroll hid it.
      const backBtn = page.getByRole('button', { name: 'Back' });
      const topBarHidden = await backBtn.evaluate((el) => getComputedStyle(el.closest('div')).pointerEvents === 'none');
      if (topBarHidden) await page.locator('article p').first().click({ force: true });
    }

    await page.getByRole('button', { name: 'Chapters' }).click();
    await page.getByRole('dialog', { name: 'Chapter list' }).waitFor({ timeout: 5_000 });
    await page.getByLabel('Find a chapter').fill('2');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.getByRole('dialog', { name: 'Chapter list' }).isVisible(), true);
    assert.equal(await page.getByText(/Chapter 2 of 24/).isVisible(), true);
    await page.getByRole('button', { name: 'Close chapters' }).click();

    // Return to Novels home and verify Continue Reading restores Chapter 2 and scroll position.
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByText(/Continue chapter 2/).waitFor({ timeout: 10_000 });
    assert.match((await page.getByText(/Left off at Chapter 2/).first().textContent()) ?? '', /%/);
    await page.goBack();
    await page.getByText('CONTINUE READING').waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: /Continue reading/i }).click();
    await page.getByText(/Chapter 2 of 24/).waitFor({ timeout: 10_000 });
    if (scrolledTo > 24) {
      await page.waitForFunction(() => {
        const article = document.querySelector('article');
        let node = article?.parentElement;
        while (node && node.scrollHeight <= node.clientHeight + 24) node = node.parentElement;
        return Boolean(node && node.scrollTop > 10);
      }, null, { timeout: 5_000 });
    }

    // Reader shows where we left off and returns there in one tap after reading another chapter.
    await page.getByRole('button', { name: 'Go to next chapter' }).click();
    await page.getByText(/Chapter 3 of 24/).waitFor({ timeout: 10_000 });
    const leftOffBtn = page.getByRole('button', { name: /Return to where you left off/ }).first();
    await leftOffBtn.waitFor({ timeout: 5_000 });
    assert.match((await leftOffBtn.textContent()) ?? '', /Ch\. 2/);
    // Start scrolling the peeked chapter, then immediately resume before its debounced save fires.
    await page.evaluate(() => {
      const article = document.querySelector('article');
      let node = article?.parentElement;
      while (node && node.scrollHeight <= node.clientHeight + 24) node = node.parentElement;
      if (node) {
        node.scrollTop = 8;
        node.dispatchEvent(new Event('scroll'));
      }
    });
    await leftOffBtn.click();
    await page.getByText(/Chapter 2 of 24/).waitFor({ timeout: 10_000 });
    if (scrolledTo > 24) {
      await page.waitForFunction(() => {
        const article = document.querySelector('article');
        let node = article?.parentElement;
        while (node && node.scrollHeight <= node.clientHeight + 24) node = node.parentElement;
        return Boolean(node && node.scrollTop > 10);
      }, null, { timeout: 5_000 });
    }
    await page.getByRole('button', { name: 'Chapters' }).click();
    await page.getByRole('dialog', { name: 'Chapter list' }).waitFor({ timeout: 5_000 });
    assert.equal((await page.getByText(/Left off · \d+%/).count()) > 0, true);
    await page.getByRole('button', { name: 'Close chapters' }).click();

    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByText('CONTINUE READING').waitFor({ timeout: 10_000 });
    assert.equal(await page.getByText('Ch. 2 · 45%').first().isVisible(), true);

    await page.getByLabel('Search', { exact: true }).click();
    assert.equal(await page.getByText(/Paste URL|Import by link|Add a story by link/i).count(), 0);
    await page.getByLabel('Search novels').fill('lantern');
    await page.getByRole('button', { name: 'The Lantern Keeper' }).first().waitFor({ timeout: 10_000 });

    await page.getByLabel('Reading').click();
    await page.getByText('Currently reading').waitFor({ timeout: 10_000 });

    await page.getByLabel('Shelf').click();
    await page.getByText('Stories we keep').waitFor({ timeout: 10_000 });

    // Dashboard shows Novels as the fifth media shelf alongside Cinema, Anime, Books, and Mangacelestia.
    await page.goto(`${baseUrl}/dashboard?agent=khentsgdz&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'Jump to Play' }).click();
    const novelsShelf = page.locator('[data-shelf="novels"]');
    await novelsShelf.waitFor({ state: 'attached', timeout: 15_000 });
    await novelsShelf.scrollIntoViewIfNeeded();
    assert.equal(await novelsShelf.isVisible(), true);

    // Cinema-only guest does not see Novels in the section menu.
    await page.goto(`${baseUrl}/cinema?agent=breyan&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.getByLabel('Switch section').waitFor({ timeout: 10_000 });
    await page.getByLabel('Switch section').click();
    assert.equal(await page.getByRole('button', { name: 'Novels' }).count(), 0);

    assert.deepEqual(pageErrors, []);
    await context.close();
  });
});

test('Novels: advancing from the bottom of a chapter lands at the top of the next chapter', async () => {
  await withDistServer(async (baseUrl, browser) => {
    const context = await browser.newContext({ viewport: { width: 430, height: 667 } });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(String(e)));

    const getScrollInfo = () =>
      page.evaluate(() => {
        const article = document.querySelector('article');
        let node = article?.parentElement;
        while (node && node.scrollHeight <= node.clientHeight + 24) node = node.parentElement;
        if (!node) return { found: false, scrollTop: -1, maxScroll: 0 };
        return {
          found: true,
          scrollTop: node.scrollTop,
          maxScroll: node.scrollHeight - node.clientHeight,
        };
      });

    const scrollToBottom = () =>
      page.evaluate(() => {
        const article = document.querySelector('article');
        let node = article?.parentElement;
        while (node && node.scrollHeight <= node.clientHeight + 24) node = node.parentElement;
        if (!node) return 0;
        const max = node.scrollHeight - node.clientHeight;
        node.scrollTop = max;
        node.dispatchEvent(new Event('scroll'));
        return node.scrollTop;
      });

    await page.goto(`${baseUrl}/novels?agent=khentsgdz&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Latest updates').waitFor({ timeout: 15_000 });
    await page.getByRole('button', { name: 'The Lantern Keeper' }).first().click();
    await page.getByText('Start reading').waitFor({ timeout: 10_000 });
    await page.getByText('Start reading').click();
    await page.getByText(/Chapter 1 of 24/).waitFor({ timeout: 10_000 });

    // Wait for Chapter 2 prefetch to populate the local cache, then scroll to the bottom of Chapter 1.
    await page.waitForTimeout(200);
    const ch1Bottom = await scrollToBottom();
    assert.ok(ch1Bottom > 100, `expected Chapter 1 to be scrollable, got scrollTop=${ch1Bottom}`);

    await page.getByRole('button', { name: 'Next chapter', exact: true }).click();
    await page.getByText(/Chapter 2 of 24/).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(250);
    const ch2AfterNext = await getScrollInfo();
    assert.equal(ch2AfterNext.scrollTop, 0, `expected Chapter 2 to open at top, got scrollTop=${ch2AfterNext.scrollTop}`);

    // Real-world case: prefetched Chapter 3 is shorter than Chapter 2, so swapping DOM clamps scrollTop
    // and fires a scroll event before requestAnimationFrame.
    await page.evaluate(() => {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.includes('novel_text_v1:ddl:demo-1::ddl:demo-1#3')) {
          const parsed = JSON.parse(localStorage.getItem(k) || '{}');
          if (Array.isArray(parsed.paragraphs)) {
            parsed.paragraphs = parsed.paragraphs.slice(0, 5);
            localStorage.setItem(k, JSON.stringify(parsed));
          }
        }
      }
    });
    const ch2Bottom = await scrollToBottom();
    assert.ok(ch2Bottom > 100, `expected Chapter 2 to be scrollable, got scrollTop=${ch2Bottom}`);

    await page.getByRole('button', { name: 'Next chapter', exact: true }).click();
    await page.getByText(/Chapter 3 of 24/).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(250);
    const ch3AfterNext = await getScrollInfo();
    assert.equal(ch3AfterNext.scrollTop, 0, `expected shorter prefetched Chapter 3 to open at top, got scrollTop=${ch3AfterNext.scrollTop}`);

    assert.deepEqual(pageErrors, []);
    await context.close();
  });
});

test('Novels: production CSP allows live Divine Dao Library and NovelFull (Return of the Mount Hua Sect)', async (t) => {
  assert.ok(PROD_CSP.includes('connect-src'), 'firebase.json must define a connect-src CSP directive');
  await withDistServer(async (baseUrl, browser) => {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(() => {
      window.__cspViolations = [];
      document.addEventListener('securitypolicyviolation', (e) => {
        window.__cspViolations.push({ directive: e.effectiveDirective, blockedURI: e.blockedURI });
      });
    });

    const results = await page.evaluate(async () => {
      const fetchText = async (url, headers = { Accept: 'text/plain' }) => {
        const resp = await fetch(url, { headers });
        const text = resp.ok ? await resp.text() : '';
        return { ok: resp.ok, status: resp.status, text };
      };

      const ddl = await fetchText(
        'https://www.divinedaolibrary.com/wp-json/wp/v2/fcn_story?per_page=1&_fields=id,slug,title',
        { Accept: 'application/json' },
      );

      // Search NovelFull for "return of mount hua sect", load full chapter list, and read Chapter 1.
      const search = await fetchText('https://r.jina.ai/https://novelfull.net/search?keyword=return+of+mount+hua+sect');
      const slugMatch = /\(https:\/\/novelfull\.net\/([a-z0-9-]+)\.html(?:\s+"[^"]*")?\)/.exec(search.text);
      const slug = slugMatch ? slugMatch[1] : '';

      let novelId = '';
      let chapterCount = 0;
      let chapter1Path = '';
      let chapter1Text = '';

      if (slug) {
        const bookHtml = await fetchText(`https://r.jina.ai/https://novelfull.net/${slug}.html`, {
          Accept: 'text/plain',
          'X-Return-Format': 'html',
        });
        novelId = /data-novel-id="(\d+)"/.exec(bookHtml.text)?.[1] ?? '';
        if (novelId) {
          const opts = await fetchText(
            `https://r.jina.ai/https://novelfull.net/ajax-chapter-option?novelId=${novelId}`,
            { Accept: 'text/plain', 'X-Return-Format': 'html' },
          );
          const matches = [...opts.text.matchAll(/<option[^>]*value="([^"]+)"[^>]*>([^<]+)<\/option>/gi)];
          chapterCount = matches.length;
          const ch1 = matches.find((m) => /chapter\s+1\b/i.test(m[2])) ?? matches[0];
          chapter1Path = ch1 ? ch1[1].replace(/^\/+/, '') : '';
          if (chapter1Path) {
            const chResp = await fetchText(`https://r.jina.ai/https://novelfull.net/${chapter1Path}`);
            chapter1Text = chResp.text;
          }
        }
      }

      return {
        ddlOk: ddl.ok,
        searchOk: search.ok,
        searchStatus: search.status,
        slug,
        novelId,
        chapterCount,
        chapter1Path,
        chapter1Len: chapter1Text.length,
        hasProse: /Mount Hua Sect/i.test(chapter1Text) && /Chung Myung/i.test(chapter1Text),
      };
    });

    const violations = await page.evaluate(() => window.__cspViolations);
    assert.deepEqual(violations, [], `Production CSP blocked novel sources: ${JSON.stringify(violations)}`);
    assert.equal(results.ddlOk, true, `DDL fetch failed: ${JSON.stringify(results)}`);
    if (!results.searchOk && [401, 403, 429, 451, 502, 503, 504].includes(results.searchStatus)) {
      await context.close();
      t.skip(`NovelFull via r.jina.ai returned HTTP ${results.searchStatus} on this IP (CSP still allowed it)`);
      return;
    }
    assert.equal(results.searchOk, true, `NovelFull search failed: ${JSON.stringify(results)}`);
    assert.equal(results.slug, 'return-of-the-mount-hua-sect', `Expected Return of the Mount Hua Sect slug: ${JSON.stringify(results)}`);
    assert.ok(results.chapterCount > 1000, `Expected >1000 chapters, got ${results.chapterCount}`);
    assert.equal(results.hasProse, true, `Expected readable Mount Hua Sect Chapter 1 prose: ${JSON.stringify(results)}`);
    await context.close();
  });
});
