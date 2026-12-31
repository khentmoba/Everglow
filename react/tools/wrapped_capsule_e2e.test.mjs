// End-to-end browser verification for Memory Capsule (/capsule) and expanded 2026 Wrapped (/wrapped).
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

test('Memory Capsule E2E: default year, week picker, partner recap, edit/delete, memories, monthly picks, Q&A, chat import, Wrapped, guest guard', async () => {
  const srv = await serveDist();
  let browser;
  const errors = [];
  try {
    browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--mute-audio', '--no-sandbox'] });
    const ctx = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));

    const expectedDefaultYear = Math.min(2027, Math.max(2026, new Date().getFullYear()));
    await page.goto(`${srv.url}/capsule?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.getByText('Memory Capsule').waitFor({ timeout: 10_000 });
    await page.getByRole('button', { name: String(expectedDefaultYear), pressed: true }).waitFor({ timeout: 8_000 });

    await page.goto(`${srv.url}/capsule?year=2026&agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.getByText('Memory Capsule').waitFor({ timeout: 10_000 });
    const dateInput = page.getByLabel('Pick a week date');
    await dateInput.waitFor({ timeout: 8_000 });

    await dateInput.fill('2026-03-16');
    await page.getByText('Clair wrote this week').waitFor({ timeout: 8_000 });
    await page
      .getByText('Slow Sunday coffee date and picking out three movies for next weekend.')
      .first()
      .waitFor({ timeout: 8_000 });

    await page.getByRole('button', { name: 'Next week' }).click();
    await page.waitForFunction(() => document.querySelector('input[type="date"]')?.value === '2026-03-23');
    await page.getByRole('button', { name: 'Previous week' }).click();
    await page.waitForFunction(() => document.querySelector('input[type="date"]')?.value === '2026-03-16');
    await page.getByText('Clair wrote this week').waitFor({ timeout: 8_000 });

    await page.getByPlaceholder('One little thing you never want to forget from this week…').fill('Late-night ramen after rain.');
    await page.getByRole('button', { name: 'Save Weekly Recap' }).click();
    await page.getByText('Saved in 2026 (3)').waitFor({ timeout: 8_000 });
    await page.getByRole('button', { name: 'Update Weekly Recap' }).waitFor({ timeout: 8_000 });

    await page.getByPlaceholder('One little thing you never want to forget from this week…').fill('Late-night ramen after rain, edited.');
    await page.getByRole('button', { name: 'Update Weekly Recap' }).click();
    await page.getByText('Late-night ramen after rain, edited.').first().waitFor({ timeout: 8_000 });
    await page.getByText('Saved in 2026 (3)').waitFor({ timeout: 8_000 });

    await page.getByPlaceholder('One little thing you never want to forget from this week…').fill('Unsaved draft');
    await page.getByRole('button', { name: 'Edit recap for 2026-W12' }).click();
    await page.waitForFunction(
      () => document.querySelector('textarea')?.value === 'Late-night ramen after rain, edited.',
    );

    await page.getByRole('tab', { name: 'Year in Memories' }).click();
    await page.getByText('2026 in Memories').waitFor({ timeout: 8_000 });
    await page.getByText('Late-night ramen after rain, edited.').waitFor({ timeout: 8_000 });
    await page.getByText('Stayed up past midnight trading playlists.').waitFor({ timeout: 8_000 });
    await page.getByText('Rainy evening ramen and harbor lights.').waitFor({ timeout: 8_000 });

    await page.getByRole('tab', { name: 'Sunday Recap' }).click();
    await page.getByLabel('Pick a week date').fill('2026-03-16');
    await page.getByRole('button', { name: 'Update Weekly Recap' }).waitFor({ timeout: 8_000 });
    await page.getByRole('button', { name: 'Delete recap for 2026-W12' }).click();
    await page.getByText('Delete this recap?').waitFor({ timeout: 8_000 });
    await page.getByRole('button', { name: 'Confirm delete' }).click();
    await page.getByText('Saved in 2026 (2)').waitFor({ timeout: 8_000 });
    await page.getByRole('button', { name: 'Save Weekly Recap' }).waitFor({ timeout: 8_000 });
    assert.equal(await page.getByText('Late-night ramen after rain, edited.').count(), 0);

    await page.getByRole('tab', { name: 'Monthly Picks' }).click();
    await page.getByPlaceholder('Track name').fill('Starlight Drive');
    await page.getByRole('button', { name: /Save .* Picks/ }).click();
    await page.getByText(/Last edited by\s*Khent/).waitFor({ timeout: 8_000 });

    await page.getByRole('tab', { name: 'Motchi Q&A' }).click();
    await page.getByText("Motchi's Q1 Check-In").waitFor({ timeout: 8_000 });
    await page.getByRole('button', { name: 'Save My Q1 Answers' }).click();
    await page.getByText('Saved Q1 2026 Motchi Q&A!').waitFor({ timeout: 8_000 });

    await page.getByRole('tab', { name: 'Chat Import' }).click();
    const messengerSample = JSON.stringify({
      participants: [{ name: 'Khent' }, { name: 'Clair' }],
      messages: [
        { sender_name: 'Khent', timestamp_ms: new Date(2026, 1, 14, 22, 10).getTime(), content: 'Happy Valentines' },
        { sender_name: 'Clair', timestamp_ms: new Date(2026, 1, 14, 22, 12).getTime(), content: 'Love you' },
        { sender_name: 'Khent', timestamp_ms: new Date(2026, 8, 26, 23, 5).getTime(), content: 'Happy anniversary' },
      ],
    });
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: 'message_1.json',
      mimeType: 'application/json',
      buffer: Buffer.from(messengerSample, 'utf8'),
    });
    await page.getByText('Detected MESSENGER · 3 total messages').waitFor({ timeout: 8_000 });
    await page.getByRole('button', { name: 'Save 2026 Chat Stats' }).click();
    await page.getByText('Saved Chat Imports (2026)').waitFor({ timeout: 8_000 });

    await page.goto(`${srv.url}/wrapped?agent=1&hud=0`, { waitUntil: 'networkidle' });
    await page.getByRole('tab', { name: /Dates, Games & Doodles/ }).click();
    await page.getByText('Table Tennis Scoreboard').waitFor({ timeout: 8_000 });
    await page.getByRole('tab', { name: /Capsule Highlights/ }).click();
    await page.getByText('Songs of the Month').waitFor({ timeout: 8_000 });
    await page
      .getByText('Cozy rainy Sunday coffee and a three-movie marathon under one blanket.')
      .first()
      .waitFor({ timeout: 8_000 });
    await page.getByRole('button', { name: 'Open 2026 in Memories' }).click();
    await page.getByText('2026 in Memories').waitFor({ timeout: 10_000 });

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

