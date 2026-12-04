import assert from 'node:assert/strict';
import test from 'node:test';
import { formatWatchElapsed, watchActivityDate } from '../src/features/cinema/watchElapsed.ts';

const DAY_MS = 86_400_000;

test('formatWatchElapsed formats 90 days ago and shorter intervals', () => {
  const now = new Date(2026, 11, 5, 12, 0, 0);
  assert.equal(formatWatchElapsed(new Date(now.getTime() - 90 * DAY_MS), now), '90 days ago');
  assert.equal(formatWatchElapsed(new Date(now.getTime() - 1 * DAY_MS), now), '1 day ago');
  assert.equal(formatWatchElapsed(new Date(now.getTime() - 3 * 3_600_000), now), '3h ago');
  assert.equal(formatWatchElapsed(new Date(now.getTime() - 12 * 60_000), now), '12m ago');
  assert.equal(formatWatchElapsed(new Date(now.getTime() - 20_000), now), 'Just now');
  assert.equal(formatWatchElapsed(new Date(now.getTime() + 60_000), now), 'Just now');
});

test('watchActivityDate refreshes when progressUpdatedAt or addedAt is newer', () => {
  const ninetyDaysAgo = new Date(2026, 8, 6, 12, 0, 0);
  const today = new Date(2026, 11, 5, 12, 0, 0);

  assert.equal(watchActivityDate({ addedAt: ninetyDaysAgo }).getTime(), ninetyDaysAgo.getTime());

  // Re-watching in the player updates progressUpdatedAt
  assert.equal(
    watchActivityDate({ addedAt: ninetyDaysAgo, progressUpdatedAt: today }).getTime(),
    today.getTime(),
  );

  // Re-marking as watching via watchlist updates addedAt even if an older progressUpdatedAt exists
  assert.equal(
    watchActivityDate({ addedAt: today, progressUpdatedAt: ninetyDaysAgo }).getTime(),
    today.getTime(),
  );
});
