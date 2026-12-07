// Eager dashboard preloader for Firestore, Storage, and cached lead photos.
import { AgentMode } from '../../core/agent/agentMode';
import { NetworkQualityService } from '../../core/network/networkQuality';
import { loadFirestore, loadStorage } from '../../core/services/firebaseApp';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';
import { readInstantSnapshot } from '../../core/utils/liveSource';
import { cachedMediaToken, subscribeMediaToken } from '../../core/utils/mediaToken';
import { displayGalleryUrl, type MemoryPhoto } from '../gallery/galleryService';
import { proxyKatanaImageUrl } from '../manga/katanaImageUrls';
import type { KatanaBookmark } from '../manga/katanaService';
import { DASHBOARD_SNAPSHOT_KEYS } from './dashboardLive';
import { getCachedMilestoneImageUrl, resolveMilestoneImageUrl, type Milestone } from './milestoneService';

const PRELOAD_MAX = 16;
const preloadedImageCache = new Map<string, HTMLImageElement>();
clearOnLogout(preloadedImageCache);

function isCorsMangaProxyUrl(url: string): boolean {
  return (
    url.includes('proxyMangaKatana') ||
    url.includes('proxyMangaImage') ||
    url.includes('proxyMangaKakalotImage') ||
    url.includes('proxyScanlation')
  );
}

export function preloadImage(url: string | null | undefined): void {
  if (typeof window === 'undefined' || !url || preloadedImageCache.has(url)) return;
  const img = new Image();
  img.decoding = 'async';
  if (isCorsMangaProxyUrl(url)) img.crossOrigin = 'anonymous';
  img.onload = () => {
    img.onload = null;
    img.onerror = null;
    img.src = '';
  };
  img.onerror = () => {
    img.onload = null;
    img.onerror = null;
    img.src = '';
  };
  img.src = url;
  setBoundedCache(preloadedImageCache, url, img, PRELOAD_MAX);
}

let warmedOnce = false;
let mangaCoversWarmedWithToken = false;
let unsubMediaToken: (() => void) | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    warmedOnce = false;
    mangaCoversWarmedWithToken = false;
    unsubMediaToken?.();
    unsubMediaToken = null;
  });
}

function collectCachedMangaShelfCovers(): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const add = (raw?: string) => {
    if (!raw || seen.has(raw)) return;
    seen.add(raw);
    urls.push(raw);
  };
  try {
    for (const user of ['khentsgdz', 'clairjassen']) {
      const list = readInstantSnapshot<KatanaBookmark[] | null>(`dash:manga:${user}`, null);
      if (!list) continue;
      const reading = list.filter((b) => b.finishedAt == null && b.lastReadChapterId !== '').slice(0, 6);
      const finished = list.filter((b) => b.finishedAt != null).slice(0, 6);
      for (const b of [...reading, ...finished]) add(b.coverUrl);
    }
  } catch {
    // ignore storage errors
  }
  return urls.slice(0, 12);
}

function warmMangaDashboardCovers(): void {
  const covers = collectCachedMangaShelfCovers();
  for (const raw of covers) {
    preloadImage(proxyKatanaImageUrl(raw));
  }
}

/**
 * Starts Firestore + Storage SDK loading and pre-decodes cached gallery, milestone,
 * and Mangacelestia shelf covers the instant the dashboard mounts so scrolling feels instantaneous.
 */
export function warmDashboardResources(): void {
  if (typeof window === 'undefined' || warmedOnce) return;
  warmedOnce = true;

  if (!AgentMode.demo) {
    void loadFirestore().catch(() => undefined);
    void loadStorage().catch(() => undefined);
  }

  // On save-data / slow connections, skip the speculative image preloads
  // below (the images still load when their widgets actually render).
  NetworkQualityService.init();
  if (NetworkQualityService.shouldSkipPrefetch()) return;

  const cachedPhotos = readInstantSnapshot<MemoryPhoto[] | null>(DASHBOARD_SNAPSHOT_KEYS.gallery, null);
  if (cachedPhotos) {
    for (const p of cachedPhotos.slice(0, 6)) {
      preloadImage(displayGalleryUrl(p.thumbUrl || p.imageUrl));
    }
  }

  const cachedMilestones = readInstantSnapshot<Milestone[] | null>(DASHBOARD_SNAPSHOT_KEYS.milestones, null);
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

  // Warm Mangacelestia covers immediately (hits SW cache in <2ms even before token hydrates)
  // and re-warm once the Firebase media token arrives so uncached covers start downloading early.
  warmMangaDashboardCovers();
  if (cachedMediaToken()) {
    mangaCoversWarmedWithToken = true;
  } else if (!unsubMediaToken) {
    unsubMediaToken = subscribeMediaToken(() => {
      if (!cachedMediaToken() || mangaCoversWarmedWithToken) return;
      mangaCoversWarmedWithToken = true;
      warmMangaDashboardCovers();
      unsubMediaToken?.();
      unsubMediaToken = null;
    });
  }

  // Idle-warm Mangacelestia home catalog so opening Mangacelestia from the dashboard is instant.
  // The catalog service is a big module, so it is only fetched once the browser is idle.
  if (!AgentMode.demo) {
    const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    const kick = () => {
      void import('../manga/katanaService').then((katana) => {
        if (cachedMediaToken() && !katana.isKatanaHomeCacheFresh()) {
          void katana.fetchKatanaHome().catch(() => undefined);
        }
      });
    };
    if (typeof ric === 'function') ric(kick, { timeout: 2500 });
    else window.setTimeout(kick, 1200);
  }
}
