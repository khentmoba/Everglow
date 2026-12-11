// Module-level caches live for the whole session, and this app is used for a
// long time on a phone. A cache without a ceiling quietly holds every detail
// payload the user ever opened until the tab is killed, so every long-lived
// `Map` goes through here.

/** Keeps `maxSize` newest entries, evicting the least recently written first. */
export function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V, maxSize: number): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > maxSize) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Runs tasks for the same key one at a time, so lookup-then-add writes cannot race themselves. */
export function serialiseByKey<T>(chains: Map<string, Promise<unknown>>, key: string, task: () => Promise<T>): Promise<T> {
  const prev = chains.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(task);
  const settled = run.catch(() => undefined);
  chains.set(key, settled);
  void settled.finally(() => {
    if (chains.get(key) === settled) chains.delete(key);
  });
  return run;
}

/** Drops the given caches when a profile signs out, so the next one starts fresh. */
export function clearOnLogout(...caches: { clear(): void }[]): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('everglow:logout', () => {
    for (const cache of caches) cache.clear();
  });
}

let logoutGeneration = 0;

if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    logoutGeneration += 1;
  });
}

/**
 * True from `everglow:logout` until the next session takes ownership. Logout
 * cleanups run during unmount in the same tick — after the auth clear — so
 * persistence must refuse to re-write scroll depths in that window; a stale
 * write would hand the next profile this profile's positions (B3/D1).
 */
export function isAfterLogout(): boolean {
  return logoutGeneration > 0;
}

/** Called when a new profile takes ownership; re-enables persistence. */
export function resetLogoutGeneration(): void {
  logoutGeneration = 0;
}

/** Current logout generation, for write paths that span awaits (see `isAfterLogout`). */
export function logoutGenerationNow(): number {
  return logoutGeneration;
}

// Monotonic logout epoch: incremented on every `everglow:logout`, NEVER
// reset (unlike `logoutGeneration`, which a relogin resets to 0). Serialised
// write chains must capture this at enqueue time: a task queued behind
// another write starts after dequeue, so capturing inside the task would
// read the post-logout epoch and pass; and a same-UID relogin resets the
// other counter, making a pre-logout task indistinguishable from a fresh one.
let logoutEpoch = 0;
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    logoutEpoch += 1;
  });
}

/** Current monotonic logout epoch (never resets). */
export function logoutEpochNow(): number {
  return logoutEpoch;
}
