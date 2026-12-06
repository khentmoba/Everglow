// Eager dashboard preloader for Firestore, Storage, and cached lead photos.
import { AgentMode } from '../../core/agent/agentMode';
import { loadFirestore, loadStorage } from '../../core/services/firebaseApp';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';
import { readInstantSnapshot } from '../../core/utils/liveSource';
import { displayGalleryUrl, type MemoryPhoto } from '../gallery/galleryService';
import { DASHBOARD_SNAPSHOT_KEYS } from './dashboardLive';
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
}
