import { AgentMode } from '../../core/agent/agentMode';
import { auth } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { Prefs } from '../../core/system/prefs';
import { fetchBounded, getIdTokenBounded } from '../../core/utils/abortTimeout';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';
import { demoChapterText, demoChapters, demoNovelByKey, demoNovels } from './novelDemo';
import {
  decodeEntities,
  novelKey,
  parseChapterNumber,
  slugifyTitle,
  splitNovelKey,
  stripHtml,
  type NovelChapter,
  type NovelChapterRef,
  type NovelSummary,
} from './novelTypes';

/**
 * Three reading sources behind one shelf:
 *  - Divine Dao Library (WordPress REST): every chapter, no gate.
 *  - NovelFull (HTML via our own proxy): the main mirror for Mount Hua and
 *    fallback WebNovel links.
 *  - FreeWebNovel mirror (HTML via our own proxy): reads stories when
 *    NovelFull misses one, and opens pasted mirror links.
 * Nothing here writes: the service layer owns caching and Firestore.
 */

const DDL = 'https://www.divinedaolibrary.com/wp-json/wp/v2';
const DDL_ORIGIN = 'https://www.divinedaolibrary.com';
const WN = 'https://www.webnovel.com';
const FWN = 'https://freewebnovel.com';
const NF = 'https://novelfull.net';
const PROXY_HTML_URL = 'https://everglow-1c6db.web.app/api/v2/proxyFetchHtml';

export type NovelErrorCode = 'paywall' | 'blocked' | 'empty' | 'missing';

export class NovelError extends Error {
  readonly code: NovelErrorCode;

  constructor(code: NovelErrorCode, message: string) {
    super(message);
    this.name = 'NovelError';
    this.code = code;
  }
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function getJson<T>(url: string, ms = 15000): Promise<T | null> {
  // Divine Dao Library drops CORS headers when rate-limited (surfaced as
  // TypeError), so retry transient network failures with a short backoff.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const resp = await fetchBounded(url, { headers: { Accept: 'application/json' } }, ms);
      if (resp.ok) return (await resp.json()) as T;
      if (resp.status < 500 && resp.status !== 429) {
        Logger.w(`[novels] ${resp.status} ${url}`);
        return null;
      }
    } catch (e) {
      if (attempt === 2) Logger.w(`[novels] fetch failed ${url}: ${String(e)}`);
    }
    if (attempt < 2) await pause((attempt + 1) * 450);
  }
  return null;
}

const HTML_CACHE_TTL_MS = 30_000;
const HTML_CACHE_LIMIT = 32;
const htmlCache = new Map<string, { value: string; expiresAt: number }>();
const htmlInFlight = new Map<string, Promise<string | null>>();

clearOnLogout(htmlCache);

/** Fetches a source page through our authenticated Cloud Function HTML proxy. */
async function getProxiedHtml(url: string, ms = 20000): Promise<string | null> {
  const cached = htmlCache.get(url);
  if (cached) {
    if (Date.now() <= cached.expiresAt) return cached.value;
    htmlCache.delete(url);
  }

  const existing = htmlInFlight.get(url);
  if (existing) return existing;

  const task = (async (): Promise<string | null> => {
    try {
      const token = await getIdTokenBounded(auth.currentUser);
      const resp = await fetchBounded(
        `${PROXY_HTML_URL}?url=${encodeURIComponent(url)}`,
        {
          headers: {
            Accept: 'text/plain',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
        },
        ms,
      );
      if (!resp.ok) {
        Logger.w(`[novels] html proxy ${resp.status} ${url}`);
        return null;
      }
      const text = await resp.text();
      if (text) {
        setBoundedCache(htmlCache, url, { value: text, expiresAt: Date.now() + HTML_CACHE_TTL_MS }, HTML_CACHE_LIMIT);
      }
      return text || null;
    } catch (e) {
      Logger.w(`[novels] html proxy failed ${url}: ${String(e)}`);
      return null;
    }
  })();

  htmlInFlight.set(url, task);
  try {
    return await task;
  } finally {
    htmlInFlight.delete(url);
  }
}

async function mapConcurrent<T, R>(items: T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      out[index] = await run(items[index]);
    }
  });
  await Promise.all(workers);
  return out;
}

function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function absUrl(base: string, raw: string): string {
  if (!raw) return '';
  try {
    return new URL(raw, base).toString();
  } catch {
    return '';
  }
}

