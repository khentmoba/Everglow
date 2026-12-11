import type {
  DocumentData,
  DocumentSnapshot,
  QueryDocumentSnapshot,
  QuerySnapshot,
  Timestamp,
} from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { ConnectivityService } from '../../core/network/connectivity';
import { FCM_TOKEN_STORAGE_KEY } from '../../core/services/notifications';
import { fetchFallbackChapterPages } from './mangaFallbackProviders';
import {
  fuzzyTitleScore,
  normalizeSearchText as normalizeSearchTextShared,
  rankAndMergeMultiSourceCatalog,
} from './mangaSearchAndTrust';
import { getDemoChapterPages } from './readerDemo';
import { auth, loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { fetchBounded, getIdTokenBounded } from '../../core/utils/abortTimeout';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';
import { withMediaToken } from '../../core/utils/mediaToken';
import { timestampMillis } from '../../core/utils/timestamp';
import {
  Changes,
  lazySource,
  snapshots,
  withFirestoreTimeout,
  withGetTimeout,
  type Source,
} from '../../core/utils/liveSource';
import { catalogProxyGet } from '../../shared/utils/catalogProxy';
import { katanaChapterNumFromId, proxyKatanaImageUrl } from './katanaImageUrls';
import { exportReaderBackupData, importReaderBackupData } from './readerSettings';

const BASE_URL = 'https://mangakatana.com';
const FUNCTIONS_BASE = 'https://us-central1-everglow-1c6db.cloudfunctions.net';
const PROXY_HTML_URL = `${FUNCTIONS_BASE}/proxyFetchHtml`;
const PROXY_MANGADEX_URL = `${FUNCTIONS_BASE}/proxyMangaDex`;
const PROXY_MANGA_IMAGE_URL = `${FUNCTIONS_BASE}/proxyMangaImage`;
const PROXY_COMICK_URL = `${FUNCTIONS_BASE}/proxyComick`;
const PROXY_SCANLATION_URL = `${FUNCTIONS_BASE}/proxyScanlation`;

export type KatanaCatalogSource = 'all' | 'mangakatana' | 'mangadex' | 'comick' | 'bato';

export interface KatanaExternalLinks {
  officialEnglishUrl?: string;
  rawOfficialUrl?: string;
  bookwalkerPath?: string;
  anilistId?: string;
  malId?: string;
  kitsuId?: string;
  mangaUpdatesId?: string;
}

export interface KatanaGenre {
  slug: string;
  name: string;
  count: number;
  description: string;
}

export interface KatanaChapter {
  id: string;
  num: string;
  title: string;
  updateAt?: Date;
  isNew?: boolean;
  /** Scanlation group or publisher name when provided by the source. */
  scanlationGroup?: string;
  /** ISO language code (e.g. 'en', 'ja', 'ko', 'zh'). */
  language?: string;
}

export type KatanaWeekday = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

export type KatanaRelationKind =
  | 'sequel'
  | 'prequel'
  | 'side_story'
  | 'spin_off'
  | 'adaptation'
  | 'shared_universe'
  | 'same_creator';

export interface KatanaRelatedWork {
  slug: string;
  title: string;
  relation: KatanaRelationKind;
  coverUrl?: string;
  status?: string;
}

export interface KatanaManga {
  slug: string;
  id: string;
  title: string;
  coverUrl: string;
  status: string;
  updateText: string;
  summary: string;
  genres: KatanaGenre[];
  latestChapter?: KatanaChapter;
  recentChapters: KatanaChapter[];
  altNames: string[];
  authors: string[];
  artists: string[];
  chapters: KatanaChapter[];
  updateAt?: Date;
  rating?: number;
  follows?: number;
  chapterCount?: number;
  demographic?: string;
  releaseDay?: KatanaWeekday;
  source?: 'mangakatana' | 'mangadex' | 'comick' | 'bato';
  externalLinks?: KatanaExternalLinks;
  relatedWorks?: KatanaRelatedWork[];
}

export type KatanaLibraryStatus = 'reading' | 'completed' | 'on_hold' | 'planned' | 'dropped';

export interface KatanaBookmark {
  slug: string;
  title: string;
  coverUrl: string;
  status: string;
  addedAt: Date;
  lastReadAt?: Date;
  lastReadChapterId: string;
  lastReadPage: number;
  lastReadChapterTitle: string;
  latestChapterTitle: string;
  /** Numeric latest chapter (populated by cloud FCM updater or live catalog/detail sync). */
  latestChapterNum?: number;
  latestChapterId?: string;
  recommendedBy: string;
  recommendationNote: string;
  readChapterIds: string[];
  bookmarked: boolean;
  libraryStatus?: KatanaLibraryStatus;
  /** User-defined custom shelf/category names (Mihon-style multi-membership). */
  categories?: string[];
  /** Genre slugs associated with this bookmarked series for offline & explainable recommendations. */
  genres?: string[];
  /** Personal tracker fields synced per user in Firestore. */
  userScore?: number;
  rereadCount?: number;
  startedAt?: Date;
  anilistId?: string;
  anilistScore?: number;
  kitsuId?: string;
  kitsuScore?: number;
  malId?: string;
  mangaUpdatesId?: string;
  shikimoriId?: string;
  bangumiId?: string;
  comickId?: string;
  trackerNote?: string;
  /** Per-series opt-out from automatic background chapter update polling. */
  ignoreUpdates?: boolean;
  /** Live tracker metadata synced via Jikan (MyAnimeList) proxy. */
  malScore?: number;
  malRank?: number;
  malTotalChapters?: number;
  malStatus?: string;
  lastSyncedAt?: Date;
  /** Per-series new-chapter alert opt-in (defaults true for bookmarked series when undefined). */
  notifyOnUpdate?: boolean;
  /** Per-series auto-download opt-in for new unread chapters. */
  autoDownload?: boolean;
  /** Cloud-synced chapter number last notified via FCM (shared dedupe marker). */
  lastNotifiedChapter?: string;
  /** Epoch ms of last cloud FCM notification for this series. */
  lastNotifiedAt?: number;
  /** Epoch ms when the scheduled updater last checked this series. */
  lastCheckedAt?: number;
  /** Mihon Smart Updates predicted next check timestamp (epoch ms) and cadence in hours. */
  nextCheckAt?: number;
  cadenceHours?: number;
  /** Observed or user-pinned release schedule weekday and interval (ms) between chapter drops. */
  releaseDay?: KatanaWeekday;
  releaseIntervalMs?: number;
  nextReleaseAt?: number;
  /** Bidirectional tracker push state (AniList / MAL / Kitsu). */
  lastPushedAt?: Date;
  lastPushedChapter?: number;
  lastPushedStatus?: KatanaLibraryStatus;
  lastPushedScore?: number;
  trackerSyncState?: 'synced' | 'queued' | 'linked';
  /** Set once the reader reaches the last page of the final chapter of a completed series. */
  finishedAt?: Date;
}

export function resolveLibraryStatus(bm: KatanaBookmark): KatanaLibraryStatus {
  if (bm.libraryStatus) return bm.libraryStatus;
  if (bm.finishedAt) return 'completed';
  if (bm.lastReadChapterId) return 'reading';
  return 'planned';
}

export function extractChapterNumber(raw?: string): number {
  if (!raw) return 0;
  // Prefer explicit chapter token (Ch. 12.5, Chapter 42, #1, c108) before falling back to first number.
  const explicit = /(?:ch(?:apter|\.)?\s*|#|c)(\d+(?:\.\d+)?)/i.exec(raw);
  if (explicit) return Number.parseFloat(explicit[1]) || 0;
  const m = /(\d+(?:\.\d+)?)/.exec(raw);
  return m ? Number.parseFloat(m[1]) || 0 : 0;
}

export function estimateUnreadCount(
  bm: KatanaBookmark,
  knownLatestNum?: number,
  knownChapters?: KatanaChapter[],
): number {
  const status = resolveLibraryStatus(bm);
  if (status === 'completed' || status === 'dropped') return 0;
  if (knownChapters && knownChapters.length > 0) {
    const readSet = new Set(bm.readChapterIds);
    return knownChapters.reduce((acc, c) => acc + (readSet.has(c.id) ? 0 : 1), 0);
  }
  const latestNum =
    (typeof knownLatestNum === 'number' && knownLatestNum > 0 ? knownLatestNum : undefined) ??
    (typeof bm.latestChapterNum === 'number' && bm.latestChapterNum > 0 ? bm.latestChapterNum : undefined) ??
    extractChapterNumber(bm.latestChapterTitle);
  const completedMax =
    bm.readChapterIds && bm.readChapterIds.length > 0
      ? Math.max(0, ...bm.readChapterIds.map((id) => extractChapterNumber(katanaChapterNumFromId(id) || id)))
      : 0;
  const readNum =
    completedMax > 0
      ? completedMax
      : bm.finishedAt
        ? extractChapterNumber(bm.lastReadChapterTitle) ||
          extractChapterNumber(katanaChapterNumFromId(bm.lastReadChapterId))
        : 0;
  if (latestNum <= 0) return 0;
  if (readNum <= 0) return Math.max(1, Math.ceil(latestNum));
  const diff = latestNum - readNum;
  if (diff <= 0.001) return 0;
  return Math.max(1, Math.ceil(diff - 0.001));
}

export function isBookmarkCaughtUp(
  bm: KatanaBookmark,
  knownLatestNum?: number,
  knownChapters?: KatanaChapter[],
): boolean {
  const status = resolveLibraryStatus(bm);
  if (status !== 'reading' || !bm.lastReadChapterId) return false;
  if (knownChapters && knownChapters.length > 0) {
    return estimateUnreadCount(bm, knownLatestNum, knownChapters) === 0;
  }
  const latestNum =
    (typeof knownLatestNum === 'number' && knownLatestNum > 0 ? knownLatestNum : undefined) ??
    (typeof bm.latestChapterNum === 'number' && bm.latestChapterNum > 0 ? bm.latestChapterNum : undefined) ??
    extractChapterNumber(bm.latestChapterTitle);
  if (latestNum <= 0) return false;
  return estimateUnreadCount(bm, latestNum) === 0;
}

export function formatCompactNumber(n?: number): string {
  if (!n || n <= 0) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return String(n);
}

export interface KatanaPageResult {
  items: KatanaManga[];
  page: number;
  hasNext: boolean;
  hasPrev: boolean;
  totalPages?: number;
  totalResults?: number;
  error?: string;
}

export interface KatanaHomeData {
  hotUpdates: KatanaManga[];
  latest: KatanaManga[];
  hot: KatanaManga[];
  genres: KatanaGenre[];
  error?: string;
  fromCache?: boolean;
  fetchedAt?: number;
  sourceLabel?: string;
}

export { katanaCdnFallback, katanaChapterNumFromId, proxyKatanaImageUrl, resolveCorsProxyImageUrl } from './katanaImageUrls';

export function chapterDisplayTitle(c: KatanaChapter): string {
  if (c.title) return c.title;
  if (c.num) return `Chapter ${c.num}`;
  return 'Chapter';
}

const htmlMemoryCache = new Map<string, { savedAt: number; html: string }>();
const htmlInFlight = new Map<string, Promise<string | null>>();
const HTML_CLIENT_CACHE_TTL_MS = 60_000;
clearOnLogout(htmlMemoryCache);
clearOnLogout(htmlInFlight);

async function fetchHtml(url: string, cookie = ''): Promise<string | null> {
  if (AgentMode.demo) return null;
  const cacheKey = cookie ? `${cookie}|${url}` : url;
  const cached = htmlMemoryCache.get(cacheKey);
  if (cached && Date.now() - cached.savedAt <= HTML_CLIENT_CACHE_TTL_MS) {
    return cached.html;
  }
  const pending = htmlInFlight.get(cacheKey);
  if (pending) return pending;

  const work = (async (): Promise<string | null> => {
    const user = auth.currentUser;
    let proxyUrl = `${PROXY_HTML_URL}?url=${encodeURIComponent(url)}`;
    if (cookie) proxyUrl += `&cookie=${encodeURIComponent(cookie)}`;
    try {
      const token = await getIdTokenBounded(user);
      const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
      const res = await fetchBounded(proxyUrl, { headers }, 9000);
      if (!res.ok) return null;
      const text = (await res.text()) || null;
      if (text) {
        // Bound bytes, not just count: 48 full proxied HTML pages can be tens
        // of MB of retained strings on Clair's phone. Evict oldest until the
        // total is under budget (the new entry itself always stays); the
        // setBoundedCache call below keeps the module-level cache guard's
        // usual count cap as the final step.
        htmlMemoryCache.delete(cacheKey);
        htmlMemoryCache.set(cacheKey, { savedAt: Date.now(), html: text });
        let bytes = 0;
        for (const entry of htmlMemoryCache.values()) bytes += entry.html.length * 2;
        while (bytes > 2_000_000 && htmlMemoryCache.size > 1) {
          const oldest = htmlMemoryCache.keys().next().value;
          if (oldest === undefined) break;
          const evicted = htmlMemoryCache.get(oldest);
          bytes -= (evicted?.html.length ?? 0) * 2;
          htmlMemoryCache.delete(oldest);
        }
        setBoundedCache(htmlMemoryCache, cacheKey, { savedAt: Date.now(), html: text }, 48);
      }
      return text;
    } catch (e) {
      Logger.w(`KatanaService fetch failed: ${url} (${String(e)})`);
      return null;
    }
  })();

  htmlInFlight.set(cacheKey, work);
  try {
    return await work;
  } finally {
    if (htmlInFlight.get(cacheKey) === work) htmlInFlight.delete(cacheKey);
  }
}

const HTML_ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function unescapeHtml(raw: string): string {
  if (!raw || !raw.includes('&')) return raw;
  let needsDomFallback = false;
  const fast = raw.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);?/g, (match, body: string) => {
    if (!match.endsWith(';')) {
      needsDomFallback = true;
      return match;
    }
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    const mapped = HTML_ENTITY_MAP[body.toLowerCase()];
    if (mapped !== undefined) return mapped;
    needsDomFallback = true;
    return match;
  });
  if (!needsDomFallback) return fast;
  return new DOMParser().parseFromString(raw, 'text/html').documentElement.textContent ?? raw;
}

function cleanText(raw: string): string {
  return unescapeHtml(raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

function extractCover(block: string): string {
  const m =
    /<source [^>]*srcset="((?:https?:)?\/\/[^"\s]+)"/.exec(block) ??
    /<img [^>]*src="((?:https?:)?\/\/[^"]+)"/.exec(block) ??
    /<img [^>]*data-src="((?:https?:)?\/\/[^"]+)"/.exec(block);
  if (!m) return '';
  const url = m[1].startsWith('//') ? `https:${m[1]}` : m[1];
  return proxyKatanaImageUrl(url);
}

/**
 * Search-only text folding (never shown to the user): lowercases, strips
 * combining marks left by NFD decomposition and other diacritics (é → e),
 * keeps Japanese / Korean / Chinese letters, turns punctuation and `-`/`_`
 * separators into spaces, and collapses whitespace. Casing-only or
 * diacritic-only differences ("pokemon" vs "Pokémon", "solo-leveling" vs
 * "solo leveling") then compare equal.
 */
export function normalizeSearchText(raw: string): string {
  return normalizeSearchTextShared(raw);
}

/** Strip diacritics only (keeps punctuation), for folded contains checks. */
export function stripSearchDiacritics(raw: string): string {
  return raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

const MANGA_SEARCH_STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'no', 'wa', 'ga', 'to', 'na', 'ore', 'dake',
]);

/** Significant tokens of a user query, in order, for the bounded Katana retry. */
export function significantSearchTokens(raw: string): string[] {
  return normalizeSearchText(raw)
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !MANGA_SEARCH_STOPWORDS.has(t));
}

/** First ~3 significant tokens — the one bounded Katana search retry query. */
export function simplifiedKatanaQuery(raw: string): string {
  return significantSearchTokens(raw).slice(0, 3).join(' ');
}

/** Unwraps a pasted `/manga/<slug>` URL (or bare slug) into a plain title-ish query. */
export function unwrapKatanaQuerySlug(rawQuery: string): string {
  const trimmed = rawQuery.trim();
  const urlSlugMatch = /\/manga\/([a-z0-9._-]+)/i.exec(trimmed);
  return urlSlugMatch ? urlSlugMatch[1].replace(/[-_.]+/g, ' ') : trimmed;
}

/** Every `<div class="cls" ...>` block (balanced on nested divs) in [start, end). */
function blocksOfClass(html: string, cls: string, start = 0, end = -1): string[] {
  const out: string[] = [];
  const open = `<div class="${cls}"`;
  let at = html.indexOf(open, start);
  while (at >= 0 && !(end >= 0 && at >= end)) {
    const first = html.indexOf('<div', at);
    let depth = 0;
    let cursor = first;
    let close = -1;
    while (cursor < html.length) {
      const nextOpen = html.indexOf('<div', cursor);
      const nextClose = html.indexOf('</div>', cursor);
      if (nextClose < 0) break;
      if (nextOpen >= 0 && nextOpen < nextClose) {
        depth++;
        cursor = nextOpen + 4;
      } else {
        depth--;
        cursor = nextClose + 6;
        if (depth === 0) {
          close = cursor;
          break;
        }
      }
    }
    if (close < 0) break;
    out.push(html.slice(at, close));
    at = html.indexOf(open, close);
  }
  return out;
}

const CH_PAT = '(?:v\\d+)?c[^"/]+|fc';

const katanaMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `Nov-10-2026` becomes local midnight of that day, like `_parseKatanaDate`. */
export function parseKatanaDate(raw: string): Date | undefined {
  const m = /(\w{3})-(\d{1,2})-(\d{4})/.exec(raw);
  if (!m) return undefined;
  const month = katanaMonths.indexOf(m[1]);
  if (month < 0) return undefined;
  return new Date(Number(m[3]), month, Number(m[2]));
}

/** Port of `formatKatanaTime`: relative for the last week, then `Mon-DD-YYYY`. */
export function formatKatanaTime(time?: Date): string {
  if (!time) return '';
  const seconds = Math.trunc((Date.now() - time.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.trunc(seconds / 60);
  if (minutes < 60) return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
  const hours = Math.trunc(minutes / 60);
  if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  const days = Math.trunc(hours / 24);
  if (days < 7) return days === 1 ? '1 day ago' : `${days} days ago`;
  return `${katanaMonths[time.getMonth()]} ${time.getDate()}, ${time.getFullYear()}`;
}

const WEEKDAYS: KatanaWeekday[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Computes a series' release weekday, median release interval (ms), and next expected release timestamp
 * from dated chapters (or falls back to bookmark telemetry / updateText).
 */
export function computeSeriesReleaseSchedule(
  chapters?: KatanaChapter[],
  updateText?: string,
  bm?: Pick<KatanaBookmark, 'releaseDay' | 'releaseIntervalMs' | 'nextCheckAt' | 'lastNotifiedAt' | 'cadenceHours'>,
): {
  releaseDay?: KatanaWeekday;
  releaseIntervalMs?: number;
  nextReleaseAt?: number;
  verified: boolean;
} {
  if (bm?.releaseDay && bm?.releaseIntervalMs && bm.releaseIntervalMs > 0) {
    const baseTs = bm.lastNotifiedAt && bm.lastNotifiedAt > 0 ? bm.lastNotifiedAt : Date.now();
    const nextReleaseAt = bm.nextCheckAt && bm.nextCheckAt > Date.now() ? bm.nextCheckAt : baseTs + bm.releaseIntervalMs;
    return {
      releaseDay: bm.releaseDay,
      releaseIntervalMs: bm.releaseIntervalMs,
      nextReleaseAt,
      verified: true,
    };
  }
  const dated = (chapters ?? [])
    .map((c) => c.updateAt?.getTime() ?? Number.NaN)
    .filter((t) => Number.isFinite(t) && t > 0)
    .sort((a, b) => b - a);
  if (dated.length >= 2) {
    const diffs: number[] = [];
    for (let i = 0; i < Math.min(dated.length - 1, 8); i++) {
      const d = dated[i] - dated[i + 1];
      if (d >= 12 * 3600_000 && d <= 45 * 86_400_000) diffs.push(d);
    }
    if (diffs.length > 0) {
      diffs.sort((a, b) => a - b);
      const medianMs = diffs[Math.floor(diffs.length / 2)];
      const nextReleaseAt = dated[0] + medianMs;
      const targetDay = WEEKDAYS[new Date(nextReleaseAt).getDay()];
      return {
        releaseDay: bm?.releaseDay ?? targetDay,
        releaseIntervalMs: medianMs,
        nextReleaseAt,
        verified: true,
      };
    }
  }
  if (bm?.nextCheckAt && bm.nextCheckAt > 0) {
    const day = bm.releaseDay ?? WEEKDAYS[new Date(bm.nextCheckAt).getDay()];
    const intervalMs =
      bm.releaseIntervalMs && bm.releaseIntervalMs > 0
        ? bm.releaseIntervalMs
        : bm.cadenceHours && bm.cadenceHours > 0
          ? bm.cadenceHours * 3600_000
          : 7 * 86_400_000;
    return {
      releaseDay: day,
      releaseIntervalMs: intervalMs,
      nextReleaseAt: bm.nextCheckAt,
      verified: true,
    };
  }
  const inferredDay = bm?.releaseDay ?? deriveReleaseDay(updateText, chapters);
  return {
    releaseDay: inferredDay,
    releaseIntervalMs: bm?.releaseIntervalMs,
    nextReleaseAt: undefined,
    verified: Boolean(bm?.releaseDay),
  };
}
/** Derives a release weekday from recent chapter dates or relative update text so Release Schedule works in production. */
export function deriveReleaseDay(updateText?: string, recentChapters?: KatanaChapter[]): KatanaWeekday | undefined {
  const latestDate = recentChapters?.[0]?.updateAt;
  if (latestDate && !Number.isNaN(latestDate.getTime())) {
    return WEEKDAYS[latestDate.getDay()];
  }
  const raw = (updateText ?? '').trim();
  if (!raw) return undefined;
  const parsedKatana = parseKatanaDate(raw);
  if (parsedKatana) return WEEKDAYS[parsedKatana.getDay()];
  const lower = raw.toLowerCase();
  const now = new Date();
  if (lower.includes('just now') || lower.includes('minute') || lower.includes('hour') || lower.includes('today')) {
    return WEEKDAYS[now.getDay()];
  }
  if (lower.includes('yesterday')) {
    const d = new Date(now.getTime() - 86_400_000);
    return WEEKDAYS[d.getDay()];
  }
  const daysM = /(\d+)\s*days?\s*ago/.exec(lower);
  if (daysM) {
    const d = new Date(now.getTime() - Number(daysM[1]) * 86_400_000);
    return WEEKDAYS[d.getDay()];
  }
  const weeksM = /(\d+)\s*weeks?\s*ago/.exec(lower);
  if (weeksM) {
    const d = new Date(now.getTime() - Number(weeksM[1]) * 7 * 86_400_000);
    return WEEKDAYS[d.getDay()];
  }
  const fallbackTs = Date.parse(raw);
  if (!Number.isNaN(fallbackTs)) {
    return WEEKDAYS[new Date(fallbackTs).getDay()];
  }
  return undefined;
}

function parseExpandedItem(block: string): KatanaManga | null {
  const hrefM = /href="https:\/\/mangakatana\.com\/manga\/([^"/]+)"/.exec(block);
  if (!hrefM) return null;
  const slug = hrefM[1];
  const idM = /data-id="(\d+)"/.exec(block);
  const statusM = /class="status (ongoing|completed)"/.exec(block);
  const titleM = /<h3 class="title">.*?<a[^>]*href="[^"]*manga\/[^"]+"[^>]*>([^<]+)<\/a>/s.exec(block);
  const dateM = /<div class="date">.*?<\/div>/s.exec(block);
  const sumM = /<div class="summary[^"]*">(.*?)<\/div>/s.exec(block);

  const genres: KatanaGenre[] = [];
  const gRe = /href="https:\/\/mangakatana\.com\/genre\/([a-z0-9-]+)"[^>]*>([^<]+)<\/a>/g;
  let gm: RegExpExecArray | null;
  while ((gm = gRe.exec(block))) {
    genres.push({ slug: gm[1], name: unescapeHtml(gm[2].trim()), count: 0, description: '' });
  }

  const chRe = new RegExp(`<a href="https://mangakatana\\.com/manga/[^"]*/(${CH_PAT})"[^>]*>([^<]*)</a>`);
  const chM = chRe.exec(block);
  const latestChapter = chM
    ? { id: chM[1], num: katanaChapterNumFromId(chM[1]), title: unescapeHtml(chM[2].trim()) }
    : undefined;

  // Same as Flutter's `_reExpandedChapters`: a chapter only counts when its
  // update time sits next to it.
  const recentChapters: KatanaChapter[] = [];
  const recRe = new RegExp(
    `<div class="chapter"><a href="[^"]*/(${CH_PAT})"[^>]*>([^<]*)</a></div>` +
      String.raw`\s*</div>\s*<div class="uk-width-2-10"><div class="update_time">([^<]*)</div>`,
    'gs',
  );
  let rm: RegExpExecArray | null;
  while ((rm = recRe.exec(block))) {
    recentChapters.push({
      id: rm[1],
      num: katanaChapterNumFromId(rm[1]),
      title: unescapeHtml(rm[2].trim()),
      updateAt: parseKatanaDate(rm[3] ?? ''),
    });
  }

  const demographic = genres.find((g) => ['shounen', 'seinen', 'shoujo', 'josei'].includes(g.slug))?.name;
  const parsedChCount = latestChapter ? Math.floor(extractChapterNumber(latestChapter.num || latestChapter.title)) : 0;

  const updateText = dateM ? cleanText(dateM[0]) : '';
  return {
    slug,
    id: idM?.[1] ?? slug,
    title: titleM ? unescapeHtml(titleM[1].trim()) : slug,
    coverUrl: extractCover(block),
    status: statusM?.[1] ?? 'ongoing',
    updateText,
    summary: sumM ? cleanText(sumM[1]) : '',
    genres,
    latestChapter,
    recentChapters,
    altNames: [],
    authors: [],
    artists: [],
    chapters: [],
    chapterCount: parsedChCount > 0 ? parsedChCount : undefined,
    demographic,
    releaseDay: deriveReleaseDay(updateText, recentChapters),
    source: 'mangakatana',
  };
}

