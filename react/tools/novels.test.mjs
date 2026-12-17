// End-to-end browser verification for the Novels section (browse, search, detail, reader, progress, and guest guard).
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
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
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
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByText('CONTINUE READING').waitFor({ timeout: 10_000 });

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
