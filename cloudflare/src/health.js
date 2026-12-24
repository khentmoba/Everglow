import { fetchFramextvProviderStatuses, resolveCinema, resolveEverglow } from './anime.js';
import { emptyProviderHealth, recordProviderHealth } from './reliability.js';

const CANARY_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const CANARY_BASE = 'https://everglow-stream.khentplaysmoba.workers.dev/proxyMegavidHls';
const HEALTH_ORIGIN = 'https://health.everglow.internal';

const CANARY_CASES = [
  {
    name: 'movie 1003596',
    run: (base, key, opts = {}) =>
      resolveCinema('movie', 1003596, 1, 1, base, key, {
        budgetMs: 14500,
        providerStatuses: opts.providerStatuses,
      }),
  },
  {
    name: 'movie 603',
    run: (base, key, opts = {}) =>
      resolveCinema('movie', 603, 1, 1, base, key, {
        budgetMs: 14500,
        providerStatuses: opts.providerStatuses,
      }),
  },
  {
    name: 'tv 1399 s1e1',
    run: (base, key, opts = {}) =>
      resolveCinema('tv', 1399, 1, 1, base, key, {
        budgetMs: 14500,
        providerStatuses: opts.providerStatuses,
      }),
  },
  {
    name: 'anime 21 ep1',
    run: (base, key) => resolveEverglow(21, 0, 1, 'sub', '', base, key, { budgetMs: 12000 }),
  },
];

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

