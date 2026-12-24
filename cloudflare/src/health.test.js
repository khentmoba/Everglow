import assert from 'node:assert/strict';
import test from 'node:test';

import {
  StreamHealth,
  createHealthClient,
  formatCanaryMessage,
  runScheduledCanary,
} from './health.js';

function fakeState() {
  const store = new Map();
  return {
    store,
    storage: {
      async get(key) {
        return store.get(key);
      },
      async put(key, value) {
        store.set(key, value);
      },
    },
  };
}

function fakeNamespace(handler) {
  return {
    idFromName: (name) => name,
    get: () => ({ fetch: handler }),
  };
}

test('StreamHealth records provider health and exposes it through /status', async () => {
  const state = fakeState();
  const health = new StreamHealth(state, { CDN_STAMP_KEY: 'k' });
  const post = (body) =>
    health.fetch(
      new Request('https://health.everglow.internal/health', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  assert.equal((await post({ provider: 'vega', ok: false, ms: 50 })).status, 200);
  assert.equal((await post({ provider: 'vega', ok: false, ms: 60 })).status, 200);
  const status = await (
    await health.fetch(new Request('https://health.everglow.internal/status'))
  ).json();
  assert.ok(status.providers.vega.openUntil > Date.now(), 'two failures open the circuit');
  assert.equal(status.providers.vega.fail, 2);

  assert.equal((await post({ provider: 'vega', ok: true, ms: 40 })).status, 200);
  const after = await (
    await health.fetch(new Request('https://health.everglow.internal/status'))
  ).json();
  assert.equal(after.providers.vega.openUntil, 0);
  assert.equal(after.providers.vega.ok, 1);

  const bad = await health.fetch(
    new Request('https://health.everglow.internal/health', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: '' }),
    }),
  );
  assert.equal(bad.status, 400);
});

test('formatCanaryMessage lists failing cases and a recovery message', () => {
  const result = {
    ok: false,
    passed: 3,
    total: 4,
    cases: [
      { name: 'movie 603', ok: true },
      { name: 'tv 1399 s1e1', ok: false, error: 'cinema: no playable stream' },
    ],
  };
  const failing = formatCanaryMessage(result);
  assert.match(failing, /3\/4/);
  assert.match(failing, /tv 1399 s1e1: cinema: no playable stream/);
  assert.match(formatCanaryMessage(result, { recovered: true }), /recovered: 3\/4/);
});

test('runScheduledCanary posts a Discord alert on failure and a recovery message', async () => {
  const realFetch = globalThis.fetch;
  const alerts = [];
  try {
    globalThis.fetch = async (url, init) => {
      alerts.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) });
      return new Response(null, { status: 204 });
    };
    const failingPayload = {
      result: {
        ok: false,
        passed: 3,
        total: 4,
        cases: [{ name: 'movie 1003596', ok: false, error: 'cinema: no playable stream' }],
      },
      shouldAlert: true,
      recovered: false,
    };
    const env = {
      DISCORD_WEBHOOK_URL: 'https://discord.test/hook',
      STREAM_HEALTH: fakeNamespace(async () => new Response(JSON.stringify(failingPayload), { status: 200 })),
    };
    const out = await runScheduledCanary(env);
    assert.equal(out.shouldAlert, true);
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].url, 'https://discord.test/hook');
    assert.match(alerts[0].body.content, /Everglow canary failing/);
    assert.match(alerts[0].body.content, /movie 1003596/);

    const recoveredPayload = {
      result: { ok: true, passed: 4, total: 4, cases: [] },
      shouldAlert: false,
      recovered: true,
    };
    env.STREAM_HEALTH = fakeNamespace(async () => new Response(JSON.stringify(recoveredPayload), { status: 200 }));
    await runScheduledCanary(env);
    assert.equal(alerts.length, 2);
    assert.match(alerts[1].body.content, /Everglow canary recovered/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('createHealthClient snapshots and records through the Durable Object binding', async () => {
  const calls = [];
  const env = {
    STREAM_HEALTH: fakeNamespace(async (url, init) => {
      calls.push({ url: String(url), method: init?.method });
      if (String(url).endsWith('/status')) {
        return new Response(JSON.stringify({ providers: { vega: { ok: 1 } }, statuses: { vega: 'available' } }));
      }
      return new Response(JSON.stringify({ ok: true }));
    }),
  };
  const client = createHealthClient(env, null);
  const snap = await client.snapshot();
  assert.deepEqual(snap.statuses, { vega: 'available' });
  await client.record('vega', true, 120);
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url.split('/').pop()}`),
    ['GET status', 'POST health'],
  );
});
