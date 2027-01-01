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

test('Novels: production CSP allows live Divine Dao Library and drops the retired reader proxy', async () => {
  assert.ok(PROD_CSP.includes('connect-src'), 'firebase.json must define a connect-src CSP directive');
  assert.ok(PROD_CSP.includes('https://www.divinedaolibrary.com'), 'DDL must stay allowed');
  assert.ok(PROD_CSP.includes('https://everglow-1c6db.web.app'), 'HTML proxy origin must be allowed');
  assert.equal(PROD_CSP.includes('r.jina.ai'), false, 'retired reader proxy should not stay in CSP');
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
      const resp = await fetch(
        'https://www.divinedaolibrary.com/wp-json/wp/v2/fcn_story?per_page=1&_fields=id,slug,title',
        { headers: { Accept: 'application/json' } },
      );
      return { ok: resp.ok, status: resp.status };
    });
    const violations = await page.evaluate(() => window.__cspViolations);
    assert.deepEqual(violations, [], `Production CSP blocked DDL: ${JSON.stringify(violations)}`);
    assert.equal(results.ok, true, `DDL fetch failed: ${JSON.stringify(results)}`);
    await context.close();
  });
});

test('Novels: NovelFull detail and chapters load through our HTML proxy, not the reader proxy', async () => {
  const storyUrl = 'https://novelfull.net/return-of-the-mount-hua-sect.html';
  const chaptersUrl = 'https://novelfull.net/ajax-chapter-option?novelId=5220';
  const chapterUrl = 'https://novelfull.net/return-of-the-mount-hua-sect/chapter-1-first.html';
  const storyHtml = `<!doctype html><html><head><title>Return of the Mount Hua Sect - NovelFull</title>
    <meta property="og:image" content="https://novelfull.net/uploads/thumbs/mount.jpg"></head><body>
    <div class="m-info"><div class="g-tit"><h3 class="tit">Return of the Mount Hua Sect</h3></div>
      <div class="m-imgtxt"><div class="pic"><img src="/uploads/thumbs/mount.jpg"></div>
        <div class="txt">
          <div class="item"><a href="/author/Biga">Biga</a></div>
          <div class="item"><a href="/genre/Action">Action</a><a href="/genre/Fantasy">Fantasy</a></div>
          <div class="item"><span title="Status"></span><div class="right"><span class="s1 s2"><a href="/latest-release-novel">OnGoing</a></span></div></div>
        </div></div>
      <div class="m-desc hasmore"><h1 class="tit">Return of the Mount Hua Sect</h1>
        <div class="txt"><div class="inner" id="novel-summary-inner"><p>The 13th disciple of the Mount Hua Sect.</p></div></div></div>
    </div>
    <div class="m-newest2" data-novel-id="5220" data-total-chapters="3">
      <ul class="ul-list5" id="idData">
        <li><a href="/return-of-the-mount-hua-sect/chapter-1-first.html" class="con" title="Chapter 1: First"><span class="chapter-text">Chapter 1: First</span></a></li>
        <li><a href="/return-of-the-mount-hua-sect/chapter-2-second.html" class="con" title="Chapter 2: Second"><span class="chapter-text">Chapter 2: Second</span></a></li>
        <li><a href="/return-of-the-mount-hua-sect/chapter-3-third.html" class="con" title="Chapter 3: Third"><span class="chapter-text">Chapter 3: Third</span></a></li>
      </ul>
    </div></body></html>`;
  const chaptersHtml = `<select><option value="/return-of-the-mount-hua-sect/chapter-1-first.html">Chapter 1: First</option>
    <option value="/return-of-the-mount-hua-sect/chapter-2-second.html">Chapter 2: Second</option>
    <option value="/return-of-the-mount-hua-sect/chapter-3-third.html">Chapter 3: Third</option></select>`;
  const chapterHtml = `<!doctype html><html><head><title>Chapter 1: First - NovelFull</title></head><body>
    <div id="chapter" class="m-read"><div class="top"><h2 class="tit">Return of the Mount Hua Sect</h2>
      <h1 class="chapter"><span class="chapter-title"><span class="chapter-heading-text">Chapter 1: First</span></span></h1></div>
      <div id="chapter-content" class="chapter-c">
        <p>Chung Myung climbed the Mount Hua Sect steps at dawn and felt the cold mountain wind cut through his robe.</p>
        <p>He remembered the promise he made to the Plum Blossom Sword Saint before the last door opened.</p>
        <script>window.ads = 1;</script>
      </div></div></body></html>`;
  const searchUrl = 'https://novelfull.net/search?keyword=mount%20hua';
  const mostPopularUrl = 'https://novelfull.net/most-popular';
  const searchHtml = `<!doctype html><html><body><div class="li-row"><div class="li"><div class="con">
    <div class="pic"><a href="/completed-story.html"><img src="/uploads/thumbs/completed.jpg"></a></div>
    <div class="txt"><h3 class="tit"><a href="/completed-story.html">The Completed Story</a></h3>
      <div class="desc"><div class="item"><a href="/genre/Fantasy">Fantasy</a></div>
      <div class="item"><a class="chapter" href="/completed-story/chapter-1498-end.html" title="1498 Chapters"><span class="s2">Full</span><span class="s1">1498 Chapters</span></a></div></div>
    </div></div></div></div></body></html>`;

  await withDistServer(async (baseUrl, browser) => {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const pageErrors = [];
    const proxiedTargets = [];
    let readerProxyCalls = 0;
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    await page.route('**/r.jina.ai/**', async (route) => {
      readerProxyCalls += 1;
      await route.fulfill({ status: 401, contentType: 'text/plain', body: 'AuthenticationRequiredError' });
    });
    await page.route('**divinedaolibrary.com/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    });
    await page.route('**/api/v2/proxyFetchHtml**', async (route) => {
      const target = new URL(route.request().url()).searchParams.get('url') ?? '';
      proxiedTargets.push(target);
      let body = '';
      if (target === storyUrl) body = storyHtml;
      else if (target === chaptersUrl) body = chaptersHtml;
      else if (target === chapterUrl) body = chapterHtml;
      else if (target === searchUrl) body = searchHtml;
      else if (target === mostPopularUrl) body = '<html><body></body></html>';
      if (!body) {
        await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body });
    });

    await page.goto(`${baseUrl}/novels/detail?key=nf:return-of-the-mount-hua-sect&agent=khentsgdz&live=1&hud=0`, {
      waitUntil: 'domcontentloaded',
    });
    await page.getByRole('heading', { name: 'Return of the Mount Hua Sect' }).waitFor({ timeout: 10_000 });
    await page.getByText('The 13th disciple of the Mount Hua Sect.').waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: /Chapter 1: First/ }).waitFor({ timeout: 10_000 });
    assert.equal(await page.getByText('3 chapters').isVisible(), true);
    assert.equal(await page.getByText(/reader proxy paused/i).count(), 0);
    await page.getByRole('button', { name: /Chapter 1: First/ }).click();
    await page.getByText('Chung Myung climbed the Mount Hua Sect steps at dawn').waitFor({ timeout: 10_000 });
    assert.equal(readerProxyCalls, 0, 'NovelFull must not call r.jina.ai');
    assert.ok(proxiedTargets.includes(storyUrl), `expected story page fetch, got ${JSON.stringify(proxiedTargets)}`);
    assert.ok(proxiedTargets.includes(chaptersUrl), `expected chapter list fetch, got ${JSON.stringify(proxiedTargets)}`);
    assert.ok(proxiedTargets.includes(chapterUrl), `expected chapter text fetch, got ${JSON.stringify(proxiedTargets)}`);

    // A live-style NF list row puts "Full" and "1498 Chapters" in adjacent spans with no space.
    await page.goto(`${baseUrl}/novels?tab=search&q=mount%20hua&agent=khentsgdz&live=1&hud=0`, {
      waitUntil: 'domcontentloaded',
    });
    await page.getByRole('button', { name: 'The Completed Story' }).first().waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: 'The Completed Story' }).first().click();
    await page.getByRole('heading', { name: 'The Completed Story' }).waitFor({ timeout: 10_000 });
    await page.getByText('Completed', { exact: true }).waitFor({ timeout: 10_000 });
    assert.ok(proxiedTargets.includes(searchUrl), `expected search fetch, got ${JSON.stringify(proxiedTargets)}`);
    assert.deepEqual(pageErrors, []);
    await context.close();
  });
});

