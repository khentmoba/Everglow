import assert from 'node:assert/strict';
import test from 'node:test';

import {
  StreamHealth,
  buildCanaryDiscordPayload,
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

test('buildCanaryDiscordPayload renders an alarm panel and an all-clear panel', () => {
  const failing = {
    at: 1766600000000,
    ok: false,
    passed: 3,
    total: 4,
    cases: [
      { name: 'movie 1003596', ok: true },
      { name: 'movie 603', ok: true },
      { name: 'tv 1399 s1e1', ok: false, error: 'cinema: no playable stream' },
      { name: 'anime 21 ep1', ok: true },
    ],
  };
  const alarm = buildCanaryDiscordPayload(failing, { event: true });
  const embed = alarm.embeds[0];
  assert.match(alarm.content, /ALARM TRIGGERED\*\* · 3\/4 zones/);
  assert.equal(embed.color, 0xed4245);
  assert.equal(embed.title, '🚨 ALARM ACTIVE');
  assert.match(embed.description, /^```\n/);
  assert.match(embed.description, /STATUS  : ALARM ACTIVE/);
  assert.match(embed.description, /TRIPPED : 03/);
  assert.match(embed.description, /ZONES   : 3\/4   \[###-\]/);
  assert.match(embed.description, /03 TV 1399 S1E1\s+FAIL/);
  assert.match(embed.description, /-> cinema: no playable stream/);
  assert.equal(embed.footer.text, 'Last sweep · 30-min auto-check');
  assert.equal(embed.timestamp, new Date(failing.at).toISOString());
  assert.deepEqual(alarm.allowed_mentions, { parse: [] });

  const clear = buildCanaryDiscordPayload({ ...failing, ok: true, passed: 4, cases: [] }, {
    recovered: true,
    event: true,
  });
  assert.match(clear.content, /ALARM CLEARED\*\* · 4\/4 zones/);
  assert.equal(clear.embeds[0].color, 0x23a55a);
  assert.equal(clear.embeds[0].title, '✅ ALARM CLEARED');
  assert.match(clear.embeds[0].description, /TRIPPED : NONE/);
  assert.match(clear.embeds[0].description, /ZONES   : 4\/4   \[####\]/);
});

test('runScheduledCanary posts an alarm panel on failure and edits it in place on quiet sweeps', async () => {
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
      panelMessageId: null,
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
      alerts.push({
        url: String(url),
        method: init?.method || 'GET',
        body: JSON.parse(String(init?.body || '{}')),
      });
      return new Response(JSON.stringify({ id: 'panel-1' }), { status: 200 });
    };
    const out = await runScheduledCanary(env);
    assert.equal(out.shouldAlert, true);
    assert.deepEqual(
      stubCalls.filter((c) => c.includes('/canary')),
      ['POST /canary/prepare', 'POST /canary/case', 'POST /canary/finish'],
    );
    assert.equal(alerts.length, 2);
    const discordAlert = alerts.find((a) => a.url.startsWith('https://discord.test/hook'));
    const t3Alert = alerts.find((a) => a.url === 'https://t3.test/hook');
    assert.equal(discordAlert.method, 'POST');
    assert.equal(discordAlert.url, 'https://discord.test/hook?wait=true');
    assert.match(discordAlert.body.content, /ALARM TRIGGERED/);
    assert.equal(discordAlert.body.embeds[0].color, 0xed4245);
    assert.match(discordAlert.body.embeds[0].description, /MOVIE 1003596\s+FAIL/);
    assert.ok(t3Alert, 'T3 webhook triggered on failure');
    assert.equal(t3Alert.body.event, 'canary.failing');
    assert.deepEqual(t3Alert.body.failed, [
      { name: 'movie 1003596', error: 'cinema: no playable stream' },
    ]);
    assert.ok(stubCalls.includes('POST /discord-panel'), 'panel message id saved');
    assert.ok(stubCalls.includes('POST /alerted'), 'alert time recorded after webhook succeeds');

    stubCalls.length = 0;
    globalThis.fetch = async () => new Response('down', { status: 503 });
    await runScheduledCanary(env);
    assert.ok(!stubCalls.includes('POST /alerted'), 'failed webhook does not start the 6h cooldown');

    const quietPayload = {
      result: failingPayload.result,
      shouldAlert: false,
      recovered: false,
      panelMessageId: 'panel-1',
    };
    env.STREAM_HEALTH = fakeNamespace(async (url, init) => {
      const path = new URL(String(url)).pathname;
      stubCalls.push(`${init?.method || 'GET'} ${path}`);
      if (path === '/canary/finish') return new Response(JSON.stringify(quietPayload), { status: 200 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const quietAlerts = [];
    globalThis.fetch = async (url, init) => {
      quietAlerts.push({ url: String(url), method: init?.method, body: JSON.parse(String(init?.body || '{}')) });
      return new Response(JSON.stringify({ id: 'panel-1' }), { status: 200 });
    };
    await runScheduledCanary(env);
    assert.equal(quietAlerts.length, 1);
    assert.equal(quietAlerts[0].method, 'PATCH');
    assert.equal(quietAlerts[0].url, 'https://discord.test/hook/messages/panel-1?wait=true');
    assert.match(quietAlerts[0].body.content, /ALARM ACTIVE/);
    assert.ok(!stubCalls.includes('POST /alerted'), 'quiet sweeps do not reset the alert cooldown');
    assert.ok(!stubCalls.includes('POST /discord-panel'), 'unchanged panel id is not rewritten');

    stubCalls.length = 0;
    const transientAlerts = [];
    globalThis.fetch = async (url, init) => {
      transientAlerts.push({ url: String(url), method: init?.method });
      return new Response('unavailable', { status: 503 });
    };
    await runScheduledCanary(env);
    assert.deepEqual(
      transientAlerts.map((a) => a.method),
      ['PATCH'],
      'transient edit failure does not post a duplicate panel',
    );
    assert.ok(!stubCalls.includes('POST /discord-panel'), 'stale panel id is kept on transient failure');

    stubCalls.length = 0;
    const staleAlerts = [];
    globalThis.fetch = async (url, init) => {
      staleAlerts.push({ url: String(url), method: init?.method });
      return init?.method === 'PATCH'
        ? new Response('gone', { status: 404 })
        : new Response(JSON.stringify({ id: 'panel-2' }), { status: 200 });
    };
    await runScheduledCanary(env);
    assert.deepEqual(
      staleAlerts.map((a) => a.method),
      ['PATCH', 'POST'],
      'missing panel message recreates a fresh one',
    );
    assert.ok(stubCalls.includes('POST /discord-panel'), 'new panel message id saved');

    const recoveredPayload = {
      result: { ok: true, passed: 4, total: 4, cases: [] },
      shouldAlert: false,
      recovered: true,
      panelMessageId: 'panel-2',
    };
    env.STREAM_HEALTH = fakeNamespace(async (url) => {
      const path = new URL(String(url)).pathname;
      if (path === '/canary/finish') return new Response(JSON.stringify(recoveredPayload), { status: 200 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const recoveredAlerts = [];
    globalThis.fetch = async (url, init) => {
      recoveredAlerts.push({ url: String(url), method: init?.method, body: JSON.parse(String(init?.body || '{}')) });
      return new Response(JSON.stringify({ id: 'panel-3' }), { status: 200 });
    };
    await runScheduledCanary(env);
    assert.equal(recoveredAlerts.length, 1);
    assert.equal(recoveredAlerts[0].method, 'POST', 'recovery notifies with a fresh message');
    assert.equal(recoveredAlerts[0].url, 'https://discord.test/hook?wait=true');
    assert.match(recoveredAlerts[0].body.content, /ALARM CLEARED/);
    assert.equal(recoveredAlerts[0].body.embeds[0].color, 0x23a55a);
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
    { name: 'novel mount hua', ok: true },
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
  assert.equal(finFail.result.passed, 4);
  assert.equal(finFail.result.total, 5);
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
  assert.equal(finOk.result.passed, 5);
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

  const panelRes = await health.fetch(
    new Request('https://health.everglow.internal/discord-panel', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'panel-99' }),
    }),
  );
  assert.equal(panelRes.status, 200);
  assert.equal(state.store.get('discordPanelId'), 'panel-99');
  const fin = await (
    await health.fetch(
      new Request('https://health.everglow.internal/canary/finish', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ cases: [{ name: 'movie 603', ok: true }] }),
      }),
    )
  ).json();
  assert.equal(fin.panelMessageId, 'panel-99');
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

test('StreamHealth runs the novel mount hua canary case and reports blocked pages', async () => {
  const realFetch = globalThis.fetch;
  const state = fakeState();
  const health = new StreamHealth(state, { CDN_STAMP_KEY: 'k' });
  const runCase = () =>
    health.fetch(
      new Request('https://health.everglow.internal/canary/case', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ index: 4 }),
      }),
    );
  try {
    globalThis.fetch = async () =>
      new Response(
        '<html><head><title>Return of the Mount Hua Sect - NovelFull</title></head><body>' +
          '<div data-novel-id="5220">Mount Hua Sect story content. '.repeat(12) +
          '</div></body></html>',
        { status: 200 },
      );
    const okData = await (await runCase()).json();
    assert.equal(okData.result.name, 'novel mount hua');
    assert.equal(okData.result.ok, true);
    assert.equal(okData.result.server, 'novelfull');

    globalThis.fetch = async () => new Response('Just a moment', { status: 403 });
    const failData = await (await runCase()).json();
    assert.equal(failData.result.name, 'novel mount hua');
    assert.equal(failData.result.ok, false);
    assert.equal(failData.result.error, 'novel site blocked');

    const alarm = buildCanaryDiscordPayload({
      at: 1766600000000,
      ok: false,
      passed: 4,
      total: 5,
      cases: [
        { name: 'movie 1003596', ok: true },
        { name: 'movie 603', ok: true },
        { name: 'tv 1399 s1e1', ok: true },
        { name: 'anime 21 ep1', ok: true },
        failData.result,
      ],
    }, { event: true });
    assert.match(alarm.embeds[0].description, /05 NOVEL MOUNT HUA\s+FAIL/);
    assert.match(alarm.embeds[0].description, /-> novel site blocked/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
