// E2E proof for the Dec 2026 audit fixes, run against a local release build
// with fake demo data (?agent=1&hud=0). Needs Chrome (CHROME_PATH) and a built
// react/dist; skipped when either is missing so plain `node --test` stays green
// on machines without a browser.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromePath, launch, serve, sleep, stop } from '../perf/_harness.mjs';

const distDir = resolve(fileURLToPath(new URL('../../react/dist/index.html', import.meta.url)), '..');
let chromeOk = true;
try { chromePath(); } catch { chromeOk = false; }
const skip = !existsSync(join(distDir, 'index.html')) || !chromeOk;

test('logout sweeps raw katana localStorage; dashboard logo decodes async', { skip }, async () => {
  const server = await serve(distDir, 0);
  const chrome = await launch();
  const { cdp } = chrome;
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: `${base}/cinema?agent=1&hud=0` });

    const deadline = Date.now() + 15_000;
    let mounted = false;
    while (Date.now() < deadline) {
      const state = await cdp.eval(`(() => {
        const root = document.getElementById('root');
        return Boolean(root && root.childElementCount > 0 && (document.body?.innerText || '').trim().length > 0);
      })()`);
      if (state) { mounted = true; break; }
      await sleep(150);
    }
    assert.ok(mounted, 'cinema demo page did not mount');

    const result = await cdp.eval(`(async () => {
      for (const k of [
        'katana_history_v1_khent',
        'katana_history_paused_v1_khent',
        'katana_notified_alerts_v1_khent',
        'katana_last_digest_v1_khent',
        'katana_alert_prefs_v1_khent',
        'katana_user_prefs_v1_khent',
        'katana_tracker_tokens_v1_khent',
        'katana.customCategories.v1.khent',
        'katana_hidden_cats_v1_khent',
        'katana_pending_dl_queue_v1',
        'everglow_katana_home_cache_v1',
      ]) localStorage.setItem(k, 'seed');

      const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
      const findBtn = (text) => [...document.querySelectorAll('button')].find((b) =>
        (b.innerText || '').trim().toLowerCase() === text);
      const moreText = 'more' + String.fromCharCode(10) + 'expand_more';
      findBtn(moreText)?.click();
      await sleepMs(800);
      findBtn('k')?.click();
      await sleepMs(800);
      let btn = findBtn('logout');
      if (!btn) {
        findBtn(moreText)?.click();
        await sleepMs(800);
        findBtn('k')?.click();
        await sleepMs(800);
        btn = findBtn('logout');
      }
      if (!btn) return { found: false };
      btn.click();
      const waitDeadline = Date.now() + 8000;
      while (Date.now() < waitDeadline) {
        if (!localStorage.getItem('katana_history_v1_khent')) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const gone = [
        'katana_history_v1_khent', 'katana_history_paused_v1_khent',
        'katana_notified_alerts_v1_khent', 'katana_last_digest_v1_khent',
        'katana_alert_prefs_v1_khent', 'katana_user_prefs_v1_khent',
        'katana_tracker_tokens_v1_khent', 'katana.customCategories.v1.khent',
        'katana_hidden_cats_v1_khent', 'katana_pending_dl_queue_v1', 'everglow_katana_home_cache_v1',
      ].filter((k) => localStorage.getItem(k) === null);
      return { found: true, gone: gone.length };
    })()`);
    assert.equal(result.found, true, 'Logout button not found in cinema profile menu');
    assert.equal(result.gone, 11, 'not all katana localStorage keys were swept on logout');

    await cdp.send('Page.navigate', { url: `${base}/dashboard?agent=1&hud=0` });
    const dashDeadline = Date.now() + 15_000;
    let decoding = null;
    while (Date.now() < dashDeadline) {
      const value = await cdp.eval(`(() => {
        const img = document.querySelector('img[src="/images/logo.webp"]');
        return img ? img.getAttribute('decoding') : null;
      })()`);
      if (value) { decoding = value; break; }
      await sleep(200);
    }
    assert.equal(decoding, 'async', 'dashboard logo should decode async, not sync');
  } finally {
    server.closeAllConnections?.();
    server.close();
    await stop(chrome).catch(() => {});
  }
});