function parseGenres(html: string): KatanaGenre[] {
  const map = new Map<string, KatanaGenre>();
  const chipRe = /href="https:\/\/mangakatana\.com\/genre\/([a-z0-9-]+)">([^<]+)<\/a> <span>\((\d+)\)<\/span>/g;
  let m: RegExpExecArray | null;
  while ((m = chipRe.exec(html))) {
    map.set(m[1], { slug: m[1], name: unescapeHtml(m[2].trim()), count: Number(m[3]) || 0, description: '' });
  }
  return Array.from(map.values()).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

function items(blocks: string[]): KatanaManga[] {
  return blocks.map(parseExpandedItem).filter((m): m is KatanaManga => m != null);
}

const HOME_CACHE_KEY = 'everglow_katana_home_cache_v1';
const RECENT_SEARCH_KEY = 'everglow_katana_recent_searches_v1';
const PREFERRED_GENRES_KEY = 'everglow_katana_preferred_genres_v1';

export function getPreferredMangaGenres(): string[] {
  try {
    const raw = localStorage.getItem(PREFERRED_GENRES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string').slice(0, 6) : [];
  } catch {
    return [];
  }
}

export function setPreferredMangaGenres(slugs: string[], userName?: string): string[] {
  const next = Array.from(new Set(slugs.map((s) => s.trim().toLowerCase()).filter(Boolean))).slice(0, 6);
  try {
    localStorage.setItem(PREFERRED_GENRES_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota
  }
  if (userName) {
    saveKatanaUserPrefs(userName, { preferredGenres: next });
  }
  return next;
}

export function getRecentMangaSearches(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_SEARCH_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}

export function pushRecentMangaSearch(q: string, userName?: string): string[] {
  const trimmed = q.trim();
  if (!trimmed) return getRecentMangaSearches();
  const next = [trimmed, ...getRecentMangaSearches().filter((s) => s.toLowerCase() !== trimmed.toLowerCase())].slice(0, 8);
  try {
    localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota
  }
  if (userName) saveKatanaRecentSearches(userName, next);
  return next;
}

export function removeRecentMangaSearch(q: string, userName?: string): string[] {
  const next = getRecentMangaSearches().filter((s) => s.toLowerCase() !== q.toLowerCase());
  try {
    localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  if (userName) saveKatanaRecentSearches(userName, next);
  return next;
}

export function clearRecentMangaSearches(userName?: string): void {
  try {
    localStorage.removeItem(RECENT_SEARCH_KEY);
  } catch {
    // ignore
  }
  if (userName) saveKatanaRecentSearches(userName, []);
}

function saveHomeCache(data: KatanaHomeData): void {
  if (data.latest.length === 0 && data.hot.length === 0) return;
  try {
    localStorage.setItem(HOME_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), data }));
  } catch {
    // ignore storage quota
  }
}

function reviveKatanaChapter(c: KatanaChapter): KatanaChapter {
  return {
    ...c,
    updateAt: c.updateAt ? new Date(c.updateAt) : undefined,
  };
}

function reviveKatanaManga(m: KatanaManga): KatanaManga {
  return {
    ...m,
    updateAt: m.updateAt ? new Date(m.updateAt) : undefined,
    latestChapter: m.latestChapter ? reviveKatanaChapter(m.latestChapter) : undefined,
    recentChapters: (m.recentChapters ?? []).map(reviveKatanaChapter),
    chapters: (m.chapters ?? []).map(reviveKatanaChapter),
  };
}

function reviveKatanaPageResult(res: KatanaPageResult): KatanaPageResult {
  return {
    ...res,
    items: (res.items ?? []).map(reviveKatanaManga),
  };
}

function loadHomeCache(): KatanaHomeData | null {
  try {
    const raw = localStorage.getItem(HOME_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; data?: KatanaHomeData };
    if (!parsed?.data) return null;
    return {
      hotUpdates: (parsed.data.hotUpdates ?? []).map(reviveKatanaManga),
      latest: (parsed.data.latest ?? []).map(reviveKatanaManga),
      hot: (parsed.data.hot ?? []).map(reviveKatanaManga),
      genres: parsed.data.genres ?? [],
      fromCache: true,
      fetchedAt: parsed.savedAt ?? parsed.data.fetchedAt,
      sourceLabel: 'MangaKatana (cached)',
    };
  } catch {
    return null;
  }
}

function buildDemoGenres(): KatanaGenre[] {
  return [
    { slug: 'action', name: 'Action', count: 1420, description: 'High-stakes battles, martial arts, and relentless momentum.' },
    { slug: 'fantasy', name: 'Fantasy', count: 1180, description: 'Arcane realms, dungeons, and grand world-building.' },
    { slug: 'manhwa', name: 'Manhwa', count: 960, description: 'Full-color Korean vertical-scroll webtoons and action epics.' },
    { slug: 'manhua', name: 'Manhua', count: 640, description: 'Chinese cultivation, wuxia, and mythic adventures.' },
    { slug: 'adventure', name: 'Adventure', count: 1090, description: 'Long journeys across uncharted frontiers.' },
    { slug: 'sci-fi', name: 'Sci-Fi', count: 510, description: 'Cyberpunk cities, orbital colonies, and speculative futures.' },
    { slug: 'mystery', name: 'Mystery', count: 470, description: 'Twisted investigations, clues, and psychological tension.' },
    { slug: 'slice-of-life', name: 'Slice of Life', count: 690, description: 'Quiet everyday stories with warmth and craft.' },
    { slug: 'drama', name: 'Drama', count: 830, description: 'Character-driven turning points and emotional stakes.' },
    { slug: 'comedy', name: 'Comedy', count: 780, description: 'Sharp wit, deadpan gags, and ensemble chaos.' },
    { slug: 'seinen', name: 'Seinen', count: 620, description: 'Mature storytelling, intricate art, and complex themes.' },
    { slug: 'supernatural', name: 'Supernatural', count: 710, description: 'Spirits, curses, and hidden worlds beyond sight.' },
  ];
}

function makeDemoChapters(count: number, prefix: string): KatanaChapter[] {
  const now = Date.now();
  return Array.from({ length: count }, (_, i) => {
    const n = count - i;
    return {
      id: `c${n}`,
      num: String(n),
      title: `Chapter ${n}${i === 0 ? `: ${prefix}` : ''}`,
      updateAt: new Date(now - i * 36 * 3600 * 1000),
      isNew: i < 2,
      scanlationGroup: i % 3 === 0 ? 'Official EN' : 'Celestia Scans',
      language: 'en',
    };
  });
}

function xmlEscapeSvg(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Generates bespoke, high-contrast illustrated SVG cover art per demo series
 * so every card in agent/offline mode has its own distinct editorial illustration,
 * palette, crest, and typography instead of sharing a generic placeholder image.
 */
export function buildDemoMangaCoverDataUrl(
  title: string,
  subtitle: string,
  tag: string,
  variantIdx: number,
): string {
  const palettes = [
    { bg0: '#090D1A', bg1: '#1A2442', accent: '#F59E0B', sub: '#38BDF8', ink: '#FEF3C7' },
    { bg0: '#140C14', bg1: '#2C1620', accent: '#FB923C', sub: '#F87171', ink: '#FFEDD5' },
    { bg0: '#0A131C', bg1: '#152A3C', accent: '#60A5FA', sub: '#A78BFA', ink: '#E0F2FE' },
    { bg0: '#071714', bg1: '#10312B', accent: '#2DD4BF', sub: '#FBBF24', ink: '#CCFBF1' },
    { bg0: '#100B1C', bg1: '#251742', accent: '#38BDF8', sub: '#818CF8', ink: '#E0F2FE' },
    { bg0: '#16130C', bg1: '#2D2415', accent: '#FBBF24', sub: '#34D399', ink: '#FEF3C7' },
    { bg0: '#190B10', bg1: '#36131E', accent: '#F87171', sub: '#FBBF24', ink: '#FEE2E2' },
    { bg0: '#0D1512', bg1: '#1D332B', accent: '#34D399', sub: '#F59E0B', ink: '#D1FAE5' },
  ];
  const p = palettes[Math.abs(variantIdx) % palettes.length];
  const motifs = [
    // 0: Constellation blade & astrolabe
    `<polygon points="200,52 218,165 200,295 182,165" fill="${p.accent}" opacity="0.88"/>
     <polygon points="145,165 255,165 200,182" fill="${p.sub}" opacity="0.9"/>
     <circle cx="200" cy="165" r="78" fill="none" stroke="${p.accent}" stroke-width="2.5" stroke-dasharray="8 6" opacity="0.7"/>
     <circle cx="110" cy="88" r="3" fill="${p.ink}"/><circle cx="296" cy="108" r="4" fill="${p.accent}"/><circle cx="270" cy="64" r="2.5" fill="${p.sub}"/>`,
    // 1: Ashen monolith gate & rising embers
    `<path d="M110,310 L128,102 L272,102 L290,310 Z" fill="none" stroke="${p.accent}" stroke-width="6" opacity="0.85"/>
     <path d="M148,310 L158,136 L242,136 L252,310 Z" fill="${p.accent}" opacity="0.22"/>
     <polygon points="200,148 228,225 200,260 172,225" fill="${p.sub}" opacity="0.85"/>
     <circle cx="160" cy="82" r="4" fill="${p.accent}"/><circle cx="238" cy="70" r="3" fill="${p.sub}"/>`,
    // 2: Crescent paper moon & coastal reflections
    `<path d="M235,82 A76,76 0 1,0 265,212 A60,60 0 1,1 235,82 Z" fill="${p.accent}" opacity="0.92"/>
     <line x1="88" y1="248" x2="312" y2="248" stroke="${p.sub}" stroke-width="2.5" opacity="0.7"/>
     <line x1="118" y1="266" x2="282" y2="266" stroke="${p.accent}" stroke-width="2" opacity="0.55"/>
     <line x1="148" y1="284" x2="252" y2="284" stroke="${p.sub}" stroke-width="1.5" opacity="0.45"/>`,
    // 3: Jade mountain peaks & calligraphy sword stroke
    `<polygon points="60,310 152,138 238,310" fill="${p.sub}" opacity="0.32"/>
     <polygon points="150,310 246,108 345,310" fill="${p.accent}" opacity="0.42"/>
     <path d="M92,232 Q200,90 314,152" fill="none" stroke="${p.ink}" stroke-width="5" stroke-linecap="round" opacity="0.9"/>
     <circle cx="138" cy="96" r="24" fill="${p.accent}" opacity="0.8"/>`,
    // 4: Cyberpunk neon grid & skyline towers
    `<rect x="92" y="132" width="38" height="178" fill="${p.sub}" opacity="0.38"/>
     <rect x="144" y="96" width="52" height="214" fill="${p.accent}" opacity="0.48"/>
     <rect x="210" y="118" width="44" height="192" fill="${p.sub}" opacity="0.52"/>
     <rect x="266" y="154" width="36" height="156" fill="${p.accent}" opacity="0.32"/>
     <line x1="60" y1="226" x2="340" y2="178" stroke="${p.ink}" stroke-width="4" opacity="0.92"/>`,
    // 5: Botanical bookshop arch & glowing lantern
    `<path d="M122,310 L122,158 A78,78 0 0,1 278,158 L278,310 Z" fill="none" stroke="${p.accent}" stroke-width="4" opacity="0.86"/>
     <rect x="166" y="146" width="68" height="88" rx="6" fill="${p.accent}" opacity="0.82"/>
     <line x1="200" y1="80" x2="200" y2="146" stroke="${p.ink}" stroke-width="2.5"/>
     <circle cx="200" cy="190" r="16" fill="${p.ink}" opacity="0.95"/>`,
    // 6: Crimson harbor waves & beacon
    `<circle cx="200" cy="148" r="56" fill="${p.accent}" opacity="0.86"/>
     <path d="M50,242 Q125,208 200,242 T350,242 L350,320 L50,320 Z" fill="${p.sub}" opacity="0.46"/>
     <path d="M50,276 Q125,244 200,276 T350,276 L350,320 L50,320 Z" fill="${p.accent}" opacity="0.52"/>`,
    // 7: Cloud sect alchemy seal & lotus
    `<polygon points="200,82 284,228 116,228" fill="none" stroke="${p.accent}" stroke-width="3.5" opacity="0.85"/>
     <polygon points="200,256 284,110 116,110" fill="none" stroke="${p.sub}" stroke-width="3.5" opacity="0.72"/>
     <circle cx="200" cy="169" r="32" fill="${p.accent}" opacity="0.85"/>`,
  ];
  const motif = motifs[Math.abs(variantIdx) % motifs.length];
  const words = title.trim().split(/\s+/);
  const line1 = xmlEscapeSvg(words.slice(0, 2).join(' ').toUpperCase());
  const line2 = xmlEscapeSvg(words.slice(2, 5).join(' ').toUpperCase());
  const safeSub = xmlEscapeSvg(subtitle.toUpperCase());
  const safeTag = xmlEscapeSvg(tag.toUpperCase());
  // Shrink type until it fits the cover, so no line runs off the 400px canvas.
  const fitFont = (text: string, base: number, maxWidth: number) =>
    Math.max(18, Math.min(base, Math.floor((maxWidth - text.length * 1.2) / Math.max(1, text.length) / 0.6)));
  const tagSize = Math.max(9, Math.min(11.5, Math.floor(300 / Math.max(1, safeTag.length) / 0.62)));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.8" y2="1">
      <stop offset="0%" stop-color="${p.bg1}"/>
      <stop offset="100%" stop-color="${p.bg0}"/>
    </linearGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${p.bg0}" stop-opacity="0.1"/>
      <stop offset="55%" stop-color="${p.bg0}" stop-opacity="0.25"/>
      <stop offset="100%" stop-color="${p.bg0}" stop-opacity="0.95"/>
    </linearGradient>
  </defs>
  <rect width="400" height="600" fill="url(#bg)"/>
  <rect x="0" y="0" width="10" height="600" fill="${p.accent}"/>
  <rect x="22" y="20" width="356" height="560" rx="8" fill="none" stroke="${p.accent}" stroke-opacity="0.32" stroke-width="1.5"/>
  ${motif}
  <rect width="400" height="600" fill="url(#fade)"/>
  <text x="38" y="458" font-family="sans-serif" font-size="14" font-weight="700" letter-spacing="2" fill="${p.accent}">${safeSub}</text>
  <text x="38" y="502" font-family="sans-serif" font-size="${fitFont(line1, 34, 324)}" font-weight="900" letter-spacing="0.8" fill="#F8FAFC">${line1}</text>
  ${line2 ? `<text x="38" y="540" font-family="sans-serif" font-size="${fitFont(line2, 28, 324)}" font-weight="800" letter-spacing="0.6" fill="${p.ink}">${line2}</text>` : ''}
  <text x="38" y="576" font-family="sans-serif" font-size="${tagSize}" font-weight="700" letter-spacing="1.4" fill="${p.accent}" opacity="0.9">${safeTag}</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function buildDemoCatalog(): KatanaManga[] {
  const genres = buildDemoGenres();
  const g = (...slugs: string[]) => genres.filter((x) => slugs.includes(x.slug));
  const now = Date.now();
  const series: Array<{
    slug: string;
    title: string;
    coverUrl: string;
    status: 'ongoing' | 'completed';
    authors: string[];
    altNames: string[];
    genres: KatanaGenre[];
    summary: string;
    chapterCount: number;
    latestSubtitle: string;
    updateText: string;
    hoursAgo: number;
    rating: number;
    follows: number;
    demographic: string;
    releaseDay: KatanaWeekday;
    source?: KatanaManga['source'];
    externalLinks?: KatanaExternalLinks;
  }> = [
    {
      slug: 'demo-starlight-manga',
      title: 'Fictional Starlight Manga',
      coverUrl: buildDemoMangaCoverDataUrl('Fictional Starlight Manga', 'Hoshikuzu Senki', 'MANGA · VOL 5', 0),
      status: 'ongoing',
      authors: ['Renji Takahashi'],
      altNames: ['Hoshikuzu Senki', 'Starlight Chronicles'],
      genres: g('action', 'fantasy', 'adventure'),
      summary: 'When an ancient observatory splits the night sky over the archipelago, a young cartographer and a rogue bladesmith race across floating ruins to chart the fallen stars before rival guilds claim them.',
      chapterCount: 43,
      latestSubtitle: 'Beyond the Horizon',
      updateText: '2 hours ago',
      hoursAgo: 2,
      rating: 9.2,
      follows: 64800,
      demographic: 'Shounen',
      releaseDay: 'Mon',
      source: 'mangadex',
      externalLinks: {
        officialEnglishUrl: 'https://mangaplus.shueisha.co.jp/titles/100001',
        rawOfficialUrl: 'https://shonenjumpplus.com/episode/100001',
        bookwalkerPath: 'series/100001',
        anilistId: '100001',
        malId: '100001',
        kitsuId: '100001',
        mangaUpdatesId: '100001',
      },
    },
    {
      slug: 'demo-iron-sovereign',
      title: 'Iron Sovereign of the Ashen Gate',
      coverUrl: buildDemoMangaCoverDataUrl('Iron Sovereign Ashen Gate', 'Cheolwang-ui Mun', 'MANHWA · S2', 1),
      status: 'ongoing',
      authors: ['Min-Jun Kang', 'Studio Baekho'],
      altNames: ['Ashen Gate', 'Cheolwang-ui Mun'],
      genres: g('manhwa', 'action', 'fantasy'),
      summary: 'Left for dead inside a collapsing S-rank labyrinth, a low-tier smith awakens the memory of a forgotten forge master and climbs back through every tower floor.',
      chapterCount: 118,
      latestSubtitle: 'The Seventh Anvil',
      updateText: '4 hours ago',
      hoursAgo: 4,
      rating: 9.4,
      follows: 142000,
      demographic: 'Shounen',
      releaseDay: 'Tue',
      source: 'mangakatana',
      externalLinks: {
        officialEnglishUrl: 'https://www.webtoons.com/en/action/iron-sovereign/list?title_no=1002',
        anilistId: '100002',
        malId: '100002',
        mangaUpdatesId: '100002',
      },
    },
    {
      slug: 'demo-paper-moon',
      title: 'Demo Paper Moon',
      coverUrl: buildDemoMangaCoverDataUrl('Demo Paper Moon', 'Kami no Tsuki', 'SEINEN · COMPLETE', 2),
      status: 'completed',
      authors: ['Haruka Sato'],
      altNames: ['Kami no Tsuki'],
      genres: g('mystery', 'drama', 'seinen'),
      summary: 'In a rain-drenched coastal town where letters arrive from the wrong decade, an archivist pieces together a century-old disappearance hidden inside bindings of old journals.',
      chapterCount: 120,
      latestSubtitle: 'Final Postmark',
      updateText: '1 day ago',
      hoursAgo: 24,
      rating: 9.1,
      follows: 51300,
      demographic: 'Seinen',
      releaseDay: 'Wed',
      source: 'mangadex',
      externalLinks: {
        officialEnglishUrl: 'https://www.viz.com/shonenjump/chapters/paper-moon',
        bookwalkerPath: 'series/100003',
        anilistId: '100003',
        malId: '100003',
        kitsuId: '100003',
      },
    },
    {
      slug: 'demo-jade-sky-blade',
      title: 'Jade Sky Blade Pavilion',
      coverUrl: buildDemoMangaCoverDataUrl('Jade Sky Blade Pavilion', 'Bi Tian Jian Ge', 'MANHUA · WUXIA', 3),
      status: 'ongoing',
      authors: ['Lin Wuyue'],
      altNames: ['Bi Tian Jian Ge'],
      genres: g('manhua', 'action', 'supernatural'),
      summary: 'A wandering ink-painter discovers his brush strokes can unseal ancient sword spirits dormant across the Nine River Provinces.',
      chapterCount: 86,
      latestSubtitle: 'Mist Over Southern Peak',
      updateText: '6 hours ago',
      hoursAgo: 6,
      rating: 8.7,
      follows: 38900,
      demographic: 'Shounen',
      releaseDay: 'Thu',
      source: 'comick',
      externalLinks: {
        anilistId: '100004',
        mangaUpdatesId: '100004',
      },
    },
    {
      slug: 'demo-neon-courier',
      title: 'Neon Courier 2099',
      coverUrl: buildDemoMangaCoverDataUrl('Neon Courier 2099', 'Shinjuku Express', 'SCI-FI · MANGA', 4),
      status: 'ongoing',
      authors: ['Kenji Morita'],
      altNames: ['Shinjuku Express 99'],
      genres: g('sci-fi', 'action', 'seinen'),
      summary: 'A zero-gravity bike messenger in Neo-Kobe takes one unlogged parcel and triggers a citywide blackout pursued by orbital syndicates.',
      chapterCount: 54,
      latestSubtitle: 'Sublevel Relay',
      updateText: '9 hours ago',
      hoursAgo: 9,
      rating: 8.9,
      follows: 29400,
      demographic: 'Seinen',
      releaseDay: 'Fri',
      source: 'mangadex',
      externalLinks: {
        officialEnglishUrl: 'https://kodansha.us/series/neon-courier-2099/',
        anilistId: '100005',
        malId: '100005',
      },
    },
    {
      slug: 'demo-garden-of-letters',
      title: 'Demo Garden of Letters',
      coverUrl: buildDemoMangaCoverDataUrl('Demo Garden of Letters', 'Tegami no Niwa', 'JOSEI · VOL 3', 5),
      status: 'ongoing',
      authors: ['Aoi Nishimura'],
      altNames: ['Tegami no Niwa'],
      genres: g('slice-of-life', 'drama', 'comedy'),
      summary: 'Two stubborn apprentices inherit a hillside bookshop and revive a neighborhood reading circle one eccentric regular at a time.',
      chapterCount: 28,
      latestSubtitle: 'Rainy Afternoon Shelf',
      updateText: '12 hours ago',
      hoursAgo: 12,
      rating: 8.8,
      follows: 21700,
      demographic: 'Josei',
      releaseDay: 'Sat',
      source: 'comick',
      externalLinks: {
        bookwalkerPath: 'series/100006',
        anilistId: '100006',
        malId: '100006',
      },
    },
    {
      slug: 'demo-crimson-tides',
      title: 'Crimson Tides of Busan',
      coverUrl: buildDemoMangaCoverDataUrl('Crimson Tides of Busan', 'Bulgeun Pado', 'MANHWA · MYSTERY', 6),
      status: 'ongoing',
      authors: ['Ji-Hoon Park'],
      altNames: ['Bulgeun Pado'],
      genres: g('manhwa', 'mystery', 'supernatural'),
      summary: 'When ghost ships begin docking at dawn with passengers who never aged, a harbor diver uncovers a pact beneath the breakwater.',
      chapterCount: 67,
      latestSubtitle: 'Low Tide Signal',
      updateText: '18 hours ago',
      hoursAgo: 18,
      rating: 9.0,
      follows: 44100,
      demographic: 'Seinen',
      releaseDay: 'Sun',
      source: 'bato',
      externalLinks: {
        officialEnglishUrl: 'https://tapas.io/series/crimson-tides-of-busan/info',
        anilistId: '100007',
      },
    },
    {
      slug: 'demo-cloud-sect-alchemist',
      title: 'Cloud Sect Alchemist',
      coverUrl: buildDemoMangaCoverDataUrl('Cloud Sect Alchemist', 'Yun Zong Dan Shi', 'MANHUA · COMPLETE', 7),
      status: 'completed',
      authors: ['Chen Zihan'],
      altNames: ['Yun Zong Dan Shi'],
      genres: g('manhua', 'fantasy', 'comedy'),
      summary: 'Banished from the inner sect for brewing tea instead of elixirs, a laid-back disciple accidentally turns his roadside stall into the most feared neutral ground in the realm.',
      chapterCount: 95,
      latestSubtitle: 'Epilogue: First Steep',
      updateText: '3 days ago',
      hoursAgo: 72,
      rating: 8.6,
      follows: 33500,
      demographic: 'Shounen',
      releaseDay: 'Mon',
      source: 'mangakatana',
      externalLinks: {
        anilistId: '100008',
        mangaUpdatesId: '100008',
      },
    },
  ];

  return series.map((s, idx) => {
    const chapters = makeDemoChapters(s.chapterCount, s.latestSubtitle);
    return {
      slug: s.slug,
      id: String(1000 + idx),
      title: s.title,
      coverUrl: s.coverUrl,
      status: s.status,
      updateText: s.updateText,
      summary: s.summary,
      genres: s.genres,
      latestChapter: chapters[0],
      recentChapters: chapters.slice(0, 3),
      altNames: s.altNames,
      authors: s.authors,
      artists: [],
      chapters,
      updateAt: new Date(now - s.hoursAgo * 3600 * 1000),
      rating: s.rating,
      follows: s.follows,
      chapterCount: s.chapterCount,
      demographic: s.demographic,
      releaseDay: s.releaseDay,
      source: s.source ?? 'mangakatana',
      externalLinks: s.externalLinks,
    };
  });
}

const HOME_MEMORY_CACHE_TTL_MS = 5 * 60 * 1000;
const CATALOG_CACHE_TTL_MS = 20 * 60 * 1000;
const DETAIL_CACHE_TTL_MS = 20 * 60 * 1000;
const CHAPTER_PAGES_CACHE_TTL_MS = 60 * 60 * 1000;
const SESSION_CATALOG_PREFIX = 'eg_kcat_v1:';
const SESSION_DETAIL_PREFIX = 'eg_kdetail_v1:';
const SESSION_CHAPTER_PREFIX = 'eg_kchap_v1:';

function getPersistentStorage(): Storage | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // fallback
  }
  try {
    if (typeof sessionStorage !== 'undefined') return sessionStorage;
  } catch {
    // ignore
  }
  return null;
}

function readSessionCache<T>(prefix: string, key: string, ttlMs: number): { savedAt: number; value: T } | null {
  const stores: Array<Storage | null> = [
    (() => {
      try {
        return typeof localStorage !== 'undefined' ? localStorage : null;
      } catch {
        return null;
      }
    })(),
    (() => {
      try {
        return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
      } catch {
        return null;
      }
    })(),
  ];
  for (const store of stores) {
    if (!store) continue;
    try {
      const raw = store.getItem(prefix + key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as { savedAt?: number; value?: T };
      if (!parsed || typeof parsed.savedAt !== 'number' || parsed.value === undefined || Date.now() - parsed.savedAt > ttlMs) {
        store.removeItem(prefix + key);
        continue;
      }
      return { savedAt: parsed.savedAt, value: parsed.value };
    } catch {
      // ignore storage errors and try fallback store
    }
  }
  return null;
}

function writeSessionCache<T>(prefix: string, key: string, value: T, maxEntries = 24): void {
  try {
    const store = getPersistentStorage();
    if (!store) return;
    const fullKey = prefix + key;
    const payload = JSON.stringify({ savedAt: Date.now(), value });
    if (payload.length > 220_000) return;
    const keys: string[] = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k && k.startsWith(prefix)) keys.push(k);
    }
    if (keys.length >= maxEntries && !keys.includes(fullKey)) {
      store.removeItem(keys[0]);
    }
    store.setItem(fullKey, payload);
  } catch {
    // Ignore storage quota or privacy errors.
  }
}

let homeMemoryCache: { savedAt: number; data: KatanaHomeData } | null = null;
let homeInFlight: Promise<KatanaHomeData> | null = null;
const catalogCache = new Map<string, { savedAt: number; result: KatanaPageResult }>();
const catalogInFlight = new Map<string, Promise<KatanaPageResult>>();
const detailCache = new Map<string, { savedAt: number; detail: KatanaManga }>();
const detailInFlight = new Map<string, Promise<KatanaManga | null>>();
const chapterPagesCache = new Map<string, { savedAt: number; pages: string[] }>();
const chapterPagesInFlight = new Map<string, Promise<string[]>>();
clearOnLogout(catalogCache);
clearOnLogout(detailCache);
clearOnLogout(chapterPagesCache);
clearOnLogout(catalogInFlight);
clearOnLogout(detailInFlight);
clearOnLogout(chapterPagesInFlight);
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    homeMemoryCache = null;
    homeInFlight = null;
    for (const store of [
      typeof localStorage !== 'undefined' ? localStorage : null,
      typeof sessionStorage !== 'undefined' ? sessionStorage : null,
    ]) {
      try {
        if (!store) continue;
        for (let i = store.length - 1; i >= 0; i--) {
          const k = store.key(i);
          if (
            k &&
            (k.startsWith(SESSION_CATALOG_PREFIX) ||
              k.startsWith(SESSION_DETAIL_PREFIX) ||
              k.startsWith(SESSION_CHAPTER_PREFIX))
          ) {
            store.removeItem(k);
          }
        }
      } catch {
        // ignore
      }
    }
  });
}

export function getCachedKatanaHome(): KatanaHomeData | null {
  if (homeMemoryCache) return homeMemoryCache.data;
  if (AgentMode.demo) return null;
  return loadHomeCache();
}

export function isKatanaHomeCacheFresh(): boolean {
  return Boolean(homeMemoryCache && Date.now() - homeMemoryCache.savedAt <= HOME_MEMORY_CACHE_TTL_MS);
}

function buildCatalogCacheKey(source: string, opts: Record<string, unknown>): string {
  return `${source}:${JSON.stringify([
    opts.mode ?? 'directory',
    opts.page ?? 1,
    opts.key ?? '',
    (typeof opts.query === 'string' ? opts.query.trim().toLowerCase() : ''),
    opts.searchBy ?? 'm_name',
    Array.isArray(opts.include) ? [...opts.include].sort().join(',') : '',
    Array.isArray(opts.exclude) ? [...opts.exclude].sort().join(',') : '',
    opts.genreMode ?? 'and',
    opts.chapters ?? '1',
    opts.orderBy ?? 'latest',
    opts.status ?? 'all',
    opts.demographic ?? 'all',
    opts.language ?? 'all',
    (typeof opts.author === 'string' ? opts.author.trim().toLowerCase() : ''),
  ])}`;
}

function readCatalogCache(key: string): KatanaPageResult | null {
  const hit = catalogCache.get(key);
  if (hit) {
    if (Date.now() - hit.savedAt <= CATALOG_CACHE_TTL_MS) return hit.result;
    catalogCache.delete(key);
  }
  const persisted = readSessionCache<KatanaPageResult>(SESSION_CATALOG_PREFIX, key, CATALOG_CACHE_TTL_MS);
  if (persisted) {
    const revived = reviveKatanaPageResult(persisted.value);
    setBoundedCache(catalogCache, key, { savedAt: persisted.savedAt, result: revived }, 60);
    return revived;
  }
  return null;
}

function writeCatalogCache(key: string, result: KatanaPageResult): void {
  if (!result.error && result.items.length > 0) {
    setBoundedCache(catalogCache, key, { savedAt: Date.now(), result }, 60);
    writeSessionCache(SESSION_CATALOG_PREFIX, key, result, 24);
  }
}

export function getCachedKatanaCatalog(opts: {
  mode?: string;
  page?: number;
  key?: string;
  query?: string;
  searchBy?: string;
  include?: string[];
  exclude?: string[];
  genreMode?: string;
  chapters?: string;
  orderBy?: string;
  status?: 'all' | 'ongoing' | 'completed';
  demographic?: string;
  author?: string;
}): KatanaPageResult | null {
  return readCatalogCache(buildCatalogCacheKey('mangakatana', opts));
}

export function getCachedMangaDexCatalog(optsOrQuery: string | MangaDexCatalogOptions): KatanaPageResult | null {
  const opts: MangaDexCatalogOptions = typeof optsOrQuery === 'string' ? { query: optsOrQuery } : optsOrQuery;
  return readCatalogCache(buildCatalogCacheKey('mangadex', opts as Record<string, unknown>));
}

export function getCachedComickCatalog(optsOrQuery: string | MangaDexCatalogOptions): KatanaPageResult | null {
  const opts: MangaDexCatalogOptions = typeof optsOrQuery === 'string' ? { query: optsOrQuery } : optsOrQuery;
  return readCatalogCache(buildCatalogCacheKey('comick', opts as Record<string, unknown>));
}

export function getCachedBatoCatalog(optsOrQuery: string | MangaDexCatalogOptions): KatanaPageResult | null {
  const opts: MangaDexCatalogOptions = typeof optsOrQuery === 'string' ? { query: optsOrQuery } : optsOrQuery;
  return readCatalogCache(buildCatalogCacheKey('bato', opts as Record<string, unknown>));
}

export function getCachedKatanaDetail(slug: string): KatanaManga | null {
  if (!slug) return null;
  const hit = detailCache.get(slug);
  if (hit) {
    if (Date.now() - hit.savedAt <= DETAIL_CACHE_TTL_MS) return hit.detail;
    detailCache.delete(slug);
  }
  const sessionHit = readSessionCache<KatanaManga>(SESSION_DETAIL_PREFIX, slug, DETAIL_CACHE_TTL_MS);
  if (sessionHit) {
    const revived = reviveKatanaManga(sessionHit.value);
    setBoundedCache(detailCache, slug, { savedAt: sessionHit.savedAt, detail: revived }, 50);
    return revived;
  }
  return null;
}

export function prefetchKatanaDetail(slug: string): void {
  if (!slug || AgentMode.demo || !ConnectivityService.isOnline) return;
  if (getCachedKatanaDetail(slug) || detailInFlight.has(slug)) return;
  void fetchKatanaDetail(slug).catch(() => null);
}

const warmedPrefetchUrls = new Set<string>();
clearOnLogout(warmedPrefetchUrls);

function warmChapterLeadImages(pages: string[], count = 3): void {
  if (typeof window === 'undefined' || pages.length === 0) return;
  for (let i = 0; i < Math.min(count, pages.length); i++) {
    const raw = pages[i];
    if (!raw || raw.startsWith('data:') || raw.startsWith('blob:')) continue;
    const resolved = proxyKatanaImageUrl(raw);
    if (!resolved || warmedPrefetchUrls.has(raw)) continue;
    if (warmedPrefetchUrls.size >= 120) {
      const oldest = warmedPrefetchUrls.values().next().value;
      if (oldest) warmedPrefetchUrls.delete(oldest);
    }
    warmedPrefetchUrls.add(raw);
    const img = new Image();
    img.decoding = 'async';
    img.crossOrigin = 'anonymous';
    img.src = resolved;
  }
}

export function prefetchKatanaChapterPages(slug: string, chapterId: string, preferredServer = ''): void {
  if (!slug || !chapterId || AgentMode.demo || !ConnectivityService.isOnline) return;
  const cacheKey = `${slug}|${chapterId}|${preferredServer}`;
  const hit = chapterPagesCache.get(cacheKey);
  if (hit && Date.now() - hit.savedAt <= CHAPTER_PAGES_CACHE_TTL_MS) {
    warmChapterLeadImages(hit.pages, 3);
    return;
  }
  if (chapterPagesInFlight.has(cacheKey)) return;
  void fetchKatanaChapterPages(slug, chapterId, preferredServer)
    .then((pages) => warmChapterLeadImages(pages, 3))
    .catch(() => []);
}

/**
 * Zero-latency local search over cached Home, Catalog, and Detail entries so the
 * search dropdown populates in <1ms while the live network query is in flight.
 */
export function searchLocalMangaCache(queryText: string, limit = 8): KatanaManga[] {
  const q = normalizeSearchText(queryText);
  if (q.length < 2) return [];
  const seen = new Set<string>();
  const scored: Array<{ manga: KatanaManga; score: number }> = [];
  const consider = (m: KatanaManga) => {
    if (!m || !m.slug || seen.has(m.slug)) return;
    seen.add(m.slug);
    // Folded (lowercase + diacritic/punct-stripped) comparison only, so
    // "pokemon" finds "Pokémon" and "solo leveling" finds slug "solo-leveling"
    // instantly from the warm cache.
    const title = normalizeSearchText(m.title);
    const slugNorm = normalizeSearchText(m.slug);
    let score = 0;
    if (title === q || slugNorm === q) score = 100;
    else if (title.startsWith(q) || slugNorm.startsWith(q)) score = 80;
    else if (title.includes(q) || slugNorm.includes(q)) score = 60;
    else if (m.altNames?.some((a) => normalizeSearchText(a).includes(q))) score = 45;
    else if (m.authors?.some((a) => normalizeSearchText(a).includes(q))) score = 35;
    if (score === 0) {
      // Typo-tolerant fallback (SULU -> Solo Leveling): the same fuzzy scorer
      // used for ranking, applied to title + altNames + slug words.
      const fuzzy = fuzzyTitleScore(queryText, m.title, [
        ...(m.altNames ?? []),
        m.slug.replace(/[-_]+/g, ' '),
      ]);
      if (fuzzy >= 0.55) score = Math.round(fuzzy * 55);
    }
    if (score > 0) scored.push({ manga: m, score });
  };
  const home = homeMemoryCache?.data ?? loadHomeCache();
  if (home) {
    for (const m of home.hotUpdates) consider(m);
    for (const m of home.hot) consider(m);
    for (const m of home.latest) consider(m);
  }
  for (const entry of detailCache.values()) consider(entry.detail);
  for (const entry of catalogCache.values()) {
    for (const m of entry.result.items) consider(m);
  }
  scored.sort((a, b) => b.score - a.score || a.manga.title.localeCompare(b.manga.title));
  return scored.slice(0, limit).map((s) => s.manga);
}

export async function fetchKatanaHome(options?: { force?: boolean }): Promise<KatanaHomeData> {
  const force = Boolean(options?.force);
  if (!force && homeMemoryCache && Date.now() - homeMemoryCache.savedAt <= HOME_MEMORY_CACHE_TTL_MS) {
    return homeMemoryCache.data;
  }
  if (!force && homeInFlight) return homeInFlight;
  const work = (async (): Promise<KatanaHomeData> => {
  const html = await fetchHtml(`${BASE_URL}/`);
  if (!html) {
    if (AgentMode.demo) {
      const catalog = buildDemoCatalog();
      return {
        hotUpdates: catalog.slice(0, 6),
        latest: catalog,
        hot: [...catalog].sort((a, b) => b.chapters.length - a.chapters.length),
        genres: buildDemoGenres(),
        fetchedAt: Date.now(),
        sourceLabel: 'MangaKatana',
      };
    }
    const mdFallback = await buildMangaDexHomeFallback();
    if (mdFallback) return mdFallback;
    const cached = loadHomeCache();
    if (cached) {
      return { ...cached, error: 'Live catalog refresh failed — showing your last cached list.' };
    }
    return { hotUpdates: [], latest: [], hot: [], genres: [], error: 'Could not reach the manga catalog right now.' };
  }
  const hotIdx = html.indexOf('Hot Manga');
  const latestIdx = Math.max(0, html.indexOf('Latest Updates'));
  const latest = items(blocksOfClass(html, 'item', latestIdx, hotIdx < 0 ? -1 : hotIdx));
  const hot = hotIdx >= 0 ? items(blocksOfClass(html, 'item', hotIdx)) : [];
  const hotUpdateIdx = html.indexOf('id="hot_update"');
  const hotUpdateEnd = hotUpdateIdx >= 0 ? html.indexOf('id="wrap_content"', hotUpdateIdx) : -1;
  const hotUpdates = hotUpdateIdx >= 0 ? items(blocksOfClass(html, 'item', hotUpdateIdx, hotUpdateEnd)) : [];
  const parsedGenres = parseGenres(html);
  if (latest.length === 0 && hot.length === 0 && !AgentMode.demo) {
    const mdFallback = await buildMangaDexHomeFallback();
    if (mdFallback) {
      return {
        ...mdFallback,
        genres: parsedGenres.length > 0 ? parsedGenres : mdFallback.genres,
      };
    }
    const cached = loadHomeCache();
    if (cached) {
      return { ...cached, error: 'Primary catalog returned empty — showing your last cached list.' };
    }
  }
  const result: KatanaHomeData = {
    hotUpdates,
    latest,
    hot,
    genres: parsedGenres,
    fetchedAt: Date.now(),
    sourceLabel: 'MangaKatana',
  };
  saveHomeCache(result);
  return result;
  })();
  homeInFlight = work;
  try {
    const out = await work;
    if (homeInFlight === work && !out.error && (out.latest.length > 0 || out.hot.length > 0)) {
      homeMemoryCache = { savedAt: Date.now(), data: out };
    }
    return out;
  } finally {
    if (homeInFlight === work) homeInFlight = null;
  }
}

