// Dashboard resource helper. Speculative offscreen image pre-decoding and eager
// catalog imports (katanaService, Storage SDK) are intentionally skipped on
// Dashboard mount so opening Home stays light on RAM.
import { AgentMode } from '../../core/agent/agentMode';
import { loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { clearOnLogout } from '../../core/utils/boundedCache';

const PRELOAD_MAX = 16;
// Loaded-URL set (strings only, no retained <img>/bitmap): remembers which
// URLs already warmed the HTTP cache this session so a new snapshot identity
// doesn't re-request them, without holding decoded bitmaps hostage.
const preloadedUrls = new Set<string>();
clearOnLogout(preloadedUrls);

function isCorsMangaProxyUrl(url: string): boolean {
  return (
    url.includes('proxyMangaKatana') ||
    url.includes('proxyMangaImage') ||
    url.includes('proxyMangaKakalotImage') ||
    url.includes('proxyScanlation')
  );
}

export function preloadImage(url: string | null | undefined): void {
  if (typeof window === 'undefined' || !url || preloadedUrls.has(url)) return;
  // Reserve the URL synchronously (strings only): a snapshot-identity change
  // while this load is still in flight must not start a duplicate request.
  // Evicted on error below so a transient failure retries next time.
  preloadedUrls.add(url);
  while (preloadedUrls.size > PRELOAD_MAX) {
    const oldest = preloadedUrls.values().next().value;
    // Never evict the URL just reserved (its load is in flight): evicting it
    // would let a duplicate request start, and its later error cleanup
    // could delete a re-reserved entry from a second call.
    if (oldest === undefined || oldest === url) break;
    preloadedUrls.delete(oldest);
  }
  const img = new Image();
  img.decoding = 'async';
  if (isCorsMangaProxyUrl(url)) img.crossOrigin = 'anonymous';
  // Warm the HTTP cache for the visible <img>, then release the detached
  // element so its decoded bitmap can be GC'd instead of duplicating the
  // bitmap the on-screen <img> already holds (tens of MB on a phone).
  // The URL stays in preloadedUrls so the next snapshot identity skips the
  // re-request without retaining the bitmap.
  const release = () => {
    img.onload = null;
    img.onerror = null;
    img.src = '';
  };
  img.onload = () => {
    release();
  };
  img.onerror = () => {
    // A failed preload must not poison the set: forget it so a later call
    // retries (transient network blip) instead of serving a broken entry.
    release();
    preloadedUrls.delete(url);
  };
  img.src = url;
}

let warmedOnce = false;
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    warmedOnce = false;
  });
}

export function warmDashboardResources(): void {
  if (typeof window === 'undefined' || warmedOnce) return;
  warmedOnce = true;

  if (!AgentMode.demo) {
    void loadFirestore().catch((e) => Logger.w(`Dashboard warmup Firestore load failed: ${String(e)}`));
  }
}
