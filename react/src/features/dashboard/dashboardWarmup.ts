// Eager dashboard preloader & shared live-stream deduplicator.
// Eliminates duplicate Firestore listeners and warms cached photos before scroll.
import { AgentMode } from '../../core/agent/agentMode';
import { loadFirestore, loadStorage } from '../../core/services/firebaseApp';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';
import { readInstantSnapshot, type Listener, type Source } from '../../core/utils/liveSource';
import { displayGalleryUrl, type MemoryPhoto } from '../gallery/galleryService';
import { getCachedMilestoneImageUrl, resolveMilestoneImageUrl, type Milestone } from './milestoneService';

const PRELOAD_MAX = 36;
const preloadedImageCache = new Map<string, HTMLImageElement>();
clearOnLogout(preloadedImageCache);

export function preloadImage(url: string | null | undefined): void {
  if (typeof window === 'undefined' || !url || preloadedImageCache.has(url)) return;
  const img = new Image();
  img.decoding = 'async';
  img.src = url;
  setBoundedCache(preloadedImageCache, url, img, PRELOAD_MAX);
}

type SharedEntry<T> = {
  listeners: Set<Listener<T>>;
  hasValue: boolean;
  lastValue: T | undefined;
  unsub: (() => void) | null;
};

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
      setBoundedCache(sharedStreamCache, key, entry as SharedEntry<unknown>, 24);
    }
    entry.listeners.add(listener);
    if (entry.hasValue) {
      const value = entry.lastValue as T;
      queueMicrotask(() => {
        if (entry?.listeners.has(listener)) listener.data(value);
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
          // liveSource.withFirestoreTimeout treats errors before first data as terminal,
          // while post-first-data errors leave the Firestore listener alive.
          if (!currentEntry.hasValue) detachUnderlying();
          for (const l of [...currentEntry.listeners]) l.error?.(e);
        },
        done: () => {
          detachUnderlying();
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

let warmedOnce = false;
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    warmedOnce = false;
  });
}

/**
 * Starts Firestore + Storage SDK loading and pre-decodes cached gallery & milestone
 * lead photos the instant the dashboard mounts so scrolling feels instantaneous.
 */
export function warmDashboardResources(): void {
  if (typeof window === 'undefined' || warmedOnce) return;
  warmedOnce = true;

  if (!AgentMode.demo) {
    void loadFirestore().catch(() => undefined);
    void loadStorage().catch(() => undefined);
  }

  const cachedPhotos = readInstantSnapshot<MemoryPhoto[] | null>('dash:gallery:6', null);
  if (cachedPhotos) {
    for (const p of cachedPhotos.slice(0, 6)) {
      preloadImage(displayGalleryUrl(p.thumbUrl || p.imageUrl));
    }
  }

  const cachedMilestones = readInstantSnapshot<Milestone[] | null>('dash:milestones:12', null);
  if (cachedMilestones) {
    for (const m of cachedMilestones.slice(0, 6)) {
      const lead = m.imageUrls[0];
      if (!lead) continue;
      const known = getCachedMilestoneImageUrl(lead);
      if (known) {
        preloadImage(known);
      } else {
        void resolveMilestoneImageUrl(lead).then((url) => preloadImage(url));
      }
    }
  }
}
