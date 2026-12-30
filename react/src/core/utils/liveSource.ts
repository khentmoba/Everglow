// Dart Streams, the small way: a Source is "call me with data until I
// unsubscribe". Ports lib/core/utils/firestore_stream_utils.dart's
// withFirestoreTimeout so live data waits, retries and gives up exactly like
// the Flutter app.
import { useEffect, useRef, useState } from 'react';
import { AgentMode } from '../agent/agentMode';
import { useOptimisticAuthPending } from '../services/optimisticAuth';
import { Logger } from '../system/logger';
import { isoDay } from '../../shared/utils/text';
import { setBoundedCache } from './boundedCache';

const SNAPSHOT_PREFIX = 'everglow:snap:v2:';
const LEGACY_SNAPSHOT_PREFIX = 'everglow:snap:v1:';
const SNAPSHOT_MAX_CHARS = 120_000;
// Session caches stay bounded (CODING_STANDARDS): eviction only loses the
// in-memory copy; the persisted snapshot in localStorage is untouched.
const MEMORY_SNAPSHOTS_MAX = 64;
const LAST_WRITTEN_RAW_MAX = 64;
const memorySnapshots = new Map<string, unknown>();
const lastWrittenRaw = new Map<string, string>();

function serializeSnapshot(value: unknown): string | null {
  const origDateToJson = Date.prototype.toJSON;
  try {
    // Avoid V8's per-property JS replacer callback; temporarily encode Dates via toJSON.
    (Date.prototype as unknown as { toJSON: () => unknown }).toJSON = function (this: Date) {
      const ms = this.getTime();
      return Number.isFinite(ms) ? { __egDate: ms } : null;
    };
    const raw = JSON.stringify(value);
    if (!raw || raw.length > SNAPSHOT_MAX_CHARS) return null;
    return raw;
  } catch {
    return null;
  } finally {
    Date.prototype.toJSON = origDateToJson;
  }
}

function parseDateTag(obj: Record<string, unknown>): Date | null {
  const ms = obj.__egDate;
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  if (!Object.prototype.hasOwnProperty.call(obj, '__egDate')) return null;
  for (const k in obj) {
    if (k !== '__egDate') return null;
  }
  return new Date(ms);
}

function hydrateSnapshotDates(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const val = node[i];
      if (val && typeof val === 'object') {
        const next = hydrateSnapshotDates(val);
        if (next !== val) node[i] = next;
      }
    }
    return node;
  }
  const obj = node as Record<string, unknown>;
  const tagged = parseDateTag(obj);
  if (tagged) return tagged;
  for (const k in obj) {
    const val = obj[k];
    if (val && typeof val === 'object') {
      const next = hydrateSnapshotDates(val);
      if (next !== val) obj[k] = next;
    }
  }
  return obj;
}

function parseSnapshot<T>(raw: string): T | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return (raw.includes('"__egDate"') ? hydrateSnapshotDates(parsed) : parsed) as T;
  } catch {
    return undefined;
  }
}

function removeSnapshotsWithPrefix(prefix: string): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {
    // storage unavailable
  }
}

/** Drops every snapshot under `prefix` except today's own key (daily keys otherwise accumulate forever). */
function removeStaleDailySnapshots(prefix: string, keepSuffix: string): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix) && k.slice(prefix.length) !== keepSuffix) keys.push(k);
    }
    for (const k of keys) {
      localStorage.removeItem(k);
      const suffix = k.slice(SNAPSHOT_PREFIX.length);
      memorySnapshots.delete(suffix);
      lastWrittenRaw.delete(suffix);
      pendingSnapshotWrites.delete(suffix);
    }
  } catch {
    // storage unavailable
  }
}

export function clearInstantSnapshots(): void {
  memorySnapshots.clear();
  lastWrittenRaw.clear();
  pendingSnapshotWrites.clear();
  removeSnapshotsWithPrefix(SNAPSHOT_PREFIX);
  removeSnapshotsWithPrefix(LEGACY_SNAPSHOT_PREFIX);
}