async function fetchWithTimeout(url, init = {}, timeoutMs = 5000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function formatCanaryMessage(result, { recovered = false } = {}) {
  const passed = Number(result?.passed) || 0;
  const total = Number(result?.total) || 0;
  if (recovered) return `Everglow canary recovered: ${passed}/${total} cases passing.`;
  const failed = (Array.isArray(result?.cases) ? result.cases : [])
    .filter((c) => !c.ok)
    .map((c) => `- ${c.name}: ${c.error || 'failed'}`)
    .join('\n');
  const head = `Everglow canary failing: ${passed}/${total} cases passing.`;
  return (failed ? `${head}\n${failed}` : head).slice(0, 1800);
}

async function runOneCanaryCase(item, env, opts = {}) {
  const key = env?.CDN_STAMP_KEY || '';
  const startedAt = Date.now();
  try {
    const out = await item.run(CANARY_BASE, key, opts);
    return {
      name: item.name,
      ok: Boolean(out && out.src),
      ms: Date.now() - startedAt,
      server: out?.server || '',
    };
  } catch (e) {
    return {
      name: item.name,
      ok: false,
      ms: Date.now() - startedAt,
      error: e?.message || String(e),
    };
  }
}

export async function runCanaryCases(env, opts = {}) {
  const cases = [];
  for (const item of CANARY_CASES) {
    cases.push(await runOneCanaryCase(item, env, opts));
  }
  const passed = cases.filter((c) => c.ok).length;
  return {
    at: Date.now(),
    ok: passed === cases.length,
    passed,
    total: cases.length,
    cases,
  };
}

export class StreamHealth {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.health = null;
    this.serial = Promise.resolve();
    this.canarySerial = Promise.resolve();
  }

  async loadHealth() {
    if (!this.health) {
      const stored = await this.state.storage.get('providers');
      this.health = stored && typeof stored === 'object' ? stored : emptyProviderHealth();
    }
    return this.health;
  }

  serialized(fn) {
    const run = this.serial.then(fn);
    this.serial = run.catch(() => {});
    return run;
  }

  serializedCanary(fn) {
    const run = this.canarySerial.then(fn);
    this.canarySerial = run.catch(() => {});
    return run;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/status' && request.method === 'GET') {
      const providers = await this.loadHealth();
      return json({
        providers,
        statuses: (await this.state.storage.get('statuses')) || {},
        statusesAt: Number(await this.state.storage.get('statusesAt')) || 0,
        canary: (await this.state.storage.get('canary')) || null,
      });
    }
    if (url.pathname === '/health' && request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'Bad JSON' }, 400);
      }
      const provider = String(body?.provider || '').trim().toLowerCase();
      if (!provider) return json({ error: 'provider is required' }, 400);
      return this.serialized(async () => {
        const next = recordProviderHealth(
          await this.loadHealth(),
          provider,
          body.ok === true,
          body.ms,
        );
        this.health = next;
        await this.state.storage.put('providers', next);
        return json({ ok: true });
      });
    }
    if (url.pathname === '/canary/prepare' && request.method === 'POST') {
      return this.serializedCanary(async () => {
        let statuses = {};
        try {
          statuses = await fetchFramextvProviderStatuses();
          await this.state.storage.put('statuses', statuses);
          await this.state.storage.put('statusesAt', Date.now());
        } catch {
          statuses = (await this.state.storage.get('statuses')) || {};
        }
        return json({ statuses, count: CANARY_CASES.length });
      });
    }
    if (url.pathname === '/canary/case' && request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'Bad JSON' }, 400);
      }
      const index = Number(body?.index);
      const item = Number.isInteger(index) ? CANARY_CASES[index] : null;
      if (!item) return json({ error: 'Invalid canary case index' }, 400);
      const statuses =
        body?.statuses && typeof body.statuses === 'object'
          ? body.statuses
          : (await this.state.storage.get('statuses')) || {};
      const result = await runOneCanaryCase(item, this.env, { providerStatuses: statuses });
      return json({ result });
    }
    if (url.pathname === '/canary/finish' && request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        return json({ error: 'Bad JSON' }, 400);
      }
      const cases = Array.isArray(body?.cases) ? body.cases : [];
      return this.serializedCanary(async () => {
        const passed = cases.filter((c) => c && c.ok).length;
        const result = {
          at: Date.now(),
          ok: cases.length === CANARY_CASES.length && passed === cases.length,
          passed,
          total: CANARY_CASES.length,
          cases,
        };
        const prev = (await this.state.storage.get('canary')) || null;
        const wasOk = prev ? prev.ok !== false : true;
        const lastAlertAt = Number(await this.state.storage.get('canaryAlertAt')) || 0;
        const shouldAlert =
          !result.ok && (wasOk || result.at - lastAlertAt >= CANARY_ALERT_COOLDOWN_MS);
        const recovered = result.ok && Boolean(prev && prev.ok === false);
        await this.state.storage.put('canary', result);
        return json({ result, shouldAlert, recovered });
      });
    }
    if (url.pathname === '/canary' && request.method === 'POST') {
      return this.serializedCanary(async () => {
        let statuses = {};
        try {
          statuses = await fetchFramextvProviderStatuses();
          await this.state.storage.put('statuses', statuses);
          await this.state.storage.put('statusesAt', Date.now());
        } catch {
          // Keep the previous status snapshot; canary results still report playback.
          statuses = (await this.state.storage.get('statuses')) || {};
        }
        const result = await runCanaryCases(this.env, { providerStatuses: statuses });
        const prev = (await this.state.storage.get('canary')) || null;
        const wasOk = prev ? prev.ok !== false : true;
        const lastAlertAt = Number(await this.state.storage.get('canaryAlertAt')) || 0;
        const shouldAlert =
          !result.ok && (wasOk || result.at - lastAlertAt >= CANARY_ALERT_COOLDOWN_MS);
        const recovered = result.ok && Boolean(prev && prev.ok === false);
        await this.state.storage.put('canary', result);
        return json({ result, shouldAlert, recovered });
      });
    }
    if (url.pathname === '/alerted' && request.method === 'POST') {
      let body;
      try {
        body = await request.json();
      } catch {
        body = {};
      }
      const at = Number(body?.at) || Date.now();
      return this.serializedCanary(async () => {
        const prev = Number(await this.state.storage.get('canaryAlertAt')) || 0;
        if (at > prev) await this.state.storage.put('canaryAlertAt', at);
        return json({ ok: true });
      });
    }
    return json({ error: 'Not found' }, 404);
  }
}

function getHealthStub(env) {
  const ns = env?.STREAM_HEALTH;
  if (!ns || typeof ns.idFromName !== 'function' || typeof ns.get !== 'function') return null;
  let id;
  try {
    id = ns.idFromName('global');
  } catch {
    return null;
  }
  try {
    return ns.get(id, { locationHint: 'apac' });
  } catch {
    try {
      return ns.get(id);
    } catch {
      return null;
    }
  }
}

export function createHealthClient(env, ctx) {
  const stub = getHealthStub(env);
  if (!stub) return null;
  const call = async (path, init, timeoutMs) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await stub.fetch(`${HEALTH_ORIGIN}${path}`, { ...init, signal: ctrl.signal });
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    async snapshot() {
      try {
        const res = await call('/status', { method: 'GET' }, 500);
        if (!res || !res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    },
    record(provider, ok, ms) {
      const pending = call(
        '/health',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider, ok: ok === true, ms }),
        },
        1500,
      )
        .then((res) => {
          try {
            res?.body?.cancel?.();
          } catch {}
        })
        .catch(() => {});
      if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(pending);
      return pending;
    },
  };
}

