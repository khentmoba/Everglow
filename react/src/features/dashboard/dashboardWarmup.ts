// Dashboard resource helper. Speculative offscreen image pre-decoding and eager
// catalog imports (katanaService, Storage SDK) are intentionally skipped on
// Dashboard mount so opening Home stays light on RAM.
import { AgentMode } from '../../core/agent/agentMode';
import { loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';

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
  // Warm the HTTP cache for the visible <img>, then release the detached
  // element so its decoded bitmap can be GC'd instead of duplicating the
  // bitmap the on-screen <img> already holds (tens of MB on a phone).
  const release = () => {
    img.onload = null;
    img.onerror = null;
    img.src = '';
    preloadedImageCache.delete(url);
  };
  img.onload = release;
  img.onerror = release;
  img.src = url;
  setBoundedCache(preloadedImageCache, url, img, PRELOAD_MAX);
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