// Firestore emissions can arrive many times a second; stringifying up to 120 KB
// and hitting localStorage inside the listener stalls the frame that renders the
// new data. Keep the in-memory copy current, then persist once the browser is
// idle (or right before the page goes away).
const pendingSnapshotWrites = new Map<string, unknown>();
let flushHandle: number | null = null;
let flushScheduledAsIdle = false;

/** Evicts the oldest persisted snapshots (localStorage keeps insertion order) so a quota-full origin can still save the newest one. */
function evictOldestSnapshots(exceptStorageKey: string, count: number): boolean {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(SNAPSHOT_PREFIX) && k !== exceptStorageKey) keys.push(k);
    }
    const victims = keys.slice(0, count);
    for (const k of victims) {
      localStorage.removeItem(k);
      const suffix = k.slice(SNAPSHOT_PREFIX.length);
      memorySnapshots.delete(suffix);
      lastWrittenRaw.delete(suffix);
    }
    return victims.length > 0;
  } catch {
    return false;
  }
}

function flushPendingSnapshots(): void {
  if (flushHandle != null) {
    const w = window as Window & { cancelIdleCallback?: (id: number) => void };
    if (flushScheduledAsIdle) w.cancelIdleCallback?.(flushHandle);
    else clearTimeout(flushHandle);
    flushHandle = null;
  }
  if (pendingSnapshotWrites.size === 0) return;
  const batch = [...pendingSnapshotWrites];
  pendingSnapshotWrites.clear();
  for (const [key, value] of batch) {
    const raw = serializeSnapshot(value);
    if (!raw) {
      // Oversize (or unserializable) snapshots are dropped silently otherwise:
      // the in-memory copy masks it for the session, but cold reloads fall
      // back to spinners with no diagnostic trail.
      Logger.w(`[Snapshot] not persisted for ${key} (over ${SNAPSHOT_MAX_CHARS} chars or unserializable)`);
      continue;
    }
    if (raw === lastWrittenRaw.get(key)) continue;
    try {
      localStorage.setItem(SNAPSHOT_PREFIX + key, raw);
      setBoundedCache(lastWrittenRaw, key, raw, LAST_WRITTEN_RAW_MAX);
    } catch {
      // Origin quota full: drop the oldest snapshots and retry this one once,
      // instead of silently losing every snapshot from now on.
      if (evictOldestSnapshots(SNAPSHOT_PREFIX + key, 8)) {
        try {
          localStorage.setItem(SNAPSHOT_PREFIX + key, raw);
          setBoundedCache(lastWrittenRaw, key, raw, LAST_WRITTEN_RAW_MAX);
        } catch {
          Logger.w(`[Snapshot] could not persist ${key} even after evicting old snapshots`);
        }
      }
    }
  }
}

/** Persists every queued snapshot right now (used on unload and by tests). */
export function flushInstantSnapshots(): void {
  flushPendingSnapshots();
}

function scheduleSnapshotFlush(): void {
  if (flushHandle != null) return;
  const w = typeof window !== 'undefined'
    ? (window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      })
    : null;
  if (w && typeof w.requestIdleCallback === 'function') {
    flushScheduledAsIdle = true;
    flushHandle = w.requestIdleCallback(flushPendingSnapshots, { timeout: 1200 });
    return;
  }
  flushScheduledAsIdle = false;
  flushHandle = setTimeout(flushPendingSnapshots, 0);
}

if (typeof window !== 'undefined') {
  removeSnapshotsWithPrefix(LEGACY_SNAPSHOT_PREFIX);
  const now = new Date();
  removeStaleDailySnapshots(`${SNAPSHOT_PREFIX}dash:on-this-day:`, isoDay(now));
  removeStaleDailySnapshots(`${SNAPSHOT_PREFIX}dash:starlight:otd:`, isoDay(now));
  window.addEventListener('everglow:logout', clearInstantSnapshots);
  window.addEventListener('pagehide', flushInstantSnapshots);
}