function elementText(node: Element | null | undefined): string {
  return (node?.textContent ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\u200b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function chapterCountFromText(text: string): number {
  const match = /(\d[\d,]*)\s+Chapters/i.exec(text);
  return match ? Number(match[1].replace(/,/g, '')) || 0 : 0;
}

function normalizeStatus(text: string): string {
  return /completed/i.test(text) ? 'Completed' : 'Ongoing';
}

function isCompletedChapterLink(link: Element | null, text: string): boolean {
  return /full/i.test(elementText(link?.querySelector('.s2'))) || /^full/i.test(text);
}

function paragraphsFrom(root: Element | null): string[] {
  if (!root) return [];
  const clone = root.cloneNode(true) as Element;
  clone
    .querySelectorAll(
      'script,style,noscript,iframe,form,button,ins,.reader-ad-skip,.fnw-content-state,.chapter-report-card',
    )
    .forEach((node) => node.remove());
  const paragraphs = Array.from(clone.querySelectorAll('p'))
    .map((node) => elementText(node))
    .filter(Boolean);
  if (paragraphs.length > 0) return paragraphs;
  return elementText(clone).split(/\n{2,}/).map((line) => line.trim()).filter(Boolean);
}

interface DdlStory {
  id: number;
  slug: string;
  title: { rendered: string };
  excerpt?: { rendered: string };
  content?: { rendered: string };
  modified?: string;
  featured_media?: number;
  fcn_genre?: number[];
  _embedded?: { 'wp:featuredmedia'?: Array<{ source_url?: string }> };
}

interface DdlChapterRow {
  id: number;
  slug: string;
  title: { rendered: string };
  content?: { rendered: string };
  link?: string;
}

const DDL_STORY_FIELDS = 'id,slug,title,excerpt,modified,featured_media,_embedded,_links';

function mapDdlStory(story: DdlStory): NovelSummary {
  const cover = story._embedded?.['wp:featuredmedia']?.[0]?.source_url ?? '';
  return {
    key: novelKey('ddl', String(story.id)),
    source: 'ddl',
    sourceId: String(story.id),
    slug: story.slug,
    title: decodeEntities(story.title.rendered),
    author: '',
    coverUrl: cover,
    synopsis: stripHtml(story.excerpt?.rendered ?? ''),
    genres: [],
    status: '',
    chapterCount: 0,
    updatedAt: story.modified ? Date.parse(story.modified) || 0 : 0,
    url: `${DDL_ORIGIN}/story/${story.slug}/`,
  };
}

const HOME_CACHE_TTL_MS = 10 * 60 * 1000;
const DDL_HOME_CACHE_KEY = 'novels_home_ddl_v1';
const POPULAR_HOME_CACHE_KEY = 'novels_home_popular_v1';
const homeListMemory = new Map<string, { at: number; items: NovelSummary[] }>();

clearOnLogout(homeListMemory);

if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    Prefs.remove(DDL_HOME_CACHE_KEY);
    Prefs.remove(POPULAR_HOME_CACHE_KEY);
  });
}

function readHomeCache(cacheKey: string, allowStale = false): NovelSummary[] | null {
  const mem = homeListMemory.get(cacheKey);
  if (mem && mem.items.length > 0 && (allowStale || Date.now() - mem.at < HOME_CACHE_TTL_MS)) {
    return mem.items;
  }
  try {
    const raw = Prefs.get(cacheKey);
    if (!raw) return null;
    const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { at?: number; items?: NovelSummary[] };
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.items) || parsed.items.length === 0) return null;
    const at = typeof parsed.at === 'number' ? parsed.at : 0;
    homeListMemory.set(cacheKey, { at, items: parsed.items });
    if (allowStale || Date.now() - at < HOME_CACHE_TTL_MS) return parsed.items;
    return null;
  } catch {
    return null;
  }
}

function writeHomeCache(cacheKey: string, items: NovelSummary[]): void {
  if (items.length === 0) return;
  const entry = { at: Date.now(), items };
  homeListMemory.set(cacheKey, entry);
  try {
    Prefs.set(cacheKey, entry);
  } catch {
    return;
  }
}

export function readCachedDdlNovels(): NovelSummary[] {
  if (AgentMode.demo) return demoNovels;
  return readHomeCache(DDL_HOME_CACHE_KEY, true) ?? [];
}

export function readCachedWebNovelPopular(): NovelSummary[] {
  if (AgentMode.demo) return demoNovels;
  return readHomeCache(POPULAR_HOME_CACHE_KEY, true) ?? [];
}

export async function listDdlNovels(page = 1, perPage = 24, forceRefresh = false): Promise<NovelSummary[]> {
  if (AgentMode.demo) return page === 1 ? demoNovels : [];
  const isHomeQuery = page === 1 && perPage === 24;
  if (isHomeQuery && !forceRefresh) {
    const fresh = readHomeCache(DDL_HOME_CACHE_KEY, false);
    if (fresh) return fresh;
  }
  const rows = await getJson<DdlStory[]>(
    `${DDL}/fcn_story?per_page=${perPage}&page=${page}&orderby=modified&order=desc&_embed=wp:featuredmedia&_fields=${DDL_STORY_FIELDS}`,
  );
  const mapped = (rows ?? []).map(mapDdlStory);
  if (isHomeQuery && mapped.length > 0) writeHomeCache(DDL_HOME_CACHE_KEY, mapped);
  return mapped;
}

