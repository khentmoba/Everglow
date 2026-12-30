import { ConnectivityService } from '../../core/network/connectivity';
import { NetworkQualityService } from '../../core/network/networkQuality';
import { auth } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { fetchBounded, getIdTokenBounded } from '../../core/utils/abortTimeout';
import { withMediaToken } from '../../core/utils/mediaToken';

const API_V2_BASE = 'https://everglow-1c6db.web.app/api/v2';
const EDGE_BASE = 'https://everglow-stream.khentplaysmoba.workers.dev';
const PROXY_MANGADEX = `${API_V2_BASE}/proxyMangaDex`;
const PROXY_COMICK = `${API_V2_BASE}/proxyComick`;
const PROXY_MANGA_IMAGE = `${EDGE_BASE}/proxyMangaImage`;
const PROXY_SCANLATION = `${EDGE_BASE}/proxyScanlation`;
const PROXY_FETCH_HTML = `${API_V2_BASE}/proxyFetchHtml`;

export interface FallbackChapterResult {
  pages: string[];
  source: 'MangaDex' | 'ComicK' | 'Bato' | 'Scanlation' | '';
}

async function authHeaders(accept = 'application/json'): Promise<Record<string, string>> {
  const headers: Record<string, string> = { Accept: accept };
  const token = await getIdTokenBounded(auth.currentUser);
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function extractChapterNumber(chapterId: string): string {
  const m = /(\d+(?:\.\d+)?)/.exec(chapterId);
  return m ? m[1] : '';
}

function slugToTitle(slug: string): string {
  return slug
    .replace(/\.[0-9]+$/, '')
    .replace(/[-_]+/g, ' ')
    .trim();
}

function proxiedMangaImage(url: string): string {
  if (!url) return '';
  if (url.includes('proxyMangaImage')) return withMediaToken(url);
  return withMediaToken(`${PROXY_MANGA_IMAGE}?url=${encodeURIComponent(url)}`);
}

function proxiedScanlationImage(url: string, referer?: string): string {
  if (!url) return '';
  if (url.includes('proxyScanlation')) return withMediaToken(url);
  const qs = new URLSearchParams({ url });
  if (referer) qs.set('referer', referer);
  return withMediaToken(`${PROXY_SCANLATION}?${qs.toString()}`);
}

async function tryMangaDex(title: string, chapterNum: string, directMangaId = '', signal?: AbortSignal): Promise<string[]> {
  if ((!title && !directMangaId) || !chapterNum) return [];
  try {
    const headers = await authHeaders();
    // fetchBounded splits header/idle budgets so a slow-but-progressing
    // body is not discarded mid-stream; the race signal (when present)
    // only cancels the request, it no longer owns the timeout.
    const timeoutMs = NetworkQualityService.timeoutMs(9000);
    let mangaId = directMangaId;
    if (!mangaId) {
      const searchPath = `/manga?title=${encodeURIComponent(title)}&limit=3&contentRating[]=safe&contentRating[]=suggestive`;
      const searchResp = await fetchBounded(`${PROXY_MANGADEX}?path=${encodeURIComponent(searchPath)}`, {
        headers,
        ...(signal ? { signal } : {}),
      }, timeoutMs);
      if (!searchResp.ok) return [];
      const searchJson = (await searchResp.json()) as { data?: Array<{ id?: string }> };
      mangaId = searchJson.data?.[0]?.id ?? '';
    }
    if (!mangaId) return [];

    const feedPath = `/manga/${mangaId}/feed?translatedLanguage[]=en&chapter=${encodeURIComponent(chapterNum)}&limit=5`;
    const feedResp = await fetchBounded(`${PROXY_MANGADEX}?path=${encodeURIComponent(feedPath)}`, {
      headers,
      ...(signal ? { signal } : {}),
    }, timeoutMs);
    if (!feedResp.ok) return [];
    const feedJson = (await feedResp.json()) as { data?: Array<{ id?: string }> };
    const chId = feedJson.data?.[0]?.id;
    if (!chId) return [];

    const atHomeResp = await fetchBounded(`${PROXY_MANGADEX}?path=${encodeURIComponent(`/at-home/server/${chId}`)}`, {
      headers,
      ...(signal ? { signal } : {}),
    }, timeoutMs);
    if (!atHomeResp.ok) return [];
    const atHome = (await atHomeResp.json()) as {
      baseUrl?: string;
      chapter?: { hash?: string; data?: string[]; dataSaver?: string[] };
    };
    const baseUrl = atHome.baseUrl;
    const hash = atHome.chapter?.hash;
    const files = NetworkQualityService.isSlowConnection
      ? atHome.chapter?.dataSaver ?? atHome.chapter?.data ?? []
      : atHome.chapter?.data ?? atHome.chapter?.dataSaver ?? [];
    const mode = NetworkQualityService.isSlowConnection && atHome.chapter?.dataSaver?.length ? 'data-saver' : 'data';
    if (!baseUrl || !hash || !files.length) return [];
    return files.map((file) => proxiedMangaImage(`${baseUrl}/${mode}/${hash}/${file}`));
  } catch (e) {
    Logger.e('MangaDex fallback failed', e);
    return [];
  }
}

async function tryComick(
  title: string,
  chapterNum: string,
  directHid = '',
  directChapterHid = '',
  signal?: AbortSignal,
): Promise<string[]> {
  if (!directChapterHid && ((!title && !directHid) || !chapterNum)) return [];
  try {
    const headers = await authHeaders();
    const timeoutMs = NetworkQualityService.timeoutMs(9000);
    let chHid = directChapterHid;
    if (!chHid) {
      let hid = directHid;
      if (!hid) {
        const searchResp = await fetchBounded(
          `${PROXY_COMICK}?path=${encodeURIComponent(`/v1.0/search?q=${encodeURIComponent(title)}&limit=3`)}`,
          { headers, ...(signal ? { signal } : {}) },
          timeoutMs,
        );
        if (!searchResp.ok) return [];
        const searchJson = (await searchResp.json()) as Array<{ hid?: string }>;
        hid = (Array.isArray(searchJson) ? searchJson[0]?.hid : undefined) ?? '';
      }
      if (!hid) return [];

      const chResp = await fetchBounded(
        `${PROXY_COMICK}?path=${encodeURIComponent(`/comic/${hid}/chapters?lang=en&chap=${encodeURIComponent(chapterNum)}&limit=5`)}`,
        { headers, ...(signal ? { signal } : {}) },
        timeoutMs,
      );
      if (!chResp.ok) return [];
      const chJson = (await chResp.json()) as { chapters?: Array<{ hid?: string }> };
      chHid = chJson.chapters?.[0]?.hid ?? '';
    }
    if (!chHid) return [];

    const detailResp = await fetchBounded(`${PROXY_COMICK}?path=${encodeURIComponent(`/chapter/${chHid}`)}`, {
      headers,
      ...(signal ? { signal } : {}),
    }, timeoutMs);
    if (!detailResp.ok) return [];
    const detail = (await detailResp.json()) as { chapter?: { md_images?: Array<{ b2key?: string }> } };
    const imgs = detail.chapter?.md_images ?? [];
    return imgs
      .map((img) => (img.b2key ? proxiedScanlationImage(`https://meo.comick.pictures/${img.b2key}`) : ''))
      .filter(Boolean);
  } catch (e) {
    Logger.e('ComicK fallback failed', e);
    return [];
  }
}

async function tryBato(title: string, chapterNum: string, directSeriesId = '', signal?: AbortSignal): Promise<string[]> {
  if ((!title && !directSeriesId) || !chapterNum) return [];
  try {
    const headers = await authHeaders('text/html');
    const timeoutMs = NetworkQualityService.timeoutMs(8000);
    let seriesPath = directSeriesId ? `/series/${encodeURIComponent(directSeriesId)}` : '';
    if (!seriesPath) {
      const searchUrl = `https://bato.to/search?q=${encodeURIComponent(title)}`;
      const resp = await fetchBounded(`${PROXY_FETCH_HTML}?url=${encodeURIComponent(searchUrl)}`, {
        headers,
        ...(signal ? { signal } : {}),
      }, timeoutMs);
      if (!resp.ok) return [];
      const html = await resp.text();
      const seriesMatch = /href="(\/series\/\d+[^"]*)"/.exec(html);
      if (!seriesMatch) return [];
      seriesPath = seriesMatch[1];
    }
    const seriesResp = await fetchBounded(`${PROXY_FETCH_HTML}?url=${encodeURIComponent(`https://bato.to${seriesPath}`)}`, {
      headers,
      ...(signal ? { signal } : {}),
    }, timeoutMs);
    if (!seriesResp.ok) return [];
    const seriesHtml = await seriesResp.text();
    const chRe = new RegExp(`href="(\\/chapter\\/\\d+[^"]*)"[^>]*>[^<]*(?:ch(?:apter)?\\.?\\s*${escapeRegExp(chapterNum)}\\b)`, 'i');
    const chMatch = chRe.exec(seriesHtml);
    if (!chMatch) return [];
    const pageResp = await fetchBounded(`${PROXY_FETCH_HTML}?url=${encodeURIComponent(`https://bato.to${chMatch[1]}`)}`, {
      headers,
      ...(signal ? { signal } : {}),
    }, timeoutMs);
    if (!pageResp.ok) return [];
    const pageHtml = await pageResp.text();
    const imgHttps = /const\s+imgHttps\s*=\s*(\[[\s\S]*?\]);/.exec(pageHtml);
    if (!imgHttps) return [];
    const parsed = JSON.parse(imgHttps[1]) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((u): u is string => typeof u === 'string' && u.startsWith('http'))
      .map((u) => proxiedScanlationImage(u, 'https://bato.to'));
  } catch (e) {
    Logger.e('Bato fallback failed', e);
    return [];
  }
}