test('Novels: FreeWebNovel list, detail, and chapter load through our HTML proxy', async () => {
  const nfPopularUrl = 'https://novelfull.net/most-popular';
  const fwnPopularUrl = 'https://freewebnovel.com/sort/most-popular';
  const fwnDetailUrl = 'https://freewebnovel.com/novel/free-mirror-story';
  const fwnChapterUrl = 'https://freewebnovel.com/novel/free-mirror-story/chapter-1';
  const fwnListHtml = `<!doctype html><html><body><div class="li-row"><div class="li"><div class="con">
    <div class="pic"><a href="/novel/free-mirror-story"><img src="/files/article/image/0/1/1s.jpg"></a></div>
    <div class="txt"><h3 class="tit"><a href="/novel/free-mirror-story">Free Mirror Story</a></h3>
      <div class="desc"><div class="item"><a href="/genre/Fantasy">Fantasy</a></div>
      <div class="item"><a class="chapter" href="/novel/free-mirror-story/chapter-12"><span class="s2">Full</span><span class="s1">120 Chapters</span></a></div></div>
    </div></div></div></div></body></html>`;
  const fwnDetailHtml = `<!doctype html><html><head><title>Free Mirror Story</title></head><body>
    <div class="m-info"><div class="g-tit"><h3 class="tit">Free Mirror Story</h3></div>
      <div class="m-imgtxt"><div class="pic"><img src="/files/article/image/0/1/1s.jpg"></div>
        <div class="txt">
          <div class="item"><span title="Author"></span><div class="right"><a href="/author/Writer">Writer</a></div></div>
          <div class="item"><span title="Genre"></span><div class="right"><a href="/genre/Fantasy">Fantasy</a></div></div>
          <div class="item"><span title="Status"></span><div class="right"><span class="s1 s2">Completed</span></div></div>
        </div></div>
      <div class="m-desc"><h1 class="tit">Free Mirror Story</h1>
        <div class="txt"><div class="inner"><p>A quiet mirror story.</p></div></div></div>
    </div>
    <div class="main" id="indexListPage" data-total-chapters="2"><div class="m-newest2">
      <ul class="ul-list5" id="idData">
        <li><a href="/novel/free-mirror-story/chapter-1" class="con" title="Chapter 1: Start">Chapter 1: Start</a></li>
        <li><a href="/novel/free-mirror-story/chapter-2" class="con" title="Chapter 2: Next">Chapter 2: Next</a></li>
      </ul></div></div></body></html>`;
  const fwnChapterHtml = `<!doctype html><html><head><title>Chapter 1: Start - Free Web Novel</title></head><body>
    <div class="top"><span class="chapter">Chapter 1: Start</span></div>
    <div class="txt"><div id="article">
      <p>Mirra stepped through the quiet gate and heard the old bell answer from the far tower.</p>
      <p>She carried the folded letter close and kept walking until the lanterns faded behind her.</p>
      <div class="reader-ad-skip">Ad</div>
    </div></div></body></html>`;

  await withDistServer(async (baseUrl, browser) => {
    const context = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await context.newPage();
    const pageErrors = [];
    const proxiedTargets = [];
    let readerProxyCalls = 0;
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    await page.route('**/r.jina.ai/**', async (route) => {
      readerProxyCalls += 1;
      await route.fulfill({ status: 401, contentType: 'text/plain', body: 'AuthenticationRequiredError' });
    });
    await page.route('**divinedaolibrary.com/**', async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    });
    await page.route('**/api/v2/proxyFetchHtml**', async (route) => {
      const target = new URL(route.request().url()).searchParams.get('url') ?? '';
      proxiedTargets.push(target);
      let body = '';
      if (target === nfPopularUrl) body = '<html><body></body></html>';
      else if (target === fwnPopularUrl) body = fwnListHtml;
      else if (target === fwnDetailUrl) body = fwnDetailHtml;
      else if (target === fwnChapterUrl) body = fwnChapterHtml;
      if (!body) {
        await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body });
    });

    await page.goto(`${baseUrl}/novels?agent=khentsgdz&live=1&hud=0`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Free Mirror Story').first().waitFor({ timeout: 10_000 });
    assert.equal(await page.getByText('120 chapters').first().isVisible(), true);
    assert.equal(readerProxyCalls, 0);

    await page.goto(`${baseUrl}/novels/detail?key=fwn:free-mirror-story&agent=khentsgdz&live=1&hud=0`, {
      waitUntil: 'domcontentloaded',
    });
    await page.getByRole('heading', { name: 'Free Mirror Story' }).waitFor({ timeout: 10_000 });
    await page.getByText('by Writer').waitFor({ timeout: 10_000 });
    await page.getByText('A quiet mirror story.').waitFor({ timeout: 10_000 });
    await page.getByText('Completed', { exact: true }).waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: /Chapter 1: Start/ }).waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: /Chapter 1: Start/ }).click();
    await page.getByText('Mirra stepped through the quiet gate').waitFor({ timeout: 10_000 });
    assert.equal(readerProxyCalls, 0, 'FreeWebNovel must not call r.jina.ai');
    assert.ok(proxiedTargets.includes(fwnPopularUrl), `expected FWN popular fetch, got ${JSON.stringify(proxiedTargets)}`);
    assert.ok(proxiedTargets.includes(fwnDetailUrl), `expected FWN detail fetch, got ${JSON.stringify(proxiedTargets)}`);
    assert.ok(proxiedTargets.includes(fwnChapterUrl), `expected FWN chapter fetch, got ${JSON.stringify(proxiedTargets)}`);
    assert.deepEqual(pageErrors, []);
    await context.close();
  });
});
