// Unified live-section subscription, deduplication, and snapshot-key owner for Dashboard previews.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AgentMode } from '../../core/agent/agentMode';
import { useOptimisticAuthPending } from '../../core/services/optimisticAuth';
import { clearOnLogout } from '../../core/utils/boundedCache';
import {
  readInstantSnapshot,
  writeInstantSnapshot,
  type Listener,
  type Source,
} from '../../core/utils/liveSource';

export const DASHBOARD_SNAPSHOT_KEYS = {
  calendar: (userName: string) => `dash:calendar:60:${userName}`,
  letterbox: (userName: string) => `dash:letterbox:10:${userName}`,
  letterboxUnread: (userName: string) => `dash:letterbox-unread:count:${userName}`,
  gallery: (userName: string) => `dash:gallery:6:${userName}`,
  milestones: (userName: string) => `dash:milestones:12:${userName}`,
  journal: (userName: string) => `dash:journal:12:${userName}`,
  ourBooks: (userName: string) => `dash:our-books:24:${userName}`,
  watchlist: (userName: string, max: number) => `dash:wl:${userName}:${max}`,
  manga: (userName: string, max: number) => `dash:manga:${userName}:${max}`,
  novelLibrary: (userName: string) => `dash:novel-library:${userName}`,
  novelProgress: (userName: string) => `dash:novel-progress:${userName}`,
} as const;

export type DashboardSectionPhase = 'loading' | 'ready' | 'error';

export interface DashboardSectionSnapshot<T> {
  data: T;
  phase: DashboardSectionPhase;
}

type SharedEntry<T> = {
  listeners: Set<Listener<T>>;
  hasValue: boolean;
  lastValue: T | undefined;
  unsub: (() => void) | null;
};

// ci:unbounded-cache bounded by the listener-aware eviction loop in sharedDashboardSource (never evicts live entries)
const sharedStreamCache = new Map<string, SharedEntry<unknown>>();

function teardownAllSharedStreams(): void {
  for (const entry of sharedStreamCache.values()) {
    entry.unsub?.();
    entry.unsub = null;
    entry.listeners.clear();
  }
  sharedStreamCache.clear();
}

if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', teardownAllSharedStreams);
}
clearOnLogout(sharedStreamCache);

/**
 * Shares one live Source across multiple dashboard widgets reading the same query
 * (e.g. Letterbox preview + Quick Spaces unread badge, or Coming Up + Calendar preview).
 */
export function sharedDashboardSource<T>(key: string, make: () => Source<T>): Source<T> {
  if (!key || AgentMode.demo) return make();
  return (listener) => {
    let entry = sharedStreamCache.get(key) as SharedEntry<T> | undefined;
    if (!entry) {
      entry = { listeners: new Set(), hasValue: false, lastValue: undefined, unsub: null };
      // Bounded like setBoundedCache, but an evicted entry's underlying
      // subscription must be torn down or it leaks for the whole session.
      // Never evict an entry with live listeners: its widgets would silently
      // stop receiving updates. Allow temporary overflow instead; the entry
      // unregisters itself when its last listener leaves (below).
      while (sharedStreamCache.size >= 24) {
        let evictedKey: string | undefined;
        for (const key of sharedStreamCache.keys()) {
          if (sharedStreamCache.get(key)?.listeners.size === 0) {
            evictedKey = key;
            break;
          }
        }
        if (evictedKey === undefined) break;
        const evicted = sharedStreamCache.get(evictedKey);
        sharedStreamCache.delete(evictedKey);
        evicted?.unsub?.();
        if (evicted) evicted.unsub = null;
      }
      sharedStreamCache.set(key, entry as SharedEntry<unknown>);
    }
    entry.listeners.add(listener);
    if (entry.hasValue) {
      const value = entry.lastValue as T;
      queueMicrotask(() => {
        // Re-check freshness: the stream may have errored (clearing
        // hasValue) while this microtask was pending — replaying the stale
        // value would flip the section back to 'ready' after the error.
        if (entry?.listeners.has(listener) && entry.hasValue && entry.lastValue === value) listener.data(value);
      });
    }
    if (!entry.unsub) {
      const currentEntry = entry;
      const detachUnderlying = () => {
        const u = currentEntry.unsub;
        currentEntry.unsub = null;
        u?.();
      };
      currentEntry.unsub = make()({
        data: (v) => {
          currentEntry.hasValue = true;
          currentEntry.lastValue = v;
          for (const l of [...currentEntry.listeners]) l.data(v);
        },
        error: (e) => {
          // Always detach: a post-value error leaves unsub non-null otherwise,
          // so the section could never re-attach and froze on stale data.
          // Drop the cached value too: otherwise a later subscriber is
          // instantly re-fed the stale snapshot and retry looks like success.
          detachUnderlying();
          currentEntry.hasValue = false;
          currentEntry.lastValue = undefined;
          for (const l of [...currentEntry.listeners]) l.error?.(e);
        },
        done: () => {
          detachUnderlying();
          currentEntry.hasValue = false;
          currentEntry.lastValue = undefined;
          for (const l of [...currentEntry.listeners]) l.done?.();
        },
      });
    }
    return () => {
      const current = sharedStreamCache.get(key) as SharedEntry<T> | undefined;
      if (current !== entry) {
        entry?.listeners.delete(listener);
        return;
      }
      current.listeners.delete(listener);
      if (current.listeners.size === 0) {
        current.unsub?.();
        current.unsub = null;
        sharedStreamCache.delete(key);
      }
    };
  };
}

