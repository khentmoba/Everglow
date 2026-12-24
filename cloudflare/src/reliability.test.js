import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PROVIDER_COOLDOWN_MS,
  PROVIDER_FAILURE_THRESHOLD,
  emptyProviderHealth,
  isProviderOpen,
  providerStatusMap,
  rankCinemaRows,
  recordProviderHealth,
} from './reliability.js';

const rows = [
  { id: 'cine-1', key: 'vega' },
  { id: 'cine-2', key: 'drift' },
  { id: 'cine-3', key: 'chorus' },
  { id: 'cine-4', key: 'cygnus' },
];

test('recordProviderHealth opens a circuit after consecutive failures and a success closes it', () => {
  const now = 1_000_000;
  let health = emptyProviderHealth();
  health = recordProviderHealth(health, 'vega', false, 100, now);
  assert.equal(isProviderOpen(health.vega, now), false);
  health = recordProviderHealth(health, 'vega', false, 200, now + 1);
  assert.equal(health.vega.consecutiveFailures, PROVIDER_FAILURE_THRESHOLD);
  assert.equal(health.vega.openUntil, now + 1 + PROVIDER_COOLDOWN_MS);
  assert.equal(isProviderOpen(health.vega, now + 2), true);
  assert.equal(isProviderOpen(health.vega, now + 1 + PROVIDER_COOLDOWN_MS + 1), false);
  health = recordProviderHealth(health, 'vega', true, 500, now + 10);
  assert.equal(health.vega.consecutiveFailures, 0);
  assert.equal(health.vega.openUntil, 0);
  assert.equal(health.vega.lastOkAt, now + 10);
  assert.ok(health.vega.avgMs > 0);
});

test('providerStatusMap normalizes the Framextv providers payload', () => {
  assert.deepEqual(
    providerStatusMap([
      { id: 'Vega', status: 'Available' },
      { id: 'sirius', status: 'DOWN' },
      { id: '', status: 'down' },
      null,
    ]),
    { vega: 'available', sirius: 'down' },
  );
  assert.deepEqual(providerStatusMap(null), {});
});

test('rankCinemaRows skips down and open rows, puts recent successes first, and never empties the list', () => {
  const now = 2_000_000;
  const health = {
    drift: { ok: 1, fail: 0, lastOkAt: now - 10, lastFailAt: 0, openUntil: 0 },
    chorus: { ok: 0, fail: 2, lastOkAt: 0, lastFailAt: now - 5, openUntil: now + 1000 },
    cygnus: { ok: 0, fail: 1, lastOkAt: 0, lastFailAt: now - 5, openUntil: 0 },
  };
  const ranked = rankCinemaRows(rows, {
    health,
    statuses: { vega: 'down' },
    now,
  });
  assert.deepEqual(ranked.map((r) => r.key), ['drift', 'cygnus']);
  assert.ok(!ranked.some((r) => r.key === 'vega'), 'down row skipped');
  assert.ok(!ranked.some((r) => r.key === 'chorus'), 'open row skipped');

  const allBlocked = rankCinemaRows(rows, {
    health: { vega: { openUntil: now + 1000 }, drift: { openUntil: now + 1000 } },
    statuses: { vega: 'down', drift: 'down', chorus: 'down', cygnus: 'down' },
    now,
  });
  assert.equal(allBlocked.length, rows.length, 'falls back to the full list instead of returning empty');
});
