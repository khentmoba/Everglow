// Tiny, dependency-free URL helpers shared by the dashboard and the manga pages.
// They live apart from katanaService.ts so a dashboard cover preload never
// downloads the whole 150 KB manga catalog/reader service.
import { withMediaToken } from '../../core/utils/mediaToken';

const EDGE_BASE = 'https://everglow-stream.khentplaysmoba.workers.dev';
const FUNCTIONS_BASE = 'https://us-central1-everglow-1c6db.cloudfunctions.net';
const PROXY_IMAGE_URL = `${EDGE_BASE}/proxyMangaKatana`;
const PROXY_MANGA_IMAGE_URL = `${EDGE_BASE}/proxyMangaImage`;
const PROXY_SCANLATION_URL = `${EDGE_BASE}/proxyScanlation`;

const CDN_HOSTS = ['i1', 'i6', 'i7', 'i5', 'i2'];
/** Step 1 = Edge→Functions hop, steps 2..5 = 4 alternate CDN shards, step 6 = .webp/.avif→.jpg. */
export const KATANA_CDN_MAX_FALLBACK_STEP = 6;

export function isCorsMangaProxyUrl(url: string): boolean {
  return (
    url.includes('proxyMangaKatana') ||
    url.includes('proxyMangaImage') ||
    url.includes('proxyMangaKakalotImage') ||
    url.includes('proxyScanlation')
  );
}

export function katanaChapterNumFromId(id: string): string {
  if (id === 'fc') return '';
  const lower = id.toLowerCase();
  const cIdx = lower.lastIndexOf('c');
  if (cIdx < 0 || cIdx === lower.length - 1) return '';
  return lower.slice(cIdx + 1);
}

export function proxyKatanaImageUrl(url: string): string {
  if (!url) return '';
  let u = url;
  if (u.toLowerCase().includes('mangakatana')) u = u.replace(/\.avif(?=$|[?&#])/gi, '.webp');
  if (u.includes('proxyMangaKatana') || u.includes('proxyMangaImage') || u.includes('proxyScanlation')) {
    return withMediaToken(u);
  }
  try {
    const host = new URL(u).host.toLowerCase();
    if (
      host === 'mangakatana.com' ||
      host.endsWith('.mangakatana.com') ||
      host.endsWith('.mangakakalot.com') ||
      host.endsWith('.mkklcdnv6temp.com') ||
      host.endsWith('.catmanga.org')
    ) {
      return withMediaToken(`${PROXY_IMAGE_URL}?url=${encodeURIComponent(u)}`);
    }
    if (host === 'uploads.mangadex.org' || host.endsWith('.mangadex.org') || host.endsWith('.mangadex.network')) {
      return withMediaToken(`${PROXY_MANGA_IMAGE_URL}?url=${encodeURIComponent(u)}`);
    }
    if (
      host.endsWith('.comick.io') ||
      host.endsWith('.comick.pictures') ||
      host.endsWith('.comick.dev') ||
      host.endsWith('.bato.to') ||
      host.endsWith('.bato.si') ||
      host.endsWith('.img.bato.to') ||
      host.endsWith('.mbimg.org')
    ) {
      return withMediaToken(`${PROXY_SCANLATION_URL}?url=${encodeURIComponent(u)}`);
    }
    return u;
  } catch {
    return u;
  }
}

/**
 * Ensures any remote image URL is routed through a CORS-enabled Everglow Cloud Function proxy
 * (`proxyMangaKatana`, `proxyMangaImage`, or `proxyScanlation`) when offscreen canvas analysis
 * is needed (Guided Panel Zoom gutter detection, border cropping, or cover dominant color aura).
 */
export function resolveCorsProxyImageUrl(url: string): string {
  if (!url) return '';
  if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('/')) return url;
  const proxied = proxyKatanaImageUrl(url);
  if (proxied.includes('proxyMangaKatana') || proxied.includes('proxyMangaImage') || proxied.includes('proxyScanlation')) {
    return proxied;
  }
  return withMediaToken(`${PROXY_SCANLATION_URL}?url=${encodeURIComponent(url)}`);
}

function unwrapProxiedImageUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (
      parsed.pathname.includes('proxyMangaKatana') ||
      parsed.pathname.includes('proxyMangaImage') ||
      parsed.pathname.includes('proxyScanlation')
    ) {
      const inner = parsed.searchParams.get('url');
      if (inner) return inner;
    }
  } catch {
    // keep raw url
  }
  return url;
}