/**
 * Headless subscription controller over a Source<T>.
 * Deduplicates by key, hydrates from instant snapshot, persists fresh emissions,
 * and surfaces explicit loading / ready / error phases without stacking extra retries.
 */
export function subscribeDashboardSection<T>(opts: {
  key: string;
  source: Source<T>;
  hasInitialData: boolean;
  onData: (value: T) => void;
  onError: () => void;
  writeSnapshot?: (key: string, value: T) => void;
}): () => void {
  let active = true;
  let gotData = opts.hasInitialData;
  const write = opts.writeSnapshot ?? writeInstantSnapshot;
  const unsub = opts.source({
    data: (value) => {
      if (!active) return;
      gotData = true;
      write(opts.key, value);
      opts.onData(value);
    },
    error: () => {
      if (!active) return;
      // Always surface a dead stream, even after data arrived: swallowing the
      // error here left sections frozen on stale snapshots with phase 'ready'
      // and no way to retry until the page was reloaded.
      opts.onError();
    },
    done: () => {
      if (!active) return;
      if (!gotData) opts.onError();
    },
  });
  return () => {
    active = false;
    unsub();
  };
}

function hasUsableInitial<T>(value: T): boolean {
  if (value == null) return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

export function useDashboardSection<T>(
  key: string,
  make: () => Source<T>,
  fallback: T,
): DashboardSectionSnapshot<T> & { retry: () => void } {
  const authPending = useOptimisticAuthPending();
  const [state, setState] = useState<DashboardSectionSnapshot<T>>(() => {
    const initial = readInstantSnapshot<T>(key, fallback);
    return {
      data: initial,
      phase: hasUsableInitial(initial) ? 'ready' : 'loading',
    };
  });
  const [retrySeq, setRetrySeq] = useState(0);
  const makeRef = useRef(make);
  makeRef.current = make;

  useEffect(() => {
    if (authPending) return;
    const hasInitial = hasUsableInitial(state.data);
    return subscribeDashboardSection<T>({
      key,
      source: sharedDashboardSource(key, () => makeRef.current()),
      hasInitialData: hasInitial,
      onData: (value) => setState({ data: value, phase: 'ready' }),
      onError: () => setState((prev) => ({ ...prev, phase: 'error' })),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, retrySeq, authPending]);

  const retry = useCallback(() => {
    setState((prev) => ({ ...prev, phase: 'loading' }));
    setRetrySeq((n) => n + 1);
  }, []);

  return { ...state, retry };
}
