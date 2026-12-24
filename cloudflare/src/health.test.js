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

test('runScheduledCanary posts a Discord alert on failure and records the alert only after success', async () => {
  const realFetch = globalThis.fetch;
  const alerts = [];
  try {
    const stubCalls = [];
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
      T3_CANARY_WEBHOOK_URL: 'https://t3.test/hook',
      STREAM_HEALTH: fakeNamespace(async (url, init) => {
        const path = new URL(String(url)).pathname;
        stubCalls.push(`${init?.method || 'GET'} ${path}`);
        if (path === '/canary/prepare') {
          return new Response(JSON.stringify({ statuses: {}, count: 1 }), { status: 200 });
        }
        if (path === '/canary/case') {
          return new Response(
            JSON.stringify({
              result: { name: 'movie 1003596', ok: false, error: 'cinema: no playable stream' },
            }),
            { status: 200 },
          );
        }
        if (path === '/canary/finish') {
          return new Response(JSON.stringify(failingPayload), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    };
    globalThis.fetch = async (url, init) => {
      alerts.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) });
      return new Response(null, { status: 204 });
    };
    const out = await runScheduledCanary(env);
    assert.equal(out.shouldAlert, true);
    assert.deepEqual(
      stubCalls.filter((c) => c.includes('/canary')),
      ['POST /canary/prepare', 'POST /canary/case', 'POST /canary/finish'],
    );
    assert.equal(alerts.length, 2);
    const discordAlert = alerts.find((a) => a.url === 'https://discord.test/hook');
    const t3Alert = alerts.find((a) => a.url === 'https://t3.test/hook');
    assert.ok(discordAlert, 'Discord alert sent');
    assert.match(discordAlert.body.content, /Everglow canary failing/);
    assert.match(discordAlert.body.content, /movie 1003596/);
    assert.ok(t3Alert, 'T3 webhook triggered on failure');
    assert.equal(t3Alert.body.event, 'canary.failing');
    assert.deepEqual(t3Alert.body.failed, [
      { name: 'movie 1003596', error: 'cinema: no playable stream' },
    ]);
    assert.ok(stubCalls.includes('POST /alerted'), 'alert time recorded after webhook succeeds');

    stubCalls.length = 0;
    globalThis.fetch = async () => new Response('down', { status: 503 });
    await runScheduledCanary(env);
    assert.ok(!stubCalls.includes('POST /alerted'), 'failed webhook does not start the 6h cooldown');

    const recoveredPayload = {
      result: { ok: true, passed: 4, total: 4, cases: [] },
      shouldAlert: false,
      recovered: true,
    };
    env.STREAM_HEALTH = fakeNamespace(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/canary/prepare') {
        return new Response(JSON.stringify({ statuses: {}, count: 1 }), { status: 200 });
      }
      if (path === '/canary/case') {
        return new Response(JSON.stringify({ result: { name: 'movie 1003596', ok: true } }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify(recoveredPayload), { status: 200 });
    });
    const recoveredAlerts = [];
    globalThis.fetch = async (url, init) => {
      recoveredAlerts.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) });
      return new Response(null, { status: 204 });
    };
    await runScheduledCanary(env);
    assert.equal(recoveredAlerts.length, 1);
    assert.equal(recoveredAlerts[0].url, 'https://discord.test/hook');
    assert.match(recoveredAlerts[0].body.content, /Everglow canary recovered/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('StreamHealth validates /canary/case index and computes alert/recovery in /canary/finish', async () => {
  const state = fakeState();
  const health = new StreamHealth(state, { CDN_STAMP_KEY: 'k' });
  const bad = await health.fetch(
    new Request('https://health.everglow.internal/canary/case', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ index: 99 }),
    }),
  );
  assert.equal(bad.status, 400);

  const failCases = [
    { name: 'movie 1003596', ok: true },
    { name: 'movie 603', ok: true },
    { name: 'tv 1399 s1e1', ok: false, error: 'cinema: no playable stream' },
    { name: 'anime 21 ep1', ok: true },
  ];
  const finFail = await (
    await health.fetch(
      new Request('https://health.everglow.internal/canary/finish', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cases: failCases }),
      }),
    )
  ).json();
  assert.equal(finFail.result.ok, false);
  assert.equal(finFail.result.passed, 3);
  assert.equal(finFail.shouldAlert, true);
  assert.equal(finFail.recovered, false);

  const okCases = failCases.map((c) => ({ name: c.name, ok: true }));
  const finOk = await (
    await health.fetch(
      new Request('https://health.everglow.internal/canary/finish', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cases: okCases }),
      }),
    )
  ).json();
  assert.equal(finOk.result.ok, true);
  assert.equal(finOk.result.passed, 4);
  assert.equal(finOk.shouldAlert, false);
  assert.equal(finOk.recovered, true);
});

test('StreamHealth records /alerted timestamps and preserves stored statuses when refresh fails', async () => {
  const state = fakeState();
  const health = new StreamHealth(state, { CDN_STAMP_KEY: 'k' });
  const res = await health.fetch(
    new Request('https://health.everglow.internal/alerted', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ at: 12345 }),
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(state.store.get('canaryAlertAt'), 12345);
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