/** Reads the last-known snapshot synchronously so frame 0 renders real data with zero spinner. */
export function readInstantSnapshot<T>(key: string, fallback: T): T {
  if (!key || AgentMode.demo) return fallback;
  if (memorySnapshots.has(key)) return memorySnapshots.get(key) as T;
  try {
    const raw = localStorage.getItem(SNAPSHOT_PREFIX + key);
    if (!raw) return fallback;
    const parsed = parseSnapshot<T>(raw);
    if (parsed === undefined) return fallback;
    setBoundedCache(memorySnapshots, key, parsed, MEMORY_SNAPSHOTS_MAX);
    setBoundedCache(lastWrittenRaw, key, raw, LAST_WRITTEN_RAW_MAX);
    return parsed;
  } catch {
    return fallback;
  }
}

export function writeInstantSnapshot<T>(key: string, value: T): void {
  if (!key || AgentMode.demo) return;
  setBoundedCache(memorySnapshots, key, value, MEMORY_SNAPSHOTS_MAX);
  pendingSnapshotWrites.set(key, value);
  scheduleSnapshotFlush();
}

/**
 * Wraps a live Source so every emission is persisted locally and future
 * subscribers receive the cached snapshot immediately while the live stream connects.
 */
export function withInstantCache<T>(key: string, source: Source<T>): Source<T> {
  if (!key || AgentMode.demo) return source;
  return (l) => {
    let live = true;
    const cached = readInstantSnapshot<T | undefined>(key, undefined);
    if (cached !== undefined) {
      queueMicrotask(() => {
        if (live) l.data(cached);
      });
    }
    const unsub = source({
      data: (v) => {
        if (!live) return;
        writeInstantSnapshot(key, v);
        l.data(v);
      },
      error: l.error,
      done: l.done,
    });
    return () => {
      live = false;
      unsub();
    };
  };
}

export type Listener<T> = { data: (value: T) => void; error?: (e: unknown) => void; done?: () => void };
export type Source<T> = (listener: Listener<T>) => () => void;

/** `Stream.value(x)`: one event, then done. */
export function just<T>(value: T): Source<T> {
  return (l) => {
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      l.data(value);
      l.done?.();
    });
    return () => {
      live = false;
    };
  };
}

/** Lazily loads a Source module so heavy SDKs (like Firestore) do not block first paint. */
export function lazySource<T>(load: () => Promise<Source<T>>): Source<T> {
  return (l) => {
    let cancelled = false;
    let unsub: (() => void) | null = null;
    void load().then(
      (source) => {
        if (cancelled) return;
        unsub = source(l);
      },
      (err: unknown) => {
        if (!cancelled) l.error?.(err);
      },
    );
    return () => {
      cancelled = true;
      unsub?.();
      unsub = null;
    };
  };
}

/** A broadcast of changes: `emit()` re-sends `read()` to every listener. */
export class Changes<T> {
  private listeners = new Set<(v: T) => void>();
  constructor(private read: () => T) {}
  emit() {
    const v = this.read();
    for (const l of this.listeners) l(v);
  }
  /** First the current value, then every change (Dart `async*` + yield*). */
  source: Source<T> = (l) => {
    let live = true;
    const push = (v: T) => live && l.data(v);
    queueMicrotask(() => push(this.read()));
    this.listeners.add(push);
    return () => {
      live = false;
      this.listeners.delete(push);
    };
  };
}

function firebaseErrorCode(e: unknown): string | null {
  if (e instanceof Error && 'code' in e && typeof (e as { code?: unknown }).code === 'string') {
    return (e as { code: string }).code;
  }
  return null;
}

/** True when `e` is a Firestore permission-denied (e.g. a losing retry race on a create-only doc). */
export function isPermissionDeniedError(e: unknown): boolean {
  return firebaseErrorCode(e) === 'permission-denied';
}

function isPermanent(e: unknown): boolean {
  const code = firebaseErrorCode(e);
  return (
    code != null &&
    ['failed-precondition', 'permission-denied', 'unauthenticated', 'invalid-argument', 'not-found'].includes(code)
  );
}

function shortError(e: unknown): string {
  const code = firebaseErrorCode(e);
  if (code != null && e instanceof Error) {
    const msg = e.message.length > 120 ? `${e.message.slice(0, 120)}…` : e.message;
    return `${code}${msg ? ` (${msg})` : ''}`;
  }
  const s = String(e);
  return s.length > 160 ? `${s.slice(0, 160)}…` : s;
}