function toFunctionsProxyUrl(proxiedOrRaw: string, originalEdgeUrl?: string): string {
  if (originalEdgeUrl && originalEdgeUrl.startsWith(EDGE_BASE)) {
    try {
      const parsed = new URL(originalEdgeUrl);
      if (parsed.searchParams.has('url')) {
        return withMediaToken(`${FUNCTIONS_BASE}${parsed.pathname}?url=${encodeURIComponent(proxiedOrRaw)}`);
      }
    } catch {
      // fall through
    }
    return withMediaToken(originalEdgeUrl.replace(EDGE_BASE, FUNCTIONS_BASE));
  }
  const proxied = proxyKatanaImageUrl(proxiedOrRaw);
  if (proxied.startsWith(EDGE_BASE)) {
    return withMediaToken(proxied.replace(EDGE_BASE, FUNCTIONS_BASE));
  }
  return proxied;
}

function mirrorOrFormatStep(raw: string, mirrorStep: number): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.hostname.toLowerCase() === 'uploads.mangadex.org' && mirrorStep === 1) {
      const stripped = raw.replace(/\.(?:256|512)\.jpg(?=$|[?&#])/i, '');
      if (stripped !== raw) return stripped;
    }
    const m = /^(i\d+)\./.exec(parsed.host);
    if (m) {
      const others = CDN_HOSTS.filter((h) => h !== m[1]);
      if (mirrorStep <= others.length) {
        return raw.replace(`${m[1]}.`, `${others[mirrorStep - 1]}.`);
      }
      // Final fallback step: if .webp/.avif was rewritten or missing, try .jpg on primary mirror.
      if (mirrorStep === others.length + 1 && /\.(?:webp|avif)($|[?&#])/i.test(raw)) {
        return raw.replace(/\.(?:webp|avif)(?=$|[?&#])/i, '.jpg');
      }
      return null;
    }
    if (mirrorStep === 1 && /\.(?:webp|avif)($|[?&#])/i.test(raw)) {
      return raw.replace(/\.(?:webp|avif)(?=$|[?&#])/i, '.jpg');
    }
    return null;
  } catch {
    return null;
  }
}

export function katanaCdnFallback(url: string, step: number): string {
  if (step <= 0) return url;
  const raw = unwrapProxiedImageUrl(url);
  const alreadyFunctions = url.startsWith(FUNCTIONS_BASE);
  const isEdgeWrapped = url.startsWith(EDGE_BASE);
  const primaryProxied = alreadyFunctions ? url : isEdgeWrapped ? url : proxyKatanaImageUrl(raw);
  const usesEdgeProxy = !alreadyFunctions && primaryProxied.startsWith(EDGE_BASE);

  if (usesEdgeProxy) {
    // Step 1 immediately switches from the Cloudflare Edge worker to the
    // us-central1 Cloud Function fallback (works whether `url` was passed raw
    // or already edge-wrapped, including scanlation hosts like asurascans).
    const edgeOrigin = isEdgeWrapped ? url : undefined;
    if (step === 1) return toFunctionsProxyUrl(raw, edgeOrigin);
    const alt = mirrorOrFormatStep(raw, step - 1);
    if (alt) return toFunctionsProxyUrl(alt, edgeOrigin);
    return katanaCdnFallback(url, step - 1);
  }

  return mirrorOrFormatStep(raw, step) ?? url;
}