export async function searchDdlNovels(query: string): Promise<NovelSummary[]> {
  if (AgentMode.demo) {
    const needle = query.trim().toLowerCase();
    return demoNovels.filter((novel) => novel.title.toLowerCase().includes(needle));
  }
  const rows = await getJson<DdlStory[]>(
    `${DDL}/fcn_story?search=${encodeURIComponent(query)}&per_page=24&_embed=wp:featuredmedia&_fields=${DDL_STORY_FIELDS}`,
  );
  return (rows ?? []).map(mapDdlStory);
}

async function getDdlNovel(sourceId: string): Promise<NovelSummary | null> {
  const query = /^\d+$/.test(sourceId) ? `include=${sourceId}` : `slug=${encodeURIComponent(sourceId)}`;
  const rows = await getJson<DdlStory[]>(
    `${DDL}/fcn_story?${query}&_embed=wp:featuredmedia&_fields=${DDL_STORY_FIELDS},fcn_genre,content`,
  );
  const story = rows?.[0];
  if (!story) return null;
  const novel = mapDdlStory(story);
  const description = stripHtml(story.content?.rendered ?? '');
  if (description.length > novel.synopsis.length) novel.synopsis = description;
  if (story.fcn_genre?.length) {
    const terms = await getJson<Array<{ name: string }>>(
      `${DDL}/fcn_genre?include=${story.fcn_genre.join(',')}&_fields=name`,
    );
    novel.genres = (terms ?? []).map((term) => decodeEntities(term.name)).filter(Boolean);
  }
  return novel;
}

const chapterPageUrl = (categoryId: number, page: number) =>
  `${DDL}/fcn_chapter?categories=${categoryId}&per_page=100&page=${page}&orderby=date&order=asc&_fields=id,slug,title`;

/**
 * WordPress returns chapters in publish order, which drifts for novels whose
 * early chapters were re-uploaded. Read every page once, then order by the
 * number in the title — the same order the site's own chapter index shows.
 */
export async function fetchDdlChapters(
  novel: NovelSummary,
  onProgress?: (loaded: number, total: number) => void,
): Promise<NovelChapterRef[]> {
  const categories = await getJson<Array<{ id: number; count: number }>>(
    `${DDL}/categories?slug=${encodeURIComponent(novel.slug)}&_fields=id,count`,
  );
  const category = categories?.[0];
  if (!category) throw new NovelError('empty', 'This story has no chapter index yet.');

  const total = category.count;
  const pages = Math.min(150, Math.max(1, Math.ceil(total / 100)));
  let loaded = 0;
  const failedPages: number[] = [];
  // Start at 6 concurrent pages on healthy networks; drop to 2 immediately if
  // any page fails so long stories don't hammer rate limits.
  let throttled = false;
  const pageNumbers = Array.from({ length: pages }, (_, i) => i + 1);
  const batches: DdlChapterRow[][] = new Array(pageNumbers.length);
  let cursor = 0;
  const runWorker = async (workerId: number) => {
    while (cursor < pageNumbers.length) {
      if (throttled && workerId >= 2) return;
      const index = cursor++;
      const page = pageNumbers[index];
      const rows = await getJson<DdlChapterRow[]>(chapterPageUrl(category.id, page));
      if (!rows) {
        throttled = true;
        failedPages.push(page);
        batches[index] = [];
        continue;
      }
      loaded += rows.length;
      onProgress?.(loaded, total);
      batches[index] = rows;
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, pageNumbers.length) }, (_, id) => runWorker(id)));

  if (failedPages.length > 0 && failedPages.length <= 12) {
    await pause(700);
    const recovered = await mapConcurrent(failedPages, 2, async (page) => {
      const rows = await getJson<DdlChapterRow[]>(chapterPageUrl(category.id, page));
      if (!rows) return [];
      loaded += rows.length;
      onProgress?.(loaded, total);
      return rows;
    });
    batches.push(...recovered);
  }

  const seen = new Set<string>();
  const chapters: NovelChapterRef[] = [];
  for (const row of batches.flat()) {
    const id = String(row.id);
    if (seen.has(id)) continue;
    seen.add(id);
    const title = decodeEntities(row.title.rendered);
    const n = parseChapterNumber(title, row.slug);
    // Category archives also hold site posts ("More Novels!"); only numbered
    // chapters belong in a reading list.
    if (n <= 0) continue;
    chapters.push({ id, n, title });
  }
  chapters.sort((a, b) => a.n - b.n);
  if (chapters.length === 0) throw new NovelError('empty', 'This story has no chapters yet.');
  return chapters;
}