export class TimeoutError extends Error {}

/**
 * withFirestoreTimeout: on the web the first event gets 25s, with up to 3
 * attempts before the last failure is reported as an error. Every caller
 * passes a re-subscribable source (a `snapshots(...)` factory result), so
 * `resubscribe` defaults to re-attaching `first` itself — a first event that
 * is slow on flaky mobile data, or a mid-session network error, now recovers
 * instead of leaving the screen empty/frozen until remount. A browser
 * `online` event also re-attaches immediately. Permanent errors
 * (permission-denied, invalid query, …) still fail at once. Re-attaches use
 * exponential backoff with jitter, and the failure counter only resets
 * after 30s of error-free streaming, so a flapping connection gives up
 * after 8 consecutive failures instead of retrying every 2s forever.
 */
export function withFirestoreTimeout<T>(
  first: Source<T>,
  opts: { label?: string; resubscribe?: () => Source<T>; maxAttempts?: number; retryDelay?: number; idleMs?: number } = {},
): Source<T> {
  const budget = 25_000;
  const maxAttempts = Math.max(3, opts.maxAttempts ?? 2);
  const retryDelay = opts.retryDelay ?? 2000;
  // 240s default matches the explicit overrides on chat/gallery/presence:
  // quiet collections (books reader-state, couple goal) have no snapshot for
  // minutes at a time, and a 90s watchdog re-attached forever (a healthy
  // re-attach resets the counter below), churning battery and log spam.
  const idleMs = opts.idleMs ?? 240_000;
  const name = opts.label ?? 'stream';
  const resubscribe = opts.resubscribe ?? (() => first);
  return (l) => {
    let attempt = 0;
    let receivedFirst = false;
    let receivedEver = false;
    let firstDataAtMs: number | null = null;
    let consecutiveFailures = 0;
    let settled = false;
    let unsub: (() => void) | null = null;
    let budgetTimer = 0;
    let backoffTimer = 0;
    let idleTimer = 0;
    let idleStalls = 0;
    let idleVisibleHandler: (() => void) | null = null;

    const cancelIdleVisible = () => {
      if (idleVisibleHandler && typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', idleVisibleHandler);
      }
      idleVisibleHandler = null;
    };

    const cancelTimers = () => {
      clearTimeout(budgetTimer);
      clearTimeout(backoffTimer);
      clearTimeout(idleTimer);
      cancelIdleVisible();
    };
    // Idle watchdog: the 25s budget only covers the first event. A half-open
    // connection that stalls silently (no error, no `online` event) would
    // otherwise freeze the screen on stale data forever. Re-arm on every
    // data event; on expiry, drop and re-attach via the existing path.
    const armIdle = () => {
      clearTimeout(idleTimer);
      cancelIdleVisible();
      idleTimer = window.setTimeout(() => {
        if (settled || !receivedFirst) return;
        // Hidden tab: paging backgrounded phones every idle window only
        // burns battery/radio. Defer the re-attach until the tab is visible
        // again (mirrors presence.ts); the stream stays attached meanwhile.
        if (typeof document !== 'undefined' && document.hidden) {
          const onVisible = () => {
            if (document.hidden) return;
            cancelIdleVisible();
            armIdle();
          };
          idleVisibleHandler = onVisible;
          document.addEventListener('visibilitychange', onVisible);
          return;
        }
        // Offline: a dead-but-cached stream re-attaches instantly from
        // cache and resets the stall counter, looping forever. Skip the
        // re-attach while offline; the `online` handler re-attaches
        // immediately on reconnect.
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          armIdle();
          return;
        }
        // Count idle stalls toward an 8-failure cap so a stream whose
        // re-attaches stop delivering finishes instead of looping forever.
        // A healthy-but-quiet stream does not accumulate stalls: its
        // re-attach delivers a snapshot and resets the counter (see the data
        // handler below).
        idleStalls++;
        if (idleStalls >= 8) {
          finishError(new TimeoutError(`${name} stalled 8 times with no data`));
          return;
        }
        // Debug, not warn: a quiet stream re-attaching every idle window is
        // normal operation. Repeated stalls still surface via the 8-stall cap.
        Logger.d(`[Firestore] ${name} idle ${idleMs / 1000}s with no data — re-attaching…`);
        cancelSub();
        noteFailure();
        receivedFirst = false;
        reattach();
      }, idleMs);
    };
    const cancelSub = () => {
      const u = unsub;
      unsub = null;
      u?.();
    };
    const finishError = (e: unknown) => {
      if (settled) return;
      settled = true;
      cancelTimers();
      cancelSub();
      Logger.e(`[Firestore] ${name} failed: ${shortError(e)}`);
      l.error?.(e);
    };
    const close = () => {
      if (settled) return;
      settled = true;
      cancelTimers();
      cancelSub();
      l.done?.();
    };
    const reattach = () => {
      clearTimeout(backoffTimer);
      const grown = retryDelay * 2 ** Math.min(Math.max(0, consecutiveFailures - 1), 4);
      const delay = Math.min(30_000, grown) + Math.floor(Math.random() * 500);
      backoffTimer = window.setTimeout(() => {
        if (settled) return;
        attach(resubscribe());
      }, delay);
    };
    const noteFailure = () => {
      const sustained = firstDataAtMs != null && Date.now() - firstDataAtMs >= 30_000;
      if (sustained) consecutiveFailures = 0;
      consecutiveFailures++;
      firstDataAtMs = null;
    };
    const attach = (source: Source<T>) => {
      attempt++;
      clearTimeout(budgetTimer);
      budgetTimer = window.setTimeout(() => {
        if (receivedFirst || settled) return;
        cancelSub();
        noteFailure();
        if (attempt < maxAttempts && consecutiveFailures < 8) {
          Logger.w(`[Firestore] ${name} no first event after ${budget / 1000}s (attempt ${attempt}/${maxAttempts}) — re-attaching…`);
          reattach();
        } else {
          finishError(new TimeoutError(`No data from ${name} after ${maxAttempts} attempts`));
        }
      }, budget);
      unsub = source({
        data: (v) => {
          if (!receivedFirst) {
            // First snapshot of a re-attach (receivedEver from a previous
            // attachment): the stream is alive, just quiet. A document that
            // changes less often than the idle window (default 240s;
            // presence heartbeat every 180s, a paused watch-party room) can
            // never reach the 30s sustained check below because the watchdog
            // re-attaches first, so reset the stall counter here or healthy
            // quiet streams die after 8 idle cycles. A stream whose
            // re-attaches stop delivering is still capped via
            // consecutiveFailures on the budget/error paths; a
            // dead-but-cached (offline) stream re-attaching every idle
            // window is harmless and recovers on the browser `online` event.
            if (receivedEver) idleStalls = 0;
            receivedFirst = true;
            receivedEver = true;
            firstDataAtMs = Date.now();
            attempt = 0;
            clearTimeout(budgetTimer);
          } else if (firstDataAtMs != null && Date.now() - firstDataAtMs >= 30_000) {
            // Sustained data on one attachment (mirrors noteFailure's reset).
            idleStalls = 0;
          }
          armIdle();
          if (!settled) l.data(v);
        },
        error: (e) => {
          if (isPermanent(e)) return finishError(e);
          clearTimeout(idleTimer);
          cancelIdleVisible();
          cancelSub();
          noteFailure();
          receivedFirst = false;
          if (attempt < maxAttempts && consecutiveFailures < 8) {
            Logger.w(`[Firestore] ${name} attempt ${attempt}/${maxAttempts} failed (${shortError(e)}) — re-attaching…`);
            reattach();
          } else {
            finishError(e);
          }
        },
        done: () => {
          if (receivedFirst) return close();
          clearTimeout(idleTimer);
          cancelIdleVisible();
          cancelSub();
          noteFailure();
          if ((attempt < maxAttempts || receivedEver) && consecutiveFailures < 8 && !settled) reattach();
          else close();
        },
      });
    };
    const onOnline = () => {
      if (settled) return;
      // The network just came back: drop any hanging/dead attempt and attach
      // fresh now instead of waiting out the 25s budget or the backoff.
      // Keep consecutiveFailures: resetting it on every `online` event let a
      // flapping connection retry forever past the 8-failure cap. The count
      // resets on sustained data (noteFailure), not on a connectivity blip.
      cancelSub();
      cancelTimers();
      receivedFirst = false;
      firstDataAtMs = null;
      attempt = 0;
      attach(resubscribe());
    };
    if (typeof window !== 'undefined') window.addEventListener('online', onOnline);
    attach(first);
    return () => {
      settled = true;
      if (typeof window !== 'undefined') window.removeEventListener('online', onOnline);
      cancelTimers();
      cancelSub();
    };
  };
}