const SCANLATION_SITES = [
  { name: 'AsuraScans', baseUrl: 'https://asurascans.com', seriesPath: '/manga/' },
  { name: 'ReaperScans', baseUrl: 'https://reaperscans.com', seriesPath: '/series/' },
  { name: 'ArcaneScans', baseUrl: 'https://arcanescans.com', seriesPath: '/series/' },
];

const SCAN_IMG_EXCLUDE = ['avatar', 'logo', 'icon', 'banner', 'header', 'discord'];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function raceFirstNonEmpty<T>(
  tasks: Array<(signal: AbortSignal) => Promise<T | null>>,
): Promise<T | null> {
  if (tasks.length === 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    let remaining = tasks.length;
    let settled = false;
    const controller = new AbortController();
    for (const run of tasks) {
      void run(controller.signal)
        .then((val) => {
          if (!settled && val != null) {
            settled = true;
            controller.abort();
            resolve(val);
            return;
          }
          remaining -= 1;
          if (!settled && remaining <= 0) resolve(null);
        })
        .catch(() => {
          remaining -= 1;
          if (!settled && remaining <= 0) resolve(null);
        });
    }
  });
}

function linkSignals(
  a?: AbortSignal,
  b?: AbortSignal,
): { signal: AbortSignal; unlink: () => void } {
  if (!a) return { signal: b ?? AbortSignal.timeout(NetworkQualityService.timeoutMs(9000)), unlink: () => {} };
  if (!b) return { signal: a, unlink: () => {} };
  // Native any() forwards both aborts without registering listeners we must
  // remember to remove; fall back to paired listeners that unlink() detaches
  // so a long-lived outer signal does not accumulate one pair per attempt.
  const anyFn = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  if (typeof anyFn === 'function') {
    return { signal: anyFn.call(AbortSignal, [a, b]), unlink: () => {} };
  }
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (a.aborted || b.aborted) {
    controller.abort();
    return { signal: controller.signal, unlink: () => {} };
  }
  a.addEventListener('abort', onAbort, { once: true });
  b.addEventListener('abort', onAbort, { once: true });
  return {
    signal: controller.signal,
    unlink: () => {
      a.removeEventListener('abort', onAbort);
      b.removeEventListener('abort', onAbort);
    },
  };
}