function htmlToParagraphs(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,noscript,iframe,form,button,ins').forEach((node) => node.remove());
  doc.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  const paragraphs: string[] = [];
  for (const node of Array.from(doc.body.querySelectorAll('p'))) {
    const raw = (node.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
    const parts = raw
      .split(/\n{2,}/)
      .map((part) => part.replace(/\s*\n\s*/g, ' ').trim())
      .filter((text) => text.length > 0);
    paragraphs.push(...parts);
  }
  if (paragraphs.length > 0) return paragraphs;
  return (doc.body.textContent ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\u200b/g, '')
    .split(/\n{2,}/)
    .map((line) => line.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean);
}

export async function fetchDdlChapter(id: string): Promise<NovelChapter> {
  const rows = await getJson<DdlChapterRow[]>(`${DDL}/fcn_chapter?include=${encodeURIComponent(id)}&_fields=id,slug,title,content,link`);
  const row = rows?.[0];
  if (!row) throw new NovelError('missing', 'That chapter could not be loaded.');
  const paragraphs = htmlToParagraphs(row.content?.rendered ?? '');
  if (paragraphs.length === 0) throw new NovelError('empty', 'That chapter is empty.');
  return {
    id,
    n: parseChapterNumber(decodeEntities(row.title.rendered), row.slug),
    title: decodeEntities(row.title.rendered),
    paragraphs,
    url: row.link ?? '',
  };
}

function parseFwnList(html: string): NovelSummary[] {
  const doc = parseHtml(html);
  const items: NovelSummary[] = [];
  const seen = new Set<string>();
  for (const row of Array.from(doc.querySelectorAll('.li-row .con'))) {
    const link = row.querySelector('.txt h3.tit a[href^="/novel/"]') ?? row.querySelector('.pic a[href^="/novel/"]');
    const href = (link?.getAttribute('href') ?? '').split('?')[0];
    const slug = /^\/novel\/([a-z0-9-]+)\/?$/i.exec(href)?.[1] ?? '';
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const img = row.querySelector('.pic img');
    const cover = absUrl(FWN, img?.getAttribute('src') ?? '');
    const title = elementText(link) || decodeEntities(link?.getAttribute('title') ?? '') || slug.replace(/-/g, ' ');
    const chapterLink = row.querySelector('.desc a.chapter');
    const chapterText = elementText(chapterLink) || chapterLink?.getAttribute('title') || '';
    const genres = Array.from(row.querySelectorAll('.desc a[href^="/genre/"]'))
      .map((a) => elementText(a))
      .filter((g) => g.length > 0 && g.length < 30)
      .slice(0, 3);
    items.push({
      key: novelKey('fwn', slug),
      source: 'fwn',
      sourceId: slug,
      slug,
      title,
      author: '',
      coverUrl: cover,
      synopsis: '',
      genres,
      status: isCompletedChapterLink(chapterLink, chapterText) ? 'Completed' : 'Ongoing',
      chapterCount: chapterCountFromText(chapterText),
      updatedAt: 0,
      url: `${FWN}/novel/${slug}`,
    });
  }
  return items;
}

export async function listFreeWebNovelPopular(): Promise<NovelSummary[]> {
  if (AgentMode.demo) return demoNovels;
  const html = await getProxiedHtml(`${FWN}/sort/most-popular`, 15000);
  return html ? parseFwnList(html).slice(0, 20) : [];
}

function parseFwnDetail(html: string, slug: string): { novel: NovelSummary; chapters: NovelChapterRef[] } {
  if (/Page not found|404: Not Found|404 Not Found/i.test(html.slice(0, 800))) {
    throw new NovelError('missing', 'Story not found on mirror.');
  }
  const doc = parseHtml(html);
  const title = elementText(doc.querySelector('.m-desc h1.tit')) || elementText(doc.querySelector('.m-info h3.tit'));
  if (!title) throw new NovelError('missing', 'Could not read story page.');
  const cover =
    absUrl(FWN, doc.querySelector('.m-imgtxt .pic img')?.getAttribute('src') ?? '') ||
    doc.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
    '';
  const author = elementText(doc.querySelector('.m-imgtxt a[href^="/author/"]'));
  const genres = Array.from(doc.querySelectorAll('.m-imgtxt a[href^="/genre/"]'))
    .map((a) => elementText(a))
    .filter((g) => g.length > 0 && g.length < 30);
  const statusItem = Array.from(doc.querySelectorAll('.m-imgtxt .item')).find((item) =>
    item.querySelector('span[title="Status"]'),
  );
  const status = normalizeStatus(elementText(statusItem?.querySelector('.right')));
  const synopsis = elementText(doc.querySelector('.m-desc .txt .inner'));

  const titled = new Map<number, string>();
  let maxN = 0;
  const section = doc.querySelector('#list-chapter, .m-newest2');
  for (const a of Array.from(doc.querySelectorAll('#idData a.con[href*="/chapter-"], .m-newest2 a.con[href*="/chapter-"]'))) {
    const href = a.getAttribute('href') ?? '';
    const match = /\/chapter-(\d+)/.exec(href);
    const n = match ? Number(match[1]) : 0;
    if (!Number.isFinite(n) || n <= 0) continue;
    maxN = Math.max(maxN, n);
    if (!titled.has(n)) titled.set(n, elementText(a) || decodeEntities(a.getAttribute('title') ?? ''));
  }
  const totalChapters = Number(
    doc.querySelector('#indexListPage')?.getAttribute('data-total-chapters') ??
      section?.getAttribute('data-total-chapters') ??
      0,
  );
  if (Number.isFinite(totalChapters) && totalChapters > maxN) maxN = totalChapters;
  if (maxN === 0) throw new NovelError('empty', 'No chapters found on mirror.');

  const chapters: NovelChapterRef[] = Array.from({ length: maxN }, (_, i) => {
    const n = i + 1;
    return { id: `chapter-${n}`, n, title: titled.get(n) ?? `Chapter ${n}` };
  });

  return {
    novel: {
      key: novelKey('fwn', slug),
      source: 'fwn',
      sourceId: slug,
      slug,
      title,
      author,
      coverUrl: cover,
      synopsis,
      genres: [...new Set(genres)].slice(0, 4),
      status,
      chapterCount: maxN,
      updatedAt: 0,
      url: `${FWN}/novel/${slug}`,
    },
    chapters,
  };
}

async function getFwnBook(slug: string): Promise<NovelSummary> {
  const html = await getProxiedHtml(`${FWN}/novel/${slug}`);
  if (!html) throw new NovelError('blocked', 'Mirror site did not answer just now.');
  return parseFwnDetail(html, slug).novel;
}

async function fetchFwnChapters(slug: string): Promise<NovelChapterRef[]> {
  const html = await getProxiedHtml(`${FWN}/novel/${slug}`);
  if (!html) throw new NovelError('blocked', 'Mirror site did not answer just now.');
  return parseFwnDetail(html, slug).chapters;
}

async function fetchFwnChapter(slug: string, chapterPath: string): Promise<NovelChapter> {
  const cleanPath = chapterPath.replace(/^\/+/, '');
  const html = await getProxiedHtml(`${FWN}/novel/${slug}/${cleanPath}`);
  if (!html) throw new NovelError('blocked', 'Mirror site did not answer just now.');
  if (/404: Not Found|Page not found|404 Not Found/i.test(html.slice(0, 800))) {
    throw new NovelError('missing', 'That chapter is not on the mirror yet.');
  }
  const doc = parseHtml(html);
  const title =
    elementText(doc.querySelector('.top .chapter')) ||
    elementText(doc.querySelector('.reader-page-title .chapter')) ||
    elementText(doc.querySelector('title')).replace(/\s*-\s*Free Web Novel.*$/i, '').trim();
  const paragraphs = paragraphsFrom(doc.querySelector('#article') ?? doc.querySelector('.txt'));
  if (paragraphs.join(' ').trim().length < 60) {
    throw new NovelError('empty', 'That chapter is empty.');
  }
  return {
    id: cleanPath,
    n: parseChapterNumber(title, cleanPath),
    title,
    paragraphs,
    url: `${FWN}/novel/${slug}/${cleanPath}`,
  };
}

function parseNfList(html: string): NovelSummary[] {
  const doc = parseHtml(html);
  const items: NovelSummary[] = [];
  const seen = new Set<string>();
  for (const row of Array.from(doc.querySelectorAll('.li-row .con'))) {
    const link = row.querySelector('.txt h3.tit a[href]') ?? row.querySelector('.pic a[href]');
    const href = (link?.getAttribute('href') ?? '').split('?')[0];
    const slug = /^\/([a-z0-9-]+)\.html$/i.exec(href)?.[1] ?? '';
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const img = row.querySelector('.pic img');
    const cover = absUrl(NF, img?.getAttribute('src') ?? '');
    const title = elementText(link) || decodeEntities(link?.getAttribute('title') ?? '') || slug.replace(/-/g, ' ');
    const chapterLink = row.querySelector('.desc a.chapter');
    const chapterText = elementText(chapterLink) || chapterLink?.getAttribute('title') || '';
    const genres = Array.from(row.querySelectorAll('.desc a[href^="/genre/"]'))
      .map((a) => elementText(a))
      .filter((g) => g.length > 0 && g.length < 30)
      .slice(0, 3);
    items.push({
      key: novelKey('nf', slug),
      source: 'nf',
      sourceId: slug,
      slug,
      title,
      author: '',
      coverUrl: cover,
      synopsis: '',
      genres,
      status: isCompletedChapterLink(chapterLink, chapterText) ? 'Completed' : 'Ongoing',
      chapterCount: chapterCountFromText(chapterText),
      updatedAt: 0,
      url: `${NF}/${slug}.html`,
    });
  }
  return items;
}

export async function listNovelFullPopular(): Promise<NovelSummary[]> {
  if (AgentMode.demo) return demoNovels;
  const html = await getProxiedHtml(`${NF}/most-popular`, 15000);
  return html ? parseNfList(html).slice(0, 20) : [];
}

export async function searchNovelFull(query: string): Promise<NovelSummary[]> {
  if (AgentMode.demo) return [];
  const html = await getProxiedHtml(`${NF}/search?keyword=${encodeURIComponent(query)}`);
  return html ? parseNfList(html).slice(0, 16) : [];
}

function parseNfDetail(html: string, slug: string): { novel: NovelSummary; pageChapters: NovelChapterRef[] } {
  if (/404 Not Found|Page not found/i.test(html.slice(0, 800))) {
    throw new NovelError('missing', 'Story not found on NovelFull.');
  }
  const doc = parseHtml(html);
  const title = elementText(doc.querySelector('.m-desc h1.tit')) || elementText(doc.querySelector('.m-info h3.tit'));
  if (!title) throw new NovelError('missing', 'Could not read story page.');
  const cover =
    absUrl(NF, doc.querySelector('.m-imgtxt .pic img')?.getAttribute('src') ?? '') ||
    doc.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
    '';
  const author = elementText(doc.querySelector('.m-info a[href^="/author/"]'));
  const genres = Array.from(doc.querySelectorAll('.m-info a[href^="/genre/"]'))
    .map((a) => elementText(a))
    .filter((g) => g.length > 0 && g.length < 30);
  const statusItem = Array.from(doc.querySelectorAll('.m-info .item')).find((item) =>
    item.querySelector('span[title="Status"]'),
  );
  const status = normalizeStatus(elementText(statusItem?.querySelector('.right')));
  const synopsis = elementText(
    doc.querySelector('#novel-summary-inner') ?? doc.querySelector('.m-desc .txt .inner'),
  );

  const pageChapters: NovelChapterRef[] = [];
  const seen = new Set<string>();
  for (const a of Array.from(doc.querySelectorAll('#idData a.con[href], .m-newest2 a.con[href]'))) {
    const chPath = (a.getAttribute('href') ?? '').replace(/^\/+/, '').split('?')[0];
    if (!chPath.startsWith(`${slug}/`) || !chPath.endsWith('.html') || seen.has(chPath)) continue;
    seen.add(chPath);
    const chTitle = elementText(a) || decodeEntities(a.getAttribute('title') ?? '');
    pageChapters.push({ id: chPath, n: parseChapterNumber(chTitle, chPath), title: chTitle });
  }
  pageChapters.sort((a, b) => a.n - b.n);

  const totalChapters = Number(doc.querySelector('.m-newest2')?.getAttribute('data-total-chapters') ?? 0);
  const chapterCount =
    Number.isFinite(totalChapters) && totalChapters > 0
      ? totalChapters
      : pageChapters.length > 0
        ? Math.max(...pageChapters.map((c) => Math.ceil(c.n)), pageChapters.length)
        : 0;

  return {
    novel: {
      key: novelKey('nf', slug),
      source: 'nf',
      sourceId: slug,
      slug,
      title,
      author,
      coverUrl: cover,
      synopsis,
      genres: [...new Set(genres)].slice(0, 4),
      status,
      chapterCount,
      updatedAt: 0,
      url: `${NF}/${slug}.html`,
    },
    pageChapters,
  };
}

async function getNovelFullBook(slug: string): Promise<NovelSummary> {
  const html = await getProxiedHtml(`${NF}/${slug}.html`);
  if (!html) throw new NovelError('blocked', 'NovelFull did not answer just now.');
  return parseNfDetail(html, slug).novel;
}

async function fetchNovelFullChapters(slug: string): Promise<NovelChapterRef[]> {
  const html = await getProxiedHtml(`${NF}/${slug}.html`);
  if (!html) throw new NovelError('blocked', 'NovelFull did not answer just now.');
  const novelId = /data-novel-id="(\d+)"/.exec(html)?.[1] ?? '';
  if (novelId) {
    const optionHtml = await getProxiedHtml(`${NF}/ajax-chapter-option?novelId=${novelId}`);
    if (optionHtml) {
      const doc = parseHtml(optionHtml);
      const chapters: NovelChapterRef[] = [];
      const seen = new Set<string>();
      for (const option of Array.from(doc.querySelectorAll('option'))) {
        const chPath = (option.getAttribute('value') ?? '').replace(/^\/+/, '');
        if (!chPath || seen.has(chPath)) continue;
        seen.add(chPath);
        const chTitle = elementText(option);
        chapters.push({ id: chPath, n: parseChapterNumber(chTitle, chPath), title: chTitle });
      }
      if (chapters.length > 0) return chapters;
    }
  }
  const { pageChapters } = parseNfDetail(html, slug);
  if (pageChapters.length === 0) throw new NovelError('empty', 'No chapters found on NovelFull.');
  return pageChapters;
}

async function fetchNovelFullChapter(slug: string, chapterPath: string): Promise<NovelChapter> {
  const cleanPath = chapterPath.replace(/^\/+/, '');
  const fullPath = cleanPath.startsWith(`${slug}/`) ? cleanPath : `${slug}/${cleanPath}`;
  const html = await getProxiedHtml(`${NF}/${fullPath}`);
  if (!html) throw new NovelError('blocked', 'NovelFull did not answer just now.');
  if (/404 Not Found|Page not found/i.test(html.slice(0, 800))) {
    throw new NovelError('missing', 'That chapter could not be found.');
  }
  const doc = parseHtml(html);
  const title =
    elementText(doc.querySelector('.chapter-heading-text')) ||
    elementText(doc.querySelector('.top h1.chapter')) ||
    elementText(doc.querySelector('title')).replace(/\s*-\s*NovelFull.*$/i, '').trim();
  const paragraphs = paragraphsFrom(doc.querySelector('#chapter-content') ?? doc.querySelector('.chapter-c'));
  if (paragraphs.join(' ').trim().length < 60) {
    throw new NovelError('empty', 'That chapter is empty.');
  }
  return {
    id: fullPath,
    n: parseChapterNumber(title, fullPath),
    title,
    paragraphs,
    url: `${NF}/${fullPath}`,
  };
}

export async function listWebNovelPopular(forceRefresh = false): Promise<NovelSummary[]> {
  if (AgentMode.demo) return demoNovels;
  if (!forceRefresh) {
    const fresh = readHomeCache(POPULAR_HOME_CACHE_KEY, false);
    if (fresh) return fresh;
  }
  const nfItems = await listNovelFullPopular();
  if (nfItems.length > 0) {
    writeHomeCache(POPULAR_HOME_CACHE_KEY, nfItems);
    return nfItems;
  }
  const fwnItems = await listFreeWebNovelPopular();
  if (fwnItems.length > 0) writeHomeCache(POPULAR_HOME_CACHE_KEY, fwnItems);
  return fwnItems;
}

export async function getWebNovelBook(bookId: string, fallbackSlug = ''): Promise<NovelSummary> {
  const rekey = (found: NovelSummary, slug: string): NovelSummary => ({
    ...found,
    key: novelKey('wn', bookId),
    source: 'wn',
    sourceId: bookId,
    slug: found.slug || slug,
    url: `${WN}/book/${bookId}`,
  });
  if (fallbackSlug) {
    try {
      return rekey(await getNovelFullBook(fallbackSlug), fallbackSlug);
    } catch {
      try {
        return rekey(await getFwnBook(fallbackSlug), fallbackSlug);
      } catch {
        // Both mirrors missed it; report blocked below.
      }
    }
  }
  throw new NovelError('blocked', 'WebNovel did not answer just now.');
}

function mirrorSlugs(novel: Pick<NovelSummary, 'slug' | 'title'>): string[] {
  const candidates = [novel.slug, slugifyTitle(novel.title)].filter(Boolean);
  return [...new Set(candidates)];
}

async function fetchMirrorChaptersFor(novel: NovelSummary): Promise<NovelChapterRef[] | null> {
  for (const slug of mirrorSlugs(novel)) {
    try {
      const chapters = await fetchNovelFullChapters(slug);
      if (chapters.length > 0) return chapters.map((ch) => ({ ...ch, id: `nf:${slug}:${ch.id}` }));
    } catch {
      // Fall through to FreeWebNovel mirror.
    }
    try {
      const chapters = await fetchFwnChapters(slug);
      return chapters.map((ch) => ({ ...ch, id: `fwn:${slug}:${ch.id}` }));
    } catch {
      continue;
    }
  }
  return null;
}

export async function getNovel(key: string, fallbackSlug = ''): Promise<NovelSummary> {
  const parts = splitNovelKey(key);
  if (!parts) throw new NovelError('missing', 'That story link is not one we know.');
  if (AgentMode.demo) {
    const demo = demoNovelByKey(key);
    if (!demo) throw new NovelError('missing', 'That story is not in the demo shelf.');
    return demo;
  }
  if (parts.source === 'wn') return getWebNovelBook(parts.sourceId, fallbackSlug);
  if (parts.source === 'fwn') return getFwnBook(parts.sourceId);
  if (parts.source === 'nf') return getNovelFullBook(parts.sourceId);
  const novel = await getDdlNovel(parts.sourceId);
  if (!novel) throw new NovelError('missing', 'That story could not be found.');
  return novel;
}

export async function getNovelChapters(
  novel: NovelSummary,
  onProgress?: (loaded: number, total: number) => void,
): Promise<NovelChapterRef[]> {
  if (AgentMode.demo) return demoChapters(novel.key);
  if (novel.source === 'fwn') return fetchFwnChapters(novel.slug || novel.sourceId);
  if (novel.source === 'nf') return fetchNovelFullChapters(novel.slug || novel.sourceId);
  if (novel.source === 'wn') {
    const mirror = await fetchMirrorChaptersFor(novel);
    if (mirror) return mirror;
    throw new NovelError('blocked', 'WebNovel did not answer just now.');
  }
  return fetchDdlChapters(novel, onProgress);
}

export async function getNovelChapter(
  novel: NovelSummary,
  ref: NovelChapterRef,
): Promise<NovelChapter> {
  if (AgentMode.demo) {
    return {
      ...ref,
      paragraphs: demoChapterText(ref.n),
      url: novel.url,
    };
  }
  if (ref.id.startsWith('nf:')) {
    const rest = ref.id.slice(3);
    const at = rest.indexOf(':');
    const slug = at > 0 ? rest.slice(0, at) : novel.slug || slugifyTitle(novel.title);
    const path = at > 0 ? rest.slice(at + 1) : rest;
    try {
      const chapter = await fetchNovelFullChapter(slug, path);
      return { ...chapter, id: ref.id, n: ref.n || chapter.n, title: chapter.title || ref.title };
    } catch (e) {
      if (e instanceof NovelError && ref.n > 0) {
        try {
          const fallback = await fetchFwnChapter(slug, `chapter-${ref.n}`);
          return { ...fallback, id: ref.id, n: ref.n, title: fallback.title || ref.title };
        } catch {
          // Rethrow the NovelFull error below.
        }
      }
      throw e;
    }
  }
  if (ref.id.startsWith('fwn:')) {
    const rest = ref.id.slice(4);
    const at = rest.indexOf(':');
    const slug = at > 0 ? rest.slice(0, at) : novel.slug || slugifyTitle(novel.title);
    const path = at > 0 ? rest.slice(at + 1) : rest;
    const chapter = await fetchFwnChapter(slug, path);
    return { ...chapter, id: ref.id, n: ref.n || chapter.n, title: chapter.title || ref.title };
  }
  if (novel.source === 'fwn') {
    const chapter = await fetchFwnChapter(novel.slug || novel.sourceId, ref.id);
    return { ...chapter, id: ref.id, n: ref.n || chapter.n, title: chapter.title || ref.title };
  }
  if (novel.source === 'nf') {
    const slug = novel.slug || novel.sourceId;
    try {
      const chapter = await fetchNovelFullChapter(slug, ref.id);
      return { ...chapter, id: ref.id, n: ref.n || chapter.n, title: chapter.title || ref.title };
    } catch (e) {
      if (e instanceof NovelError && ref.n > 0) {
        try {
          const fallback = await fetchFwnChapter(slug, `chapter-${ref.n}`);
          return { ...fallback, id: ref.id, n: ref.n, title: fallback.title || ref.title };
        } catch {
          // Rethrow the NovelFull error below.
        }
      }
      throw e;
    }
  }
  if (novel.source === 'wn') {
    if (ref.n > 0) {
      for (const slug of mirrorSlugs(novel)) {
        try {
          const chapters = await fetchNovelFullChapters(slug);
          const match =
            chapters.find((chapter) => chapter.n === ref.n) ??
            chapters.find((chapter) => Math.ceil(chapter.n) === ref.n);
          if (match) {
            const chapter = await fetchNovelFullChapter(slug, match.id);
            return { ...chapter, id: ref.id, n: ref.n, title: chapter.title || ref.title };
          }
        } catch {
          // Fall through to FreeWebNovel for this slug.
        }
        try {
          const chapter = await fetchFwnChapter(slug, `chapter-${ref.n}`);
          return { ...chapter, id: ref.id, n: ref.n, title: chapter.title || ref.title };
        } catch {
          continue;
        }
      }
    }
    throw new NovelError('blocked', 'WebNovel did not answer just now.');
  }
  const chapter = await fetchDdlChapter(ref.id);
  return { ...chapter, id: ref.id, n: ref.n || chapter.n, title: ref.title || chapter.title };
}

function rankSearchMatch(title: string, needle: string): number {
  const lower = title.toLowerCase().trim();
  if (lower === needle) return 0;
  if (lower.startsWith(needle)) return 1;
  if (lower.includes(needle)) return 2;
  return 3;
}

export async function searchNovels(query: string): Promise<NovelSummary[]> {
  if (AgentMode.demo) return searchDdlNovels(query);
  const [nf, ddl] = await Promise.all([
    searchNovelFull(query).catch(() => []),
    searchDdlNovels(query).catch(() => []),
  ]);
  let fwnFallback: NovelSummary[] = [];
  if (nf.length === 0) {
    const slug = slugifyTitle(query);
    if (slug.length >= 3) {
      const direct = await getFwnBook(slug).catch(() => null);
      if (direct) fwnFallback = [direct];
    }
  }
  const out: NovelSummary[] = [];
  const seen = new Set<string>();
  const primary = nf.length > 0 ? nf : fwnFallback;
  const max = Math.max(primary.length, ddl.length);
  for (let i = 0; i < max; i++) {
    for (const row of [primary[i], ddl[i]]) {
      if (!row || seen.has(row.key)) continue;
      seen.add(row.key);
      out.push(row);
    }
  }
  const needle = query.trim().toLowerCase();
  if (needle) {
    out.sort((a, b) => rankSearchMatch(a.title, needle) - rankSearchMatch(b.title, needle));
  }
  return out;
}
