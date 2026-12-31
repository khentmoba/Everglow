// End-to-end browser verification for Memory Capsule (/capsule) and expanded 2026 Wrapped (/wrapped).
import assert from 'node:assert/strict';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), '.cache', 'ms-playwright'),
    join(homedir(), 'AppData', 'Local', 'ms-playwright'),
  ].filter(Boolean);
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const dir of readdirSync(root).filter((d) => d.startsWith('chromium')).sort().reverse()) {
      for (const rel of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-win/chrome.exe', 'chrome-win64/chrome.exe', 'chrome-headless-shell-win64/chrome-headless-shell.exe']) {
        const hit = join(root, dir, rel);
        if (existsSync(hit)) return hit;
      }
    }
  }
  return undefined;
}

function serveDist() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const urlPath = (req.url || '/').split('?')[0];
      const safe = join(DIST, urlPath === '/' ? 'index.html' : urlPath);
      const file = existsSync(safe) && statSync(safe).isFile() ? safe : join(DIST, 'index.html');
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
      createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ url: `http://127.0.0.1:${addr.port}`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

test('Memory Capsule E2E: recap, monthly picks, Q&A, chat import, and guest guard', async () => {
  const srv = await serveDist();
  let browser;
  const errors = [];
  try {
    browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--mute-audio', '--no-sandbox'] });
    const ctx = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));

    await page.goto(`${srv.url}/capsule?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.getByText('Memory Capsule').waitFor({ timeout: 10_000 });

    await page.getByPlaceholder('One little thing you never want to forget from this week…').fill('Late-night ramen after rain.');
    await page.getByRole('button', { name: 'Save Weekly Recap' }).click();
    await page.getByText('Late-night ramen after rain.').waitFor({ timeout: 8_000 });

    await page.getByRole('tab', { name: 'Monthly Picks' }).click();
    await page.getByPlaceholder('Track name').fill('Starlight Drive');
    await page.getByRole('button', { name: /Save .* Picks/ }).click();

    await page.getByRole('tab', { name: 'Motchi Q&A' }).click();
    await page.getByText("Motchi's Q1 Check-In").waitFor({ timeout: 8_000 });
    await page.getByRole('button', { name: 'Save My Q1 Answers' }).click();

    await page.getByRole('tab', { name: 'Chat Import' }).click();
    const messengerSample = JSON.stringify({
      participants: [{ name: 'Khent' }, { name: 'Clair' }],
      messages: [
        { sender_name: 'Khent', timestamp_ms: new Date(2027, 1, 14, 22, 10).getTime(), content: 'Happy Valentines' },
        { sender_name: 'Clair', timestamp_ms: new Date(2027, 1, 14, 22, 12).getTime(), content: 'Love you' },
        { sender_name: 'Khent', timestamp_ms: new Date(2027, 8, 26, 23, 5).getTime(), content: 'Happy anniversary' },
      ],
    });
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'message_1.json',
      mimeType: 'application/json',
      buffer: Buffer.from(messengerSample, 'utf8'),
    });
    await page.getByText('Detected MESSENGER · 3 total messages').waitFor({ timeout: 8_000 });
    await page.getByRole('button', { name: 'Save 2027 Chat Stats' }).click();

    await page.goto(`${srv.url}/wrapped?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.getByRole('tab', { name: /Dates, Games & Doodles/ }).click();
    await page.getByText('Table Tennis Scoreboard').waitFor({ timeout: 8_000 });
    await page.getByRole('tab', { name: /Capsule Highlights/ }).click();
    await page.getByText('Songs of the Month').waitFor({ timeout: 8_000 });

    const guestCtx = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const guestPage = await guestCtx.newPage();
    await guestPage.goto(`${srv.url}/capsule?agent=breyan&hud=0`, { waitUntil: 'networkidle' });
    await guestPage.waitForURL(/\/cinema/, { timeout: 10_000 });
    await guestCtx.close();

    assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join('; ')}`);
  } finally {
    if (browser) await browser.close();
    await srv.close();
  }
});
