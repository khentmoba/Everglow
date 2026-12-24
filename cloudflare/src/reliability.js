// Pure provider health and ordering helpers for the streaming Worker. Kept free
// of Worker-only globals so the same logic runs in tests, the Durable Object,
// and resolveCinema.

export const PROVIDER_FAILURE_THRESHOLD = 2;
export const PROVIDER_COOLDOWN_MS = 5 * 60 * 1000;

export function emptyProviderHealth() {
  return {};
}

export function recordProviderHealth(map, provider, ok, ms, now = Date.now()) {
  const key = String(provider || '').trim().toLowerCase();
  if (!key) return map || {};
  const base = map && typeof map === 'object' ? map : {};
  const prev = base[key] || {
    ok: 0,
    fail: 0,
    consecutiveFailures: 0,
    lastOkAt: 0,
    lastFailAt: 0,
    openUntil: 0,
    avgMs: 0,
    lastAt: 0,
  };
  const elapsed = Math.max(0, Math.round(Number(ms) || 0));
  const next = { ...prev, total: (prev.ok || 0) + (prev.fail || 0) + 1, lastAt: now };
  if (ok) {
    next.ok = (prev.ok || 0) + 1;
    next.consecutiveFailures = 0;
    next.lastOkAt = now;
    next.openUntil = 0;
    next.avgMs = prev.avgMs > 0 ? Math.round(prev.avgMs * 0.7 + elapsed * 0.3) : elapsed;
  } else {
    next.fail = (prev.fail || 0) + 1;
    next.consecutiveFailures = (prev.consecutiveFailures || 0) + 1;
    next.lastFailAt = now;
    if (next.consecutiveFailures >= PROVIDER_FAILURE_THRESHOLD) {
      next.openUntil = now + PROVIDER_COOLDOWN_MS;
    }
  }
  return { ...base, [key]: next };
}

export function isProviderOpen(entry, now = Date.now()) {
  return Boolean(entry && Number(entry.openUntil) > now);
}

export function providerStatusMap(providers) {
  const out = {};
  if (!Array.isArray(providers)) return out;
  for (const p of providers) {
    if (!p || typeof p !== 'object') continue;
    const id = String(p.id || '').trim().toLowerCase();
    const status = String(p.status || '').trim().toLowerCase();
    if (id && status) out[id] = status;
  }
  return out;
}

function blockedStatus(status) {
  return status === 'down' || status === 'unavailable' || status === 'disabled';
}

/**
 * Order Cinema rows for fallback racing: skip Framextv rows marked down and
 * rows whose circuit breaker is open, put recently successful rows first, and
 * keep the static order for ties. Never returns an empty list.
 */
export function rankCinemaRows(rows, { health = {}, statuses = {}, now = Date.now() } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return [];
  const statusOf = (row) => String(statuses?.[row.key] || '').toLowerCase();
  const statusOk = (row) => !blockedStatus(statusOf(row));
  const closed = (row) => !isProviderOpen(health?.[row.key], now);
  let candidates = list.filter((row) => statusOk(row) && closed(row));
  if (!candidates.length) candidates = list.filter(statusOk);
  if (!candidates.length) candidates = [...list];
  const tierOf = (row) => {
    const h = health?.[row.key];
    if (!h) return 1;
    if (h.lastOkAt > 0 && h.lastOkAt >= (h.lastFailAt || 0)) return 0;
    if (!h.lastOkAt && !h.lastFailAt) return 1;
    return 2;
  };
  return candidates
    .map((row, index) => ({
      row,
      index,
      tier: tierOf(row),
      lastOkAt: Number(health?.[row.key]?.lastOkAt) || 0,
    }))
    .sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.tier === 0 && b.lastOkAt !== a.lastOkAt) return b.lastOkAt - a.lastOkAt;
      return a.index - b.index;
    })
    .map((item) => item.row);
}

export function createMemoryHealthClient() {
  let health = emptyProviderHealth();
  return {
    async snapshot() {
      return { providers: health, statuses: {} };
    },
    record(provider, ok, ms, now = Date.now()) {
      health = recordProviderHealth(health, provider, ok, ms, now);
    },
    __reset() {
      health = emptyProviderHealth();
    },
  };
}