async function tryScanlation(title: string, chapterNum: string, signal?: AbortSignal): Promise<string[]> {
  if (!title || !chapterNum) return [];
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  if (!slug) return [];
  const headers = await authHeaders('text/html');
  const chRe = new RegExp(`href="(https?:\\/\\/[^"]*?(?:chapter|ch)[-_]${escapeRegExp(chapterNum)}(?:[^0-9"][^"]*)?)"`, 'i');
  const winner = await raceFirstNonEmpty(
    SCANLATION_SITES.map((site) => async (raceSignal: AbortSignal) => {
      // Link the outer race signal (tryScanlation arg) with the inner race's
      // signal so either abort cancels the per-site fetches; fetchBounded
      // owns the 7000ms header/idle budget per request.
      const { signal: combined, unlink } = linkSignals(signal, raceSignal);
      try {
        const seriesUrl = `${site.baseUrl}${site.seriesPath}${slug}/`;
        const resp = await fetchBounded(`${PROXY_FETCH_HTML}?url=${encodeURIComponent(seriesUrl)}`, {
          headers,
          signal: combined,
        }, NetworkQualityService.timeoutMs(7000));
        if (!resp.ok) return null;
        const html = await resp.text();
        const chMatch = chRe.exec(html);
        if (!chMatch) return null;
        const chResp = await fetchBounded(`${PROXY_FETCH_HTML}?url=${encodeURIComponent(chMatch[1])}`, {
          headers,
          signal: combined,
        }, NetworkQualityService.timeoutMs(7000));
        if (!chResp.ok) return null;
        const chHtml = await chResp.text();
        const imgs: string[] = [];
        const seen = new Set<string>();
        const imgRe = /<img[^>]*src="(https?:\/\/[^"]+)"[^>]*>/gi;
        let m: RegExpExecArray | null;
        while ((m = imgRe.exec(chHtml)) !== null) {
          const u = m[1];
          const lower = u.toLowerCase();
          if (SCAN_IMG_EXCLUDE.some((ex) => lower.includes(ex))) continue;
          if (!seen.has(u)) {
            seen.add(u);
            imgs.push(proxiedScanlationImage(u, site.baseUrl));
          }
        }
        return imgs.length >= 3 ? imgs : null;
      } catch {
        return null;
      } finally {
        unlink();
      }
    }),
  );
  return winner ?? [];
}

