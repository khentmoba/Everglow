import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, serve, sleep, stop } from './perf/_harness.mjs';

const distDir = process.argv[2] || 'react/dist';
const filterArg = process.argv[3]?.trim() || '';

if (resolve(distDir) === resolve('react/dist')) {
  execFileSync(process.execPath, [fileURLToPath(new URL('../react/tools/check_dist.mjs', import.meta.url))], {
    stdio: 'inherit',
  });
}

const source = readFileSync(new URL('../react/src/core/agent/agentMode.ts', import.meta.url), 'utf8');
const aliasesBlock = source.split('routeAliases: {')[1].split('} as Record')[0];
const aliasEntries = [...aliasesBlock.matchAll(/('[^']+'|\w+)\s*:\s*'([^']+)'/g)].map((m) => [
  m[1].replace(/^'|'$/g, ''),
  m[2],
]);
const aliasMap = new Map(aliasEntries);
const allRoutes = ['/', ...new Set(aliasEntries.map(([, r]) => r))];
assert.ok(allRoutes.length > 1, 'No agent routes found in agentMode.ts');

let targetRoutes = allRoutes;
if (filterArg) {
  const mapped = aliasMap.get(filterArg.toLowerCase());
  const normalized = filterArg.startsWith('/') ? filterArg : `/${filterArg}`;
  if (mapped) targetRoutes = [mapped];
  else if (allRoutes.includes(normalized)) targetRoutes = [normalized];
  else throw new Error(`Unknown agent route/alias "${filterArg}". Known aliases: ${[...aliasMap.keys()].join(', ')}`);
}

const CONCURRENCY = Math.min(4, targetRoutes.length);

async function checkRoute(cdp, base, route, sessionId) {
  const opts = sessionId ? { sessionId } : {};
  const errors = [];
  const offEx = cdp.on('Runtime.exceptionThrown', ({ exceptionDetails }, msg) => {
    if ((msg.sessionId ?? null) !== (sessionId ?? null)) return;
    errors.push(exceptionDetails?.exception?.description || exceptionDetails?.text || 'Runtime exception');
  });
  const offBind = cdp.on('Runtime.bindingCalled', ({ name, payload }, msg) => {
    if ((msg.sessionId ?? null) !== (sessionId ?? null)) return;
    if (name === '__smokeErr') errors.push(payload || 'Unhandled runtime error');
  });
  let state;
  try {
    await cdp.send('Page.navigate', { url: `${base}${route}${route.includes('?') ? '&' : '?'}agent=1` }, opts);

    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      state = await cdp.eval(`(() => {
        const root = document.getElementById('root');
        const text = (document.body?.innerText || '').trim();
        return {
          children: root?.childElementCount ?? 0,
          textLen: text.length,
          path: location.pathname,
          hasError: text.includes('Something went wrong') || text.includes('Not ported yet'),
        };
      })()`, opts);
      if (state.children > 0 && state.textLen > 0) break;
      await sleep(100);
    }
    const expectedPath = route.split('?')[0];
    assert.ok(state?.children > 0 && state?.textLen > 0, `${route}: React app did not mount`);
    assert.equal(state.hasError, false, `${route}: rendered fallback/error screen`);
    assert.equal(state.path, expectedPath, `${route}: navigated unexpectedly to ${state.path}`);
    await sleep(500);
    assert.equal(errors.length, 0, `${route}: unexpected runtime errors: ${errors.join('; ')}`);
  } finally {
    offEx();
    offBind();
  }
  console.log(`${route} -> ok (${state.path})`);
}

async function initSession(cdp, sessionId) {
  const opts = sessionId ? { sessionId } : {};
  await cdp.send('Page.enable', {}, opts);
  await cdp.send('Runtime.enable', {}, opts);
  await cdp.send('Runtime.addBinding', { name: '__smokeErr' }, opts).catch(() => {});
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      window.addEventListener('error', (e) => window.__smokeErr?.(String(e.message || e.error || 'error')));
      window.addEventListener('unhandledrejection', (e) => window.__smokeErr?.(String(e.reason || 'unhandledrejection')));
    })();`,
  }, opts);
}

let firstError = null;
const server = await serve(distDir, 0);
const chrome = await launch();
try {
  const base = `http://127.0.0.1:${server.address().port}`;
  const { cdp } = chrome;
  await initSession(cdp, null);

  const sessions = [null];
  const extraTargets = [];
  for (let i = 1; i < CONCURRENCY; i++) {
    const created = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const targetId = created.result.targetId;
    extraTargets.push(targetId);
    const attached = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const sid = attached.result.sessionId;
    await initSession(cdp, sid);
    sessions.push(sid);
  }

  let nextIdx = 0;
  try {
    await Promise.all(
      sessions.map(async (sid) => {
        while (!firstError) {
          const idx = nextIdx++;
          if (idx >= targetRoutes.length) break;
          try {
            await checkRoute(cdp, base, targetRoutes[idx], sid);
          } catch (err) {
            if (!firstError) firstError = err;
            break;
          }
        }
      }),
    );
    if (firstError) throw firstError;
  } finally {
    for (const targetId of extraTargets) {
      await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    }
  }
} finally {
  server.closeAllConnections?.();
  server.close();
  await stop(chrome).catch((stopErr) => {
    if (!firstError) throw stopErr;
    console.warn(`[agent_smoke] cleanup warning after route failure: ${stopErr.message}`);
  });
}
