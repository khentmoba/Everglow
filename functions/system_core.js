'use strict';

// Client online threshold is 9min (3 heartbeats of 180s; hidden tabs skip
// beats). The sweeper must stay strictly beyond it so it never force-clears
// a user the clients still show as online.
const STALE_PRESENCE_MS = 12 * 60 * 1000;

function timestampToMillis(value) {
  if (value == null) return null;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  if (typeof value === 'number') return value;
  return null;
}

function isStalePresence(data, nowMs = Date.now(), staleAfterMs = STALE_PRESENCE_MS) {
  if (!data || data.isOnline !== true) return false;
  const lastSeen = timestampToMillis(data.lastSeen);
  if (lastSeen == null) return true;
  return nowMs - lastSeen > staleAfterMs;
}

module.exports = {
  STALE_PRESENCE_MS,
  timestampToMillis,
  isStalePresence,
};