export async function getHealthStatus(env) {
  const stub = getHealthStub(env);
  if (!stub) return { providers: {}, statuses: {}, statusesAt: 0, canary: null };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1200);
  try {
    const res = await stub.fetch(`${HEALTH_ORIGIN}/status`, {
      method: 'GET',
      signal: ctrl.signal,
    });
    if (!res || !res.ok) return { providers: {}, statuses: {}, statusesAt: 0, canary: null };
    return await res.json();
  } catch {
    return { providers: {}, statuses: {}, statusesAt: 0, canary: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function postDiscordAlert(env, content) {
  const url = String(env?.DISCORD_WEBHOOK_URL || '').trim();
  if (!url) {
    console.warn('[canary] DISCORD_WEBHOOK_URL not configured; alert not sent');
    return false;
  }
  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      },
      6000,
    );
    if (!res.ok) {
      console.warn(`[canary] Discord webhook returned ${res.status}`);
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[canary] Discord alert failed:', e?.message || e);
    return false;
  }
}

export async function postCanaryWebhook(env, result) {
  const url = String(env?.T3_CANARY_WEBHOOK_URL || '').trim();
  if (!url) return false;
  const failed = (Array.isArray(result?.cases) ? result.cases : [])
    .filter((c) => !c.ok)
    .map((c) => ({ name: c.name, error: c.error || 'failed' }));
  try {
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          event: 'canary.failing',
          at: result?.at || Date.now(),
          passed: result?.passed ?? 0,
          total: result?.total ?? 0,
          failed,
        }),
      },
      6000,
    );
    if (!res.ok) {
      console.warn(`[canary] T3 webhook returned ${res.status}`);
      return false;
    }
    return true;
  } catch (e) {
    console.warn('[canary] T3 webhook failed:', e?.message || e);
    return false;
  }
}

async function markCanaryAlerted(stub, at) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 1500);
  try {
    const res = await stub.fetch(`${HEALTH_ORIGIN}/alerted`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ at }),
      signal: ctrl.signal,
    });
    if (!res || !res.ok) console.warn(`[canary] could not record alert time: HTTP ${res ? res.status : 'none'}`);
  } catch (e) {
    console.warn('[canary] could not record alert time:', e?.message || e);
  } finally {
    clearTimeout(timer);
  }
}

async function stubJson(stub, path, body, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await stub.fetch(`${HEALTH_ORIGIN}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res || !res.ok) return { ok: false, status: res ? res.status : 'none', data: null };
    return { ok: true, status: res.status, data: await res.json() };
  } finally {
    clearTimeout(timer);
  }
}

export async function runScheduledCanary(env) {
  const stub = getHealthStub(env);
  if (!stub) {
    console.warn('[canary] STREAM_HEALTH binding unavailable');
    return null;
  }
  try {
    const prep = await stubJson(stub, '/canary/prepare', {}, 15_000);
    if (!prep.ok || !prep.data) {
      console.warn(`[canary] prepare failed: HTTP ${prep.status}`);
      return null;
    }
    const statuses = prep.data.statuses || {};
    const count = Number.isInteger(prep.data.count) ? prep.data.count : CANARY_CASES.length;
    const cases = [];
    // Run each case in its own Durable Object invocation so all 4 do not share
    // one 50-subrequest Worker/DO budget (which tripped tv 1399 & anime 21).
    for (let index = 0; index < count; index++) {
      const startedAt = Date.now();
      try {
        const res = await stubJson(stub, '/canary/case', { index, statuses }, 25_000);
        if (res.ok && res.data?.result) {
          cases.push(res.data.result);
        } else {
          cases.push({
            name: CANARY_CASES[index]?.name || `case ${index}`,
            ok: false,
            ms: Date.now() - startedAt,
            error: `canary case failed: HTTP ${res.status}`,
          });
        }
      } catch (e) {
        cases.push({
          name: CANARY_CASES[index]?.name || `case ${index}`,
          ok: false,
          ms: Date.now() - startedAt,
          error: e?.message || String(e),
        });
      }
    }
    const fin = await stubJson(stub, '/canary/finish', { cases }, 10_000);
    if (!fin.ok || !fin.data) {
      console.warn(`[canary] finish failed: HTTP ${fin.status}`);
      return null;
    }
    const payload = fin.data;
    const result = payload?.result;
    if (!result) return null;
    if (payload.shouldAlert) {
      const [sent, t3Sent] = await Promise.all([
        postDiscordAlert(env, formatCanaryMessage(result)),
        postCanaryWebhook(env, result),
      ]);
      if (sent || t3Sent) await markCanaryAlerted(stub, result.at);
    } else if (payload.recovered) {
      await postDiscordAlert(env, formatCanaryMessage(result, { recovered: true }));
    } else if (!result.ok) {
      console.warn(`[canary] ${formatCanaryMessage(result)}`);
    }
    return payload;
  } catch (e) {
    console.warn('[canary] scheduled run failed:', e?.message || e);
    return null;
  }
}