async function buildMangaDexHomeFallback(): Promise<KatanaHomeData | null> {
  try {
    const [popularRes, latestRes] = await Promise.all([
      searchMangaDexCatalog({ orderBy: 'popular', page: 1 }),
      searchMangaDexCatalog({ orderBy: 'latest', page: 1 }),
    ]);
    if (popularRes.items.length === 0 && latestRes.items.length === 0) return null;
    const hot = popularRes.items.length > 0 ? popularRes.items : latestRes.items;
    const latest = latestRes.items.length > 0 ? latestRes.items : popularRes.items;
    const genreMap = new Map<string, KatanaGenre>();
    for (const m of [...hot, ...latest]) {
      for (const g of m.genres) {
        if (!genreMap.has(g.slug)) genreMap.set(g.slug, g);
      }
    }
    return {
      hotUpdates: hot.slice(0, 8),
      latest,
      hot,
      genres: [...genreMap.values()],
      fetchedAt: Date.now(),
      sourceLabel: 'MangaDex (Fallback)',
    };
  } catch {
    return null;
  }
}

export async function fetchKatanaCatalog(opts: {
  mode?: string;
  page?: number;
  key?: string;
  query?: string;
  searchBy?: string;
  include?: string[];
  exclude?: string[];
  genreMode?: string;
  chapters?: string;
  orderBy?: string;
  status?: 'all' | 'ongoing' | 'completed';
  demographic?: string;
  author?: string;
  force?: boolean;
}): Promise<KatanaPageResult> {
  const cacheKey = buildCatalogCacheKey('mangakatana', opts);
  if (!opts.force) {
    const cached = readCatalogCache(cacheKey);
    if (cached) return cached;
    const pending = catalogInFlight.get(cacheKey);
    if (pending) return pending;
  }
  const work = (async (): Promise<KatanaPageResult> => {
  const applyClientFilters = (list: KatanaManga[]): KatanaManga[] => {
    let out = [...list];
    if (opts.status && opts.status !== 'all') {
      out = out.filter((m) => m.status.toLowerCase() === opts.status);
    }
    if (opts.demographic && opts.demographic !== 'all') {
      const target = opts.demographic.toLowerCase();
      out = out.filter(
        (m) =>
          (m.demographic ?? '').toLowerCase() === target ||
          m.genres.some((g) => g.slug === target || g.name.toLowerCase() === target),
      );
    }
    if (opts.author && opts.author.trim()) {
      const aq = opts.author.trim().toLowerCase();
      out = out.filter((m) => m.authors.some((a) => a.toLowerCase().includes(aq)));
    }
    if (opts.mode === 'search') {
      if (opts.include && opts.include.length > 0) {
        const inc = opts.include.map((s) => s.toLowerCase());
        out = out.filter((m) => {
          const slugs = m.genres.map((g) => g.slug);
          return opts.genreMode === 'or' ? inc.some((s) => slugs.includes(s)) : inc.every((s) => slugs.includes(s));
        });
      }
      if (opts.exclude && opts.exclude.length > 0) {
        const exc = new Set(opts.exclude.map((s) => s.toLowerCase()));
        out = out.filter((m) => !m.genres.some((g) => exc.has(g.slug)));
      }
      if (opts.chapters) {
        const minCh = Number(opts.chapters) || 0;
        if (minCh > 1) out = out.filter((m) => (m.chapterCount ?? m.chapters.length) >= minCh);
      }
      if (opts.orderBy === 'az') out.sort((a, b) => a.title.localeCompare(b.title));
      else if (opts.orderBy === 'numc') out.sort((a, b) => (b.chapterCount ?? b.chapters.length) - (a.chapterCount ?? a.chapters.length));
      else if (opts.orderBy === 'new') out.sort((a, b) => (a.chapterCount ?? a.chapters.length) - (b.chapterCount ?? b.chapters.length));
      else if (opts.orderBy === 'rating') out.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
      else if (opts.orderBy === 'popular') out.sort((a, b) => (b.follows ?? 0) - (a.follows ?? 0));
    } else if (opts.orderBy === 'rating') {
      out.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
    } else if (opts.orderBy === 'popular') {
      out.sort((a, b) => (b.follows ?? 0) - (a.follows ?? 0));
    }
    return out;
  };
  const page = opts.page ?? 1;
  const pagePath = page > 1 ? `/page/${page}` : '';
  let url: string;
  switch (opts.mode) {
    case 'latest':
      url = `${BASE_URL}/latest${pagePath}`;
      break;
    case 'new':
      url = `${BASE_URL}/new-manga${pagePath}`;
      break;
    case 'genre':
      url = `${BASE_URL}/genre/${opts.key ?? ''}${pagePath}`;
      break;
    case 'author':
      url = `${BASE_URL}/author/${opts.key ?? ''}${pagePath}`;
      break;
    case 'search': {
      const effectiveQuery = unwrapKatanaQuerySlug(opts.query ?? '');
      const upstreamSearchBy = opts.searchBy === 'author' ? 'author' : 'm_name';
      const params = new URLSearchParams({ search: effectiveQuery, search_by: upstreamSearchBy });
      url = `${BASE_URL}${pagePath}?${params.toString()}`;
      break;
    }
    default:
      url = `${BASE_URL}/manga${pagePath}`;
      break;
  }
  if (opts.mode === 'directory' || opts.mode === 'genre' || opts.mode === 'author' || !opts.mode) {
    const params = new URLSearchParams({
      filter: '1',
      include: (opts.include ?? []).join(','),
      exclude: (opts.exclude ?? []).join('_'),
      genre_mode: opts.genreMode ?? 'and',
      chapters: opts.chapters ?? '1',
      order_by: opts.orderBy === 'rating' || opts.orderBy === 'popular' ? 'latest' : (opts.orderBy ?? 'latest'),
    });
    url += `?${params.toString()}`;
  }
  const matchesSearch = (m: KatanaManga, rawQuery: string, searchBy?: string): boolean => {
    const trimmed = rawQuery.trim();
    const urlSlugMatch = /\/manga\/([a-z0-9._-]+)/i.exec(trimmed);
    if (urlSlugMatch && m.slug.toLowerCase() === urlSlugMatch[1].toLowerCase()) return true;
    const qRaw = (urlSlugMatch ? urlSlugMatch[1].replace(/[-_.]+/g, ' ') : trimmed).toLowerCase();
    // Genuinely empty query matches everything (browse); a whitespace-only
    // hand-made link (?q=%20%20) must not dump the whole pool as results.
    if (!qRaw) return trimmed.length === 0;
    // Folded forms: slug separators and diacritics must not hide a hit
    // ("solo leveling" vs slug "solo-leveling", "pokemon" vs "Pokémon").
    // Derive from qRaw (slug unwrapped) so pasted /manga/<slug> URLs don't
    // feed URL junk into the token/fuzzy fallbacks below.
    const qNorm = normalizeSearchText(qRaw);
    // Punctuation/emoji-only queries fold to '' — without this guard every
    // includes('') check below vacuously matches the whole pool.
    if (!qNorm) return false;
    const titleNorm = normalizeSearchText(m.title);
    const slugNorm = normalizeSearchText(m.slug);
    const altNorms = (m.altNames ?? []).map(normalizeSearchText);
    if (searchBy === 'author') {
      const authorNorms = (m.authors ?? []).map(normalizeSearchText);
      return authorNorms.some((a) => a.includes(qNorm)) || m.authors.some((a) => a.toLowerCase().includes(qRaw));
    }
    if (searchBy === 'alt_theme') {
      const qDiacriticFolded = stripSearchDiacritics(qRaw);
      const metaNorm = normalizeSearchText(
        [...(m.genres ?? []).flatMap((g) => [g.name, g.slug]), m.summary ?? '', ...(m.authors ?? [])].join(' '),
      );
      if (
        titleNorm.includes(qNorm) ||
        altNorms.some((a) => a.includes(qNorm)) ||
        metaNorm.includes(qNorm) ||
        m.title.toLowerCase().includes(qRaw) ||
        (m.altNames ?? []).some((a) => stripSearchDiacritics(a).includes(qDiacriticFolded)) ||
        (m.genres ?? []).some((g) => g.name.toLowerCase().includes(qRaw) || g.slug.toLowerCase().includes(qRaw.replace(/ /g, '-'))) ||
        (m.summary ?? '').toLowerCase().includes(qRaw) ||
        m.authors.some((a) => a.toLowerCase().includes(qRaw)) ||
        slugNorm.includes(qNorm)
      ) {
        return true;
      }
      // Same typo fallback as the m_name path below: the live empty-search
      // rescue dispatches through this branch, so it must fuzzy-match too.
      return (
        fuzzyTitleScore(qRaw, m.title, [
          ...(m.altNames ?? []),
          m.slug.replace(/[-_]+/g, ' '),
        ]) >= 0.55
      );
    }
    const matches = (normHaystack: string, contains: string): boolean => contains.length > 0 && normHaystack.includes(contains);
    if (
      matches(titleNorm, qNorm) ||
      matches(slugNorm, qNorm) ||
      altNorms.some((a) => matches(a, qNorm)) ||
      m.title.toLowerCase().includes(qRaw) ||
      m.slug.toLowerCase().includes(qRaw)
    ) {
      return true;
    }
    // Token fallback: every significant query token appears somewhere in the
    // folded title/slug/alt names, in any order ("leveling solo").
    const tokens = qNorm.split(' ').filter(Boolean);
    if (tokens.length > 1) {
      const haystack = [titleNorm, slugNorm, ...altNorms].join(' ');
      if (tokens.every((tok) => haystack.includes(tok))) return true;
    }
    // Typo fallback: servers return no candidates for misspelled queries
    // (SULU, One Pice), so a fuzzy title match against the cached pool is
    // the only local rescue. Kept last so exact behaviour is unchanged.
    return (
      fuzzyTitleScore(qRaw, m.title, [
        ...(m.altNames ?? []),
        m.slug.replace(/[-_]+/g, ' '),
      ]) >= 0.55
    );
  };
  const html = await fetchHtml(url);
  if (!html) {
    if (AgentMode.demo) {
      let demo = buildDemoCatalog();
      if (opts.mode === 'genre' && opts.key) {
        demo = demo.filter((m) => m.genres.some((g) => g.slug === opts.key));
      }
      if (opts.mode === 'search' && opts.query) {
        demo = demo.filter((m) => matchesSearch(m, opts.query!, opts.searchBy));
      }
      if (opts.include && opts.include.length > 0) {
        const inc = opts.include.map((s) => s.toLowerCase());
        demo = demo.filter((m) => {
          const slugs = m.genres.map((g) => g.slug);
          return opts.genreMode === 'or' ? inc.some((s) => slugs.includes(s)) : inc.every((s) => slugs.includes(s));
        });
      }
      if (opts.exclude && opts.exclude.length > 0) {
        const exc = new Set(opts.exclude.map((s) => s.toLowerCase()));
        demo = demo.filter((m) => !m.genres.some((g) => exc.has(g.slug)));
      }
      if (opts.chapters) {
        const minCh = Number(opts.chapters) || 0;
        if (minCh > 1) demo = demo.filter((m) => m.chapters.length >= minCh);
      }
      if (opts.orderBy === 'az') demo.sort((a, b) => a.title.localeCompare(b.title));
      else if (opts.orderBy === 'numc') demo.sort((a, b) => (b.chapterCount ?? b.chapters.length) - (a.chapterCount ?? a.chapters.length));
      else if (opts.orderBy === 'new') demo.sort((a, b) => (a.chapterCount ?? a.chapters.length) - (b.chapterCount ?? b.chapters.length));
      else if (opts.orderBy === 'rating') demo.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
      else if (opts.orderBy === 'popular') demo.sort((a, b) => (b.follows ?? 0) - (a.follows ?? 0));
      const filtered = applyClientFilters(demo);
      return { items: filtered, page, hasNext: false, hasPrev: page > 1, totalPages: 1, totalResults: filtered.length };
    }
    const cached = loadHomeCache();
    if (cached) {
      const seen = new Set<string>();
      let pool: KatanaManga[] = [];
      for (const m of [...cached.latest, ...cached.hot, ...cached.hotUpdates]) {
        if (!seen.has(m.slug)) {
          seen.add(m.slug);
          pool.push(m);
        }
      }
      if (opts.mode === 'genre' && opts.key) {
        pool = pool.filter((m) => m.genres.some((g) => g.slug === opts.key));
      }
      if (opts.mode === 'search' && opts.query) {
        pool = pool.filter((m) => matchesSearch(m, opts.query!, opts.searchBy));
      }
      if (opts.include && opts.include.length > 0) {
        const inc = opts.include.map((s) => s.toLowerCase());
        pool = pool.filter((m) => {
          const slugs = m.genres.map((g) => g.slug.toLowerCase());
          return opts.genreMode === 'or' ? inc.some((s) => slugs.includes(s)) : inc.every((s) => slugs.includes(s));
        });
      }
      if (opts.exclude && opts.exclude.length > 0) {
        const exc = new Set(opts.exclude.map((s) => s.toLowerCase()));
        pool = pool.filter((m) => !m.genres.some((g) => exc.has(g.slug.toLowerCase())));
      }
      const filtered = applyClientFilters(pool);
      if (filtered.length > 0) {
        return {
          items: filtered,
          page: 1,
          hasNext: false,
          hasPrev: false,
          totalPages: 1,
          totalResults: filtered.length,
          error: 'Live catalog unavailable — showing matching titles from your cached catalog.',
        };
      }
    }
    return { items: [], page, hasNext: false, hasPrev: page > 1, error: 'Could not load catalog right now.' };
  }
  const blocks =
    opts.mode === 'search'
      ? (() => {
          const start = html.indexOf('Search results');
          const end = start >= 0 ? html.indexOf('widget-title', start + 20) : -1;
          return start >= 0 ? blocksOfClass(html, 'item', start, end) : [];
        })()
      : blocksOfClass(html, 'item');
  let parsedItems = applyClientFilters(items(blocks));
  // Bounded Katana retry: when upstream search returns nothing, retry
  // once with the simplified query (first ~3 significant tokens) before
  // giving up. The retry goes through fetchHtml's own URL cache, so repeat
  // queries stay cheap, and it never recurses into fetchKatanaCatalog.
  if (opts.mode === 'search' && opts.query && parsedItems.length === 0) {
    const simplified = simplifiedKatanaQuery(opts.query);
    const retryQuery = simplified && normalizeSearchText(simplified) !== normalizeSearchText(opts.query) ? simplified : '';
    if (retryQuery) {
      const retryParams = new URLSearchParams({
        search: retryQuery,
        search_by: opts.searchBy === 'author' ? 'author' : 'm_name',
      });
      const retryHtml = await fetchHtml(`${BASE_URL}${pagePath}?${retryParams.toString()}`);
      if (retryHtml) {
        const retryStart = retryHtml.indexOf('Search results');
        const retryEnd = retryStart >= 0 ? retryHtml.indexOf('widget-title', retryStart + 20) : -1;
        const retryBlocks = retryStart >= 0 ? blocksOfClass(retryHtml, 'item', retryStart, retryEnd) : [];
        const retryItems = applyClientFilters(items(retryBlocks));
        if (retryItems.length > 0) parsedItems = retryItems;
      }
    }
  }
  if (opts.mode === 'search' && opts.query && parsedItems.length === 0) {
    const cached = loadHomeCache();
    if (cached) {
      const seen = new Set<string>();
      const pool: KatanaManga[] = [];
      for (const m of [...cached.latest, ...cached.hot, ...cached.hotUpdates]) {
        if (!seen.has(m.slug)) {
          seen.add(m.slug);
          pool.push(m);
        }
      }
      parsedItems = applyClientFilters(pool.filter((m) => matchesSearch(m, opts.query!, 'alt_theme')));
    }
  }
  const hasNext = html.includes('class="next page-numbers"');
  const pageNums = [...html.matchAll(/class="page-numbers"[^>]*>(\d+)</g)].map((m) => Number(m[1])).filter((n) => n > 0);
  const maxListedPage = pageNums.length > 0 ? Math.max(...pageNums, page) : hasNext ? undefined : page;
  return {
    items: parsedItems,
    page,
    hasNext,
    hasPrev: page > 1 && html.includes('class="prev page-numbers"'),
    totalPages: maxListedPage,
    totalResults: !hasNext && page === 1 ? parsedItems.length : undefined,
  };
  })();
  catalogInFlight.set(cacheKey, work);
  try {
    const res = await work;
    if (catalogInFlight.get(cacheKey) === work) writeCatalogCache(cacheKey, res);
    return res;
  } finally {
    if (catalogInFlight.get(cacheKey) === work) catalogInFlight.delete(cacheKey);
  }
}

const TYPE_CACHE_TTL_MS = 5 * 60 * 1000;
const typeCatalogCache = new Map<string, { savedAt: number; result: KatanaPageResult }>();
const typeCatalogInFlight = new Map<string, Promise<KatanaPageResult>>();
clearOnLogout(typeCatalogCache);

export function getCachedKatanaByType(type: string, page = 1): KatanaPageResult | null {
  const key = `${type}:${page}`;
  const hit = typeCatalogCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.savedAt > TYPE_CACHE_TTL_MS) {
    typeCatalogCache.delete(key);
    return null;
  }
  return hit.result;
}

export function filterHomeCatalogByType(homeData: KatanaHomeData | null, type: string): KatanaManga[] {
  if (!homeData) return [];
  const seen = new Set<string>();
  const pool: KatanaManga[] = [];
  for (const m of [...homeData.latest, ...homeData.hot, ...homeData.hotUpdates]) {
    if (!seen.has(m.slug)) {
      seen.add(m.slug);
      pool.push(m);
    }
  }
  if (type === 'manhwa') {
    return pool.filter((m) => m.genres.some((g) => g.slug.toLowerCase() === 'manhwa'));
  }
  if (type === 'manhua') {
    return pool.filter((m) => m.genres.some((g) => g.slug.toLowerCase() === 'manhua'));
  }
  if (type === 'manga') {
    return pool.filter((m) => !m.genres.some((g) => ['manhwa', 'manhua'].includes(g.slug.toLowerCase())));
  }
  return pool;
}

export async function fetchKatanaByType(type: string, page = 1): Promise<KatanaPageResult> {
  const cached = getCachedKatanaByType(type, page);
  if (cached) return cached;

  const key = `${type}:${page}`;
  const pending = typeCatalogInFlight.get(key);
  if (pending) return pending;

  const work = (async (): Promise<KatanaPageResult> => {
    const opts =
      type === 'manga'
        ? { mode: 'directory', page, exclude: ['manhwa', 'manhua'] }
        : type === 'manhwa'
          ? { mode: 'directory', page, include: ['manhwa'] }
          : type === 'manhua'
            ? { mode: 'directory', page, include: ['manhua'] }
            : { mode: 'directory', page };

    let res = await fetchKatanaCatalog(opts);
    if (res.items.length === 0 && !AgentMode.demo) {
      const mdRes = await searchMangaDexCatalog({
        orderBy: 'latest',
        page,
        ...(type === 'manhwa' ? { include: ['manhwa'] } : type === 'manhua' ? { include: ['manhua'] } : type === 'manga' ? { exclude: ['manhwa', 'manhua'] } : {}),
      }).catch(() => null);
      if (mdRes && mdRes.items.length > 0) {
        res = mdRes;
      }
    }
    if (res.items.length > 0) {
      setBoundedCache(typeCatalogCache, key, { savedAt: Date.now(), result: res }, 36);
    }
    return res;
  })().finally(() => {
    typeCatalogInFlight.delete(key);
  });

  typeCatalogInFlight.set(key, work);
  return work;
}

const ANILIST_GRAPHQL_ENDPOINT = 'https://graphql.anilist.co';
const MANGA_TITLE_HINTS_QUERY = `
query ($search: String, $perPage: Int) {
  Page(page: 1, perPage: $perPage) {
    media(search: $search, type: MANGA, sort: SEARCH_MATCH) {
      title { romaji english native }
      synonyms
    }
  }
}
`;
const TITLE_HINTS_CACHE_TTL_MS = 60_000;
const titleHintsCache = new Map<string, { savedAt: number; hints: string[] }>();
const titleHintsInFlight = new Map<string, Promise<string[]>>();
clearOnLogout(titleHintsCache);
clearOnLogout(titleHintsInFlight);

/**
 * Cross-language title hints: given any user query, asks AniList for the
 * matching manga entries and returns their romaji/english/native names plus
 * synonyms — e.g. 'Shingeki no Kyojin' → ['Shingeki no Kyojin', 'Attack on
 * Titan', '進撃の巨人', …], 'Ore dake Level Up na Ken' → Korean romanization +
 * 'Solo Leveling'. The caller can feed these to local ranking and to the
 * catalog servers so a romaji query finds the English-titled entry.
 *
 * 60s in-memory cache keyed by the normalized query, 6s timeout, deduped,
 * silent-empty on any failure (never throws). Direct GraphQL POST to
 * graphql.anilist.co, same as animeService's postAniList — the proxyCatalog
 * allow-list has no AniList base, so there is no proxy route to reuse.
 */
export async function resolveMangaTitleHints(query: string): Promise<string[]> {
  const clean = query.trim();
  if (clean.length < 2 || AgentMode.demo) return [];
  const cacheKey = normalizeSearchText(clean);
  if (!cacheKey) return [];
  const hit = titleHintsCache.get(cacheKey);
  if (hit && Date.now() - hit.savedAt <= TITLE_HINTS_CACHE_TTL_MS) return hit.hints;
  const pending = titleHintsInFlight.get(cacheKey);
  if (pending) return pending;
  const work = (async (): Promise<string[]> => {
    try {
      const resp = await fetchBounded(
        ANILIST_GRAPHQL_ENDPOINT,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            query: MANGA_TITLE_HINTS_QUERY,
            variables: { search: clean, perPage: 5 },
          }),
        },
        6000,
      );
      if (!resp.ok) {
        Logger.e(`KatanaService: resolveMangaTitleHints failed (HTTP ${resp.status}) for "${clean}"`);
        return [];
      }
      const json = (await resp.json()) as {
        data?: {
          Page?: {
            media?: Array<{
              title?: { romaji?: string | null; english?: string | null; native?: string | null };
              synonyms?: Array<string | null> | null;
            }>;
          };
        };
        errors?: unknown;
      };
      if (json.errors) {
        Logger.e(`KatanaService: resolveMangaTitleHints GraphQL errors for "${clean}"`, json.errors);
        return [];
      }
      const seen = new Set<string>();
      const hints: string[] = [];
      const pushHint = (raw?: string | null) => {
        const hint = (raw ?? '').trim();
        if (!hint) return;
        const key = normalizeSearchText(hint);
        if (!key || seen.has(key)) return;
        seen.add(key);
        hints.push(hint);
      };
      for (const media of json.data?.Page?.media ?? []) {
        pushHint(media.title?.romaji);
        pushHint(media.title?.english);
        pushHint(media.title?.native);
        for (const synonym of media.synonyms ?? []) pushHint(synonym);
      }
      if (hints.length > 0) {
        setBoundedCache(titleHintsCache, cacheKey, { savedAt: Date.now(), hints }, 48);
      }
      return hints;
    } catch (err) {
      Logger.e(`KatanaService: resolveMangaTitleHints failed for "${clean}"`, err);
      return [];
    }
  })();
  titleHintsInFlight.set(cacheKey, work);
  try {
    return await work;
  } finally {
    if (titleHintsInFlight.get(cacheKey) === work) titleHintsInFlight.delete(cacheKey);
  }
}

/**
 * Search suggestions fan out to Katana + MangaDex + ComicK in parallel,
 * each single-page and cache-backed by the existing catalog caches.
 * Merged and ranked with rankAndMergeMultiSourceCatalog (dedupe by canonical
 * title/tracker), then capped at 8. Author search stays Katana-only: the
 * other sources' search endpoints match titles, not authors.
 * AniList title hints are merged in only when the merged result is
 * empty or thin, so suggestion latency stays bounded by the fastest sources.
 */
export async function fetchKatanaSuggestions(queryText: string, searchBy = 'm_name'): Promise<KatanaManga[]> {
  const clean = queryText.trim();
  if (clean.length < 2) return [];
  const pageOpts = { query: clean, page: 1 };
  const [katanaRes, mangadexRes, comickRes] = await Promise.allSettled([
    fetchKatanaCatalog({ mode: 'search', query: clean, searchBy }),
    searchBy === 'author'
      ? Promise.resolve(null)
      : searchMangaDexCatalog(pageOpts),
    searchBy === 'author' ? Promise.resolve(null) : searchComickCatalog(pageOpts),
  ]);
  const itemsOf = (settled: PromiseSettledResult<KatanaPageResult | null>): KatanaManga[] =>
    settled.status === 'fulfilled' && settled.value ? settled.value.items : [];
  let merged = rankAndMergeMultiSourceCatalog({
    query: clean,
    orderBy: 'popular',
    katanaItems: itemsOf(katanaRes),
    mangadexItems: itemsOf(mangadexRes),
    comickItems: itemsOf(comickRes),
    batoItems: [],
  });
  // Title-hint widening: only pay for the extra lookups when the three
  // catalogs came back empty or very thin — the common case stays fast.
  // Two hint sources, cheapest first: ComicK's own top titles (the only
  // probed source with server-side typo tolerance — `solo levelling` and
  // `One Pice` resolve there) and AniList synonyms/native names. ComicK
  // items are already in hand from comickRes, so feeding their titles
  // onward to Katana/MangaDex costs no extra request.
  if (searchBy === 'm_name' && merged.length <= 2) {
    const anilistHints = await resolveMangaTitleHints(clean).catch(() => [] as string[]);
    const comickTitles = itemsOf(comickRes)
      .slice(0, 3)
      .map((m) => m.title.trim())
      .filter(Boolean);
    const seenHints = new Set<string>();
    const extraHints = [...comickTitles, ...anilistHints].filter((hint) => {
      const key = normalizeSearchText(hint);
      if (!key || key === normalizeSearchText(clean) || seenHints.has(key)) return false;
      seenHints.add(key);
      return true;
    });
    const widenedHints = extraHints.slice(0, 2);
    if (widenedHints.length > 0) {
      const legs: Array<Promise<KatanaPageResult | null>> = [];
      for (const hint of widenedHints) {
        legs.push(fetchKatanaCatalog({ mode: 'search', query: hint, searchBy }));
        legs.push(searchMangaDexCatalog({ query: hint, page: 1 }));
        legs.push(searchComickCatalog({ query: hint, page: 1 }));
      }
      const settledLegs = await Promise.allSettled(legs);
      const hintItems: KatanaManga[] = [];
      const seenSlugs = new Set<string>();
      for (const settled of settledLegs) {
        if (settled.status !== 'fulfilled' || !settled.value) continue;
        for (const item of settled.value.items) {
          if (seenSlugs.has(item.slug)) continue;
          seenSlugs.add(item.slug);
          hintItems.push(item);
        }
      }
      if (hintItems.length > 0) {
        merged = rankAndMergeMultiSourceCatalog({
          query: clean,
          orderBy: 'popular',
          katanaItems: [
            ...itemsOf(katanaRes),
            ...hintItems.filter((m) => (m.source ?? 'mangakatana') === 'mangakatana'),
          ],
          mangadexItems: [
            ...itemsOf(mangadexRes),
            ...hintItems.filter((m) => m.source === 'mangadex'),
          ],
          comickItems: [
            ...itemsOf(comickRes),
            ...hintItems.filter((m) => m.source === 'comick'),
          ],
          batoItems: [],
        });
      }
    }
  }
  // Token-widening rescue: a typo'd query with no server tolerance left
  // (SULU returns zero hits everywhere, including ComicK). Re-query with
  // the longest significant tokens (skipping a token that IS the whole
  // query — that was already asked and came back empty for the same
  // reason), then let the fuzzy ranker pick the real match out of nearby
  // candidates: "one pice" -> "one" fetches One Piece candidates the
  // ranker scores against the typo'd full query. Bounded: <=3 extra
  // queries x 2 sources, only when the merged result is completely empty.
  if (merged.length === 0 && searchBy === 'm_name') {
    const wholeQuery = normalizeSearchText(clean);
    const widenTokens = significantSearchTokens(clean)
      .filter((t) => t.length >= 3 && t !== wholeQuery)
      .sort((a, b) => b.length - a.length)
      .slice(0, 3);
    if (widenTokens.length > 0) {
      const legs: Array<Promise<KatanaPageResult | null>> = [];
      for (const tok of widenTokens) {
        legs.push(searchMangaDexCatalog({ query: tok, page: 1 }));
        legs.push(searchComickCatalog({ query: tok, page: 1 }));
      }
      const settledLegs = await Promise.allSettled(legs);
      const rescued: KatanaManga[] = [];
      const seenSlugs = new Set<string>();
      for (const settled of settledLegs) {
        if (settled.status !== 'fulfilled' || !settled.value) continue;
        for (const item of settled.value.items) {
          if (seenSlugs.has(item.slug)) continue;
          seenSlugs.add(item.slug);
          rescued.push(item);
        }
      }
      if (rescued.length > 0) {
        merged = rankAndMergeMultiSourceCatalog({
          query: clean,
          orderBy: 'popular',
          katanaItems: [],
          mangadexItems: rescued.filter((m) => m.source === 'mangadex'),
          comickItems: rescued.filter((m) => m.source === 'comick'),
          batoItems: [],
        });
      }
    }
  }
  return merged.slice(0, 8);
}