/**
 * Multi-source chapter fallback ported from Flutter's MangaDex, ComicK, Bato, and Scanlation services.
 * Only runs when MangaKatana fails to return chapter pages.
 */
export async function fetchFallbackChapterPages(slugOrTitle: string, chapterId: string): Promise<FallbackChapterResult> {
  if (!ConnectivityService.isOnline) return { pages: [], source: '' };
  const mdMatch = /^md-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(slugOrTitle);
  const ckMatch = /^ck-([a-z0-9_-]+)$/i.exec(slugOrTitle);
  const btMatch = /^bt-(\d+)$/i.exec(slugOrTitle);
  const directMdId = mdMatch ? mdMatch[1] : '';
  const directCkHid = ckMatch ? ckMatch[1] : '';
  const directBtId = btMatch ? btMatch[1] : '';
  const directCkChapterHid = /^ck-([a-z0-9_-]+)$/i.exec(chapterId)?.[1] ?? '';
  const title = slugToTitle(slugOrTitle.replace(/^(md-|ck-|bt-)/i, ''));
  const chapterNum = directCkChapterHid ? '' : extractChapterNumber(chapterId);
  if ((!title && !directMdId && !directCkHid && !directBtId) || (!chapterNum && !directCkChapterHid)) {
    return { pages: [], source: '' };
  }

  const mdProvider: { name: FallbackChapterResult['source']; fn: (signal?: AbortSignal) => Promise<string[]> } = {
    name: 'MangaDex',
    fn: (signal) => tryMangaDex(title, chapterNum, directMdId, signal),
  };
  const ckProvider: { name: FallbackChapterResult['source']; fn: (signal?: AbortSignal) => Promise<string[]> } = {
    name: 'ComicK',
    fn: (signal) => tryComick(title, chapterNum, directCkHid, directCkChapterHid, signal),
  };
  const btProvider: { name: FallbackChapterResult['source']; fn: (signal?: AbortSignal) => Promise<string[]> } = {
    name: 'Bato',
    fn: (signal) => tryBato(title, chapterNum, directBtId, signal),
  };
  const scanProvider: { name: FallbackChapterResult['source']; fn: (signal?: AbortSignal) => Promise<string[]> } = {
    name: 'Scanlation',
    fn: (signal) => tryScanlation(title, chapterNum, signal),
  };

  const hasDirect = Boolean(directMdId || directCkHid || directCkChapterHid || directBtId);
  const primaryProvider = directCkHid || directCkChapterHid
    ? ckProvider
    : directBtId
      ? btProvider
      : mdProvider;

  if (hasDirect) {
    const primaryPages = await primaryProvider.fn();
    if (primaryPages.length > 0) {
      return { pages: primaryPages, source: primaryProvider.name };
    }
    const secondary = [mdProvider, ckProvider, btProvider].filter((p) => p !== primaryProvider);
    const raceHit = await raceFirstNonEmpty(
      secondary.map((p) => async (signal: AbortSignal) => {
        const pages = await p.fn(signal);
        return pages.length > 0 ? { pages, source: p.name } : null;
      }),
    );
    if (raceHit) return raceHit;
    const scanPages = await scanProvider.fn();
    if (scanPages.length > 0) return { pages: scanPages, source: scanProvider.name };
    return { pages: [], source: '' };
  }

  // Generic fallback: race MangaDex, ComicK, and Bato in parallel instead of waiting 9s+ per provider sequentially.
  const raceHit = await raceFirstNonEmpty(
    [mdProvider, ckProvider, btProvider].map((p) => async (signal: AbortSignal) => {
      const pages = await p.fn(signal);
      return pages.length > 0 ? { pages, source: p.name } : null;
    }),
  );
  if (raceHit) return raceHit;
  const scanPages = await scanProvider.fn();
  if (scanPages.length > 0) return { pages: scanPages, source: scanProvider.name };
  return { pages: [], source: '' };
}
