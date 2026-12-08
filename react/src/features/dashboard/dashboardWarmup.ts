// Dashboard resource helper. Speculative offscreen image pre-decoding and eager
// catalog imports (katanaService, Storage SDK) are intentionally skipped on
// Dashboard mount so opening Home stays light on RAM.
import { AgentMode } from '../../core/agent/agentMode';
import { loadFirestore } from '../../core/services/firebaseApp';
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
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    warmedOnce = false;
  });
}

export function warmDashboardResources(): void {
  if (typeof window === 'undefined' || warmedOnce) return;
  warmedOnce = true;

  if (!AgentMode.demo) {
    void loadFirestore().catch(() => undefined);
  }
}