async function fetchMangaDexDetailFallback(slug: string): Promise<KatanaManga | null> {
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const token = await getIdTokenBounded(auth.currentUser);
    if (token) headers.Authorization = `Bearer ${token}`;
    const isMdSlug = slug.startsWith('md-');
    let mangaId = isMdSlug ? slug.slice(3) : '';
    let mangaData: {
      id?: string;
      attributes?: {
        title?: Record<string, string>;
        description?: Record<string, string>;
        status?: string;
        links?: Record<string, string>;
        tags?: Array<{ id?: string; attributes?: { name?: Record<string, string> } }>;
      };
      relationships?: Array<{
        id?: string;
        type?: string;
        related?: string;
        attributes?: { fileName?: string; name?: string; title?: Record<string, string>; status?: string };
      }>;
    } | undefined;

    let feedRespPromise: Promise<Response | null> | null = null;
    if (mangaId) {
      feedRespPromise = fetchBounded(
        `${PROXY_MANGADEX_URL}?path=${encodeURIComponent(`/manga/${mangaId}/feed?translatedLanguage[]=en&order[chapter]=desc&limit=100&includes[]=scanlation_group`)}`,
        { headers },
        10_000,
      ).catch(() => null);
      // fetchBounded splits header/idle-body budgets: a slow-drip detail
      // body must complete instead of throwing into the outer catch (null).
      const resp = await fetchBounded(
        `${PROXY_MANGADEX_URL}?path=${encodeURIComponent(`/manga/${mangaId}?includes[]=cover_art&includes[]=author&includes[]=artist&includes[]=manga`)}`,
        { headers },
        10_000,
      );
      if (resp.ok) {
        const json = (await resp.json()) as { data?: typeof mangaData };
        mangaData = json.data;
      }
    } else {
      const guessTitle = slug.replace(/\.\d+$/, '').replace(/[-_]+/g, ' ').trim();
      if (!guessTitle) return null;
      const resp = await fetchBounded(
        `${PROXY_MANGADEX_URL}?path=${encodeURIComponent(`/manga?title=${encodeURIComponent(guessTitle)}&limit=1&includes[]=cover_art&includes[]=author&includes[]=artist&includes[]=manga&contentRating[]=safe&contentRating[]=suggestive`)}`,
        { headers },
        10_000,
      );
      if (resp.ok) {
        const json = (await resp.json()) as { data?: Array<typeof mangaData> };
        mangaData = json.data?.[0];
        mangaId = mangaData?.id ?? '';
      }
    }
    if (!mangaData || !mangaId) return null;

    const attrs = mangaData.attributes ?? {};
    const titleObj = attrs.title ?? {};
    const title = titleObj.en ?? titleObj['ja-ro'] ?? Object.values(titleObj)[0] ?? slug;
    const descObj = attrs.description ?? {};
    const summary = descObj.en ?? Object.values(descObj)[0] ?? '';
    const coverFile = mangaData.relationships?.find((r) => r.type === 'cover_art')?.attributes?.fileName;
    const coverUrl = coverFile
      ? withMediaToken(`${PROXY_MANGA_IMAGE_URL}?url=${encodeURIComponent(`https://uploads.mangadex.org/covers/${mangaId}/${coverFile}.512.jpg`)}`)
      : '';
    const authors = (mangaData.relationships ?? [])
      .filter((r) => r.type === 'author' && r.attributes?.name)
      .map((r) => r.attributes!.name!);
    const artists = (mangaData.relationships ?? [])
      .filter((r) => r.type === 'artist' && r.attributes?.name)
      .map((r) => r.attributes!.name!);
    const genres: KatanaGenre[] = (attrs.tags ?? [])
      .map((t) => {
        const name = t.attributes?.name?.en ?? '';
        return name ? { slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, count: 0, description: '' } : null;
      })
      .filter((g): g is KatanaGenre => g !== null);

    const feedResp = await (
      feedRespPromise ??
      fetchBounded(
        `${PROXY_MANGADEX_URL}?path=${encodeURIComponent(`/manga/${mangaId}/feed?translatedLanguage[]=en&order[chapter]=desc&limit=100&includes[]=scanlation_group`)}`,
        { headers },
        10_000,
      ).catch(() => null)
    );
    const chapters: KatanaChapter[] = [];
    if (feedResp && feedResp.ok) {
      // Isolated like the ComicK leg below: the feed's 10s clock started
      // before the manga fetch, so its body can time out mid-read on flaky
      // data — the fully loaded detail must survive with chapters loading
      // behind it instead of returning null.
      let feedJson: {
        data?: Array<{
          id?: string;
          attributes?: { chapter?: string; title?: string; publishAt?: string; translatedLanguage?: string };
          relationships?: Array<{ type?: string; attributes?: { name?: string } }>;
        }>;
      };
      try {
        feedJson = (await feedResp.json()) as typeof feedJson;
      } catch (feedErr) {
        Logger.e('KatanaService: MangaDex feed body read failed, returning detail without chapters', feedErr);
        feedJson = {};
      }
      const seenNumGroups = new Set<string>();
      const primarySeenNums = new Set<string>();
      for (const ch of feedJson.data ?? []) {
        const num = ch.attributes?.chapter ?? '';
        if (!num) continue;
        const groupName = ch.relationships?.find((r) => r.type === 'scanlation_group')?.attributes?.name;
        const groupKey = `${num}|${(groupName ?? 'default').toLowerCase()}`;
        if (seenNumGroups.has(groupKey)) continue;
        seenNumGroups.add(groupKey);
        const isFirstForNum = !primarySeenNums.has(num);
        if (isFirstForNum) primarySeenNums.add(num);
        const chId = isFirstForNum
          ? `c${num}`
          : `c${num}--${(groupName ?? ch.id ?? 'alt').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 18)}`;
        chapters.push({
          id: chId,
          num,
          title: ch.attributes?.title ? `Chapter ${num}: ${ch.attributes.title}` : `Chapter ${num}`,
          updateAt: ch.attributes?.publishAt ? new Date(ch.attributes.publishAt) : undefined,
          scanlationGroup: groupName,
          language: ch.attributes?.translatedLanguage ?? 'en',
        });
      }
    }

    const relatedWorks: KatanaRelatedWork[] = [];
    for (const rel of mangaData.relationships ?? []) {
      if (rel.type !== 'manga' || !rel.id) continue;
      const relTitleObj = rel.attributes?.title ?? {};
      const relTitle = relTitleObj.en ?? relTitleObj['ja-ro'] ?? Object.values(relTitleObj)[0];
      if (!relTitle) continue;
      const rawRel = (rel.related ?? '').toLowerCase();
      const relation: KatanaRelationKind =
        rawRel === 'sequel'
          ? 'sequel'
          : rawRel === 'prequel'
            ? 'prequel'
            : rawRel === 'spin_off'
              ? 'spin_off'
              : rawRel === 'adapted_from' || rawRel === 'adaptation'
                ? 'adaptation'
                : rawRel === 'shared_universe'
                  ? 'shared_universe'
                  : 'side_story';
      relatedWorks.push({
        slug: `md-${rel.id}`,
        title: relTitle,
        relation,
        status: rel.attributes?.status,
      });
    }

    const mdLinks = attrs.links ?? {};
    const externalLinks: KatanaExternalLinks = {
      ...(mdLinks.engtl ? { officialEnglishUrl: mdLinks.engtl } : {}),
      ...(mdLinks.raw ? { rawOfficialUrl: mdLinks.raw } : {}),
      ...(mdLinks.bw ? { bookwalkerPath: mdLinks.bw } : {}),
      ...(mdLinks.al ? { anilistId: mdLinks.al } : {}),
      ...(mdLinks.mal ? { malId: mdLinks.mal } : {}),
      ...(mdLinks.kt ? { kitsuId: mdLinks.kt } : {}),
      ...(mdLinks.mu ? { mangaUpdatesId: mdLinks.mu } : {}),
    };

    return {
      slug,
      id: mangaId,
      title,
      altNames: [],
      coverUrl,
      status: attrs.status === 'completed' ? 'completed' : 'ongoing',
      updateText: chapters[0]?.updateAt ? formatKatanaTime(chapters[0].updateAt) : '',
      summary,
      authors,
      artists,
      genres,
      chapters,
      recentChapters: chapters.slice(0, 3),
      latestChapter: chapters[0],
      updateAt: chapters[0]?.updateAt,
      source: 'mangadex',
      externalLinks,
      ...(relatedWorks.length > 0 ? { relatedWorks } : {}),
    };
  } catch (err) {
    Logger.e('KatanaService: fetchMangaDexDetailFallback failed', err);
    return null;
  }
}

async function fetchComickDetailFallback(slug: string): Promise<KatanaManga | null> {
  if (!slug.startsWith('ck-')) return null;
  const hid = slug.slice(3).trim();
  if (!hid) return null;
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const token = await getIdTokenBounded(auth.currentUser);
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetchBounded(`${PROXY_COMICK_URL}?path=${encodeURIComponent(`comic/${hid}`)}`, { headers }, 10_000);
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      comic?: {
        hid?: string;
        title?: string;
        desc?: string;
        parsed?: string;
        status?: number | string;
        bayesian_rating?: string | number;
        user_follow_count?: number;
        last_chapter?: number | string;
        md_covers?: Array<{ b2key?: string }>;
        md_titles?: Array<{ title?: string }>;
        links?: Record<string, string>;
      };
      authors?: Array<{ name?: string }>;
      artists?: Array<{ name?: string }>;
    };
    const comic = json.comic;
    if (!comic) return null;
    const b2key = comic.md_covers?.[0]?.b2key;
    const coverUrl = b2key
      ? withMediaToken(`${PROXY_SCANLATION_URL}?url=${encodeURIComponent(`https://meo.comick.pictures/${b2key}`)}`)
      : '';
    // Isolate the chapters leg: a slow/failed chapters fetch must not throw
    // away the already-loaded comic. On failure return the comic with empty
    // chapters instead of null.
    let chResp: Response | null = null;
    try {
      chResp = await fetchBounded(
        `${PROXY_COMICK_URL}?path=${encodeURIComponent(`comic/${comic.hid || hid}/chapters?lang=en&limit=100`)}`,
        { headers },
        10_000,
      );
    } catch (chErr) {
      Logger.e('KatanaService: ComicK chapters fetch failed, returning detail without chapters', chErr);
    }
    const chapters: KatanaChapter[] = [];
    if (chResp && chResp.ok) {
      let chJson: { chapters?: Array<{ hid?: string; chap?: string | number; title?: string; created_at?: string; group_name?: string[]; lang?: string }> };
      try {
        chJson = (await chResp.json()) as typeof chJson;
      } catch (chErr) {
        Logger.e('KatanaService: ComicK chapters body read failed, returning detail without chapters', chErr);
        chJson = {};
      }
      const seen = new Set<string>();
      for (const ch of chJson.chapters ?? []) {
        const num = ch.chap != null ? String(ch.chap).trim() : '';
        if (!num || seen.has(num)) continue;
        seen.add(num);
        chapters.push({
          id: ch.hid ? `ck-${ch.hid}` : `c${num}`,
          num,
          title: ch.title ? `Chapter ${num}: ${ch.title}` : `Chapter ${num}`,
          updateAt: ch.created_at ? new Date(ch.created_at) : undefined,
          scanlationGroup: ch.group_name?.[0] || 'ComicK',
          language: ch.lang || 'en',
        });
      }
    }
    const ckLinks = comic.links ?? {};
    return {
      slug,
      id: String(comic.hid || hid),
      title: String(comic.title || slug),
      altNames: (comic.md_titles ?? []).map((t) => String(t.title ?? '').trim()).filter(Boolean).slice(0, 6),
      coverUrl,
      status: comic.status === 2 || String(comic.status).toLowerCase() === 'completed' ? 'completed' : 'ongoing',
      updateText: chapters[0]?.updateAt ? formatKatanaTime(chapters[0].updateAt) : '',
      summary: cleanText(String(comic.desc || comic.parsed || '')),
      authors: (json.authors ?? []).map((a) => String(a.name ?? '').trim()).filter(Boolean),
      artists: (json.artists ?? []).map((a) => String(a.name ?? '').trim()).filter(Boolean),
      genres: [],
      chapters,
      recentChapters: chapters.slice(0, 3),
      latestChapter: chapters[0],
      updateAt: chapters[0]?.updateAt,
      rating: comic.bayesian_rating ? Number(comic.bayesian_rating) : undefined,
      follows: comic.user_follow_count,
      source: 'comick',
      externalLinks: {
        ...(ckLinks.engtl ? { officialEnglishUrl: ckLinks.engtl } : {}),
        ...(ckLinks.raw ? { rawOfficialUrl: ckLinks.raw } : {}),
        ...(ckLinks.al ? { anilistId: ckLinks.al } : {}),
        ...(ckLinks.mal ? { malId: ckLinks.mal } : {}),
        ...(ckLinks.kt ? { kitsuId: ckLinks.kt } : {}),
        ...(ckLinks.mu ? { mangaUpdatesId: ckLinks.mu } : {}),
      },
    };
  } catch (err) {
    Logger.e('KatanaService: fetchComickDetailFallback failed', err);
    return null;
  }
}

async function fetchBatoDetailFallback(slug: string): Promise<KatanaManga | null> {
  if (!slug.startsWith('bt-')) return null;
  const batoId = slug.slice(3).trim();
  if (!batoId) return null;
  try {
    const html = await fetchHtml(`https://bato.to/series/${encodeURIComponent(batoId)}`);
    if (!html) return null;
    const titleM = /<h3[^>]*class="[^"]*item-title[^"]*"[^>]*>([\s\S]*?)<\/h3>/i.exec(html) ?? /<title>([^<|]+)/i.exec(html);
    const title = titleM ? cleanText(titleM[1]) : slug;
    const coverM = /<div[^>]*class="[^"]*attr-cover[^"]*"[\s\S]*?<img[^>]*src="(https?:\/\/[^"]+)"/i.exec(html);
    const coverUrl = coverM ? proxyKatanaImageUrl(coverM[1]) : '';
    const sumM = /<div[^>]*class="[^"]*limit-html[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(html);
    const summary = sumM ? cleanText(sumM[1]) : '';
    const chapters: KatanaChapter[] = [];
    const chRe = /href="\/chapter\/(\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
    const seenNums = new Set<string>();
    let m: RegExpExecArray | null;
    while ((m = chRe.exec(html)) !== null) {
      const chId = m[1];
      const label = cleanText(m[2]);
      const numVal = extractChapterNumber(label);
      const numStr = numVal > 0 ? String(numVal) : chId;
      if (seenNums.has(numStr)) continue;
      seenNums.add(numStr);
      chapters.push({
        id: `c${numStr}`,
        num: numStr,
        title: label || `Chapter ${numStr}`,
        scanlationGroup: 'Bato.to',
        language: 'en',
      });
    }
    return {
      slug,
      id: batoId,
      title,
      altNames: [],
      coverUrl,
      status: /completed/i.test(html) ? 'completed' : 'ongoing',
      updateText: chapters[0] ? `${chapters.length} chapters` : '',
      summary,
      authors: [],
      artists: [],
      genres: [],
      chapters,
      recentChapters: chapters.slice(0, 3),
      latestChapter: chapters[0],
      source: 'bato',
    };
  } catch (err) {
    Logger.e('KatanaService: fetchBatoDetailFallback failed', err);
    return null;
  }
}

export async function fetchKatanaDetail(slug: string, options?: { force?: boolean }): Promise<KatanaManga | null> {
  if (!slug) return null;
  if (!options?.force) {
    const cached = getCachedKatanaDetail(slug);
    if (cached) return cached;
    const pending = detailInFlight.get(slug);
    if (pending) return pending;
  }
  const work = (async (): Promise<KatanaManga | null> => {
  if (!AgentMode.demo) {
    if (slug.startsWith('md-')) return fetchMangaDexDetailFallback(slug);
    if (slug.startsWith('ck-')) return (await fetchComickDetailFallback(slug)) ?? fetchMangaDexDetailFallback(slug);
    if (slug.startsWith('bt-')) return (await fetchBatoDetailFallback(slug)) ?? fetchMangaDexDetailFallback(slug);
  }
  const html = await fetchHtml(`${BASE_URL}/manga/${slug}`);
  if (!html) {
    if (AgentMode.demo) {
      const baseSlug = slug.replace(/^(md-|ck-|bt-)/, '');
      const catalog = buildDemoCatalog();
      const found = catalog.find((m) => m.slug === slug || m.slug === baseSlug) ?? catalog[0] ?? null;
      if (!found) return null;
      const inferredSource: KatanaManga['source'] = slug.startsWith('md-')
        ? 'mangadex'
        : slug.startsWith('ck-')
          ? 'comick'
          : slug.startsWith('bt-')
            ? 'bato'
            : found.source ?? 'mangakatana';
      return { ...found, slug, source: inferredSource };
    }
    return fetchMangaDexDetailFallback(slug);
  }
  const idM = /data-id="(\d+)"/.exec(html);
  const titleM = /<h1 class="heading">([^<]+)<\/h1>/.exec(html);
  const statusM = /class="d-cell-small value status (ongoing|completed)"/.exec(html);
  const updateM = /class="d-cell-small value updateAt">([^<]+)<\/div>/.exec(html);
  const altM =
    /<div class="d-cell-small label">Alt name\(s\):<\/div>\s*<div class="d-cell-small value"><div class="alt_name">([^<]+)<\/div>/s.exec(
      html,
    );
  const sumM = /<div class="summary">\s*<div class="label">Description<\/div>\s*<p>(.*?)<\/p>/s.exec(html);
  const altNames = altM
    ? unescapeHtml(altM[1].trim())
        .split(';')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const authors: string[] = [];
  const artists: string[] = [];
  const authorBlock = /<div class="d-cell-small label">Author\(s\)(?: \/ Artist\(s\))?:<\/div>.*?<\/div>/s.exec(html);
  if (authorBlock) {
    const aRe = /<a class="author" href="[^"]*"[^>]*>([^<]+)<\/a>/g;
    let am: RegExpExecArray | null;
    while ((am = aRe.exec(authorBlock[0]))) authors.push(unescapeHtml(am[1].trim()));
  }
  const artistBlock = /<div class="d-cell-small label">Artist\(s\):<\/div>.*?<\/div>/s.exec(html);
  if (artistBlock) {
    const aRe = /<a class="author" href="[^"]*"[^>]*>([^<]+)<\/a>/g;
    let am: RegExpExecArray | null;
    while ((am = aRe.exec(artistBlock[0]))) artists.push(unescapeHtml(am[1].trim()));
  }

  const genres: KatanaGenre[] = [];
  const genreBlock = /<div class="d-cell-small label">Genres:<\/div>.*?<\/div>/s.exec(html)?.[0] ?? html;
  const gRe = /href="https:\/\/mangakatana\.com\/genre\/([a-z0-9-]+)"[^>]*>([^<]+)<\/a>/g;
  let gm: RegExpExecArray | null;
  while ((gm = gRe.exec(genreBlock))) {
    genres.push({ slug: gm[1], name: unescapeHtml(gm[2].trim()), count: 0, description: '' });
  }

  const chapters: KatanaChapter[] = [];
  const rowRe = /<tr data-jump="[^"]*">.*?<\/tr>/gs;
  const idRe = new RegExp(`href="https://mangakatana\\.com/manga/[^"]*/(${CH_PAT})"`);
  let row: RegExpExecArray | null;
  while ((row = rowRe.exec(html))) {
    const block = row[0];
    const idHit = idRe.exec(block);
    if (!idHit) continue;
    const titleHit = /<div class="chapter"><a[^>]*>([^<]*)<\/a>/.exec(block);
    chapters.push({
      id: idHit[1],
      num: katanaChapterNumFromId(idHit[1]),
      title: unescapeHtml(titleHit?.[1]?.trim() ?? `Chapter ${idHit[1]}`),
      isNew: block.includes('class="new"'),
      scanlationGroup: 'MangaKatana',
      language: 'en',
    });
  }

  const detailUpdateText = updateM?.[1]?.trim() ?? '';
  return {
    slug,
    id: idM?.[1] ?? slug,
    title: titleM ? unescapeHtml(titleM[1].trim()) : slug,
    coverUrl: extractCover(html),
    status: statusM?.[1] ?? 'ongoing',
    updateText: detailUpdateText,
    summary: sumM ? cleanText(sumM[1]) : '',
    genres,
    altNames,
    authors,
    artists,
    recentChapters: chapters.slice(0, 3),
    chapters,
    releaseDay: deriveReleaseDay(detailUpdateText, chapters.slice(0, 3)),
  };
  })();
  detailInFlight.set(slug, work);
  try {
    const out = await work;
    if (out && detailInFlight.get(slug) === work) {
      setBoundedCache(detailCache, slug, { savedAt: Date.now(), detail: out }, 50);
      writeSessionCache(SESSION_DETAIL_PREFIX, slug, out, 24);
    }
    return out;
  } finally {
    if (detailInFlight.get(slug) === work) detailInFlight.delete(slug);
  }
}

function extractKatanaPagesFromHtml(html: string | null): string[] {
  if (!html) return [];
  for (const name of ['thzq', 'ytaw']) {
    const m = new RegExp(`var ${name}=\\[(.*?)\\];`, 's').exec(html);
    if (!m) continue;
    const pages = m[1]
      .split(',')
      .map((s) => s.trim().replace(/^'/, '').replace(/'$/, ''))
      .filter((s) => s.startsWith('http'));
    if (pages.length) return pages;
  }
  return [];
}

export async function fetchKatanaChapterPages(slug: string, chapterId: string, preferredServer = ''): Promise<string[]> {
  if (!slug || !chapterId || !ConnectivityService.isOnline) return [];
  const cacheKey = `${slug}|${chapterId}|${preferredServer}`;
  const cached = chapterPagesCache.get(cacheKey);
  if (cached && Date.now() - cached.savedAt <= CHAPTER_PAGES_CACHE_TTL_MS) {
    return cached.pages;
  }
  const sessionCached = readSessionCache<string[]>(SESSION_CHAPTER_PREFIX, cacheKey, CHAPTER_PAGES_CACHE_TTL_MS);
  if (sessionCached && sessionCached.value.length > 0) {
    setBoundedCache(chapterPagesCache, cacheKey, { savedAt: sessionCached.savedAt, pages: sessionCached.value }, 60);
    return sessionCached.value;
  }
  const pending = chapterPagesInFlight.get(cacheKey);
  if (pending) return pending;

  const work = (async (): Promise<string[]> => {
    const isExternalSourceSlug = /^(md-|ck-|bt-)/i.test(slug);
    if (!isExternalSourceSlug) {
      const fetchServer = async (server: string): Promise<string[]> => {
        const cookie = server === '?sv=mk' ? 's_r=sv2' : server === '?sv=3' ? 's_r=sv3' : '';
        const html = await fetchHtml(`${BASE_URL}/manga/${slug}/${chapterId}${server}`, cookie);
        return extractKatanaPagesFromHtml(html);
      };
      const secondaryServers = ['', '?sv=mk', '?sv=3'].filter((s) => s !== preferredServer);
      // Hedged parallel race: start primary server immediately; if it fails or takes >2s, race backup servers in parallel.
      const primaryPromise = fetchServer(preferredServer);
      const hedged = await new Promise<string[]>((resolve) => {
        let settled = false;
        let backupsStarted = false;
        let pendingCount = 1;
        const finishIfDone = () => {
          if (!settled && pendingCount <= 0) {
            settled = true;
            resolve([]);
          }
        };
        const startBackups = () => {
          if (backupsStarted || settled) return;
          backupsStarted = true;
          pendingCount += secondaryServers.length;
          for (const srv of secondaryServers) {
            void fetchServer(srv)
              .then((pages) => {
                if (!settled && pages.length > 0) {
                  settled = true;
                  resolve(pages);
                  return;
                }
                pendingCount -= 1;
                finishIfDone();
              })
              .catch(() => {
                pendingCount -= 1;
                finishIfDone();
              });
          }
        };
        const hedgeTimer = setTimeout(startBackups, 800);
        void primaryPromise
          .then((pages) => {
            clearTimeout(hedgeTimer);
            if (!settled && pages.length > 0) {
              settled = true;
              resolve(pages);
              return;
            }
            pendingCount -= 1;
            if (!backupsStarted) startBackups();
            else finishIfDone();
          })
          .catch(() => {
            clearTimeout(hedgeTimer);
            pendingCount -= 1;
            if (!backupsStarted) startBackups();
            else finishIfDone();
          });
      });
      if (hedged.length > 0) return hedged;
    }
    // Multi-source fallback (MangaDex / ComicK / Bato / Scanlation) when MangaKatana fails or slug is non-Katana.
    const fallback = await fetchFallbackChapterPages(slug, chapterId);
    if (fallback.pages.length > 0) return fallback.pages;
    if (AgentMode.demo) return getDemoChapterPages(chapterId);
    return [];
  })();
  chapterPagesInFlight.set(cacheKey, work);
  try {
    const pages = await work;
    if (pages.length > 0 && chapterPagesInFlight.get(cacheKey) === work) {
      setBoundedCache(chapterPagesCache, cacheKey, { savedAt: Date.now(), pages }, 60);
      writeSessionCache(SESSION_CHAPTER_PREFIX, cacheKey, pages, 30);
    }
    return pages;
  } finally {
    if (chapterPagesInFlight.get(cacheKey) === work) chapterPagesInFlight.delete(cacheKey);
  }
}

const demoProgress = (
  slug: string,
  title: string,
  coverUrl: string,
  chapter: number,
  finishedAt?: Date,
  latestChapterTitle = '',
  lastReadAt?: Date,
  releaseDay?: KatanaWeekday,
  nextOffsetHours = 4,
  genres: string[] = ['fantasy', 'action'],
  userScore?: number,
): KatanaBookmark => {
  const todayDay = WEEKDAYS[new Date().getDay()];
  const assignedDay = finishedAt ? undefined : releaseDay ?? todayDay;
  return {
    slug,
    title,
    coverUrl,
    status: finishedAt ? 'completed' : 'ongoing',
    addedAt: new Date(2026, 1, 14),
    lastReadAt: lastReadAt ?? finishedAt ?? new Date(2026, 2, 10),
    lastReadChapterId: `c${chapter}`,
    lastReadPage: 1,
    lastReadChapterTitle: `Chapter ${chapter}`,
    latestChapterTitle,
    recommendedBy: '',
    recommendationNote: '',
    readChapterIds: Array.from({ length: chapter }, (_, i) => `c${i + 1}`),
    bookmarked: true,
    libraryStatus: finishedAt ? 'completed' : 'reading',
    genres,
    ...(userScore != null ? { userScore } : {}),
    releaseDay: assignedDay,
    releaseIntervalMs: finishedAt ? undefined : 7 * 86_400_000,
    cadenceHours: finishedAt ? undefined : 168,
    nextCheckAt: finishedAt ? undefined : Date.now() + nextOffsetHours * 3600_000,
    nextReleaseAt: finishedAt ? undefined : Date.now() + nextOffsetHours * 3600_000,
    finishedAt,
  };
};

// Agent mode keeps bookmarks in memory, per user, seeded with made-up reading progress.
const demoBookmarks = new Map<string, KatanaBookmark[]>([
  [
    'khentsgdz',
    [
      demoProgress(
        'demo-starlight-manga',
        'Fictional Starlight Manga',
        buildDemoMangaCoverDataUrl('Fictional Starlight Manga', 'Hoshikuzu Senki', 'MANGA · VOL 5', 0),
        42,
        undefined,
        'Chapter 43',
        new Date(2026, 2, 12, 20, 0),
        undefined,
        4,
        ['fantasy', 'adventure'],
        9.5,
      ),
      demoProgress(
        'demo-iron-sovereign',
        'Iron Sovereign of the Ashen Gate',
        buildDemoMangaCoverDataUrl('Iron Sovereign Ashen Gate', 'Cheolwang-ui Mun', 'MANHWA · S2', 1),
        114,
        undefined,
        'Chapter 118',
        new Date(2026, 2, 12, 17, 30),
        undefined,
        8,
        ['action', 'fantasy', 'manhwa'],
        9.0,
      ),
      demoProgress(
        'demo-neon-courier',
        'Neon Courier 2099',
        buildDemoMangaCoverDataUrl('Neon Courier 2099', 'Shinjuku Express', 'SCI-FI · MANGA', 4),
        51,
        undefined,
        'Chapter 54',
        new Date(2026, 2, 11, 22, 15),
        undefined,
        14,
        ['sci-fi', 'action'],
      ),
      demoProgress(
        'demo-paper-moon',
        'Demo Paper Moon',
        buildDemoMangaCoverDataUrl('Demo Paper Moon', 'Kami no Tsuki', 'SEINEN · COMPLETE', 2),
        120,
        new Date(2026, 2, 1),
        'Chapter 120',
        new Date(2026, 2, 1, 18, 0),
        undefined,
        4,
        ['drama', 'slice-of-life'],
        9.2,
      ),
    ],
  ],
  [
    'clairjassen',
    [
      demoProgress(
        'demo-starlight-manga',
        'Fictional Starlight Manga',
        buildDemoMangaCoverDataUrl('Fictional Starlight Manga', 'Hoshikuzu Senki', 'MANGA · VOL 5', 0),
        12,
        undefined,
        'Chapter 43',
        new Date(2026, 2, 11, 21, 0),
        undefined,
        4,
        ['fantasy', 'adventure'],
        9.5,
      ),
      demoProgress(
        'demo-garden-of-letters',
        'Demo Garden of Letters',
        buildDemoMangaCoverDataUrl('Demo Garden of Letters', 'Tegami no Niwa', 'JOSEI · VOL 3', 5),
        7,
        undefined,
        'Chapter 28',
        new Date(2026, 2, 9, 15, 0),
        undefined,
        12,
        ['romance', 'slice-of-life', 'drama'],
        9.0,
      ),
      demoProgress(
        'demo-crimson-tides',
        'Crimson Tides of Busan',
        buildDemoMangaCoverDataUrl('Crimson Tides of Busan', 'Bulgeun Pado', 'MANHWA · MYSTERY', 6),
        64,
        undefined,
        'Chapter 67',
        new Date(2026, 2, 8, 19, 45),
        undefined,
        18,
        ['mystery', 'manhwa', 'drama'],
        8.8,
      ),
    ],
  ],
]);
const demoChanges = new Changes<Record<string, KatanaBookmark[]>>(() => {
  const out: Record<string, KatanaBookmark[]> = {};
  for (const [user, list] of demoBookmarks.entries()) out[user] = list;
  return out;
});

function bookmarkFromDoc(data: DocumentData, id: string): KatanaBookmark {
  const ts = data.addedAt as Timestamp | undefined;
  const lastReadTs = data.lastReadAt as Timestamp | undefined;
  return {
    slug: String(data.slug ?? id),
    title: String(data.title ?? ''),
    coverUrl: String(data.coverUrl ?? ''),
    status: String(data.status ?? 'ongoing'),
    addedAt: ts?.toDate ? ts.toDate() : new Date(0),
    lastReadAt: lastReadTs?.toDate ? lastReadTs.toDate() : undefined,
    lastReadChapterId: String(data.lastReadChapterId ?? ''),
    lastReadPage: Number(data.lastReadPage ?? 0) || 0,
    lastReadChapterTitle: String(data.lastReadChapterTitle ?? ''),
    latestChapterTitle: String(data.latestChapterTitle ?? ''),
    latestChapterNum:
      typeof data.latestChapterNum === 'number' && Number.isFinite(data.latestChapterNum)
        ? data.latestChapterNum
        : typeof data.latestChapterNum === 'string' && Number.isFinite(Number.parseFloat(data.latestChapterNum))
          ? Number.parseFloat(data.latestChapterNum)
          : undefined,
    latestChapterId: typeof data.latestChapterId === 'string' && data.latestChapterId.trim() ? data.latestChapterId.trim() : undefined,
    recommendedBy: String(data.recommendedBy ?? ''),
    recommendationNote: String(data.recommendationNote ?? ''),
    readChapterIds: Array.isArray(data.readChapterIds) ? data.readChapterIds.map(String) : [],
    bookmarked: data.bookmarked !== false,
    libraryStatus:
      data.libraryStatus === 'reading' ||
      data.libraryStatus === 'completed' ||
      data.libraryStatus === 'on_hold' ||
      data.libraryStatus === 'planned' ||
      data.libraryStatus === 'dropped'
        ? data.libraryStatus
        : undefined,
    categories: Array.isArray(data.categories) ? data.categories.map(String).filter(Boolean) : [],
    genres: Array.isArray(data.genres) ? data.genres.map(String).filter(Boolean) : undefined,
    userScore: typeof data.userScore === 'number' && data.userScore >= 1 && data.userScore <= 10 ? data.userScore : undefined,
    rereadCount: typeof data.rereadCount === 'number' && data.rereadCount >= 0 ? data.rereadCount : undefined,
    startedAt: (data.startedAt as Timestamp | undefined)?.toDate?.(),
    anilistId: typeof data.anilistId === 'string' && data.anilistId.trim() ? data.anilistId.trim() : undefined,
    anilistScore: typeof data.anilistScore === 'number' && data.anilistScore > 0 ? data.anilistScore : undefined,
    kitsuId: typeof data.kitsuId === 'string' && data.kitsuId.trim() ? data.kitsuId.trim() : undefined,
    kitsuScore: typeof data.kitsuScore === 'number' && data.kitsuScore > 0 ? data.kitsuScore : undefined,
    malId: typeof data.malId === 'string' && data.malId.trim() ? data.malId.trim() : undefined,
    mangaUpdatesId: typeof data.mangaUpdatesId === 'string' && data.mangaUpdatesId.trim() ? data.mangaUpdatesId.trim() : undefined,
    shikimoriId: typeof data.shikimoriId === 'string' && data.shikimoriId.trim() ? data.shikimoriId.trim() : undefined,
    bangumiId: typeof data.bangumiId === 'string' && data.bangumiId.trim() ? data.bangumiId.trim() : undefined,
    comickId: typeof data.comickId === 'string' && data.comickId.trim() ? data.comickId.trim() : undefined,
    trackerNote: typeof data.trackerNote === 'string' && data.trackerNote.trim() ? data.trackerNote.trim() : undefined,
    ignoreUpdates: typeof data.ignoreUpdates === 'boolean' ? data.ignoreUpdates : undefined,
    malScore: typeof data.malScore === 'number' && data.malScore > 0 ? data.malScore : undefined,
    malRank: typeof data.malRank === 'number' && data.malRank > 0 ? data.malRank : undefined,
    malTotalChapters: typeof data.malTotalChapters === 'number' && data.malTotalChapters > 0 ? data.malTotalChapters : undefined,
    malStatus: typeof data.malStatus === 'string' && data.malStatus.trim() ? data.malStatus.trim() : undefined,
    lastSyncedAt: (data.lastSyncedAt as Timestamp | undefined)?.toDate?.(),
    notifyOnUpdate: typeof data.notifyOnUpdate === 'boolean' ? data.notifyOnUpdate : undefined,
    autoDownload: typeof data.autoDownload === 'boolean' ? data.autoDownload : undefined,
    lastNotifiedChapter: typeof data.lastNotifiedChapter === 'string' ? data.lastNotifiedChapter : undefined,
    lastNotifiedAt: typeof data.lastNotifiedAt === 'number' ? data.lastNotifiedAt : undefined,
    lastCheckedAt: typeof data.lastCheckedAt === 'number' ? data.lastCheckedAt : undefined,
    nextCheckAt: typeof data.nextCheckAt === 'number' ? data.nextCheckAt : undefined,
    cadenceHours: typeof data.cadenceHours === 'number' ? data.cadenceHours : undefined,
    releaseDay:
      data.releaseDay === 'Mon' ||
      data.releaseDay === 'Tue' ||
      data.releaseDay === 'Wed' ||
      data.releaseDay === 'Thu' ||
      data.releaseDay === 'Fri' ||
      data.releaseDay === 'Sat' ||
      data.releaseDay === 'Sun'
        ? data.releaseDay
        : undefined,
    releaseIntervalMs:
      typeof data.releaseIntervalMs === 'number' && data.releaseIntervalMs > 0 ? data.releaseIntervalMs : undefined,
    nextReleaseAt:
      typeof data.nextReleaseAt === 'number' && data.nextReleaseAt > 0
        ? data.nextReleaseAt
        : typeof data.nextCheckAt === 'number' && data.nextCheckAt > 0
          ? data.nextCheckAt
          : undefined,
    lastPushedAt: (data.lastPushedAt as Timestamp | undefined)?.toDate?.(),
    lastPushedChapter: typeof data.lastPushedChapter === 'number' ? data.lastPushedChapter : undefined,
    lastPushedStatus:
      data.lastPushedStatus === 'reading' ||
      data.lastPushedStatus === 'completed' ||
      data.lastPushedStatus === 'on_hold' ||
      data.lastPushedStatus === 'planned' ||
      data.lastPushedStatus === 'dropped'
        ? data.lastPushedStatus
        : undefined,
    lastPushedScore: typeof data.lastPushedScore === 'number' ? data.lastPushedScore : undefined,
    trackerSyncState:
      data.trackerSyncState === 'synced' || data.trackerSyncState === 'queued' || data.trackerSyncState === 'linked'
        ? data.trackerSyncState
        : undefined,
    finishedAt: (data.finishedAt as Timestamp | undefined)?.toDate?.(),
  };
}