/**
 * `StreamBuilder`: latest value (or `initial`) from a source; resubscribes when `key` changes.
 * `onError` fires once per subscription when the stream dies for good
 * (`withFirestoreTimeout` has already retried by then), so the screen can
 * tell "failed to load" from "nothing here". Screens that need a real error
 * state should prefer `useSourceState`/`useDashboardSection`.
 */
export function useSource<T>(make: () => Source<T> | null, key: unknown[], initial: T, onError?: (e: unknown) => void): T {
  const authPending = useOptimisticAuthPending();
  const [value, setValue] = useState<T>(initial);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  useEffect(() => {
    if (authPending) return;
    const source = make();
    if (!source) {
      setValue(initial);
      return;
    }
    setValue(initial);
    return source({
      data: setValue,
      error: (e) => {
        Logger.e('useSource stream error', e);
        onErrorRef.current?.(e);
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authPending, ...key]);
  return value;
}

/**
 * Like `useSource`, but initializes synchronously from the last-known local snapshot
 * so frame 0 renders real docs/images with zero loading spinner, while live Firestore
 * updates seamlessly in the background.
 */
export function useInstantSource<T>(
  cacheKey: string | null,
  make: () => Source<T> | null,
  key: unknown[],
  fallback: T,
  onError?: (e: unknown) => void,
): T {
  const authPending = useOptimisticAuthPending();
  const [value, setValue] = useState<T>(() =>
    cacheKey ? readInstantSnapshot<T>(cacheKey, fallback) : fallback,
  );
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  useEffect(() => {
    const initial = cacheKey ? readInstantSnapshot<T>(cacheKey, fallback) : fallback;
    if (authPending) {
      setValue((prev) => (Object.is(prev, initial) ? prev : initial));
      return;
    }
    const source = make();
    if (!source) {
      // Identity comparison keeps the mount render from firing a second time
      // when the cached snapshot is already the rendered value.
      setValue((prev) => (Object.is(prev, initial) ? prev : initial));
      return;
    }
    setValue((prev) => (Object.is(prev, initial) ? prev : initial));
    return source({
      data: (v) => {
        if (cacheKey) writeInstantSnapshot(cacheKey, v);
        setValue(v);
      },
      error: (e) => {
        Logger.e('useInstantSource stream error', e);
        onErrorRef.current?.(e);
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authPending, cacheKey, ...key]);
  return value;
}

/** `useSource` plus loading/error, for screens that need a real waiting state. */
export function useSourceState<T>(make: () => Source<T> | null, key: unknown[], initial: T): { value: T; loading: boolean; error: unknown | null } {
  const authPending = useOptimisticAuthPending();
  const [state, setState] = useState<{ value: T; loading: boolean; error: unknown | null }>({ value: initial, loading: true, error: null });
  useEffect(() => {
    if (authPending) return;
    const source = make();
    if (!source) {
      setState({ value: initial, loading: false, error: null });
      return;
    }
    setState((s) => ({ ...s, loading: true, error: null }));
    return source({
      data: (value) => setState({ value, loading: false, error: null }),
      error: (error) => setState((s) => ({ ...s, loading: false, error })),
      done: () => setState((s) => (s.loading ? { ...s, loading: false } : s)),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authPending, ...key]);
  return state;
}

/** `query.snapshots()` / `doc.snapshots()` as a Source. */
export function snapshots<S, T>(
  listen: (next: (s: S) => void, error: (e: unknown) => void) => () => void,
  map: (s: S) => T,
): Source<T> {
  // Guard the mapper: it runs inside the Firestore callback, so a throw there
  // would otherwise escape on every emission with no error callback, freezing
  // the stream silently instead of letting withFirestoreTimeout retry.
  return (l) => {
    let unsub: (() => void) | null = null;
    let tornDown = false;
    const teardown = () => {
      if (tornDown) return;
      tornDown = true;
      const u = unsub;
      unsub = null;
      u?.();
    };
    unsub = listen(
      (s) => {
        if (tornDown) return;
        let v: T;
        try {
          v = map(s);
        } catch (e) {
          Logger.e('snapshots: mapper threw', e);
          teardown();
          l.error?.(e);
          return;
        }
        l.data(v);
      },
      (e) => {
        if (tornDown) return;
        teardown();
        l.error?.(e);
      },
    );
    // A listener that emits synchronously during subscription can tear down
    // before `unsub` is assigned; close the real handle now.
    if (tornDown) {
      const u = unsub;
      unsub = null;
      u?.();
    }
    return () => {
      teardown();
    };
  };
}

/** withGetTimeout: a one-off read gets at least 25s on the web, then fails. Pass `respectMs` for a caller deadline that must beat the 25s floor. */
export function withGetTimeout<T>(read: Promise<T>, label = 'firestore read', ms = 10_000, respectMs = false): Promise<T> {
  const effective = respectMs ? Math.max(1, Math.floor(ms)) : Math.max(ms, 25_000);
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      Logger.w(`[GetTimeout] ${label} timed out after ${effective / 1000}s`);
      reject(new TimeoutError(`Firestore read timed out after ${effective / 1000}s`));
    }, effective);
    read.then(
      (v) => (clearTimeout(timer), resolve(v)),
      (e) => (clearTimeout(timer), reject(e)),
    );
  });
}

/** Parses a Firestore Timestamp (or duck-typed `{ toDate() }`), epoch ms, or ISO string. */
export function parseTimestampOrNull(v: unknown): Date | null {
  if (v && typeof (v as { toDate?: unknown }).toDate === 'function') {
    return (v as { toDate: () => Date }).toDate();
  }
  if (typeof v === 'number') return new Date(v);
  if (typeof v === 'string') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function parseTimestamp(v: unknown): Date {
  return parseTimestampOrNull(v) ?? new Date();
}

/** Runs `fn` every `ms` while the tab is visible; pauses when hidden and optionally fires on resume. */
export function useVisibleInterval(
  fn: () => void,
  ms: number,
  opts?: { enabled?: boolean; onResume?: boolean; immediate?: boolean },
): void {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const enabled = opts?.enabled ?? true;
  const onResume = opts?.onResume ?? false;
  const immediate = opts?.immediate ?? false;
  useEffect(() => {
    if (!enabled) return;
    let id = 0;
    const start = () => {
      if (id || document.hidden) return;
      if (immediate) fnRef.current();
      id = window.setInterval(() => fnRef.current(), ms);
    };
    const stop = () => {
      if (!id) return;
      window.clearInterval(id);
      id = 0;
    };
    const onVis = () => {
      if (document.hidden) stop();
      else {
        if (onResume && !immediate) fnRef.current();
        start();
      }
    };
    start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [enabled, ms, onResume, immediate]);
}

/** Runs a requestAnimationFrame loop that pauses while the tab is hidden. */
export function startVisibleRaf(onFrame: (now: number) => void, onResume?: () => void): () => void {
  let id = 0;
  const step = (now: number) => {
    id = 0;
    if (document.hidden) return;
    onFrame(now);
    id = window.requestAnimationFrame(step);
  };
  const onVis = () => {
    if (document.hidden) {
      if (id) {
        window.cancelAnimationFrame(id);
        id = 0;
      }
    } else if (!id) {
      onResume?.();
      id = window.requestAnimationFrame(step);
    }
  };
  if (!document.hidden) id = window.requestAnimationFrame(step);
  document.addEventListener('visibilitychange', onVis);
  return () => {
    if (id) window.cancelAnimationFrame(id);
    document.removeEventListener('visibilitychange', onVis);
  };
}