test('Memory Capsule E2E: Monthly Picks warns before replacing a partner edit', async () => {
  const srv = await serveDist();
  let browser;
  const errors = [];
  try {
    browser = await chromium.launch({ executablePath: findChrome(), headless: true, args: ['--mute-audio', '--no-sandbox'] });
    const ctx = await browser.newContext({ viewport: { width: 430, height: 932 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));

    await page.goto(`${srv.url}/capsule?year=2026&agent=clair&hud=0`, { waitUntil: 'networkidle' });
    await page.getByText('Memory Capsule').waitFor({ timeout: 10_000 });
    await page.getByRole('tab', { name: 'Monthly Picks' }).click();
    await page.getByRole('button', { name: /^Feb/ }).click();
    await page.getByText(/Last edited by\s*Khent/).waitFor({ timeout: 8_000 });

    await page.getByPlaceholder('Track name').fill("Clair's Night Song");
    await page.getByRole('button', { name: 'Save February Picks' }).click();
    await page.getByRole('alert').waitFor({ timeout: 8_000 });
    await page.getByText("Saving will replace Khent's picks for February.").waitFor({ timeout: 8_000 });
    await page.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Save February Picks' }).waitFor({ timeout: 8_000 });

    await page.getByRole('button', { name: 'Save February Picks' }).click();
    await page.getByRole('button', { name: "Replace Khent's February Picks" }).click();
    await page.getByText(/Last edited by\s*Clair/).waitFor({ timeout: 8_000 });

    assert.deepEqual(errors, [], `Unexpected page errors: ${errors.join('; ')}`);
  } finally {
    if (browser) await browser.close();
    await srv.close();
  }
});