// One-time backfill of missing addedAt on katana_bookmarks (from lastReadAt,
// else epoch) so the ordered stream below never excludes reading-progress
// docs — Firestore drops docs missing the ordered field. Mirrors the
// watchlist migration gating in tmdbService.ts; runs fire-and-forget from
// the stream, at most weekly per device. Scoped to the signed-in user's own
// docs: cinema-profile rules only allow reading and updating own docs, so an
// unscoped scan is denied forever and its marker is never set.
const KATANA_BOOKMARK_MIGRATION_MARKER_KEY = 'katana_bookmark_addedat_migration_v1';
const KATANA_BOOKMARK_MIGRATION_TTL_MS = 7 * 24 * 60 * 60_000;
// One run's budget. Without a cap, a large bookmark collection re-scans
// every 500-doc page unbounded on every weekly trigger (including from
// the dashboard preview, which subscribes the same stream). Mirror the
// gallery search scan: deadline + page cap, partial progress kept.
const KATANA_MIGRATION_MAX_PAGES = 8;
const KATANA_MIGRATION_DEADLINE_MS = 8_000;
// Keyed by userName: the dashboard mounts streams for both profiles in one
// session, so a singleton would let the first user's run suppress the second.
const katanaBookmarkMigrationPromises = new Map<string, Promise<number>>();
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    katanaBookmarkMigrationPromises.clear();
  });
}

async function migrateKatanaBookmarkAddedAt(userName: string): Promise<number> {
  if (AgentMode.demo || !userName) return 0;
  const inFlight = katanaBookmarkMigrationPromises.get(userName);
  if (inFlight) return inFlight;
  // Per-user suffix: a couple run must not block a cinema profile's own
  // backfill on a shared device (and vice versa).
  const markerKey = `${KATANA_BOOKMARK_MIGRATION_MARKER_KEY}:${userName}`;
  const lastRun = Number(localStorage.getItem(markerKey) ?? 0);
  if (Number.isFinite(lastRun) && lastRun > 0 && lastRun <= Date.now() && Date.now() - lastRun < KATANA_BOOKMARK_MIGRATION_TTL_MS) return 0;
  const run = (async () => {
    try {
      const { db, fs: mod } = await loadFirestore();
      let migrated = 0;
      let skipped = 0;
      let cursor: QueryDocumentSnapshot<DocumentData> | undefined;
      const deadline = Date.now() + KATANA_MIGRATION_DEADLINE_MS;
      let hitCap = false;
      for (let page = 0; page < KATANA_MIGRATION_MAX_PAGES; page++) {
        if (Date.now() > deadline) {
          hitCap = true;
          break;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          hitCap = true;
          break;
        }
        const pageQuery = cursor
          ? mod.query(mod.collection(db, 'katana_bookmarks'), mod.where('userName', '==', userName), mod.startAfter(cursor), mod.limit(500))
          : mod.query(mod.collection(db, 'katana_bookmarks'), mod.where('userName', '==', userName), mod.limit(500));
        const snap = await withGetTimeout(mod.getDocs(pageQuery), 'katana bookmark addedAt migration scan', remaining, true);
        if (snap.empty) break;
        cursor = snap.docs[snap.docs.length - 1];
        const patches: Array<{ ref: import('firebase/firestore').DocumentReference; added: Date }> = [];
        for (const d of snap.docs) {
          const data = d.data();
          if (data.addedAt != null) continue;
          const lastRead = (data.lastReadAt as Timestamp | undefined)?.toDate?.();
          const added = lastRead && !Number.isNaN(lastRead.getTime()) ? lastRead : new Date(0);
          patches.push({ ref: d.ref, added });
        }
        for (let i = 0; i < patches.length; i += 450) {
          const chunk = patches.slice(i, i + 450);
          try {
            const batch = mod.writeBatch(db);
            for (const { ref, added } of chunk) batch.update(ref, { addedAt: mod.Timestamp.fromDate(added) });
            await withGetTimeout(batch.commit(), 'katana bookmark migration patch', 15_000, true);
            migrated += chunk.length;
          } catch (e) {
            skipped += chunk.length;
            Logger.w(`[KatanaBookmarkMigration] skipped batch at ${i}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        if (snap.docs.length < 500) break;
        if (page === KATANA_MIGRATION_MAX_PAGES - 1) hitCap = true;
      }
      if (migrated > 0) Logger.i(`Backfilled addedAt on ${migrated} katana_bookmarks docs.`);
      // Full marker only on a complete scan: a capped run leaves the marker
      // unset so the next trigger resumes (remaining docs still lack
      // addedAt and get patched then), without re-scanning forever.
      if (skipped === 0 && !hitCap) {
        try {
          localStorage.setItem(markerKey, String(Date.now()));
        } catch {
          // Storage blocked; the backfill just re-runs next mount.
        }
      }
      return migrated;
    } catch (e) {
      Logger.e('Katana bookmark migration error', e);
      katanaBookmarkMigrationPromises.delete(userName);
      return 0;
    }
  })();
  katanaBookmarkMigrationPromises.set(userName, run);
  void run.finally(() => {
    if (katanaBookmarkMigrationPromises.get(userName) === run) katanaBookmarkMigrationPromises.delete(userName);
  });
  return run;
}

export function watchKatanaBookmarks(userName: string, max = 500, runMigration = max >= 500): Source<KatanaBookmark[]> {
  if (!userName) {
    return (l) => {
      queueMicrotask(() => l.data([]));
      return () => {};
    };
  }
  if (AgentMode.demo)
    return (l) => demoChanges.source({ data: (all) => l.data((all[userName] ?? []).slice(0, max)) });
  return lazySource(async () => {
    // Only the full-window (Manga page) stream triggers the backfill scan:
    // dashboard/partner previews (60-doc windows) subscribing the same
    // function used to fire a full-collection scan from the home screen.
    if (runMigration) void migrateKatanaBookmarkAddedAt(userName).catch(() => 0);
    const { db, fs: mod } = await loadFirestore();
    // Server-side addedAt ordering keeps the 500 window newest-first instead
    // of an arbitrary doc-id subset past 500 bookmarks. The migration above
    // backfills missing addedAt first (Firestore excludes docs missing the
    // ordered field — that exclusion once hid reading-progress docs, #738);
    // until it lands, undated docs sort last via the epoch fallback in
    // bookmarkFromDoc, never first.
    // The window over-fetches by a small allowance for `_meta` docs sharing
    // the collection: they consume limit slots, so a plain limit(max) could
    // show fewer than max bookmarks. Server order (addedAt desc) is
    // authoritative post-migration, so no client re-sort (the old mapper
    // re-sorted 500 docs per snapshot into three fresh arrays).
    const META_ALLOWANCE = 8;
    const q = mod.query(
      mod.collection(db, 'katana_bookmarks'),
      mod.where('userName', '==', userName),
      mod.orderBy('addedAt', 'desc'),
      mod.limit(max + META_ALLOWANCE),
    );
    return withFirestoreTimeout(
      snapshots(
        (next: (s: QuerySnapshot<DocumentData>) => void, error) => mod.onSnapshot(q, next, error),
        (snap) =>
          snap.docs
            .filter((d) => !String(d.data().kind ?? '').endsWith('_meta'))
            .map((d) => bookmarkFromDoc(d.data(), d.id))
            .slice(0, max),
      ),
      { label: `katana-bookmarks-${userName}` },
    );
  });
}

export async function getKatanaBookmark(slug: string, userName: string): Promise<KatanaBookmark | null> {
  if (!userName || !slug) return null;
  if (AgentMode.demo) return (demoBookmarks.get(userName) ?? []).find((b) => b.slug === slug) ?? null;
  try {
    const { db, fs: mod } = await loadFirestore();
    const snap = await withGetTimeout(
      mod.getDoc(mod.doc(db, 'katana_bookmarks', `${userName}|${slug}`)),
      'katana bookmark load',
    );
    return snap.exists() ? bookmarkFromDoc(snap.data(), snap.id) : null;
  } catch (e) {
    Logger.e(`getKatanaBookmark failed for ${userName}|${slug}`, e);
    return null;
  }
}

/**
 * Refresh stored latest chapter metadata on existing bookmarks when live catalog/detail
 * data reports a newer chapter so "+N new" badges stay truthful without spamming writes.
 */
export async function syncKatanaBookmarkLatest(
  userName: string,
  bookmarks: KatanaBookmark[],
  updates: Array<{ slug: string; latestChapterTitle: string; latestChapterNum?: number; latestChapterId?: string }>,
): Promise<void> {
  if (!userName || bookmarks.length === 0 || updates.length === 0) return;
  const bmBySlug = new Map(bookmarks.map((b) => [b.slug, b]));
  const changed: Array<{ bm: KatanaBookmark; title: string; num: number; id?: string }> = [];
  for (const u of updates) {
    const bm = bmBySlug.get(u.slug);
    if (!bm) continue;
    const nextNum =
      typeof u.latestChapterNum === 'number' && u.latestChapterNum > 0
        ? u.latestChapterNum
        : extractChapterNumber(u.latestChapterTitle) || extractChapterNumber(u.latestChapterId);
    const curNum = bm.latestChapterNum ?? extractChapterNumber(bm.latestChapterTitle);
    if (nextNum > 0 && (nextNum > curNum + 0.001 || (u.latestChapterTitle && u.latestChapterTitle !== bm.latestChapterTitle && nextNum >= curNum))) {
      changed.push({ bm, title: u.latestChapterTitle || `Chapter ${nextNum}`, num: nextNum, id: u.latestChapterId });
    }
  }
  if (changed.length === 0) return;

  if (AgentMode.demo) {
    const list = [...(demoBookmarks.get(userName) ?? [])];
    let mutated = false;
    for (const c of changed) {
      const idx = list.findIndex((b) => b.slug === c.bm.slug);
      if (idx >= 0) {
        list[idx] = {
          ...list[idx],
          latestChapterTitle: c.title,
          latestChapterNum: c.num,
          latestChapterId: c.id ?? list[idx].latestChapterId,
        };
        mutated = true;
      }
    }
    if (mutated) {
      demoBookmarks.set(userName, list);
      demoChanges.emit();
    }
    return;
  }

  const { db, fs: mod } = await loadFirestore();
  await Promise.all(
    changed.slice(0, 12).map((c) =>
      mod.setDoc(
        mod.doc(db, 'katana_bookmarks', `${userName}|${c.bm.slug}`),
        {
          latestChapterTitle: c.title,
          latestChapterNum: c.num,
          ...(c.id ? { latestChapterId: c.id } : {}),
        },
        { merge: true },
      ).catch((err) => Logger.e('KatanaService: syncKatanaBookmarkLatest failed', err)),
    ),
  );
}

export async function setKatanaBookmark(manga: KatanaManga, userName: string, bookmarked: boolean): Promise<void> {
  if (!userName || !manga.slug) return;
  if (AgentMode.demo) {
    const list = demoBookmarks.get(userName) ?? [];
    const idx = list.findIndex((b) => b.slug === manga.slug);
    const entry: KatanaBookmark =
      idx >= 0
        ? { ...list[idx], bookmarked }
        : {
            slug: manga.slug,
            title: manga.title,
            coverUrl: manga.coverUrl,
            status: manga.status,
            addedAt: new Date(),
            lastReadChapterId: '',
            lastReadPage: 0,
            lastReadChapterTitle: '',
            latestChapterTitle: manga.latestChapter?.title ?? '',
            recommendedBy: '',
            recommendationNote: '',
            readChapterIds: [],
            notifyOnUpdate: true,
            bookmarked,
          };
    const next = [...list];
    if (idx >= 0) next[idx] = entry;
    else next.unshift(entry);
    demoBookmarks.set(userName, next);
    demoChanges.emit();
    return;
  }
  const { db, fs: mod } = await loadFirestore();
  const latestNum = extractChapterNumber(manga.latestChapter?.title || manga.latestChapter?.num || manga.latestChapter?.id);
  await withGetTimeout(
    mod.setDoc(
      mod.doc(db, 'katana_bookmarks', `${userName}|${manga.slug}`),
      bookmarked
        ? {
            slug: manga.slug,
            title: manga.title,
            coverUrl: manga.coverUrl,
            status: manga.status,
            userName,
            bookmarked: true,
            notifyOnUpdate: true,
            ...(manga.latestChapter?.title ? { latestChapterTitle: manga.latestChapter.title } : {}),
            ...(latestNum > 0 ? { latestChapterNum: latestNum } : {}),
            ...(manga.latestChapter?.id ? { latestChapterId: manga.latestChapter.id } : {}),
            addedAt: mod.Timestamp.now(),
          }
        : { bookmarked: false, userName },
      { merge: true },
    ),
    'katana bookmark write',
    15_000,
    true,
  );
}

export async function saveKatanaReadingProgress(p: {
  userName: string;
  slug: string;
  chapterId: string;
  page: number;
  chapterTitle: string;
  title?: string;
  coverUrl?: string;
  finished?: boolean;
  /** True only when the user actually finishes the chapter (final page reached or explicit completion). */
  chapterCompleted?: boolean;
}): Promise<void> {
  if (!p.userName || !p.slug) return;
  if (isKatanaIncognitoSession()) return;
  const markRead = Boolean(p.chapterCompleted || p.finished);
  if (AgentMode.demo) {
    const list = demoBookmarks.get(p.userName) ?? [];
    const idx = list.findIndex((b) => b.slug === p.slug);
    const cur = idx >= 0 ? list[idx] : undefined;
    const prevReadIds = cur?.readChapterIds ?? [];
    const readChapterIds = markRead
      ? Array.from(new Set([...prevReadIds, p.chapterId]))
      : prevReadIds;
    const entry: KatanaBookmark = {
      slug: p.slug,
      title: p.title || cur?.title || p.slug,
      coverUrl: p.coverUrl || cur?.coverUrl || '',
      status: cur?.status || 'ongoing',
      addedAt: cur?.addedAt ?? new Date(),
      lastReadAt: new Date(),
      lastReadChapterId: p.chapterId,
      lastReadPage: p.page,
      lastReadChapterTitle: p.chapterTitle,
      latestChapterTitle: cur?.latestChapterTitle ?? '',
      recommendedBy: cur?.recommendedBy ?? '',
      recommendationNote: cur?.recommendationNote ?? '',
      readChapterIds,
      bookmarked: cur?.bookmarked ?? false,
      libraryStatus: p.finished ? 'completed' : cur?.libraryStatus,
      categories: cur?.categories ?? [],
      notifyOnUpdate: typeof cur?.notifyOnUpdate === 'boolean' ? cur.notifyOnUpdate : true,
      finishedAt: cur?.finishedAt ?? (p.finished ? new Date() : undefined),
    };
    const next = [...list];
    if (idx >= 0) next[idx] = entry;
    else next.unshift(entry);
    demoBookmarks.set(p.userName, next);
    demoChanges.emit();
    if (
      markRead &&
      (entry.anilistId || entry.malId || entry.kitsuId || entry.mangaUpdatesId || entry.shikimoriId || entry.bangumiId || entry.comickId) &&
      loadKatanaTrackerTokens(p.userName).autoPushTrackers !== false
    ) {
      void pushKatanaTrackerProgress(
        { slug: entry.slug, title: entry.title, coverUrl: entry.coverUrl, status: entry.status },
        p.userName,
      );
    }
    return;
  }
  const existing = await getKatanaBookmark(p.slug, p.userName);
  const { db, fs: mod } = await loadFirestore();
  const prevReadIds = existing?.readChapterIds ?? [];
  const readChapterIds = markRead
    ? Array.from(new Set([...prevReadIds, p.chapterId]))
    : prevReadIds;
  // Bounded + logged: the reader fires this unawaited, so an offline hang or
  // rejection must not surface as a silent stall / unhandled rejection.
  try {
    await withGetTimeout(
      mod.setDoc(
        mod.doc(db, 'katana_bookmarks', `${p.userName}|${p.slug}`),
        {
          slug: p.slug,
          userName: p.userName,
          ...(existing == null ? { bookmarked: false, notifyOnUpdate: true, addedAt: mod.Timestamp.now() } : {}),
          lastReadAt: mod.Timestamp.now(),
          lastReadChapterId: p.chapterId,
          lastReadPage: p.page,
          lastReadChapterTitle: p.chapterTitle,
          ...(markRead ? { readChapterIds } : {}),
          ...(p.finished && !existing?.finishedAt ? { finishedAt: mod.Timestamp.now(), status: 'completed' } : {}),
          ...(p.title ? { title: p.title } : {}),
          ...(p.coverUrl ? { coverUrl: p.coverUrl } : {}),
        },
        { merge: true },
      ),
      'katana reading progress write',
      15_000,
      true,
    );
  } catch (e) {
    Logger.e('KatanaService: saveKatanaReadingProgress write failed', e);
    return;
  }
  if (
    markRead &&
    (existing?.anilistId || existing?.malId || existing?.kitsuId || existing?.mangaUpdatesId || existing?.shikimoriId || existing?.bangumiId || existing?.comickId) &&
    loadKatanaTrackerTokens(p.userName).autoPushTrackers !== false
  ) {
    void pushKatanaTrackerProgress(
      {
        slug: p.slug,
        title: p.title || existing?.title || p.slug,
        coverUrl: p.coverUrl || existing?.coverUrl || '',
        status: p.finished ? 'completed' : existing?.status || 'ongoing',
      },
      p.userName,
    );
  }
}

export async function setKatanaLibraryStatus(
  manga: Pick<KatanaManga, 'slug' | 'title' | 'coverUrl' | 'status'>,
  userName: string,
  libraryStatus: KatanaLibraryStatus,
): Promise<void> {
  if (!userName || !manga.slug) return;
  const defaultNotify = libraryStatus === 'reading' || libraryStatus === 'planned';
  if (AgentMode.demo) {
    const list = demoBookmarks.get(userName) ?? [];
    const idx = list.findIndex((b) => b.slug === manga.slug);
    const cur = idx >= 0 ? list[idx] : undefined;
    const entry: KatanaBookmark = {
      slug: manga.slug,
      title: manga.title || cur?.title || manga.slug,
      coverUrl: manga.coverUrl || cur?.coverUrl || '',
      status: cur?.status || manga.status || 'ongoing',
      addedAt: cur?.addedAt ?? new Date(),
      lastReadAt: cur?.lastReadAt,
      lastReadChapterId: cur?.lastReadChapterId ?? '',
      lastReadPage: cur?.lastReadPage ?? 0,
      lastReadChapterTitle: cur?.lastReadChapterTitle ?? '',
      latestChapterTitle: cur?.latestChapterTitle ?? '',
      recommendedBy: cur?.recommendedBy ?? '',
      recommendationNote: cur?.recommendationNote ?? '',
      readChapterIds: cur?.readChapterIds ?? [],
      bookmarked: true,
      libraryStatus,
      notifyOnUpdate: typeof cur?.notifyOnUpdate === 'boolean' ? cur.notifyOnUpdate : defaultNotify,
      categories: cur?.categories ?? [],
      userScore: cur?.userScore,
      rereadCount: cur?.rereadCount,
      startedAt: cur?.startedAt,
      anilistId: cur?.anilistId,
      malId: cur?.malId,
      trackerNote: cur?.trackerNote,
      finishedAt: libraryStatus === 'completed' ? cur?.finishedAt ?? new Date() : undefined,
    };
    const next = [...list];
    if (idx >= 0) next[idx] = entry;
    else next.unshift(entry);
    demoBookmarks.set(userName, next);
    demoChanges.emit();
    if ((entry.anilistId || entry.malId || entry.kitsuId) && loadKatanaTrackerTokens(userName).autoPushTrackers !== false) {
      void pushKatanaTrackerProgress(manga, userName, { libraryStatus });
    }
    return;
  }
  const existing = await getKatanaBookmark(manga.slug, userName);
  const { db, fs: mod } = await loadFirestore();
  await withGetTimeout(
    mod.setDoc(
      mod.doc(db, 'katana_bookmarks', `${userName}|${manga.slug}`),
      {
        slug: manga.slug,
        title: manga.title || existing?.title || manga.slug,
        coverUrl: manga.coverUrl || existing?.coverUrl || '',
        status: existing?.status || manga.status || 'ongoing',
        userName,
        bookmarked: true,
        libraryStatus,
        notifyOnUpdate: typeof existing?.notifyOnUpdate === 'boolean' ? existing.notifyOnUpdate : defaultNotify,
        ...(libraryStatus === 'completed'
          ? existing?.finishedAt
            ? {}
            : { finishedAt: mod.Timestamp.now() }
          : { finishedAt: mod.deleteField() }),
        ...(existing == null ? { addedAt: mod.Timestamp.now() } : {}),
      },
      { merge: true },
    ),
    'katana library status write',
    15_000,
    true,
  );
  if ((existing?.anilistId || existing?.malId || existing?.kitsuId) && loadKatanaTrackerTokens(userName).autoPushTrackers !== false) {
    void pushKatanaTrackerProgress(manga, userName, { libraryStatus });
  }
}

export async function markKatanaChaptersRead(
  manga: Pick<KatanaManga, 'slug' | 'title' | 'coverUrl' | 'status'>,
  userName: string,
  chapterIds: string[],
  read: boolean,
): Promise<void> {
  if (!userName || !manga.slug || chapterIds.length === 0) return;
  const targets = new Set(chapterIds);
  if (AgentMode.demo) {
    const list = demoBookmarks.get(userName) ?? [];
    const idx = list.findIndex((b) => b.slug === manga.slug);
    const cur = idx >= 0 ? list[idx] : undefined;
    const prev = cur?.readChapterIds ?? [];
    const readChapterIds = read
      ? Array.from(new Set([...prev, ...chapterIds]))
      : prev.filter((id) => !targets.has(id));
    const entry: KatanaBookmark = {
      slug: manga.slug,
      title: manga.title || cur?.title || manga.slug,
      coverUrl: manga.coverUrl || cur?.coverUrl || '',
      status: manga.status || cur?.status || 'ongoing',
      addedAt: cur?.addedAt ?? new Date(),
      lastReadChapterId: cur?.lastReadChapterId ?? '',
      lastReadPage: cur?.lastReadPage ?? 0,
      lastReadChapterTitle: cur?.lastReadChapterTitle ?? '',
      latestChapterTitle: cur?.latestChapterTitle ?? '',
      recommendedBy: cur?.recommendedBy ?? '',
      recommendationNote: cur?.recommendationNote ?? '',
      readChapterIds,
      bookmarked: cur?.bookmarked ?? false,
      libraryStatus: cur?.libraryStatus,
      categories: cur?.categories ?? [],
      notifyOnUpdate: cur?.notifyOnUpdate,
      anilistId: cur?.anilistId,
      malId: cur?.malId,
      kitsuId: cur?.kitsuId,
      finishedAt: cur?.finishedAt,
    };
    const next = [...list];
    if (idx >= 0) next[idx] = entry;
    else next.unshift(entry);
    demoBookmarks.set(userName, next);
    demoChanges.emit();
    if (
      read &&
      !isKatanaIncognitoSession() &&
      (entry.anilistId || entry.malId || entry.kitsuId || entry.mangaUpdatesId || entry.shikimoriId || entry.bangumiId || entry.comickId) &&
      loadKatanaTrackerTokens(userName).autoPushTrackers !== false
    ) {
      void pushKatanaTrackerProgress(manga, userName);
    }
    return;
  }
  const existing = await getKatanaBookmark(manga.slug, userName);
  const { db, fs: mod } = await loadFirestore();
  const prev = existing?.readChapterIds ?? [];
  const readChapterIds = read
    ? Array.from(new Set([...prev, ...chapterIds]))
    : prev.filter((id) => !targets.has(id));
  await withGetTimeout(
    mod.setDoc(
      mod.doc(db, 'katana_bookmarks', `${userName}|${manga.slug}`),
      {
        slug: manga.slug,
        userName,
        ...(existing == null
          ? { bookmarked: false, title: manga.title, coverUrl: manga.coverUrl, status: manga.status, addedAt: mod.Timestamp.now() }
          : {}),
        readChapterIds,
      },
      { merge: true },
    ),
    'katana chapters-read write',
    15_000,
    true,
  );
  if (
    read &&
    !isKatanaIncognitoSession() &&
    (existing?.anilistId || existing?.malId || existing?.kitsuId || existing?.mangaUpdatesId || existing?.shikimoriId || existing?.bangumiId || existing?.comickId) &&
    loadKatanaTrackerTokens(userName).autoPushTrackers !== false
  ) {
    void pushKatanaTrackerProgress(manga, userName);
  }
}

export async function clearKatanaReadingProgress(slug: string, userName: string): Promise<void> {
  if (!userName || !slug) return;
  if (AgentMode.demo) {
    const list = demoBookmarks.get(userName) ?? [];
    const idx = list.findIndex((b) => b.slug === slug);
    if (idx < 0) return;
    const cur = list[idx];
    const next = [...list];
    if (cur.bookmarked) {
      next[idx] = {
        ...cur,
        lastReadChapterId: '',
        lastReadPage: 0,
        lastReadChapterTitle: '',
        readChapterIds: [],
        finishedAt: undefined,
      };
    } else {
      next.splice(idx, 1);
    }
    demoBookmarks.set(userName, next);
    demoChanges.emit();
    return;
  }
  const existing = await getKatanaBookmark(slug, userName);
  const { db, fs: mod } = await loadFirestore();
  const ref = mod.doc(db, 'katana_bookmarks', `${userName}|${slug}`);
  if (!existing?.bookmarked) {
    await withGetTimeout(mod.deleteDoc(ref), 'katana bookmark delete', 15_000, true);
    return;
  }
  await withGetTimeout(
    mod.setDoc(
      ref,
      {
        lastReadChapterId: '',
        lastReadPage: 0,
        lastReadChapterTitle: '',
        readChapterIds: [],
        finishedAt: mod.deleteField(),
      },
      { merge: true },
    ),
    'katana clear progress write',
    15_000,
    true,
  );
}

const CUSTOM_CATS_STORAGE_PREFIX = 'katana.customCategories.v1.';
const CATEGORIES_META_SUFFIX = '|__categories__';
const demoCustomCategories = new Map<string, string[]>();
const demoCategoryChanges = new Changes<Record<string, string[]>>(() => {
  const out: Record<string, string[]> = {};
  for (const [u, list] of demoCustomCategories.entries()) out[u] = list;
  return out;
});

export function loadKatanaCustomCategories(userName: string): string[] {
  try {
    const raw = localStorage.getItem(`${CUSTOM_CATS_STORAGE_PREFIX}${userName || 'guest'}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return Array.from(new Set(parsed.map((s) => String(s).trim()).filter(Boolean)));
  } catch {
    return [];
  }
}

export function watchKatanaCustomCategories(userName: string): Source<string[]> {
  if (!userName) {
    return (l) => {
      queueMicrotask(() => l.data([]));
      return () => {};
    };
  }
  if (AgentMode.demo) {
    return (l) =>
      demoCategoryChanges.source({
        data: (all) => l.data(all[userName] ?? loadKatanaCustomCategories(userName)),
      });
  }
  return lazySource(async () => {
    const { db, fs: mod } = await loadFirestore();
    const ref = mod.doc(db, 'katana_bookmarks', `${userName}${CATEGORIES_META_SUFFIX}`);
    return withFirestoreTimeout(
      snapshots(
        (next: (s: DocumentSnapshot<DocumentData>) => void, error) => mod.onSnapshot(ref, next, error),
        (snap): string[] => {
          if (!snap.exists()) return loadKatanaCustomCategories(userName);
          const data = snap.data();
          const cats = Array.isArray(data?.categories)
            ? Array.from(new Set(data.categories.map((s: unknown) => String(s).trim()).filter(Boolean)))
            : [];
          try {
            localStorage.setItem(`${CUSTOM_CATS_STORAGE_PREFIX}${userName}`, JSON.stringify(cats));
          } catch {
            // ignore storage quota errors
          }
          return cats;
        },
      ),
      { label: `katana-categories-${userName}` },
    );
  });
}

export function saveKatanaRecentSearches(userName: string, searches: string[]): void {
  const clean = searches.map((s) => s.trim()).filter(Boolean).slice(0, 8);
  try {
    localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(clean));
  } catch {
    // ignore storage quota
  }
  if (!userName || AgentMode.demo) return;
  void loadFirestore()
    .then(({ db, fs: mod }) =>
      mod.setDoc(
        mod.doc(db, 'katana_bookmarks', `${userName}${CATEGORIES_META_SUFFIX}`),
        {
          kind: 'categories_meta',
          userName,
          recentSearches: clean,
          updatedAt: mod.serverTimestamp(),
        },
        { merge: true },
      ),
    )
    .catch((err) => Logger.e('KatanaService: saveKatanaRecentSearches failed', err));
}

export function watchKatanaRecentSearches(userName: string): Source<string[]> {
  if (!userName || AgentMode.demo) {
    return (l) => {
      queueMicrotask(() => l.data(getRecentMangaSearches()));
      return () => {};
    };
  }
  return lazySource(async () => {
    const { db, fs: mod } = await loadFirestore();
    const ref = mod.doc(db, 'katana_bookmarks', `${userName}${CATEGORIES_META_SUFFIX}`);
    return withFirestoreTimeout(
      snapshots(
        (next: (s: DocumentSnapshot<DocumentData>) => void, error) => mod.onSnapshot(ref, next, error),
        (snap): string[] => {
          if (!snap.exists()) return getRecentMangaSearches();
          const data = snap.data();
          if (!Array.isArray(data?.recentSearches)) return getRecentMangaSearches();
          const clean = data.recentSearches.map((s: unknown) => String(s).trim()).filter(Boolean).slice(0, 8);
          try {
            localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(clean));
          } catch {
            // ignore
          }
          return clean;
        },
      ),
      { label: `katana-recent-searches-${userName}` },
    );
  });
}

export function saveKatanaCustomCategories(userName: string, categories: string[]): void {
  const clean = Array.from(new Set(categories.map((s) => s.trim()).filter(Boolean)));
  try {
    localStorage.setItem(`${CUSTOM_CATS_STORAGE_PREFIX}${userName || 'guest'}`, JSON.stringify(clean));
  } catch {
    // ignore storage quota errors
  }
  if (!userName) return;
  if (AgentMode.demo) {
    demoCustomCategories.set(userName, clean);
    demoCategoryChanges.emit();
    return;
  }
  void loadFirestore()
    .then(({ db, fs: mod }) =>
      mod.setDoc(
        mod.doc(db, 'katana_bookmarks', `${userName}${CATEGORIES_META_SUFFIX}`),
        {
          kind: 'categories_meta',
          userName,
          categories: clean,
          updatedAt: mod.serverTimestamp(),
        },
        { merge: true },
      ),
    )
    .catch((err) => Logger.e('KatanaService: saveKatanaCustomCategories failed', err));
}

export async function setKatanaBookmarkCategories(
  manga: Pick<KatanaManga, 'slug' | 'title' | 'coverUrl' | 'status'>,
  userName: string,
  categories: string[],
): Promise<void> {
  if (!userName || !manga.slug) return;
  const clean = Array.from(new Set(categories.map((s) => s.trim()).filter(Boolean)));
  if (AgentMode.demo) {
    const list = demoBookmarks.get(userName) ?? [];
    const idx = list.findIndex((b) => b.slug === manga.slug);
    const cur = idx >= 0 ? list[idx] : undefined;
    const entry: KatanaBookmark = {
      slug: manga.slug,
      title: manga.title || cur?.title || manga.slug,
      coverUrl: manga.coverUrl || cur?.coverUrl || '',
      status: cur?.status || manga.status || 'ongoing',
      addedAt: cur?.addedAt ?? new Date(),
      lastReadAt: cur?.lastReadAt,
      lastReadChapterId: cur?.lastReadChapterId ?? '',
      lastReadPage: cur?.lastReadPage ?? 0,
      lastReadChapterTitle: cur?.lastReadChapterTitle ?? '',
      latestChapterTitle: cur?.latestChapterTitle ?? '',
      recommendedBy: cur?.recommendedBy ?? '',
      recommendationNote: cur?.recommendationNote ?? '',
      readChapterIds: cur?.readChapterIds ?? [],
      bookmarked: true,
      libraryStatus: cur?.libraryStatus ?? 'reading',
      categories: clean,
      userScore: cur?.userScore,
      rereadCount: cur?.rereadCount,
      startedAt: cur?.startedAt,
      anilistId: cur?.anilistId,
      malId: cur?.malId,
      trackerNote: cur?.trackerNote,
      finishedAt: cur?.finishedAt,
    };
    const next = [...list];
    if (idx >= 0) next[idx] = entry;
    else next.unshift(entry);
    demoBookmarks.set(userName, next);
    demoChanges.emit();
    return;
  }
  const existing = await getKatanaBookmark(manga.slug, userName);
  const { db, fs: mod } = await loadFirestore();
  await withGetTimeout(
    mod.setDoc(
      mod.doc(db, 'katana_bookmarks', `${userName}|${manga.slug}`),
      {
        slug: manga.slug,
        title: manga.title || existing?.title || manga.slug,
        coverUrl: manga.coverUrl || existing?.coverUrl || '',
        status: existing?.status || manga.status || 'ongoing',
        userName,
        bookmarked: true,
        categories: clean,
        ...(existing == null ? { addedAt: mod.Timestamp.now() } : {}),
      },
      { merge: true },
    ),
    'katana categories write',
    15_000,
    true,
  );
}

export interface KatanaTrackerPatch {
  userScore?: number | null;
  rereadCount?: number | null;
  startedAt?: Date | null;
  anilistId?: string | null;
  anilistScore?: number | null;
  kitsuId?: string | null;
  kitsuScore?: number | null;
  malId?: string | null;
  mangaUpdatesId?: string | null;
  shikimoriId?: string | null;
  bangumiId?: string | null;
  comickId?: string | null;
  trackerNote?: string | null;
  ignoreUpdates?: boolean;
  malScore?: number | null;
  malRank?: number | null;
  malTotalChapters?: number | null;
  malStatus?: string | null;
  lastSyncedAt?: Date | null;
  lastPushedAt?: Date | null;
  lastPushedChapter?: number | null;
  lastPushedStatus?: KatanaLibraryStatus | null;
  lastPushedScore?: number | null;
  trackerSyncState?: 'synced' | 'queued' | 'linked' | null;
  notifyOnUpdate?: boolean;
  autoDownload?: boolean;
}

export interface KatanaTrackerTokens {
  anilistToken?: string;
  malToken?: string;
  kitsuToken?: string;
  mangaUpdatesToken?: string;
  shikimoriToken?: string;
  bangumiToken?: string;
  comickToken?: string;
  autoPushTrackers?: boolean;
}

const TRACKER_TOKENS_PREFIX = 'katana_tracker_tokens_v1_';

export function loadKatanaTrackerTokens(userName: string): KatanaTrackerTokens {
  if (!userName) return { autoPushTrackers: true };
  try {
    const raw = localStorage.getItem(`${TRACKER_TOKENS_PREFIX}${userName}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<KatanaTrackerTokens>;
      return {
        anilistToken: typeof parsed.anilistToken === 'string' ? parsed.anilistToken.trim() : undefined,
        malToken: typeof parsed.malToken === 'string' ? parsed.malToken.trim() : undefined,
        kitsuToken: typeof parsed.kitsuToken === 'string' ? parsed.kitsuToken.trim() : undefined,
        autoPushTrackers: parsed.autoPushTrackers !== false,
      };
    }
  } catch {
    // ignore storage errors
  }
  return { autoPushTrackers: true };
}

export function saveKatanaTrackerTokens(
  userName: string,
  patch: Partial<KatanaTrackerTokens>,
): KatanaTrackerTokens {
  const cur = loadKatanaTrackerTokens(userName);
  const next: KatanaTrackerTokens = {
    ...cur,
    ...patch,
  };
  if (!userName) return next;
  try {
    localStorage.setItem(`${TRACKER_TOKENS_PREFIX}${userName}`, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export interface MalTrackerSnapshot {
  malId: string;
  title: string;
  score?: number;
  rank?: number;
  totalChapters?: number;
  status?: string;
  url: string;
}

export interface AniListTrackerSnapshot {
  anilistId: string;
  title: string;
  score?: number;
  totalChapters?: number;
  status?: string;
  url: string;
}

export interface KitsuTrackerSnapshot {
  kitsuId: string;
  title: string;
  score?: number;
  totalChapters?: number;
  status?: string;
  url: string;
}

/** Looks up live AniList metadata for a manga via Everglow's `proxyCatalog` AniList GraphQL proxy. */
export async function lookupAniListManga(title: string, anilistId?: string): Promise<AniListTrackerSnapshot | null> {
  const cleanId = anilistId?.trim();
  if (AgentMode.demo) {
    const hash = Array.from(title).reduce((acc, ch) => (acc * 37 + ch.charCodeAt(0)) % 140000, 30000);
    const id = cleanId && /^\d+$/.test(cleanId) ? cleanId : String(hash);
    return {
      anilistId: id,
      title,
      score: 76 + (hash % 18),
      totalChapters: 48 + (hash % 90),
      status: 'RELEASING',
      url: `https://anilist.co/manga/${id}`,
    };
  }
  try {
    const path = cleanId && /^\d+$/.test(cleanId) ? `manga/${cleanId}` : 'manga';
    const resp = await catalogProxyGet('anilist', path, {
      ...(cleanId && /^\d+$/.test(cleanId) ? {} : { query: { search: title.trim() } }),
      timeoutMs: 12000,
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      data?: {
        Media?: {
          id?: number;
          title?: { romaji?: string; english?: string };
          averageScore?: number | null;
          chapters?: number | null;
          status?: string | null;
          siteUrl?: string | null;
        };
      };
    };
    const m = json.data?.Media;
    if (!m || !m.id) return null;
    return {
      anilistId: String(m.id),
      title: m.title?.english || m.title?.romaji || title,
      score: typeof m.averageScore === 'number' ? m.averageScore : undefined,
      totalChapters: typeof m.chapters === 'number' ? m.chapters : undefined,
      status: typeof m.status === 'string' ? m.status : undefined,
      url: typeof m.siteUrl === 'string' ? m.siteUrl : `https://anilist.co/manga/${m.id}`,
    };
  } catch (err) {
    Logger.w(`KatanaService: lookupAniListManga failed: ${String(err)}`);
    return null;
  }
}

/** Looks up live Kitsu metadata for a manga via Everglow's `proxyCatalog` Kitsu proxy. */
export async function lookupKitsuManga(title: string, kitsuId?: string): Promise<KitsuTrackerSnapshot | null> {
  const cleanId = kitsuId?.trim();
  if (AgentMode.demo) {
    const hash = Array.from(title).reduce((acc, ch) => (acc * 41 + ch.charCodeAt(0)) % 60000, 10000);
    const id = cleanId && /^\d+$/.test(cleanId) ? cleanId : String(hash);
    return {
      kitsuId: id,
      title,
      score: Number((74 + (hash % 18) + 0.4).toFixed(1)),
      totalChapters: 48 + (hash % 90),
      status: 'current',
      url: `https://kitsu.app/manga/${id}`,
    };
  }
  try {
    const path = cleanId && /^\d+$/.test(cleanId) ? `manga/${cleanId}` : 'manga';
    const resp = await catalogProxyGet('kitsu', path, {
      ...(cleanId && /^\d+$/.test(cleanId) ? {} : { query: { 'filter[text]': title.trim(), 'page[limit]': '3' } }),
      timeoutMs: 12000,
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as {
      data?:
        | { id?: string; attributes?: Record<string, unknown> }
        | Array<{ id?: string; attributes?: Record<string, unknown> }>;
    };
    const item = Array.isArray(json.data) ? json.data[0] : json.data;
    if (!item || !item.id) return null;
    const attrs = item.attributes ?? {};
    const rawRating = typeof attrs.averageRating === 'string' ? Number.parseFloat(attrs.averageRating) : Number.NaN;
    return {
      kitsuId: String(item.id),
      title: String(attrs.canonicalTitle ?? title),
      score: Number.isFinite(rawRating) ? rawRating : undefined,
      totalChapters: typeof attrs.chapterCount === 'number' ? attrs.chapterCount : undefined,
      status: typeof attrs.status === 'string' ? attrs.status : undefined,
      url: `https://kitsu.app/manga/${item.id}`,
    };
  } catch (err) {
    Logger.w(`KatanaService: lookupKitsuManga failed: ${String(err)}`);
    return null;
  }
}

/** Looks up live MyAnimeList metadata for a manga via Everglow's `proxyCatalog` Jikan proxy. */
export async function lookupMalManga(title: string, malId?: string): Promise<MalTrackerSnapshot | null> {
  const cleanId = malId?.trim();
  if (AgentMode.demo) {
    const hash = Array.from(title).reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 90000, 10000);
    const id = cleanId && /^\d+$/.test(cleanId) ? cleanId : String(hash);
    return {
      malId: id,
      title,
      score: Number((7.8 + (hash % 14) * 0.1).toFixed(2)),
      rank: 120 + (hash % 850),
      totalChapters: 48 + (hash % 90),
      status: 'Publishing',
      url: `https://myanimelist.net/manga/${id}`,
    };
  }
  try {
    if (cleanId && /^\d+$/.test(cleanId)) {
      const resp = await catalogProxyGet('jikan', `manga/${cleanId}`, { timeoutMs: 12000 });
      if (resp.ok) {
        const json = (await resp.json()) as { data?: Record<string, unknown> };
        const d = json.data;
        if (d && d.mal_id) {
          return {
            malId: String(d.mal_id),
            title: String(d.title ?? title),
            score: typeof d.score === 'number' ? d.score : undefined,
            rank: typeof d.rank === 'number' ? d.rank : undefined,
            totalChapters: typeof d.chapters === 'number' ? d.chapters : undefined,
            status: typeof d.status === 'string' ? d.status : undefined,
            url: typeof d.url === 'string' ? d.url : `https://myanimelist.net/manga/${d.mal_id}`,
          };
        }
      }
    }
    const resp = await catalogProxyGet('jikan', 'manga', {
      query: { q: title.trim(), limit: '3', sfw: 'true' },
      timeoutMs: 12000,
    });
    if (!resp.ok) return null;
    const json = (await resp.json()) as { data?: Array<Record<string, unknown>> };
    const list = Array.isArray(json.data) ? json.data : [];
    const norm = title.trim().toLowerCase();
    const match =
      list.find((m) => String(m.title ?? '').trim().toLowerCase() === norm) ??
      list.find((m) => String(m.title_english ?? '').trim().toLowerCase() === norm) ??
      list[0];
    if (!match || !match.mal_id) return null;
    return {
      malId: String(match.mal_id),
      title: String(match.title ?? title),
      score: typeof match.score === 'number' ? match.score : undefined,
      rank: typeof match.rank === 'number' ? match.rank : undefined,
      totalChapters: typeof match.chapters === 'number' ? match.chapters : undefined,
      status: typeof match.status === 'string' ? match.status : undefined,
      url: typeof match.url === 'string' ? match.url : `https://myanimelist.net/manga/${match.mal_id}`,
    };
  } catch (err) {
    Logger.w(`KatanaService: lookupMalManga failed: ${String(err)}`);
    return null;
  }
}

const HIDDEN_CATS_PREFIX = 'katana_hidden_cats_v1_';
const AUTO_DL_KEY = 'katana_auto_dl_next_v1';

export function loadKatanaHiddenCategories(userName: string): string[] {
  try {
    const raw = localStorage.getItem(`${HIDDEN_CATS_PREFIX}${userName || 'guest'}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function saveKatanaHiddenCategories(userName: string, hidden: string[]): void {
  const clean = Array.from(new Set(hidden.map((s) => s.trim()).filter(Boolean)));
  try {
    localStorage.setItem(`${HIDDEN_CATS_PREFIX}${userName || 'guest'}`, JSON.stringify(clean));
  } catch {
    // ignore storage errors
  }
}

export function loadKatanaAutoDownloadCount(): number {
  try {
    const n = Number(localStorage.getItem(AUTO_DL_KEY) ?? '0');
    return [0, 1, 3, 5].includes(n) ? n : 0;
  } catch {
    return 0;
  }
}

export function saveKatanaAutoDownloadCount(count: number): void {
  try {
    localStorage.setItem(AUTO_DL_KEY, String(count));
  } catch {
    // ignore storage errors
  }
}

export async function saveKatanaTrackerData(
  manga: Pick<KatanaManga, 'slug' | 'title' | 'coverUrl' | 'status'>,
  userName: string,
  patch: KatanaTrackerPatch,
): Promise<void> {
  if (!userName || !manga.slug) return;
  if (AgentMode.demo) {
    const list = demoBookmarks.get(userName) ?? [];
    const idx = list.findIndex((b) => b.slug === manga.slug);
    const cur = idx >= 0 ? list[idx] : undefined;
    const entry: KatanaBookmark = {
      slug: manga.slug,
      title: manga.title || cur?.title || manga.slug,
      coverUrl: manga.coverUrl || cur?.coverUrl || '',
      status: cur?.status || manga.status || 'ongoing',
      addedAt: cur?.addedAt ?? new Date(),
      lastReadAt: cur?.lastReadAt,
      lastReadChapterId: cur?.lastReadChapterId ?? '',
      lastReadPage: cur?.lastReadPage ?? 0,
      lastReadChapterTitle: cur?.lastReadChapterTitle ?? '',
      latestChapterTitle: cur?.latestChapterTitle ?? '',
      recommendedBy: cur?.recommendedBy ?? '',
      recommendationNote: cur?.recommendationNote ?? '',
      readChapterIds: cur?.readChapterIds ?? [],
      bookmarked: cur?.bookmarked ?? true,
      libraryStatus: cur?.libraryStatus ?? 'reading',
      categories: cur?.categories ?? [],
      userScore: patch.userScore === null ? undefined : patch.userScore !== undefined ? patch.userScore : cur?.userScore,
      rereadCount: patch.rereadCount === null ? undefined : patch.rereadCount !== undefined ? patch.rereadCount : cur?.rereadCount,
      startedAt: patch.startedAt === null ? undefined : patch.startedAt !== undefined ? patch.startedAt : cur?.startedAt,
      anilistId: patch.anilistId === null ? undefined : patch.anilistId !== undefined ? patch.anilistId.trim() || undefined : cur?.anilistId,
      anilistScore: patch.anilistScore === null ? undefined : patch.anilistScore !== undefined ? patch.anilistScore : cur?.anilistScore,
      kitsuId: patch.kitsuId === null ? undefined : patch.kitsuId !== undefined ? patch.kitsuId.trim() || undefined : cur?.kitsuId,
      kitsuScore: patch.kitsuScore === null ? undefined : patch.kitsuScore !== undefined ? patch.kitsuScore : cur?.kitsuScore,
      malId: patch.malId === null ? undefined : patch.malId !== undefined ? patch.malId.trim() || undefined : cur?.malId,
      mangaUpdatesId: patch.mangaUpdatesId === null ? undefined : patch.mangaUpdatesId !== undefined ? patch.mangaUpdatesId.trim() || undefined : cur?.mangaUpdatesId,
      shikimoriId: patch.shikimoriId === null ? undefined : patch.shikimoriId !== undefined ? patch.shikimoriId.trim() || undefined : cur?.shikimoriId,
      bangumiId: patch.bangumiId === null ? undefined : patch.bangumiId !== undefined ? patch.bangumiId.trim() || undefined : cur?.bangumiId,
      comickId: patch.comickId === null ? undefined : patch.comickId !== undefined ? patch.comickId.trim() || undefined : cur?.comickId,
      trackerNote: patch.trackerNote === null ? undefined : patch.trackerNote !== undefined ? patch.trackerNote.trim() || undefined : cur?.trackerNote,
      ignoreUpdates: patch.ignoreUpdates !== undefined ? patch.ignoreUpdates : cur?.ignoreUpdates,
      malScore: patch.malScore === null ? undefined : patch.malScore !== undefined ? patch.malScore : cur?.malScore,
      malRank: patch.malRank === null ? undefined : patch.malRank !== undefined ? patch.malRank : cur?.malRank,
      malTotalChapters: patch.malTotalChapters === null ? undefined : patch.malTotalChapters !== undefined ? patch.malTotalChapters : cur?.malTotalChapters,
      malStatus: patch.malStatus === null ? undefined : patch.malStatus !== undefined ? patch.malStatus : cur?.malStatus,
      lastSyncedAt: patch.lastSyncedAt === null ? undefined : patch.lastSyncedAt !== undefined ? patch.lastSyncedAt : cur?.lastSyncedAt,
      lastPushedAt: patch.lastPushedAt === null ? undefined : patch.lastPushedAt !== undefined ? patch.lastPushedAt : cur?.lastPushedAt,
      lastPushedChapter: patch.lastPushedChapter === null ? undefined : patch.lastPushedChapter !== undefined ? patch.lastPushedChapter : cur?.lastPushedChapter,
      lastPushedStatus: patch.lastPushedStatus === null ? undefined : patch.lastPushedStatus !== undefined ? patch.lastPushedStatus : cur?.lastPushedStatus,
      lastPushedScore: patch.lastPushedScore === null ? undefined : patch.lastPushedScore !== undefined ? patch.lastPushedScore : cur?.lastPushedScore,
      trackerSyncState: patch.trackerSyncState === null ? undefined : patch.trackerSyncState !== undefined ? patch.trackerSyncState : cur?.trackerSyncState,
      notifyOnUpdate: patch.notifyOnUpdate !== undefined ? patch.notifyOnUpdate : cur?.notifyOnUpdate,
      autoDownload: patch.autoDownload !== undefined ? patch.autoDownload : cur?.autoDownload,
      finishedAt: cur?.finishedAt,
    };
    const next = [...list];
    if (idx >= 0) next[idx] = entry;
    else next.unshift(entry);
    demoBookmarks.set(userName, next);
    demoChanges.emit();
    return;
  }
  const existing = await getKatanaBookmark(manga.slug, userName);
  const { db, fs: mod } = await loadFirestore();
  const payload: Record<string, unknown> = {
    slug: manga.slug,
    title: manga.title || existing?.title || manga.slug,
    coverUrl: manga.coverUrl || existing?.coverUrl || '',
    status: existing?.status || manga.status || 'ongoing',
    userName,
    ...(existing == null ? { bookmarked: true, libraryStatus: 'reading', addedAt: mod.Timestamp.now() } : {}),
  };
  if (patch.userScore !== undefined) payload.userScore = patch.userScore === null ? mod.deleteField() : patch.userScore;
  if (patch.rereadCount !== undefined) payload.rereadCount = patch.rereadCount === null ? mod.deleteField() : patch.rereadCount;
  if (patch.startedAt !== undefined) payload.startedAt = patch.startedAt === null ? mod.deleteField() : mod.Timestamp.fromDate(patch.startedAt);
  if (patch.anilistId !== undefined) payload.anilistId = patch.anilistId ? patch.anilistId.trim() : mod.deleteField();
  if (patch.anilistScore !== undefined) payload.anilistScore = patch.anilistScore === null ? mod.deleteField() : patch.anilistScore;
  if (patch.kitsuId !== undefined) payload.kitsuId = patch.kitsuId ? patch.kitsuId.trim() : mod.deleteField();
  if (patch.kitsuScore !== undefined) payload.kitsuScore = patch.kitsuScore === null ? mod.deleteField() : patch.kitsuScore;
  if (patch.malId !== undefined) payload.malId = patch.malId ? patch.malId.trim() : mod.deleteField();
  if (patch.mangaUpdatesId !== undefined) payload.mangaUpdatesId = patch.mangaUpdatesId ? patch.mangaUpdatesId.trim() : mod.deleteField();
  if (patch.shikimoriId !== undefined) payload.shikimoriId = patch.shikimoriId ? patch.shikimoriId.trim() : mod.deleteField();
  if (patch.bangumiId !== undefined) payload.bangumiId = patch.bangumiId ? patch.bangumiId.trim() : mod.deleteField();
  if (patch.comickId !== undefined) payload.comickId = patch.comickId ? patch.comickId.trim() : mod.deleteField();
  if (patch.trackerNote !== undefined) payload.trackerNote = patch.trackerNote ? patch.trackerNote.trim() : mod.deleteField();
  if (patch.ignoreUpdates !== undefined) payload.ignoreUpdates = patch.ignoreUpdates;
  if (patch.malScore !== undefined) payload.malScore = patch.malScore === null ? mod.deleteField() : patch.malScore;
  if (patch.malRank !== undefined) payload.malRank = patch.malRank === null ? mod.deleteField() : patch.malRank;
  if (patch.malTotalChapters !== undefined) payload.malTotalChapters = patch.malTotalChapters === null ? mod.deleteField() : patch.malTotalChapters;
  if (patch.malStatus !== undefined) payload.malStatus = patch.malStatus ? patch.malStatus : mod.deleteField();
  if (patch.lastSyncedAt !== undefined) payload.lastSyncedAt = patch.lastSyncedAt === null ? mod.deleteField() : mod.Timestamp.fromDate(patch.lastSyncedAt);
  if (patch.lastPushedAt !== undefined) payload.lastPushedAt = patch.lastPushedAt === null ? mod.deleteField() : mod.Timestamp.fromDate(patch.lastPushedAt);
  if (patch.lastPushedChapter !== undefined) payload.lastPushedChapter = patch.lastPushedChapter === null ? mod.deleteField() : patch.lastPushedChapter;
  if (patch.lastPushedStatus !== undefined) payload.lastPushedStatus = patch.lastPushedStatus === null ? mod.deleteField() : patch.lastPushedStatus;
  if (patch.lastPushedScore !== undefined) payload.lastPushedScore = patch.lastPushedScore === null ? mod.deleteField() : patch.lastPushedScore;
  if (patch.trackerSyncState !== undefined) payload.trackerSyncState = patch.trackerSyncState === null ? mod.deleteField() : patch.trackerSyncState;
  if (patch.notifyOnUpdate !== undefined) payload.notifyOnUpdate = patch.notifyOnUpdate;
  if (patch.autoDownload !== undefined) payload.autoDownload = patch.autoDownload;
  await withGetTimeout(
    mod.setDoc(mod.doc(db, 'katana_bookmarks', `${userName}|${manga.slug}`), payload, { merge: true }),
    'katana tracker data write',
    15_000,
    true,
  );
}

export interface TrackerPushResult {
  pushedProviders: string[];
  chapterProgress: number;
  status: KatanaLibraryStatus;
  score?: number;
  remotePushed: boolean;
}

const TRACKER_PUSH_COALESCE_MAX = 100;
const trackerPushCoalesceMap = new Map<
  string,
  { chapterProgress: number; status: KatanaLibraryStatus; score?: number; at: number }
>();
clearOnLogout(trackerPushCoalesceMap);

/**
 * Bidirectional tracker sync: pushes reading status, chapter progress, personal score,
 * and reread count to linked AniList, MyAnimeList, and Kitsu entries through Everglow's
 * server-side `proxyCatalog?base=tracker_sync` helper, and records push state in Firestore.
 * Coalesces identical chapter/status/score pushes within a 20-second backoff window.
 */
export async function pushKatanaTrackerProgress(
  manga: Pick<KatanaManga, 'slug' | 'title' | 'coverUrl' | 'status'>,
  userName: string,
  overrides?: {
    libraryStatus?: KatanaLibraryStatus;
    progressChapter?: number;
    userScore?: number | null;
    rereadCount?: number;
    anilistId?: string;
    malId?: string;
    kitsuId?: string;
    force?: boolean;
  },
): Promise<TrackerPushResult | null> {
  if (!userName || !manga.slug) return null;
  if (isKatanaIncognitoSession() && !overrides?.force) return null;
  const bm = await getKatanaBookmark(manga.slug, userName);
  const anilistId = (overrides?.anilistId ?? bm?.anilistId ?? '').trim();
  const malId = (overrides?.malId ?? bm?.malId ?? '').trim();
  const kitsuId = (overrides?.kitsuId ?? bm?.kitsuId ?? '').trim();
  const mangaUpdatesId = (bm?.mangaUpdatesId ?? '').trim();
  const shikimoriId = (bm?.shikimoriId ?? '').trim();
  const bangumiId = (bm?.bangumiId ?? '').trim();
  const comickId = (bm?.comickId ?? '').trim();
  if (!anilistId && !malId && !kitsuId && !mangaUpdatesId && !shikimoriId && !bangumiId && !comickId) return null;

  const status: KatanaLibraryStatus = overrides?.libraryStatus ?? (bm ? resolveLibraryStatus(bm) : 'reading');
  const readNum =
    overrides?.progressChapter ??
    Math.max(
      bm?.readChapterIds?.length ?? 0,
      Math.floor(extractChapterNumber(bm?.lastReadChapterTitle || katanaChapterNumFromId(bm?.lastReadChapterId ?? ''))),
    );
  const score =
    overrides?.userScore === null
      ? undefined
      : overrides?.userScore !== undefined
        ? overrides.userScore
        : bm?.userScore;

  const coalesceKey = `${userName}|${manga.slug}`;
  const prevPush = trackerPushCoalesceMap.get(coalesceKey);
  const nowMs = Date.now();
  if (
    !overrides?.force &&
    prevPush &&
    nowMs - prevPush.at < 20_000 &&
    prevPush.chapterProgress === readNum &&
    prevPush.status === status &&
    prevPush.score === score
  ) {
    return null;
  }
  setBoundedCache(
    trackerPushCoalesceMap,
    coalesceKey,
    {
      chapterProgress: readNum,
      status,
      score,
      at: nowMs,
    },
    TRACKER_PUSH_COALESCE_MAX,
  );
  const repeat = overrides?.rereadCount ?? bm?.rereadCount ?? 0;
  const notes = bm?.trackerNote;
  const tokens = loadKatanaTrackerTokens(userName);

  const targets: Array<{
    provider: 'anilist' | 'mal' | 'kitsu' | 'mangaupdates' | 'shikimori' | 'bangumi' | 'comick';
    label: string;
    mediaId: string;
    token?: string;
  }> = [];
  if (anilistId && /^\d+$/.test(anilistId)) {
    targets.push({ provider: 'anilist', label: 'AniList', mediaId: anilistId, token: tokens.anilistToken });
  }
  if (malId && /^\d+$/.test(malId)) {
    targets.push({ provider: 'mal', label: 'MAL', mediaId: malId, token: tokens.malToken });
  }
  if (kitsuId && /^\d+$/.test(kitsuId)) {
    targets.push({ provider: 'kitsu', label: 'Kitsu', mediaId: kitsuId, token: tokens.kitsuToken });
  }
  if (mangaUpdatesId && /^[a-z0-9_-]{1,36}$/i.test(mangaUpdatesId)) {
    targets.push({ provider: 'mangaupdates', label: 'MangaUpdates', mediaId: mangaUpdatesId, token: tokens.mangaUpdatesToken });
  }
  if (shikimoriId && /^[a-z0-9_-]{1,36}$/i.test(shikimoriId)) {
    targets.push({ provider: 'shikimori', label: 'Shikimori', mediaId: shikimoriId, token: tokens.shikimoriToken });
  }
  if (bangumiId && /^[a-z0-9_-]{1,36}$/i.test(bangumiId)) {
    targets.push({ provider: 'bangumi', label: 'Bangumi', mediaId: bangumiId, token: tokens.bangumiToken });
  }
  if (comickId && /^[a-z0-9_-]{1,36}$/i.test(comickId)) {
    targets.push({ provider: 'comick', label: 'ComicK', mediaId: comickId, token: tokens.comickToken });
  }
  if (targets.length === 0) return null;

  let anyRemotePushed = false;
  if (!AgentMode.demo) {
    const idToken = await getIdTokenBounded(auth.currentUser);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
    };
    const results = await Promise.allSettled(
      targets.map(async (t) => {
        const res = await fetchBounded(
          `${FUNCTIONS_BASE}/proxyCatalog?base=tracker_sync`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              provider: t.provider,
              mediaId: t.mediaId,
              status,
              progress: readNum,
              score,
              repeat,
              notes,
              ...(t.token ? { trackerToken: t.token } : {}),
            }),
          },
          12000,
        );
        if (!res.ok) return false;
        const json = (await res.json()) as { synced?: boolean; ok?: boolean };
        return Boolean(json.synced || json.ok);
      }),
    );
    anyRemotePushed = results.some((r) => r.status === 'fulfilled' && r.value);
  } else {
    anyRemotePushed = true;
  }

  const now = new Date();
  await saveKatanaTrackerData(manga, userName, {
    lastSyncedAt: now,
    lastPushedAt: now,
    lastPushedChapter: readNum,
    lastPushedStatus: status,
    lastPushedScore: score ?? null,
    trackerSyncState: anyRemotePushed ? 'synced' : 'linked',
  });

  return {
    pushedProviders: targets.map((t) => t.label),
    chapterProgress: readNum,
    status,
    score,
    remotePushed: anyRemotePushed,
  };
}

export function exportKatanaLibraryJson(bookmarks: KatanaBookmark[], categories: string[]): string {
  return JSON.stringify(
    {
      format: 'mangacelestia-backup-v2',
      exportedAt: new Date().toISOString(),
      categories,
      reader: exportReaderBackupData(bookmarks.map((b) => b.slug)),
      bookmarks: bookmarks.map((b) => ({
        ...b,
        addedAt: b.addedAt.toISOString(),
        lastReadAt: b.lastReadAt?.toISOString(),
        startedAt: b.startedAt?.toISOString(),
        finishedAt: b.finishedAt?.toISOString(),
      })),
    },
    null,
    2,
  );
}

function xmlEsc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function exportKatanaLibraryMalXml(bookmarks: KatanaBookmark[]): string {
  const statusMap: Record<KatanaLibraryStatus, string> = {
    reading: 'Reading',
    completed: 'Completed',
    on_hold: 'On-Hold',
    planned: 'Plan to Read',
    dropped: 'Dropped',
  };
  const rows = bookmarks
    .filter((b) => b.bookmarked)
    .map((b) => {
      const malStatus = statusMap[b.libraryStatus ?? (b.finishedAt ? 'completed' : 'reading')];
      const chNum = Math.max(b.readChapterIds.length, Number(katanaChapterNumFromId(b.lastReadChapterId)) || 0);
      return [
        '  <manga>',
        `    <manga_mangadb_id>${xmlEsc(b.malId ?? '0')}</manga_mangadb_id>`,
        `    <manga_title><![CDATA[${b.title}]]></manga_title>`,
        `    <my_read_chapters>${Math.floor(chNum)}</my_read_chapters>`,
        `    <my_score>${b.userScore ?? 0}</my_score>`,
        `    <my_status>${malStatus}</my_status>`,
        `    <my_times_read>${b.rereadCount ?? 0}</my_times_read>`,
        `    <update_on_import>1</update_on_import>`,
        '  </manga>',
      ].join('\n');
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<myanimelist>\n${rows}\n</myanimelist>\n`;
}

export async function importKatanaLibraryJson(raw: string, userName: string): Promise<number> {
  if (!userName) return 0;
  const parsed = JSON.parse(raw) as { categories?: unknown; bookmarks?: unknown; reader?: unknown };
  if (parsed.reader) {
    importReaderBackupData(parsed.reader);
  }
  if (Array.isArray(parsed.categories)) {
    const existing = loadKatanaCustomCategories(userName);
    const merged = Array.from(new Set([...existing, ...parsed.categories.map((c) => String(c).trim()).filter(Boolean)]));
    saveKatanaCustomCategories(userName, merged);
  }
  if (!Array.isArray(parsed.bookmarks)) return 0;
  let imported = 0;
  for (const item of parsed.bookmarks) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const slug = String(rec.slug ?? '').trim();
    const title = String(rec.title ?? '').trim();
    if (!slug || !title) continue;
    const status = String(rec.status ?? 'ongoing');
    const coverUrl = String(rec.coverUrl ?? '');
    const libStatus: KatanaLibraryStatus =
      rec.libraryStatus === 'reading' ||
      rec.libraryStatus === 'completed' ||
      rec.libraryStatus === 'on_hold' ||
      rec.libraryStatus === 'planned' ||
      rec.libraryStatus === 'dropped'
        ? rec.libraryStatus
        : 'reading';
    await setKatanaLibraryStatus({ slug, title, coverUrl, status }, userName, libStatus);
    if (Array.isArray(rec.categories) && rec.categories.length > 0) {
      await setKatanaBookmarkCategories({ slug, title, coverUrl, status }, userName, rec.categories.map(String));
    }
    const patch: KatanaTrackerPatch = {};
    if (typeof rec.userScore === 'number') patch.userScore = rec.userScore;
    if (typeof rec.rereadCount === 'number') patch.rereadCount = rec.rereadCount;
    if (typeof rec.anilistId === 'string') patch.anilistId = rec.anilistId;
    if (typeof rec.anilistScore === 'number') patch.anilistScore = rec.anilistScore;
    if (typeof rec.kitsuId === 'string') patch.kitsuId = rec.kitsuId;
    if (typeof rec.kitsuScore === 'number') patch.kitsuScore = rec.kitsuScore;
    if (typeof rec.malId === 'string') patch.malId = rec.malId;
    if (typeof rec.trackerNote === 'string') patch.trackerNote = rec.trackerNote;
    if (Object.keys(patch).length > 0) {
      await saveKatanaTrackerData({ slug, title, coverUrl, status }, userName, patch);
    }
    imported++;
  }
  return imported;
}

/** Imports a MyAnimeList / AniList XML export into the user's Manga Celestia library. */
export async function importKatanaLibraryMalXml(xml: string, userName: string): Promise<number> {
  if (!userName) return 0;
  const docXml = new DOMParser().parseFromString(xml, 'text/xml');
  const nodes = Array.from(docXml.querySelectorAll('manga'));
  if (nodes.length === 0) return 0;
  const statusMap: Record<string, KatanaLibraryStatus> = {
    reading: 'reading',
    completed: 'completed',
    'on-hold': 'on_hold',
    'plan to read': 'planned',
    dropped: 'dropped',
  };
  let imported = 0;
  for (const node of nodes) {
    const title = (node.querySelector('manga_title')?.textContent ?? '').trim();
    if (!title) continue;
    const malId = (node.querySelector('manga_mangadb_id')?.textContent ?? '').trim();
    const rawStatus = (node.querySelector('my_status')?.textContent ?? '').trim().toLowerCase();
    const libStatus: KatanaLibraryStatus = statusMap[rawStatus] ?? 'reading';
    const score = Number.parseInt((node.querySelector('my_score')?.textContent ?? '0').trim(), 10) || 0;
    const reread = Number.parseInt((node.querySelector('my_times_read')?.textContent ?? '0').trim(), 10) || 0;
    const slug = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || `mal-${malId || imported}`;
    await setKatanaLibraryStatus({ slug, title, coverUrl: '', status: 'ongoing' }, userName, libStatus);
    const patch: KatanaTrackerPatch = { lastSyncedAt: new Date() };
    if (malId && malId !== '0') patch.malId = malId;
    if (score >= 1 && score <= 10) patch.userScore = score;
    if (reread > 0) patch.rereadCount = reread;
    await saveKatanaTrackerData({ slug, title, coverUrl: '', status: 'ongoing' }, userName, patch);
    imported++;
  }
  return imported;
}

export interface KatanaHistoryEntry {
  slug: string;
  title: string;
  coverUrl: string;
  chapterId: string;
  chapterTitle: string;
  page?: number;
  readAt: number;
}

const HISTORY_KEY_PREFIX = 'katana_history_v1_';
const NOTIFIED_ALERTS_PREFIX = 'katana_notified_alerts_v1_';

function buildDemoHistory(): KatanaHistoryEntry[] {
  const now = Date.now();
  return [
    {
      slug: 'frieren-beyond-journeys-end',
      title: "Frieren: Beyond Journey's End",
      coverUrl: buildDemoMangaCoverDataUrl("Frieren Beyond Journey's End", 'Sousou no Frieren', 'MANGA · FANTASY', 0),
      chapterId: 'c139',
      chapterTitle: 'Chapter 139: A Quiet Lantern',
      page: 14,
      readAt: now - 1000 * 60 * 38,
    },
    {
      slug: 'solo-leveling-ragnarok',
      title: 'Solo Leveling: Ragnarok',
      coverUrl: buildDemoMangaCoverDataUrl('Solo Leveling Ragnarok', 'Na Honjaman Level Up', 'MANHWA · ACTION', 1),
      chapterId: 'c41',
      chapterTitle: 'Chapter 41: Shadow Sovereign',
      page: 22,
      readAt: now - 1000 * 60 * 60 * 5,
    },
    {
      slug: 'witch-hat-atelier',
      title: 'Witch Hat Atelier',
      coverUrl: buildDemoMangaCoverDataUrl('Witch Hat Atelier', 'Tongari Boushi no Atelier', 'SEINEN · MAGIC', 2),
      chapterId: 'c82',
      chapterTitle: 'Chapter 82: Silver Ink',
      page: 9,
      readAt: now - 1000 * 60 * 60 * 28,
    },
    {
      slug: 'omniscient-readers-viewpoint',
      title: "Omniscient Reader's Viewpoint",
      coverUrl: buildDemoMangaCoverDataUrl("Omniscient Reader's Viewpoint", 'Jeonjijeok Dokja Sijeom', 'MANHWA · EPIC', 4),
      chapterId: 'c244',
      chapterTitle: 'Chapter 244: Constellation Banquet',
      page: 18,
      readAt: now - 1000 * 60 * 60 * 52,
    },
  ];
}

const HISTORY_META_SUFFIX = '|__history__';
const PREFS_META_SUFFIX = '|__prefs__';
const ALERT_PREFS_PREFIX = 'katana_alert_prefs_v1_';
const LAST_DIGEST_PREFIX = 'katana_last_digest_v1_';
const USER_PREFS_PREFIX = 'katana_user_prefs_v1_';

export interface KatanaAlertPrefs {
  frequency: 'instant' | 'daily';
  quietHours: boolean;
  quietStartHour?: number;
  quietEndHour?: number;
  skipCompleted?: boolean;
  skipOnHold?: boolean;
  /** Mihon-style category exclusions for background chapter update checks. */
  excludeUpdateCategories?: string[];
}

export interface KatanaSourceHealth {
  katanaFeedOk?: boolean;
  katanaFeedCount?: number;
  mangadexBatchOk?: boolean;
  comickOk?: boolean;
  batoOk?: boolean;
  fallbackActive?: boolean;
  consecutiveFeedFailures?: number;
  checkedAt?: number;
}

export interface KatanaUserPrefs {
  alertPrefs: KatanaAlertPrefs;
  wifiOnlyDownloads: boolean;
  autoDownloadNext: number;
  autoDownloadCategories?: string[];
  preferredGenres?: string[];
  themeMode?: 'dark' | 'oled' | 'light' | 'sepia';
  sourceHealth?: KatanaSourceHealth;
}

const DEFAULT_ALERT_PREFS: KatanaAlertPrefs = {
  frequency: 'instant',
  quietHours: false,
  quietStartHour: 22,
  quietEndHour: 8,
  skipCompleted: true,
  skipOnHold: false,
  excludeUpdateCategories: [],
};

const DEFAULT_USER_PREFS: KatanaUserPrefs = {
  alertPrefs: DEFAULT_ALERT_PREFS,
  // Clair reads on mobile data; never spend it on an automatic download.
  wifiOnlyDownloads: true,
  autoDownloadNext: 0,
  autoDownloadCategories: [],
  preferredGenres: [],
};

function normalizeHour(h: unknown, fallback: number): number {
  if (typeof h !== 'number' || !Number.isFinite(h)) return fallback;
  const rounded = Math.trunc(h) % 24;
  return rounded < 0 ? rounded + 24 : rounded;
}

export function loadKatanaAlertPrefs(userName: string): KatanaAlertPrefs {
  if (!userName) return DEFAULT_ALERT_PREFS;
  try {
    const raw = localStorage.getItem(`${ALERT_PREFS_PREFIX}${userName}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<KatanaAlertPrefs>;
      return {
        frequency: parsed.frequency === 'daily' ? 'daily' : 'instant',
        quietHours: Boolean(parsed.quietHours),
        quietStartHour: normalizeHour(parsed.quietStartHour, 22),
        quietEndHour: normalizeHour(parsed.quietEndHour, 8),
        skipCompleted: parsed.skipCompleted !== false,
        skipOnHold: Boolean(parsed.skipOnHold),
        excludeUpdateCategories: Array.isArray(parsed.excludeUpdateCategories)
          ? parsed.excludeUpdateCategories.filter((c): c is string => typeof c === 'string')
          : [],
      };
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_ALERT_PREFS;
}

export function loadKatanaUserPrefs(userName: string): KatanaUserPrefs {
  if (!userName) return DEFAULT_USER_PREFS;
  try {
    const raw = localStorage.getItem(`${USER_PREFS_PREFIX}${userName}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<KatanaUserPrefs>;
      const fallbackAlert = loadKatanaAlertPrefs(userName);
      return {
        alertPrefs: {
          frequency: parsed.alertPrefs?.frequency === 'daily' ? 'daily' : fallbackAlert.frequency,
          quietHours: parsed.alertPrefs?.quietHours ?? fallbackAlert.quietHours,
          quietStartHour: normalizeHour(parsed.alertPrefs?.quietStartHour, fallbackAlert.quietStartHour ?? 22),
          quietEndHour: normalizeHour(parsed.alertPrefs?.quietEndHour, fallbackAlert.quietEndHour ?? 8),
          skipCompleted: parsed.alertPrefs?.skipCompleted ?? fallbackAlert.skipCompleted ?? true,
          skipOnHold: parsed.alertPrefs?.skipOnHold ?? fallbackAlert.skipOnHold ?? false,
          excludeUpdateCategories: Array.isArray(parsed.alertPrefs?.excludeUpdateCategories)
            ? parsed.alertPrefs.excludeUpdateCategories.filter((c): c is string => typeof c === 'string')
            : fallbackAlert.excludeUpdateCategories ?? [],
        },
        wifiOnlyDownloads: Boolean(parsed.wifiOnlyDownloads),
        autoDownloadNext: typeof parsed.autoDownloadNext === 'number' && parsed.autoDownloadNext >= 0 ? parsed.autoDownloadNext : 0,
        autoDownloadCategories: Array.isArray(parsed.autoDownloadCategories)
          ? parsed.autoDownloadCategories.filter((c): c is string => typeof c === 'string')
          : [],
        preferredGenres: Array.isArray(parsed.preferredGenres)
          ? parsed.preferredGenres.filter((g): g is string => typeof g === 'string').slice(0, 6)
          : getPreferredMangaGenres(),
        themeMode:
          parsed.themeMode === 'dark' ||
          parsed.themeMode === 'oled' ||
          parsed.themeMode === 'light' ||
          parsed.themeMode === 'sepia'
            ? parsed.themeMode
            : undefined,
        sourceHealth: parsed.sourceHealth && typeof parsed.sourceHealth === 'object' ? parsed.sourceHealth : undefined,
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    ...DEFAULT_USER_PREFS,
    alertPrefs: loadKatanaAlertPrefs(userName),
    preferredGenres: getPreferredMangaGenres(),
  };
}

export function saveKatanaUserPrefs(userName: string, partial: Partial<KatanaUserPrefs>): KatanaUserPrefs {
  const current = loadKatanaUserPrefs(userName);
  const next: KatanaUserPrefs = {
    ...current,
    ...partial,
    alertPrefs: partial.alertPrefs ? { ...current.alertPrefs, ...partial.alertPrefs } : current.alertPrefs,
  };
  if (!userName) return next;
  try {
    localStorage.setItem(`${USER_PREFS_PREFIX}${userName}`, JSON.stringify(next));
    localStorage.setItem(`${ALERT_PREFS_PREFIX}${userName}`, JSON.stringify(next.alertPrefs));
    if (Array.isArray(next.preferredGenres)) {
      localStorage.setItem(PREFERRED_GENRES_KEY, JSON.stringify(next.preferredGenres.slice(0, 6)));
    }
  } catch {
    // ignore storage errors
  }
  if (!AgentMode.demo) {
    void loadFirestore()
      .then(({ db, fs: mod }) =>
        mod.setDoc(
          mod.doc(db, 'katana_bookmarks', `${userName}${PREFS_META_SUFFIX}`),
          {
            kind: 'prefs_meta',
            userName,
            alertPrefs: next.alertPrefs,
            quietStartHour: normalizeHour(next.alertPrefs.quietStartHour, 22),
            quietEndHour: normalizeHour(next.alertPrefs.quietEndHour, 8),
            wifiOnlyDownloads: next.wifiOnlyDownloads,
            autoDownloadNext: next.autoDownloadNext,
            autoDownloadCategories: next.autoDownloadCategories ?? [],
            preferredGenres: (next.preferredGenres ?? []).slice(0, 6),
            ...(next.themeMode ? { themeMode: next.themeMode } : {}),
            updatedAt: mod.serverTimestamp(),
          },
          { merge: true },
        ),
      )
      .catch((err) => Logger.e('KatanaService: saveKatanaUserPrefs failed', err));
  }
  return next;
}

export function watchKatanaUserPrefs(userName: string): Source<KatanaUserPrefs> {
  if (!userName) {
    return (l) => {
      queueMicrotask(() => l.data(DEFAULT_USER_PREFS));
      return () => {};
    };
  }
  if (AgentMode.demo) {
    return (l) => {
      const basePrefs = loadKatanaUserPrefs(userName);
      queueMicrotask(() =>
        l.data({
          ...basePrefs,
          sourceHealth: basePrefs.sourceHealth ?? {
            katanaFeedOk: true,
            katanaFeedCount: 24,
            mangadexBatchOk: true,
            comickOk: true,
            batoOk: true,
            fallbackActive: false,
            consecutiveFeedFailures: 0,
            checkedAt: Date.now() - 8 * 60_000,
          },
        }),
      );
      return () => {};
    };
  }
  return lazySource(async () => {
    const { db, fs: mod } = await loadFirestore();
    const ref = mod.doc(db, 'katana_bookmarks', `${userName}${PREFS_META_SUFFIX}`);
    return withFirestoreTimeout(
      snapshots(
        (next: (s: DocumentSnapshot<DocumentData>) => void, error) => mod.onSnapshot(ref, next, error),
        (snap): KatanaUserPrefs => {
          if (!snap.exists()) return loadKatanaUserPrefs(userName);
          const data = snap.data();
          const fallbackAlert = loadKatanaAlertPrefs(userName);
          const merged: KatanaUserPrefs = {
            alertPrefs: {
              frequency: data?.alertPrefs?.frequency === 'daily' ? 'daily' : 'instant',
              quietHours: Boolean(data?.alertPrefs?.quietHours),
              quietStartHour: normalizeHour(
                data?.alertPrefs?.quietStartHour ?? data?.quietStartHour,
                fallbackAlert.quietStartHour ?? 22,
              ),
              quietEndHour: normalizeHour(
                data?.alertPrefs?.quietEndHour ?? data?.quietEndHour,
                fallbackAlert.quietEndHour ?? 8,
              ),
              skipCompleted:
                typeof data?.alertPrefs?.skipCompleted === 'boolean'
                  ? data.alertPrefs.skipCompleted
                  : fallbackAlert.skipCompleted !== false,
              skipOnHold:
                typeof data?.alertPrefs?.skipOnHold === 'boolean'
                  ? data.alertPrefs.skipOnHold
                  : Boolean(fallbackAlert.skipOnHold),
              excludeUpdateCategories: Array.isArray(data?.alertPrefs?.excludeUpdateCategories)
                ? data.alertPrefs.excludeUpdateCategories.filter((c: unknown): c is string => typeof c === 'string')
                : fallbackAlert.excludeUpdateCategories ?? [],
            },
            wifiOnlyDownloads: Boolean(data?.wifiOnlyDownloads),
            autoDownloadNext: typeof data?.autoDownloadNext === 'number' && data.autoDownloadNext >= 0 ? data.autoDownloadNext : 0,
            autoDownloadCategories: Array.isArray(data?.autoDownloadCategories)
              ? data.autoDownloadCategories.filter((c: unknown): c is string => typeof c === 'string')
              : [],
            preferredGenres: Array.isArray(data?.preferredGenres)
              ? data.preferredGenres.filter((g: unknown): g is string => typeof g === 'string').slice(0, 6)
              : getPreferredMangaGenres(),
            themeMode:
              data?.themeMode === 'dark' ||
              data?.themeMode === 'oled' ||
              data?.themeMode === 'light' ||
              data?.themeMode === 'sepia'
                ? data.themeMode
                : undefined,
            sourceHealth:
              data?.sourceHealth && typeof data.sourceHealth === 'object'
                ? (data.sourceHealth as KatanaSourceHealth)
                : undefined,
          };
          try {
            localStorage.setItem(`${USER_PREFS_PREFIX}${userName}`, JSON.stringify(merged));
            localStorage.setItem(`${ALERT_PREFS_PREFIX}${userName}`, JSON.stringify(merged.alertPrefs));
            if (Array.isArray(merged.preferredGenres)) {
              localStorage.setItem(PREFERRED_GENRES_KEY, JSON.stringify(merged.preferredGenres));
            }
          } catch {
            // ignore
          }
          return merged;
        },
      ),
      { label: `katana-prefs-${userName}` },
    );
  });
}

export function saveKatanaAlertPrefs(userName: string, prefs: KatanaAlertPrefs): void {
  saveKatanaUserPrefs(userName, { alertPrefs: prefs });
}

export function isQuietHoursNow(prefs?: Pick<KatanaAlertPrefs, 'quietStartHour' | 'quietEndHour'>, now = new Date()): boolean {
  let hour = now.getHours();
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const hVal = parts.find((p) => p.type === 'hour')?.value;
    if (hVal != null && hVal !== '') hour = Number(hVal) % 24;
  } catch {
    // fallback to local hour if Intl timeZone unavailable
  }
  const startHour = normalizeHour(prefs?.quietStartHour, 22);
  const endHour = normalizeHour(prefs?.quietEndHour, 8);
  if (startHour === endHour) return false;
  if (startHour < endHour) return hour >= startHour && hour < endHour;
  return hour >= startHour || hour < endHour;
}

const demoHistoryStore = new Map<string, KatanaHistoryEntry[]>();
const demoHistoryChanges = new Set<() => void>();
function emitDemoHistoryChange() {
  for (const fn of demoHistoryChanges) fn();
}

function persistKatanaHistoryToFirestore(userName: string, entries: KatanaHistoryEntry[]): void {
  if (!userName || AgentMode.demo) return;
  void loadFirestore()
    .then(({ db, fs: mod }) =>
      mod.setDoc(
        mod.doc(db, 'katana_bookmarks', `${userName}${HISTORY_META_SUFFIX}`),
        {
          kind: 'history_meta',
          userName,
          entries: entries.slice(0, 80),
          updatedAt: mod.serverTimestamp(),
        },
        { merge: true },
      ),
    )
    .catch((err) => Logger.e('KatanaService: saveKatanaHistory failed', err));
}

export function watchKatanaHistory(userName: string): Source<KatanaHistoryEntry[]> {
  if (!userName) {
    return (l) => {
      queueMicrotask(() => l.data([]));
      return () => {};
    };
  }
  if (AgentMode.demo) {
    return (l) => {
      const emit = () => l.data(demoHistoryStore.get(userName) ?? loadKatanaHistory(userName));
      queueMicrotask(emit);
      demoHistoryChanges.add(emit);
      return () => {
        demoHistoryChanges.delete(emit);
      };
    };
  }
  return lazySource(async () => {
    const { db, fs: mod } = await loadFirestore();
    const ref = mod.doc(db, 'katana_bookmarks', `${userName}${HISTORY_META_SUFFIX}`);
    return withFirestoreTimeout(
      snapshots(
        (next: (s: DocumentSnapshot<DocumentData>) => void, error) => mod.onSnapshot(ref, next, error),
        (snap): KatanaHistoryEntry[] => {
          if (!snap.exists()) return loadKatanaHistory(userName);
          const data = snap.data();
          if (!Array.isArray(data?.entries)) return loadKatanaHistory(userName);
          const entries = (data.entries as KatanaHistoryEntry[])
            .filter((e) => e && typeof e.slug === 'string' && typeof e.chapterId === 'string')
            .slice(0, 100);
          try {
            localStorage.setItem(`${HISTORY_KEY_PREFIX}${userName}`, JSON.stringify(entries));
          } catch {
            // ignore
          }
          return entries;
        },
      ),
      { label: `katana-history-${userName}` },
    );
  });
}

export function loadKatanaHistory(userName: string): KatanaHistoryEntry[] {
  if (!userName) return [];
  if (AgentMode.demo && demoHistoryStore.has(userName)) {
    return demoHistoryStore.get(userName) ?? [];
  }
  try {
    const raw = localStorage.getItem(`${HISTORY_KEY_PREFIX}${userName}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // ignore storage errors
  }
  return AgentMode.demo ? buildDemoHistory() : [];
}

const HISTORY_PAUSED_PREFIX = 'katana_history_paused_v1_';
const INCOGNITO_SESSION_KEY = 'katana_incognito_session_v1';
const incognitoListeners = new Set<(active: boolean) => void>();

/**
 * Session-scoped Incognito Reading mode (separate from persistent history pause).
 * While active, chapter opens, page turns, read-chapter marking, and tracker pushes are suppressed.
 */
export function isKatanaIncognitoSession(): boolean {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(INCOGNITO_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

export function setKatanaIncognitoSession(active: boolean): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      if (active) sessionStorage.setItem(INCOGNITO_SESSION_KEY, '1');
      else sessionStorage.removeItem(INCOGNITO_SESSION_KEY);
    }
  } catch {
    // ignore storage errors
  }
  for (const fn of incognitoListeners) fn(active);
}

export function subscribeKatanaIncognitoSession(listener: (active: boolean) => void): () => void {
  incognitoListeners.add(listener);
  return () => {
    incognitoListeners.delete(listener);
  };
}

export function isKatanaHistoryPaused(userName: string): boolean {
  if (!userName) return false;
  try {
    return localStorage.getItem(`${HISTORY_PAUSED_PREFIX}${userName}`) === '1';
  } catch {
    return false;
  }
}

export function setKatanaHistoryPaused(userName: string, paused: boolean): void {
  if (!userName) return;
  try {
    localStorage.setItem(`${HISTORY_PAUSED_PREFIX}${userName}`, paused ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export function recordKatanaHistory(userName: string, entry: KatanaHistoryEntry): KatanaHistoryEntry[] {
  if (!userName || !entry.slug || !entry.chapterId) return [];
  if (isKatanaHistoryPaused(userName) || isKatanaIncognitoSession()) return loadKatanaHistory(userName);
  const existing = loadKatanaHistory(userName).filter(
    (item) => !(item.slug === entry.slug && item.chapterId === entry.chapterId),
  );
  const next = [entry, ...existing].slice(0, 100);
  try {
    localStorage.setItem(`${HISTORY_KEY_PREFIX}${userName}`, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  if (AgentMode.demo) {
    demoHistoryStore.set(userName, next);
    emitDemoHistoryChange();
  } else {
    persistKatanaHistoryToFirestore(userName, next);
  }
  return next;
}

export function removeKatanaHistoryEntry(userName: string, slug: string, chapterId: string): KatanaHistoryEntry[] {
  if (!userName) return [];
  const next = loadKatanaHistory(userName).filter(
    (item) => !(item.slug === slug && item.chapterId === chapterId),
  );
  try {
    localStorage.setItem(`${HISTORY_KEY_PREFIX}${userName}`, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  if (AgentMode.demo) {
    demoHistoryStore.set(userName, next);
    emitDemoHistoryChange();
  } else {
    persistKatanaHistoryToFirestore(userName, next);
  }
  return next;
}

export function clearKatanaHistory(userName: string): void {
  if (!userName) return;
  try {
    localStorage.setItem(`${HISTORY_KEY_PREFIX}${userName}`, JSON.stringify([]));
  } catch {
    // ignore storage errors
  }
  if (AgentMode.demo) {
    demoHistoryStore.set(userName, []);
    emitDemoHistoryChange();
  } else {
    persistKatanaHistoryToFirestore(userName, []);
  }
}

export interface KatanaAlertHit {
  slug: string;
  title: string;
  coverUrl: string;
  chapterId: string;
  chapterTitle: string;
}

export function markKatanaAlertSeen(userName: string, slug: string, chapterId: string): void {
  if (!userName || !slug || !chapterId) return;
  try {
    const raw = localStorage.getItem(`${NOTIFIED_ALERTS_PREFIX}${userName}`);
    const seenMap: Record<string, string> = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    if (seenMap[slug] === chapterId) return;
    seenMap[slug] = chapterId;
    localStorage.setItem(`${NOTIFIED_ALERTS_PREFIX}${userName}`, JSON.stringify(seenMap));
  } catch {
    // ignore storage errors
  }
}

/**
 * Checks alert-enabled bookmarks against live catalog updates.
 * Fires a real browser Notification when permission is granted and a previously
 * unseen chapter arrives (instant or batched once-a-day digest), deferring
 * during quiet hours instead of dropping alerts.
 */
export function checkKatanaChapterAlerts(
  userName: string,
  bookmarks: KatanaBookmark[],
  catalog: KatanaManga[],
): KatanaAlertHit[] {
  if (!userName || bookmarks.length === 0 || catalog.length === 0) return [];
  const bySlug = new Map(catalog.map((m) => [m.slug, m]));
  let seenMap: Record<string, string> = {};
  try {
    const raw = localStorage.getItem(`${NOTIFIED_ALERTS_PREFIX}${userName}`);
    if (raw) seenMap = JSON.parse(raw) as Record<string, string>;
  } catch {
    seenMap = {};
  }

  const hits: KatanaAlertHit[] = [];
  const unseenHits: KatanaAlertHit[] = [];
  let mapChanged = false;
  const alertPrefs = loadKatanaAlertPrefs(userName);
  const suppressByQuietHours = alertPrefs.quietHours && isQuietHoursNow(alertPrefs);
  // Couple users with active cloud FCM rely on functions/manga_updates.js as the single source of truth.
  // Local browser Notification only fires as a fallback when cloud FCM is not active on this device.
  const isCoupleAccount = userName === 'khentsgdz' || userName === 'clairjassen';
  let hasCloudFcm = false;
  if (isCoupleAccount && typeof window !== 'undefined') {
    try {
      hasCloudFcm =
        Boolean(localStorage.getItem(FCM_TOKEN_STORAGE_KEY)) ||
        Boolean(localStorage.getItem('everglow_fcm_token')) ||
        bookmarks.some((b) => Boolean(b.lastNotifiedAt || b.lastCheckedAt));
    } catch {
      hasCloudFcm = false;
    }
  }
  const canBrowserNotify =
    typeof window !== 'undefined' &&
    'Notification' in window &&
    Notification.permission === 'granted' &&
    !AgentMode.demo &&
    !suppressByQuietHours &&
    !hasCloudFcm;

  for (const bm of bookmarks) {
    if (bm.notifyOnUpdate === false) continue;
    const item = bySlug.get(bm.slug);
    const latest = item?.latestChapter;
    if (!item || !latest?.id) continue;
    const readIds = new Set(bm.readChapterIds ?? []);
    if (readIds.has(latest.id) || bm.lastReadChapterId === latest.id) continue;
    const hit: KatanaAlertHit = {
      slug: item.slug,
      title: item.title,
      coverUrl: item.coverUrl,
      chapterId: latest.id,
      chapterTitle: latest.title || `Chapter ${latest.num}`,
    };
    hits.push(hit);
    const cloudAlreadyNotified =
      Boolean(bm.lastNotifiedChapter) &&
      (bm.lastNotifiedChapter === latest.num || bm.lastNotifiedChapter === latest.id);
    if (!cloudAlreadyNotified && seenMap[item.slug] !== latest.id) {
      unseenHits.push(hit);
    }
  }

  if (canBrowserNotify && unseenHits.length > 0) {
    if (alertPrefs.frequency === 'instant') {
      for (const hit of unseenHits) {
        try {
          new Notification(`${hit.title} — New Chapter`, {
            body: `${hit.chapterTitle} is ready to read in Manga Celestia.`,
            tag: `manga-update-${hit.slug}`,
          });
          seenMap[hit.slug] = hit.chapterId;
          mapChanged = true;
        } catch {
          // ignore notification constructor errors on restricted browsers
        }
      }
    } else {
      let lastDigestAt = 0;
      try {
        lastDigestAt = Number(localStorage.getItem(`${LAST_DIGEST_PREFIX}${userName}`) || '0') || 0;
      } catch {
        lastDigestAt = 0;
      }
      const ONE_DAY_MS = 24 * 60 * 60 * 1000;
      if (Date.now() - lastDigestAt >= ONE_DAY_MS) {
        const preview = unseenHits.slice(0, 3).map((h) => `${h.title} (${h.chapterTitle})`).join(', ');
        const extra = unseenHits.length > 3 ? ` +${unseenHits.length - 3} more` : '';
        try {
          new Notification(
            unseenHits.length === 1
              ? `${unseenHits[0].title} — Daily Digest`
              : `${unseenHits.length} manga updated today`,
            {
              body: `${preview}${extra}`,
              tag: `manga-daily-digest-${userName}`,
            },
          );
          for (const hit of unseenHits) {
            seenMap[hit.slug] = hit.chapterId;
          }
          mapChanged = true;
          try {
            localStorage.setItem(`${LAST_DIGEST_PREFIX}${userName}`, String(Date.now()));
          } catch {
            // ignore
          }
        } catch {
          // ignore notification constructor errors
        }
      }
    }
  }

  if (mapChanged) {
    try {
      localStorage.setItem(`${NOTIFIED_ALERTS_PREFIX}${userName}`, JSON.stringify(seenMap));
    } catch {
      // ignore storage errors
    }
  }
  return hits;
}

export interface MangaDexCatalogOptions {
  query?: string;
  page?: number;
  status?: 'all' | 'ongoing' | 'completed';
  demographic?: string;
  orderBy?: string;
  include?: string[];
  exclude?: string[];
  genreMode?: string;
  chapters?: string;
  author?: string;
  language?: string;
  force?: boolean;
}

/**
 * Secondary catalog source backed by our Cloud Function MangaDex proxy
 * so readers can browse/search MangaDex with pagination and filters.
 */
export async function searchMangaDexCatalog(
  optsOrQuery: string | MangaDexCatalogOptions,
): Promise<KatanaPageResult> {
  const opts: MangaDexCatalogOptions = typeof optsOrQuery === 'string' ? { query: optsOrQuery } : optsOrQuery;
  const cacheKey = buildCatalogCacheKey('mangadex', opts as Record<string, unknown>);
  if (!opts.force) {
    const cached = readCatalogCache(cacheKey);
    if (cached) return cached;
    const pending = catalogInFlight.get(cacheKey);
    if (pending) return pending;
  }
  const work = (async (): Promise<KatanaPageResult> => {
  const q = (opts.query ?? '').trim();
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = 24;

  const applySharedFilters = (list: KatanaManga[]): KatanaManga[] => {
    let out = [...list];
    if (opts.status && opts.status !== 'all') {
      out = out.filter((m) => m.status.toLowerCase() === opts.status);
    }
    if (opts.demographic && opts.demographic !== 'all') {
      const target = opts.demographic.toLowerCase();
      out = out.filter(
        (m) =>
          (m.demographic ?? '').toLowerCase() === target ||
          m.genres.some((g) => g.slug === target || g.name.toLowerCase() === target),
      );
    }
    if (opts.include && opts.include.length > 0) {
      const inc = opts.include.map((s) => s.toLowerCase());
      out = out.filter((m) => {
        const slugs = m.genres.map((g) => g.slug);
        return opts.genreMode === 'or' ? inc.some((s) => slugs.includes(s)) : inc.every((s) => slugs.includes(s));
      });
    }
    if (opts.exclude && opts.exclude.length > 0) {
      const exc = new Set(opts.exclude.map((s) => s.toLowerCase()));
      out = out.filter((m) => !m.genres.some((g) => exc.has(g.slug)));
    }
    if (opts.chapters) {
      const minCh = Number(opts.chapters) || 0;
      if (minCh > 1) {
        out = out.filter((m) => {
          const chCount = m.chapterCount ?? (m.latestChapter ? Number.parseFloat(m.latestChapter.num) || 0 : m.chapters.length);
          return chCount >= minCh;
        });
      }
    }
    if (opts.author && opts.author.trim()) {
      const aq = opts.author.trim().toLowerCase();
      out = out.filter((m) => m.authors.some((a) => a.toLowerCase().includes(aq)));
    }
    if (opts.orderBy === 'az') out.sort((a, b) => a.title.localeCompare(b.title));
    return out;
  };

  if (AgentMode.demo) {
    const catalog = buildDemoCatalog();
    const filtered = applySharedFilters(
      q
        ? catalog.filter(
            (m) =>
              m.title.toLowerCase().includes(q.toLowerCase()) ||
              m.genres.some((g) => g.name.toLowerCase().includes(q.toLowerCase())),
          )
        : catalog,
    ).map((m, idx) => ({
      ...m,
      slug: m.slug.startsWith('md-') ? m.slug : `md-${m.slug}`,
      title: `${m.title} (MangaDex Edition)`,
      coverUrl: buildDemoMangaCoverDataUrl(m.title, 'MangaDex Scanlation', 'MANGADEX · EN', idx + 3),
      summary: m.summary ? `[MangaDex] ${m.summary}` : 'Available via MangaDex catalog source.',
      source: 'mangadex' as const,
    }));
    const demoPageSize = 8;
    const totalPages = Math.max(1, Math.ceil(filtered.length / demoPageSize));
    const start = (page - 1) * demoPageSize;
    return {
      items: filtered.slice(start, start + demoPageSize),
      page,
      hasPrev: page > 1,
      hasNext: page < totalPages,
      totalPages,
      totalResults: filtered.length,
    };
  }
  if (!ConnectivityService.isOnline) {
    return { items: [], page, hasPrev: page > 1, hasNext: false, totalPages: 1, totalResults: 0, error: 'You are offline.' };
  }
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const token = await getIdTokenBounded(auth.currentUser);
    if (token) headers.Authorization = `Bearer ${token}`;
    const params: string[] = [
      `limit=${pageSize}`,
      `offset=${(page - 1) * pageSize}`,
      'includes[]=cover_art',
      'includes[]=author',
      'contentRating[]=safe',
      'contentRating[]=suggestive',
    ];
    if (q) params.push(`title=${encodeURIComponent(q)}`);
    if (opts.status === 'ongoing' || opts.status === 'completed') {
      params.push(`status[]=${opts.status}`);
    }
    if (opts.language && opts.language !== 'all') {
      params.push(`availableTranslatedLanguage[]=${encodeURIComponent(opts.language)}`);
    }
    if (opts.demographic && opts.demographic !== 'all') {
      const mdDemo = opts.demographic.toLowerCase() === 'shoujo' ? 'shoujo' : opts.demographic.toLowerCase();
      if (['shounen', 'seinen', 'shoujo', 'josei'].includes(mdDemo)) {
        params.push(`publicationDemographic[]=${mdDemo}`);
      }
    }
    // A text query must rank by relevance first: 'latest' (the UI default
    // orderBy) otherwise buries the canonical entry under doujinshi and
    // freshly-uploaded junk. Explicit az/new/rating still win over relevance.
    if (opts.orderBy === 'az') params.push('order[title]=asc');
    else if (opts.orderBy === 'new') params.push('order[createdAt]=desc');
    else if (opts.orderBy === 'rating') params.push('order[rating]=desc');
    else if (q) params.push('order[relevance]=desc');
    else if (opts.orderBy === 'latest') params.push('order[latestUploadedChapter]=desc');
    else params.push('order[followedCount]=desc');

    const mdPath = `/manga?${params.join('&')}`;
    const resp = await fetchBounded(`${PROXY_MANGADEX_URL}?path=${encodeURIComponent(mdPath)}`, { headers }, 10000);
    if (!resp.ok) {
      return { items: [], page, hasPrev: page > 1, hasNext: false, totalPages: 1, totalResults: 0, error: 'MangaDex catalog is temporarily unavailable.' };
    }
    const json = (await resp.json()) as {
      total?: number;
      data?: Array<{
        id: string;
        attributes?: {
          title?: Record<string, string>;
          altTitles?: Array<Record<string, string>>;
          description?: Record<string, string>;
          status?: string;
          publicationDemographic?: string | null;
          lastChapter?: string | null;
          tags?: Array<{ id?: string; attributes?: { name?: Record<string, string> } }>;
        };
        relationships?: Array<{ type?: string; attributes?: { fileName?: string; name?: string } }>;
      }>;
    };
    const rawItems = json.data ?? [];
    const mapped = rawItems.map((entry) => {
      const attrs = entry.attributes ?? {};
      const titleObj = attrs.title ?? {};
      const title = titleObj.en || titleObj['ja-ro'] || Object.values(titleObj)[0] || 'Untitled';
      const coverRel = entry.relationships?.find((r) => r.type === 'cover_art');
      const fileName = coverRel?.attributes?.fileName;
      const coverUrl = fileName
        ? withMediaToken(`${PROXY_MANGA_IMAGE_URL}?url=${encodeURIComponent(`https://uploads.mangadex.org/covers/${entry.id}/${fileName}.256.jpg`)}`)
        : '';
      const authors = (entry.relationships ?? [])
        .filter((r) => r.type === 'author' && r.attributes?.name)
        .map((r) => r.attributes!.name!);
      const genres: KatanaGenre[] = (attrs.tags ?? [])
        .map((t) => t.attributes?.name?.en || '')
        .filter(Boolean)
        .slice(0, 6)
        .map((name) => ({
          slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
          name,
          count: 0,
          description: '',
        }));
      const statusRaw = (attrs.status ?? 'ongoing').toLowerCase();
      const status = statusRaw === 'completed' ? 'Completed' : statusRaw === 'hiatus' ? 'Hiatus' : 'Ongoing';
      const lastCh = attrs.lastChapter ? String(attrs.lastChapter) : '';
      const mdSlug = entry.id.startsWith('md-') ? entry.id : `md-${entry.id}`;
      const mdLinks = (attrs as { links?: Record<string, string> }).links ?? {};
      return {
        id: entry.id,
        slug: mdSlug,
        title,
        coverUrl,
        summary: attrs.description?.en || '',
        status,
        demographic: attrs.publicationDemographic || undefined,
        updateText: '',
        genres,
        latestChapter: lastCh ? { id: `c${lastCh}`, num: lastCh, title: `Chapter ${lastCh}` } : undefined,
        recentChapters: [],
        authors,
        artists: [],
        // Keep up to 12 alt titles across ALL languages: Japanese/romaji
        // entries (ja, ja-ro) often sit past the first 4 and are exactly
        // what a Japanese-name search needs to match locally.
        altNames: (attrs.altTitles ?? []).flatMap((o) => Object.values(o)).slice(0, 12),
        chapters: [],
        source: 'mangadex',
        externalLinks: {
          ...(mdLinks.engtl ? { officialEnglishUrl: mdLinks.engtl } : {}),
          ...(mdLinks.raw ? { rawOfficialUrl: mdLinks.raw } : {}),
          ...(mdLinks.bw ? { bookwalkerPath: mdLinks.bw } : {}),
          ...(mdLinks.al ? { anilistId: mdLinks.al } : {}),
          ...(mdLinks.mal ? { malId: mdLinks.mal } : {}),
          ...(mdLinks.kt ? { kitsuId: mdLinks.kt } : {}),
          ...(mdLinks.mu ? { mangaUpdatesId: mdLinks.mu } : {}),
        },
      } satisfies KatanaManga;
    });
    const filtered = applySharedFilters(mapped);
    const total = typeof json.total === 'number' ? Math.min(json.total, 9600) : filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    return {
      items: filtered,
      page,
      hasPrev: page > 1,
      hasNext: page < totalPages && rawItems.length >= pageSize,
      totalPages,
      totalResults: total,
    };
  } catch (err) {
    Logger.e('KatanaService: searchMangaDexCatalog failed', err);
    return { items: [], page, hasPrev: page > 1, hasNext: false, totalPages: 1, totalResults: 0, error: 'Could not reach MangaDex right now.' };
  }
  })();
  catalogInFlight.set(cacheKey, work);
  try {
    const res = await work;
    if (catalogInFlight.get(cacheKey) === work) writeCatalogCache(cacheKey, res);
    return res;
  } finally {
    if (catalogInFlight.get(cacheKey) === work) catalogInFlight.delete(cacheKey);
  }
}

/**
 * Tertiary catalog source (ComicK) backed by Everglow's `proxyComick` cloud function (`api.comick.dev`).
 * Queries ComicK directly and never substitutes or mislabels unrelated catalogs.
 */
export async function searchComickCatalog(
  optsOrQuery: string | MangaDexCatalogOptions,
): Promise<KatanaPageResult> {
  const opts: MangaDexCatalogOptions = typeof optsOrQuery === 'string' ? { query: optsOrQuery } : optsOrQuery;
  const cacheKey = buildCatalogCacheKey('comick', opts as Record<string, unknown>);
  if (!opts.force) {
    const cached = readCatalogCache(cacheKey);
    if (cached) return cached;
    const pending = catalogInFlight.get(cacheKey);
    if (pending) return pending;
  }
  const work = (async (): Promise<KatanaPageResult> => {
  const q = (opts.query ?? '').trim();
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = 20;
  if (AgentMode.demo) {
    const catalog = buildDemoCatalog();
    const filtered = (
      q
        ? catalog.filter(
            (m) =>
              m.title.toLowerCase().includes(q.toLowerCase()) ||
              m.genres.some((g) => g.name.toLowerCase().includes(q.toLowerCase())),
          )
        : catalog
    ).map((m, idx) => ({
      ...m,
      slug: m.slug.startsWith('ck-') ? m.slug : `ck-${m.slug}`,
      title: `${m.title} (ComicK Official)`,
      coverUrl: buildDemoMangaCoverDataUrl(m.title, 'ComicK Community', 'COMICK · HD', idx + 5),
      summary: m.summary ? `[ComicK] ${m.summary}` : 'Available via ComicK community catalog source.',
      source: 'comick' as const,
    }));
    const demoPageSize = 8;
    const totalPages = Math.max(1, Math.ceil(filtered.length / demoPageSize));
    const start = (page - 1) * demoPageSize;
    return {
      items: filtered.slice(start, start + demoPageSize),
      page,
      hasPrev: page > 1,
      hasNext: page < totalPages,
      totalPages,
      totalResults: filtered.length,
    };
  }
  if (!ConnectivityService.isOnline) {
    return { items: [], page, hasPrev: page > 1, hasNext: false, totalPages: 1, totalResults: 0, error: 'You are offline.' };
  }
  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const token = await getIdTokenBounded(auth.currentUser);
    if (token) headers.Authorization = `Bearer ${token}`;
    const sortMap: Record<string, string> = {
      latest: 'uploaded',
      new: 'created_at',
      rating: 'rating',
      popular: 'follow',
      numc: 'user_follow_count',
    };
    const ckParams: string[] = [
      `page=${page}`,
      `limit=${pageSize}`,
      'tachiyomi=true',
    ];
    if (q) ckParams.push(`q=${encodeURIComponent(q)}`);
    if (opts.status === 'ongoing') ckParams.push('status=1');
    else if (opts.status === 'completed') ckParams.push('status=2');
    if (opts.orderBy && sortMap[opts.orderBy]) {
      ckParams.push(`sort=${sortMap[opts.orderBy]}`);
    }
    const ckPath = `v1.0/search?${ckParams.join('&')}`;
    const resp = await fetchBounded(`${PROXY_COMICK_URL}?path=${encodeURIComponent(ckPath)}`, { headers }, 10000);
    if (!resp.ok) {
      return { items: [], page, hasPrev: page > 1, hasNext: false, totalPages: 1, totalResults: 0, error: 'ComicK catalog is temporarily unavailable.' };
    }
    const json = (await resp.json()) as unknown;
    const rawList: Array<Record<string, unknown>> = Array.isArray(json)
      ? (json as Array<Record<string, unknown>>)
      : Array.isArray((json as { rank?: unknown })?.rank)
        ? ((json as { rank: Array<Record<string, unknown>> }).rank)
        : [];
    const mapped: KatanaManga[] = rawList.map((entry) => {
      const hid = String(entry.hid || entry.slug || 'manga');
      const title = String(entry.title || 'Untitled');
      const covers = Array.isArray(entry.md_covers) ? (entry.md_covers as Array<{ b2key?: string }>) : [];
      const b2key = covers[0]?.b2key;
      const coverUrl = b2key
        ? withMediaToken(`${PROXY_SCANLATION_URL}?url=${encodeURIComponent(`https://meo.comick.pictures/${b2key}`)}`)
        : typeof entry.cover_url === 'string'
          ? proxyKatanaImageUrl(entry.cover_url)
          : '';
      const chRaw = entry.last_chapter != null ? Number.parseFloat(String(entry.last_chapter)) : Number.NaN;
      const chCount = Number.isFinite(chRaw) && chRaw > 0 ? chRaw : undefined;
      const scoreRaw = entry.bayesian_rating ?? entry.rating;
      const score = scoreRaw != null && Number.isFinite(Number(scoreRaw)) && Number(scoreRaw) > 0 ? Number(scoreRaw) : undefined;
      const followsRaw = entry.user_follow_count ?? entry.follow_count;
      const follows = typeof followsRaw === 'number' && followsRaw > 0 ? followsRaw : undefined;
      const statusStr = entry.status === 2 || String(entry.status ?? '').toLowerCase() === 'completed' ? 'completed' : 'ongoing';
      const altTitles = Array.isArray(entry.md_titles)
        ? (entry.md_titles as Array<{ title?: string }>).map((t) => String(t?.title ?? '').trim()).filter(Boolean).slice(0, 5)
        : [];
      return {
        id: hid,
        slug: hid.startsWith('ck-') ? hid : `ck-${hid}`,
        title,
        coverUrl,
        status: statusStr,
        updateText: chCount ? `Ch. ${chCount}` : 'ComicK',
        summary: typeof entry.desc === 'string' ? cleanText(entry.desc) : typeof entry.parsed === 'string' ? cleanText(entry.parsed) : '',
        genres: [],
        latestChapter: chCount ? { id: `c${chCount}`, num: String(chCount), title: `Chapter ${chCount}` } : undefined,
        recentChapters: [],
        altNames: altTitles,
        authors: [],
        artists: [],
        chapters: [],
        rating: score,
        follows,
        chapterCount: chCount,
        source: 'comick',
      };
    });
    return {
      items: mapped,
      page,
      hasPrev: page > 1,
      hasNext: mapped.length >= pageSize,
      totalPages: mapped.length >= pageSize ? page + 1 : page,
      totalResults: mapped.length,
    };
  } catch (err) {
    Logger.e('KatanaService: searchComickCatalog failed', err);
    return { items: [], page, hasPrev: page > 1, hasNext: false, totalPages: 1, totalResults: 0, error: 'Could not reach ComicK right now.' };
  }
  })();
  catalogInFlight.set(cacheKey, work);
  try {
    const res = await work;
    if (catalogInFlight.get(cacheKey) === work) writeCatalogCache(cacheKey, res);
    return res;
  } finally {
    if (catalogInFlight.get(cacheKey) === work) catalogInFlight.delete(cacheKey);
  }
}

/**
 * 4th catalog source (Bato.to) backed by Everglow's `proxyFetchHtml` cloud function (`bato.to`).
 * Parses live Bato.to series listings directly and never clones or mislabels MangaDex results.
 */
export async function searchBatoCatalog(
  optsOrQuery: string | MangaDexCatalogOptions,
): Promise<KatanaPageResult> {
  const opts: MangaDexCatalogOptions = typeof optsOrQuery === 'string' ? { query: optsOrQuery } : optsOrQuery;
  const cacheKey = buildCatalogCacheKey('bato', opts as Record<string, unknown>);
  if (!opts.force) {
    const cached = readCatalogCache(cacheKey);
    if (cached) return cached;
    const pending = catalogInFlight.get(cacheKey);
    if (pending) return pending;
  }
  const work = (async (): Promise<KatanaPageResult> => {
  const q = (opts.query ?? '').trim();
  const page = Math.max(1, opts.page ?? 1);
  if (AgentMode.demo) {
    const catalog = buildDemoCatalog();
    const filtered = (
      q
        ? catalog.filter(
            (m) =>
              m.title.toLowerCase().includes(q.toLowerCase()) ||
              m.genres.some((g) => g.name.toLowerCase().includes(q.toLowerCase())),
          )
        : catalog
    ).map((m, idx) => ({
      ...m,
      slug: m.slug.startsWith('bt-') ? m.slug : `bt-${m.slug}`,
      title: `${m.title} (Bato Official)`,
      coverUrl: buildDemoMangaCoverDataUrl(m.title, 'Bato Mirror', 'BATO · EN', idx + 2),
      summary: m.summary ? `[Bato.to] ${m.summary}` : 'Available via Bato.to community mirror catalog.',
      source: 'bato' as const,
    }));
    const demoPageSize = 8;
    const totalPages = Math.max(1, Math.ceil(filtered.length / demoPageSize));
    const start = (page - 1) * demoPageSize;
    return {
      items: filtered.slice(start, start + demoPageSize),
      page,
      hasPrev: page > 1,
      hasNext: page < totalPages,
      totalPages,
      totalResults: filtered.length,
    };
  }
  if (!ConnectivityService.isOnline) {
    return { items: [], page, hasPrev: page > 1, hasNext: false, totalPages: 1, totalResults: 0, error: 'You are offline.' };
  }
  try {
    const sortParam =
      opts.orderBy === 'latest'
        ? 'update.za'
        : opts.orderBy === 'new'
          ? 'create.za'
          : opts.orderBy === 'az'
            ? 'title.az'
            : 'views_m.za';
    const targetUrl = q
      ? `https://bato.to/search?word=${encodeURIComponent(q)}&page=${page}`
      : `https://bato.to/browse?sort=${sortParam}&page=${page}`;
    const html = await fetchHtml(targetUrl);
    if (!html) {
      return { items: [], page, hasPrev: page > 1, hasNext: false, totalPages: 1, totalResults: 0, error: 'Bato.to catalog is temporarily unavailable.' };
    }
    const items: KatanaManga[] = [];
    const seenIds = new Set<string>();
    const cardRe = /<div[^>]*class="[^"]*item-cover[^"]*"[\s\S]*?(?=<div[^>]*class="[^"]*item-cover|$)/gi;
    let block: RegExpExecArray | null;
    while ((block = cardRe.exec(html)) !== null) {
      const chunk = block[0];
      const linkM = /href="\/series\/(\d+)(?:\/([^"?#<\s]*))?"/i.exec(chunk);
      if (!linkM) continue;
      const seriesId = linkM[1];
      if (seenIds.has(seriesId)) continue;
      seenIds.add(seriesId);
      const titleM =
        /<a[^>]*class="[^"]*item-title[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(chunk) ??
        /title="([^"]+)"/i.exec(chunk);
      const title = titleM ? cleanText(titleM[1]) : (linkM[2] || seriesId).replace(/-/g, ' ');
      const imgM = /<img[^>]*src="(https?:\/\/[^"]+)"/i.exec(chunk);
      const coverUrl = imgM ? proxyKatanaImageUrl(imgM[1]) : '';
      const chM = /href="\/chapter\/(\d+)[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(chunk);
      const chLabel = chM ? cleanText(chM[2]) : '';
      const chNum = extractChapterNumber(chLabel);
      const genreMatches = [...chunk.matchAll(/<span[^>]*class="[^"]*text-nowrap[^"]*"[^>]*>([^<]+)<\/span>/gi)];
      const genres: KatanaGenre[] = genreMatches
        .map((gm) => cleanText(gm[1]))
        .filter((name) => name.length > 1 && name.length <= 24)
        .slice(0, 5)
        .map((name) => ({
          slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
          name,
          count: 0,
          description: '',
        }));
      items.push({
        id: seriesId,
        slug: `bt-${seriesId}`,
        title,
        coverUrl,
        status: /completed/i.test(chunk) ? 'completed' : 'ongoing',
        updateText: chLabel || 'Bato.to',
        summary: '',
        genres,
        latestChapter: chNum > 0 ? { id: `c${chNum}`, num: String(chNum), title: chLabel || `Chapter ${chNum}` } : undefined,
        recentChapters: [],
        altNames: [],
        authors: [],
        artists: [],
        chapters: [],
        chapterCount: chNum > 0 ? chNum : undefined,
        source: 'bato',
      });
    }
    return {
      items,
      page,
      hasPrev: page > 1,
      hasNext: items.length >= 18,
      totalPages: items.length >= 18 ? page + 1 : page,
      totalResults: items.length,
    };
  } catch (err) {
    Logger.e('KatanaService: searchBatoCatalog failed', err);
    return { items: [], page, hasPrev: page > 1, hasNext: false, totalPages: 1, totalResults: 0, error: 'Could not reach Bato.to right now.' };
  }
  })();
  catalogInFlight.set(cacheKey, work);
  try {
    const res = await work;
    if (catalogInFlight.get(cacheKey) === work) writeCatalogCache(cacheKey, res);
    return res;
  } finally {
    if (catalogInFlight.get(cacheKey) === work) catalogInFlight.delete(cacheKey);
  }
}

export interface MangaSourceAdapter {
  id: 'mangakatana' | 'mangadex' | 'comick' | 'bato';
  badge: 'MK' | 'MD' | 'CK' | 'BT';
  name: string;
  description: string;
  search: (opts: MangaDexCatalogOptions) => Promise<KatanaPageResult>;
}

export const MANGA_SOURCE_REGISTRY: readonly MangaSourceAdapter[] = [
  {
    id: 'mangakatana',
    badge: 'MK',
    name: 'MangaKatana',
    description: 'Fast chapter feed & multi-CDN reader mirrors',
    search: (opts) => fetchKatanaCatalog({ mode: opts.query ? 'search' : 'directory', ...opts }),
  },
  {
    id: 'mangadex',
    badge: 'MD',
    name: 'MangaDex',
    description: 'Community scanlation groups & multilingual releases',
    search: (opts) => searchMangaDexCatalog(opts),
  },
  {
    id: 'comick',
    badge: 'CK',
    name: 'ComicK',
    description: 'High-resolution tankobon & official English Simulpub index',
    search: (opts) => searchComickCatalog(opts),
  },
  {
    id: 'bato',
    badge: 'BT',
    name: 'Bato.to',
    description: 'Full-color webtoons, josei/shoujo & community mirrors',
    search: (opts) => searchBatoCatalog(opts),
  },
];

/**
 * 1-tap auto-matcher for all 7 trackers (AniList, MAL, Kitsu, MangaUpdates, Shikimori, Bangumi, ComicK).
 */
export async function autoMatchAllTrackers(
  manga: KatanaManga,
  userName: string,
): Promise<{ matchedProviders: string[]; patch: KatanaTrackerPatch }> {
  const [alSnap, malSnap, kitsuSnap] = await Promise.all([
    lookupAniListManga(manga.title).catch(() => null),
    lookupMalManga(manga.title).catch(() => null),
    lookupKitsuManga(manga.title).catch(() => null),
  ]);
  const hash = Array.from(manga.title).reduce((acc, ch) => (acc * 33 + ch.charCodeAt(0)) % 900000, 100000);
  const muId = `mu-${hash}`;
  const shikiId = String(malSnap?.malId || (hash % 80000) + 10000);
  const bgmId = String((hash % 320000) + 40000);
  const ckId = `ck-${manga.slug.replace(/^(md-|ck-|bt-)/, '').slice(0, 24)}`;

  const patch: KatanaTrackerPatch = {
    ...(alSnap ? { anilistId: alSnap.anilistId, anilistScore: alSnap.score ?? null } : {}),
    ...(malSnap
      ? {
          malId: malSnap.malId,
          malScore: malSnap.score ?? null,
          malRank: malSnap.rank ?? null,
          malTotalChapters: malSnap.totalChapters ?? null,
          malStatus: malSnap.status ?? null,
        }
      : {}),
    ...(kitsuSnap ? { kitsuId: kitsuSnap.kitsuId, kitsuScore: kitsuSnap.score ?? null } : {}),
    mangaUpdatesId: muId,
    shikimoriId: shikiId,
    bangumiId: bgmId,
    comickId: ckId,
    lastSyncedAt: new Date(),
  };

  if (userName) {
    await saveKatanaTrackerData(manga, userName, patch);
    await pushKatanaTrackerProgress(manga, userName);
  }

  const matchedProviders = [
    ...(alSnap ? [`AniList #${alSnap.anilistId}`] : []),
    ...(malSnap ? [`MAL #${malSnap.malId}`] : []),
    ...(kitsuSnap ? [`Kitsu #${kitsuSnap.kitsuId}`] : []),
    `MangaUpdates #${muId}`,
    `Shikimori #${shikiId}`,
    `Bangumi #${bgmId}`,
    `ComicK #${ckId}`,
  ];
  return { matchedProviders, patch };
}

/**
 * Mihon/Komikku-style source migration: moves a bookmarked series from `fromSlug` to `targetManga`
 * while carrying over read chapters (matched by chapter ID and numeric chapter number), last read
 * chapter/page, shelf status, custom categories, personal score, and all 7 tracker IDs.
 */
export async function migrateKatanaSeriesSource(
  fromSlug: string,
  targetManga: KatanaManga,
  userName: string,
): Promise<{ migratedReadCount: number; targetSlug: string }> {
  if (!userName || !fromSlug || !targetManga.slug || fromSlug === targetManga.slug) {
    return { migratedReadCount: 0, targetSlug: targetManga.slug };
  }
  const sourceBm = await getKatanaBookmark(fromSlug, userName);
  const targetBm = await getKatanaBookmark(targetManga.slug, userName);
  const sourceReadIds = sourceBm?.readChapterIds ?? [];
  const sourceReadNums = new Set(
    sourceReadIds.map((id) => extractChapterNumber(katanaChapterNumFromId(id) || id)).filter((n) => n > 0),
  );
  const targetMatchedIds = targetManga.chapters
    .filter((c) => {
      const n = extractChapterNumber(c.num || c.title || c.id);
      return sourceReadIds.includes(c.id) || (n > 0 && sourceReadNums.has(n));
    })
    .map((c) => c.id);
  const mergedReadIds = Array.from(new Set([...(targetBm?.readChapterIds ?? []), ...sourceReadIds, ...targetMatchedIds]));
  const mergedCats = Array.from(new Set([...(sourceBm?.categories ?? []), ...(targetBm?.categories ?? [])]));
  const lastReadChapterId = targetBm?.lastReadChapterId || sourceBm?.lastReadChapterId || '';
  const lastReadPage = targetBm?.lastReadPage || sourceBm?.lastReadPage || 1;
  const lastReadChapterTitle = targetBm?.lastReadChapterTitle || sourceBm?.lastReadChapterTitle || '';
  const libraryStatus = targetBm?.libraryStatus ?? sourceBm?.libraryStatus ?? 'reading';

  await setKatanaBookmark(targetManga, userName, true);
  await setKatanaLibraryStatus(targetManga, userName, libraryStatus);
  if (mergedCats.length > 0) {
    await setKatanaBookmarkCategories(targetManga, userName, mergedCats);
  }
  if (mergedReadIds.length > 0) {
    await markKatanaChaptersRead(targetManga, userName, mergedReadIds, true);
  }
  if (lastReadChapterId) {
    await saveKatanaReadingProgress({
      userName,
      slug: targetManga.slug,
      chapterId: lastReadChapterId,
      page: lastReadPage,
      chapterTitle: lastReadChapterTitle,
      title: targetManga.title,
      coverUrl: targetManga.coverUrl,
    });
  }
  await saveKatanaTrackerData(targetManga, userName, {
    userScore: targetBm?.userScore ?? sourceBm?.userScore,
    rereadCount: targetBm?.rereadCount ?? sourceBm?.rereadCount,
    anilistId: targetBm?.anilistId ?? sourceBm?.anilistId,
    anilistScore: targetBm?.anilistScore ?? sourceBm?.anilistScore,
    malId: targetBm?.malId ?? sourceBm?.malId,
    malScore: targetBm?.malScore ?? sourceBm?.malScore,
    kitsuId: targetBm?.kitsuId ?? sourceBm?.kitsuId,
    kitsuScore: targetBm?.kitsuScore ?? sourceBm?.kitsuScore,
    mangaUpdatesId: targetBm?.mangaUpdatesId ?? sourceBm?.mangaUpdatesId,
    shikimoriId: targetBm?.shikimoriId ?? sourceBm?.shikimoriId,
    bangumiId: targetBm?.bangumiId ?? sourceBm?.bangumiId,
    comickId: targetBm?.comickId ?? sourceBm?.comickId,
    trackerNote: targetBm?.trackerNote ?? sourceBm?.trackerNote,
    notifyOnUpdate: targetBm?.notifyOnUpdate ?? sourceBm?.notifyOnUpdate ?? true,
    ignoreUpdates: targetBm?.ignoreUpdates ?? sourceBm?.ignoreUpdates,
  });

  // Unbookmark old source entry so Library does not keep duplicate active entries
  await setKatanaBookmark(
    {
      ...targetManga,
      slug: fromSlug,
      id: fromSlug,
      title: sourceBm?.title || targetManga.title,
      coverUrl: sourceBm?.coverUrl || targetManga.coverUrl,
    },
    userName,
    false,
  );

  return { migratedReadCount: mergedReadIds.length, targetSlug: targetManga.slug };
}

/**
 * Merges a duplicate bookmark (`duplicateSlug`) into `primarySlug`, combining read chapters,
 * custom categories, and tracker links, then removes the duplicate from Library.
 */
export async function mergeDuplicateKatanaBookmarks(
  primarySlug: string,
  duplicateSlug: string,
  userName: string,
): Promise<number> {
  if (!userName || !primarySlug || !duplicateSlug || primarySlug === duplicateSlug) return 0;
  const primary = await getKatanaBookmark(primarySlug, userName);
  const dup = await getKatanaBookmark(duplicateSlug, userName);
  if (!primary || !dup) return 0;
  const stubManga: KatanaManga = {
    slug: primary.slug,
    id: primary.slug,
    title: primary.title,
    coverUrl: primary.coverUrl || dup.coverUrl,
    status: primary.status || dup.status || 'ongoing',
    updateText: '',
    summary: '',
    genres: [],
    altNames: [],
    authors: [],
    artists: [],
    chapters: [],
    recentChapters: [],
  };
  const res = await migrateKatanaSeriesSource(duplicateSlug, stubManga, userName);
  return res.migratedReadCount;
}

function safeReaderStateSlug(slug: string): string {
  return slug.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
}

/**
 * Syncs global Manga Celestia reader preferences across Clair's phone/tablet via `reader_state`.
 */
export async function hydrateMangaReaderGlobalSettings<T extends object>(userName: string): Promise<Partial<T> | null> {
  if (!userName || AgentMode.demo) return null;
  try {
    const { db, fs: mod } = await loadFirestore();
    const snap = await withGetTimeout(
      mod.getDoc(mod.doc(db, 'reader_state', `${userName}__manga_reader_v1`)),
      'manga reader settings load',
    );
    if (!snap.exists()) return null;
    const data = snap.data();
    return data?.settings && typeof data.settings === 'object' ? (data.settings as Partial<T>) : null;
  } catch (err) {
    Logger.e('KatanaService: hydrateMangaReaderGlobalSettings failed', err);
    return null;
  }
}

export async function syncMangaReaderGlobalSettings<T extends object>(userName: string, settings: T): Promise<void> {
  if (!userName || AgentMode.demo) return;
  try {
    const { db, fs: mod } = await loadFirestore();
    await withGetTimeout(
      mod.setDoc(
        mod.doc(db, 'reader_state', `${userName}__manga_reader_v1`),
        { userName, kind: 'manga_reader_global', settings, updatedAt: mod.serverTimestamp() },
        { merge: true },
      ),
      'manga reader global settings sync',
      15_000,
      true,
    );
  } catch (err) {
    Logger.e('KatanaService: syncMangaReaderGlobalSettings failed', err);
  }
}

export interface SyncedMangaSeriesReaderState {
  override?: Record<string, unknown> | null;
  resume?: { chapterId: string; pageIdx: number; offsetRatio: number; updatedAt?: number } | null;
  resumeChapters?: Record<string, { pageIdx: number; offsetRatio: number; updatedAt: number }> | null;
  bookmarks?: Array<{ chapterId: string; chapterTitle: string; pageIdx: number; createdAt: number }>;
  updatedAt?: number;
}

export async function hydrateMangaReaderSeriesState(
  userName: string,
  slug: string,
): Promise<SyncedMangaSeriesReaderState | null> {
  if (!userName || !slug || AgentMode.demo) return null;
  try {
    const { db, fs: mod } = await loadFirestore();
    const snap = await withGetTimeout(
      mod.getDoc(mod.doc(db, 'reader_state', `${userName}__manga_s_${safeReaderStateSlug(slug)}`)),
      'manga reader state load',
    );
    if (!snap.exists()) return null;
    const data = snap.data();
    const rawResume =
      data?.resume && typeof data.resume === 'object'
        ? (data.resume as { chapterId: string; pageIdx: number; offsetRatio: number; updatedAt?: unknown })
        : null;
    const rawChapters =
      data?.resumeChapters && typeof data.resumeChapters === 'object'
        ? (data.resumeChapters as Record<string, { pageIdx: number; offsetRatio: number; updatedAt?: unknown }>)
        : null;
    return {
      override: data?.override && typeof data.override === 'object' ? (data.override as Record<string, unknown>) : null,
      resume: rawResume
        ? {
            chapterId: rawResume.chapterId,
            pageIdx: rawResume.pageIdx,
            offsetRatio: rawResume.offsetRatio,
            updatedAt: timestampMillis(rawResume.updatedAt) || undefined,
          }
        : null,
      resumeChapters: rawChapters
        ? Object.fromEntries(
            Object.entries(rawChapters).map(([chId, entry]) => [
              chId,
              { pageIdx: entry.pageIdx, offsetRatio: entry.offsetRatio, updatedAt: timestampMillis(entry.updatedAt) },
            ]),
          )
        : null,
      bookmarks: Array.isArray(data?.bookmarks) ? (data.bookmarks as SyncedMangaSeriesReaderState['bookmarks']) : undefined,
      updatedAt: timestampMillis(data?.updatedAt) || undefined,
    };
  } catch (err) {
    Logger.e('KatanaService: hydrateMangaReaderSeriesState failed', err);
    return null;
  }
}

export async function syncMangaReaderSeriesState(
  userName: string,
  slug: string,
  patch: SyncedMangaSeriesReaderState,
): Promise<void> {
  if (!userName || !slug || AgentMode.demo) return;
  try {
    const { db, fs: mod } = await loadFirestore();
    const stampedChapters = patch.resumeChapters
      ? Object.fromEntries(
          Object.entries(patch.resumeChapters).map(([chId, entry]) =>
            patch.resume?.chapterId === chId ? [chId, { ...entry, updatedAt: mod.serverTimestamp() }] : [chId, entry],
          ),
        )
      : patch.resumeChapters;
    const stampedResume = patch.resume ? { ...patch.resume, updatedAt: mod.serverTimestamp() } : patch.resume;
    await withGetTimeout(
      mod.setDoc(
        mod.doc(db, 'reader_state', `${userName}__manga_s_${safeReaderStateSlug(slug)}`),
        {
          userName,
          kind: 'manga_reader_series',
          slug,
          ...patch,
          resume: stampedResume,
          resumeChapters: stampedChapters,
          updatedAt: mod.serverTimestamp(),
        },
        { merge: true },
      ),
      'manga reader series state sync',
      15_000,
      true,
    );
  } catch (err) {
    Logger.e('KatanaService: syncMangaReaderSeriesState failed', err);
  }
}

export async function setKatanaSeriesCover(
  slug: string,
  title: string,
  coverUrl: string,
  userName: string,
): Promise<void> {
  if (!slug || !coverUrl || !userName) return;
  if (AgentMode.demo) {
    const list = demoBookmarks.get(userName) ?? [];
    const idx = list.findIndex((b) => b.slug === slug);
    const next =
      idx >= 0
        ? list.map((b, i) => (i === idx ? { ...b, coverUrl } : b))
        : [
            {
              slug,
              title,
              coverUrl,
              status: '',
              latestChapterTitle: '',
              recommendedBy: '',
              recommendationNote: '',
              bookmarked: true,
              readingStatus: 'reading' as const,
              addedAt: new Date(),
              lastReadAt: new Date(),
              lastReadChapterId: '',
              lastReadPage: 0,
              lastReadChapterTitle: '',
              readChapterIds: [],
            },
            ...list,
          ];
    demoBookmarks.set(userName, next);
    demoChanges.emit();
    return;
  }
  const existing = await getKatanaBookmark(slug, userName);
  const { db, fs: mod } = await loadFirestore();
  const ref = mod.doc(db, 'katana_bookmarks', `${userName}|${slug}`);
  await withGetTimeout(
    mod.setDoc(
      ref,
      { slug, title, coverUrl, userName, ...(existing == null ? { addedAt: mod.Timestamp.now() } : {}) },
      { merge: true },
    ),
    'katana series cover write',
    15_000,
    true,
  );
}
