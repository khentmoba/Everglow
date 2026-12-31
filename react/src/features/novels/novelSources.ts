import { AgentMode } from '../../core/agent/agentMode';
import { Logger } from '../../core/system/logger';
import { Prefs } from '../../core/system/prefs';
import { fetchBounded } from '../../core/utils/abortTimeout';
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
 *  - WebNovel (via reader proxy): browse, search, and free chapters.
 *  - FreeWebNovel mirror (via reader proxy): reads stories when WebNovel locks
 *    a chapter or challenges the book page, and opens pasted mirror links.
 * Nothing here writes: the service layer owns caching and Firestore.
 */

const DDL = 'https://www.divinedaolibrary.com/wp-json/wp/v2';
const DDL_ORIGIN = 'https://www.divinedaolibrary.com';
const WN = 'https://www.webnovel.com';
const FWN = 'https://freewebnovel.com';
const NF = 'https://novelfull.net';
const READER = 'https://r.jina.ai/';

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

const READER_CACHE_TTL_MS = 30_000;
const READER_CACHE_LIMIT = 32;
const READER_MIN_GAP_MS = 1200;
const READER_BLOCK_COOLDOWN_MS = 60_000;
const READER_RATE_LIMIT_COOLDOWN_MS = 15_000;
const readerCache = new Map<string, { value: string; expiresAt: number }>();
const readerInFlight = new Map<string, Promise<string | null>>();
let readerLastAt = 0;
let readerBlockedUntil = 0;
let readerGate: Promise<void> = Promise.resolve();

clearOnLogout(readerCache);
clearOnLogout({
  clear: () => {
    readerLastAt = 0;
    readerBlockedUntil = 0;
  },
});

export function isReaderProxyPaused(): boolean {
  return Date.now() < readerBlockedUntil;
}

function readerBlockedMessage(fallback: string): string {
  if (isReaderProxyPaused()) {
    return 'The reader proxy paused requests from this network. Wait a moment or open the chapter directly.';
  }
  return fallback;
}

async function waitReaderTurn(): Promise<void> {
  const prev = readerGate;
  let release!: () => void;
  readerGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    const gap = READER_MIN_GAP_MS - (Date.now() - readerLastAt);
    if (gap > 0) await pause(gap);
    readerLastAt = Date.now();
  } finally {
    release();
  }
}

function parseRetryAfterMs(header: string | null): number {
  if (!header) return 0;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(10_000, Math.round(seconds * 1000));
  return 0;
}

function readCachedMarkdown(cacheKey: string): string | null {
  const hit = readerCache.get(cacheKey);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    readerCache.delete(cacheKey);
    return null;
  }
  return hit.value;
}

function writeCachedMarkdown(cacheKey: string, value: string): void {
  setBoundedCache(readerCache, cacheKey, { value, expiresAt: Date.now() + READER_CACHE_TTL_MS }, READER_CACHE_LIMIT);
}

/** Reader proxy renders JS-heavy or direct-blocked pages into clean Markdown (or HTML). */
async function getReaderMarkdown(
  path: string,
  target?: string,
  ms = 45000,
  returnFormat?: 'html',
): Promise<string | null> {
  const cacheKey = `${returnFormat ?? ''}|${target ?? ''}|${path}`;
  const cached = readCachedMarkdown(cacheKey);
  if (cached) return cached;

  if (isReaderProxyPaused()) return null;

  const existing = readerInFlight.get(cacheKey);
  if (existing) return existing;

  const task = (async (): Promise<string | null> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (isReaderProxyPaused()) return null;
      await waitReaderTurn();
      if (isReaderProxyPaused()) return null;
      try {
        const resp = await fetchBounded(
          `${READER}${path}`,
          {
            headers: {
              Accept: 'text/plain',
              ...(target ? { 'X-Target-Selector': target } : {}),
              ...(returnFormat ? { 'X-Return-Format': returnFormat } : {}),
            },
          },
          ms,
        );
        if (resp.ok) {
          const text = await resp.text();
          if (text) writeCachedMarkdown(cacheKey, text);
          return text;
        }
        if (resp.status === 401) {
          readerBlockedUntil = Date.now() + READER_BLOCK_COOLDOWN_MS;
          Logger.w(`[novels] reader proxy ${resp.status} ${path}`);
          return null;
        }
        if (resp.status === 429) {
          if (attempt === 0) {
            const waitMs = parseRetryAfterMs(resp.headers?.get('Retry-After') ?? null) || 2000;
            await pause(waitMs);
            continue;
          }
          readerBlockedUntil = Date.now() + READER_RATE_LIMIT_COOLDOWN_MS;
          Logger.w(`[novels] reader proxy ${resp.status} ${path}`);
          return null;
        }
        if (resp.status < 500) {
          Logger.w(`[novels] reader proxy ${resp.status} ${path}`);
          return null;
        }
        if (attempt === 1) Logger.w(`[novels] reader proxy ${resp.status} ${path}`);
      } catch (e) {
        const timedOut = e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError');
        if (timedOut || attempt === 1) {
          Logger.w(`[novels] reader proxy failed ${path}: ${String(e)}`);
          return null;
        }
      }
      if (attempt === 0) await pause(600);
    }
    return null;
  })();

  readerInFlight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    readerInFlight.delete(cacheKey);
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

function firstMatch(text: string, pattern: RegExp): string {
  const match = pattern.exec(text);
  return match ? match[1].trim() : '';
}

function markdownBody(markdown: string): string {
  const contentAt = markdown.indexOf('Markdown Content:');
  return contentAt >= 0 ? markdown.slice(contentAt + 'Markdown Content:'.length) : markdown;
}

const MIRROR_WATERMARK = /(?:freewebnovel\.com|read latest chapters at|visit\s+freewebnovel|novelfull\.(?:com|net))/i;

/** Strips raw Markdown syntax (`**bold**`, `_italics_`, escaped brackets) so prose reads like a book. */
export function cleanMarkdownProse(line: string): string {
  return line
    .replace(/\\([\\*_[\]()#`~>-])/g, '$1')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/(^|[\s(["'“‘])_([^_\n]+?)_(?=$|[\s.,!?;:)\]"'”’—–-])/g, '$1$2')
    .replace(/(^|[\s(["'“‘])\*([^*\n]+?)\*(?=$|[\s.,!?;:)\]"'”’—–-])/g, '$1$2')
    .replace(/\*\*/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/\u200b/g, '')
    .trim();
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

function parseFwnList(markdown: string): NovelSummary[] {
  const body = markdownBody(markdown);
  const blocks = body.split(/(?=\[!\[Image \d+:)/);
  const items: NovelSummary[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    const linkMatch = /\(https:\/\/freewebnovel\.com\/novel\/([a-z0-9-]+)\)/.exec(block);
    if (!linkMatch) continue;
    const slug = linkMatch[1];
    if (seen.has(slug)) continue;
    seen.add(slug);
    const cover = firstMatch(block, /!\[Image \d+: [^\]]*\]\((https:\/\/freewebnovel\.com\/files\/[^)\s]+)\)/);
    const title = firstMatch(block, /###\s+\[([^\]]+)\]\(https:\/\/freewebnovel\.com\/novel\//) || slug.replace(/-/g, ' ');
    const countRaw = firstMatch(block, /\[(?:Full\s+)?(\d+)\s+Chapters\]/i);
    const genres = Array.from(block.matchAll(/\[([^\]]+)\]\(https:\/\/freewebnovel\.com\/genre\/[^)]+\)/g))
      .map((m) => m[1])
      .slice(0, 3);
    items.push({
      key: novelKey('fwn', slug),
      source: 'fwn',
      sourceId: slug,
      slug,
      title: decodeEntities(title),
      author: '',
      coverUrl: cover,
      synopsis: '',
      genres,
      status: /\[Full\s+\d+\s+Chapters\]/i.test(block) ? 'Completed' : 'Ongoing',
      chapterCount: countRaw ? Number(countRaw) : 0,
      updatedAt: 0,
      url: `${FWN}/novel/${slug}`,
    });
  }
  return items;
}

export async function listFreeWebNovelPopular(): Promise<NovelSummary[]> {
  if (AgentMode.demo) return demoNovels;
  const markdown = await getReaderMarkdown(`${FWN}/sort/most-popular`, undefined, 15000);
  return markdown ? parseFwnList(markdown).slice(0, 20) : [];
}

function parseFwnDetail(markdown: string, slug: string): { novel: NovelSummary; chapters: NovelChapterRef[] } {
  if (/Page not found|404: Not Found/i.test(markdown.slice(0, 500))) {
    throw new NovelError('missing', 'Story not found on mirror.');
  }
  const title = firstMatch(markdown, /^#\s+(.+)$/m) || firstMatch(markdown, /^###\s+(.+)$/m);
  if (!title) throw new NovelError('missing', 'Could not read story page.');
  const cover = firstMatch(markdown, /!\[Image \d+: [^\]]*\]\((https:\/\/freewebnovel\.com\/files\/[^)\s]+)\)/);
  const author = firstMatch(markdown, /\[([^\]]+)\]\(https:\/\/freewebnovel\.com\/author\//);
  const genres = Array.from(
    markdown.slice(0, 5000).matchAll(/\[([^\]]+)\]\(https:\/\/freewebnovel\.com\/genre\/[^)]+\)/g),
  )
    .map((m) => m[1])
    .filter((g) => g.length < 30);
  const status = /\[Completed\]/i.test(markdown.slice(0, 5000)) ? 'Completed' : 'Ongoing';
  const summaryMatch = /####\s+SUMMARY([\s\S]*?)(?:\[See all\]|\[Add to Library\]|###\s+6 Latest)/i.exec(markdown);
  const synopsis = summaryMatch ? summaryMatch[1].replace(/\s+/g, ' ').trim() : '';

  const titled = new Map<number, string>();
  let maxN = 0;
  const chPattern = new RegExp(
    `\\[([^\\]]+)\\]\\(https://freewebnovel\\.com/novel/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/chapter-(\\d+)`,
    'g',
  );
  for (const m of markdown.matchAll(chPattern)) {
    const n = Number(m[2]);
    if (!Number.isFinite(n) || n <= 0) continue;
    maxN = Math.max(maxN, n);
    if (!titled.has(n)) titled.set(n, decodeEntities(m[1]));
  }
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
      title: decodeEntities(title),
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
  const markdown = await getReaderMarkdown(`${FWN}/novel/${slug}`);
  if (!markdown) throw new NovelError('blocked', readerBlockedMessage('Mirror site did not answer just now.'));
  return parseFwnDetail(markdown, slug).novel;
}

async function fetchFwnChapters(slug: string): Promise<NovelChapterRef[]> {
  const markdown = await getReaderMarkdown(`${FWN}/novel/${slug}`);
  if (!markdown) throw new NovelError('blocked', readerBlockedMessage('Mirror site did not answer just now.'));
  return parseFwnDetail(markdown, slug).chapters;
}

async function fetchFwnChapter(slug: string, chapterPath: string): Promise<NovelChapter> {
  const cleanPath = chapterPath.replace(/^\/+/, '');
  const markdown = await getReaderMarkdown(`${FWN}/novel/${slug}/${cleanPath}`);
  if (!markdown) throw new NovelError('blocked', readerBlockedMessage('Mirror site did not answer just now.'));
  if (/404: Not Found|Page not found/i.test(markdown.slice(0, 500))) {
    throw new NovelError('missing', 'That chapter is not on the mirror yet.');
  }
  const body = markdownBody(markdown);
  const lines = body.split('\n');
  let title = '';
  const paragraphs: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#{1,6}\s+/.test(line)) {
      if (!title) title = line.replace(/^#{1,6}\s+/, '').trim();
      continue;
    }
    if (/^!\[/.test(line) || /^\[.*\]\(.*\)$/.test(line)) continue;
    if (/^\*{3,}$/.test(line) || /^-{3,}$/.test(line)) continue;
    if (MIRROR_WATERMARK.test(line) && line.length < 180) continue;
    const cleaned = cleanMarkdownProse(line);
    if (cleaned) paragraphs.push(cleaned);
  }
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

function parseNfList(markdown: string): NovelSummary[] {
  let body = markdownBody(markdown);
  const stopAt = body.search(/###\s+(?:Search Tips|Genres|Welcome to NovelFull)/i);
  if (stopAt >= 0) body = body.slice(0, stopAt);
  const blocks = body.split(/(?=\[!\[Image \d+:)/);
  const items: NovelSummary[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    const linkMatch = /\(https:\/\/novelfull\.net\/([a-z0-9-]+)\.html(?:\s+"[^"]*")?\)/.exec(block);
    if (!linkMatch) continue;
    const slug = linkMatch[1];
    if (seen.has(slug)) continue;
    seen.add(slug);
    const cover = firstMatch(block, /!\[Image \d+: [^\]]*\]\((https:\/\/novelfull\.net\/uploads\/[^)\s]+)\)/);
    const title =
      firstMatch(block, /###\s+\[([^\]]+)\]\(https:\/\/novelfull\.net\//) ||
      firstMatch(block, /!\[Image \d+: ([^\]]*)\]/) ||
      slug.replace(/-/g, ' ');
    const countRaw = firstMatch(block, /\[(?:Full\s+)?(\d+)\s+Chapters\]/i);
    const genres = Array.from(block.matchAll(/\[([^\]]+)\]\(https:\/\/novelfull\.net\/genre\/[^)]+\)/g))
      .map((m) => m[1])
      .slice(0, 3);
    items.push({
      key: novelKey('nf', slug),
      source: 'nf',
      sourceId: slug,
      slug,
      title: decodeEntities(title),
      author: '',
      coverUrl: cover,
      synopsis: '',
      genres,
      status: /\[Full\s+\d+\s+Chapters\]/i.test(block) ? 'Completed' : 'Ongoing',
      chapterCount: countRaw ? Number(countRaw) : 0,
      updatedAt: 0,
      url: `${NF}/${slug}.html`,
    });
  }
  return items;
}

export async function listNovelFullPopular(): Promise<NovelSummary[]> {
  if (AgentMode.demo) return demoNovels;
  const markdown = await getReaderMarkdown(`${NF}/most-popular`, undefined, 15000);
  return markdown ? parseNfList(markdown).slice(0, 20) : [];
}

export async function searchNovelFull(query: string): Promise<NovelSummary[]> {
  if (AgentMode.demo) return [];
  const markdown = await getReaderMarkdown(`${NF}/search?keyword=${encodeURIComponent(query)}`);
  return markdown ? parseNfList(markdown).slice(0, 16) : [];
}

function parseNfDetail(markdown: string, slug: string): { novel: NovelSummary; pageChapters: NovelChapterRef[] } {
  if (/404 Not Found|Page not found/i.test(markdown.slice(0, 500))) {
    throw new NovelError('missing', 'Story not found on NovelFull.');
  }
  const title = firstMatch(markdown, /^#\s+(.+)$/m) || firstMatch(markdown, /^###\s+(.+)$/m);
  if (!title) throw new NovelError('missing', 'Could not read story page.');
  const cover = firstMatch(markdown, /!\[Image \d+: [^\]]*\]\((https:\/\/novelfull\.net\/uploads\/[^)\s]+)\)/);
  const author = firstMatch(markdown, /\[([^\]]+)\]\(https:\/\/novelfull\.net\/author\//);
  const genres = Array.from(
    markdown.slice(0, 5000).matchAll(/\[([^\]]+)\]\(https:\/\/novelfull\.net\/genre\/[^)]+\)/g),
  )
    .map((m) => m[1])
    .filter((g) => g.length < 30);
  const status = /\[Completed\]/i.test(markdown.slice(0, 5000)) ? 'Completed' : 'Ongoing';
  const summaryMatch = /####\s+SUMMARY([\s\S]*?)(?:\[See all\]|\[Add to Library\]|###\s+6 Latest)/i.exec(markdown);
  const synopsis = summaryMatch ? summaryMatch[1].replace(/\s+/g, ' ').trim() : '';

  const pageChapters: NovelChapterRef[] = [];
  const seen = new Set<string>();
  const chPattern = new RegExp(
    `\\[([^\\]]+)\\]\\(https://novelfull\\.net/(${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/[^)\\s"]+\\.html)`,
    'g',
  );
  for (const m of markdown.matchAll(chPattern)) {
    const chPath = m[2];
    if (seen.has(chPath)) continue;
    seen.add(chPath);
    const chTitle = decodeEntities(m[1]);
    pageChapters.push({ id: chPath, n: parseChapterNumber(chTitle, chPath), title: chTitle });
  }
  pageChapters.sort((a, b) => a.n - b.n);

  return {
    novel: {
      key: novelKey('nf', slug),
      source: 'nf',
      sourceId: slug,
      slug,
      title: decodeEntities(title),
      author,
      coverUrl: cover,
      synopsis,
      genres: [...new Set(genres)].slice(0, 4),
      status,
      chapterCount: pageChapters.length > 0 ? Math.max(...pageChapters.map((c) => Math.ceil(c.n)), pageChapters.length) : 0,
      updatedAt: 0,
      url: `${NF}/${slug}.html`,
    },
    pageChapters,
  };
}

async function getNovelFullBook(slug: string): Promise<NovelSummary> {
  const markdown = await getReaderMarkdown(`${NF}/${slug}.html`);
  if (!markdown) throw new NovelError('blocked', readerBlockedMessage('NovelFull did not answer just now.'));
  return parseNfDetail(markdown, slug).novel;
}

async function fetchNovelFullChapters(slug: string): Promise<NovelChapterRef[]> {
  const html = await getReaderMarkdown(`${NF}/${slug}.html`, undefined, 30000, 'html');
  const novelId = html ? firstMatch(html, /data-novel-id="(\d+)"/) : '';
  if (novelId) {
    const optionHtml = await getReaderMarkdown(`${NF}/ajax-chapter-option?novelId=${novelId}`, undefined, 30000, 'html');
    if (optionHtml) {
      const chapters: NovelChapterRef[] = [];
      const seen = new Set<string>();
      for (const m of optionHtml.matchAll(/<option[^>]*value="([^"]+)"[^>]*>([^<]+)<\/option>/gi)) {
        const chPath = m[1].replace(/^\/+/, '');
        if (!chPath || seen.has(chPath)) continue;
        seen.add(chPath);
        const chTitle = decodeEntities(m[2]);
        chapters.push({ id: chPath, n: parseChapterNumber(chTitle, chPath), title: chTitle });
      }
      if (chapters.length > 0) return chapters;
    }
  }
  const markdown = await getReaderMarkdown(`${NF}/${slug}.html`);
  if (!markdown) throw new NovelError('blocked', readerBlockedMessage('NovelFull did not answer just now.'));
  const { pageChapters } = parseNfDetail(markdown, slug);
  if (pageChapters.length === 0) throw new NovelError('empty', 'No chapters found on NovelFull.');
  return pageChapters;
}

async function fetchNovelFullChapter(slug: string, chapterPath: string): Promise<NovelChapter> {
  const cleanPath = chapterPath.replace(/^\/+/, '');
  const fullPath = cleanPath.startsWith(`${slug}/`) ? cleanPath : `${slug}/${cleanPath}`;
  const markdown = await getReaderMarkdown(`${NF}/${fullPath}`);
  if (!markdown) throw new NovelError('blocked', readerBlockedMessage('NovelFull did not answer just now.'));
  if (/404 Not Found|Page not found/i.test(markdown.slice(0, 500))) {
    throw new NovelError('missing', 'That chapter could not be found.');
  }
  const body = markdownBody(markdown);
  const lines = body.split('\n');
  let title = firstMatch(markdown, /^Title:\s*(.+?)(?:\s*-\s*NovelFull)?$/m);
  const paragraphs: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#{1,6}\s+/.test(line)) {
      if (!title) title = line.replace(/^#{1,6}\s+/, '').trim();
      continue;
    }
    if (/^!\[/.test(line) || /^\[.*\]\(.*\)$/.test(line)) continue;
    if (/^\*{3,}$/.test(line) || /^-{3,}$/.test(line)) continue;
    if (MIRROR_WATERMARK.test(line) && line.length < 180) continue;
    const cleaned = cleanMarkdownProse(line);
    if (cleaned) paragraphs.push(cleaned);
  }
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

export function parseWebNovelBook(markdown: string, bookId: string): NovelSummary {
  if (/Just a moment|403: Forbidden/i.test(markdown.slice(0, 400))) {
    throw new NovelError('blocked', 'WebNovel blocked that page.');
  }
  const title = firstMatch(markdown, /^#\s+(.+)$/m);
  const author = firstMatch(markdown, /\*\*Author:\*\*\s*\[([^\]]+)\]/);
  const cover = firstMatch(markdown, /!\[Image \d+: [^\]]*\]\((https:\/\/book-pic\.webnovel\.com\/[^)\s]+)\)/);
  const countRaw = firstMatch(markdown, /\*\*([\d,.]+)\s+Chapters\*\*/);
  const chapterCount = countRaw ? Number(countRaw.replace(/[,.]/g, '')) : 0;
  const slug = firstMatch(markdown, new RegExp(`\\/book\\/([a-z0-9-]+)_${bookId}`));
  return {
    key: novelKey('wn', bookId),
    source: 'wn',
    sourceId: bookId,
    slug,
    title: title || 'Untitled novel',
    author,
    coverUrl: cover,
    synopsis: '',
    genres: [],
    status: '',
    chapterCount,
    updatedAt: 0,
    url: `${WN}/book/${bookId}`,
  };
}

export async function getWebNovelBook(bookId: string, fallbackSlug = ''): Promise<NovelSummary> {
  const markdown = await getReaderMarkdown(`${WN}/book/${bookId}`);
  if (markdown) {
    try {
      const novel = parseWebNovelBook(markdown, bookId);
      if (novel.title && novel.title !== 'Untitled novel') return novel;
    } catch (e) {
      if (!(e instanceof NovelError) || e.code !== 'blocked') throw e;
    }
  }
  if (fallbackSlug) {
    try {
      return await getNovelFullBook(fallbackSlug);
    } catch {
      return getFwnBook(fallbackSlug);
    }
  }
  throw new NovelError('blocked', readerBlockedMessage('WebNovel did not answer just now.'));
}

export function parseWebNovelCatalog(markdown: string): NovelChapterRef[] {
  // Lines look like: `1. [_1_ **CHAPTER 889**11 months ago](https://… "CHAPTER 889")`
  // Chapter slugs can contain brackets, so read the URL up to the quoted title
  // (or the closing bracket when there is no title) instead of stopping at ")".
  const chapters: NovelChapterRef[] = [];
  const seen = new Set<string>();
  for (const raw of markdown.split('\n')) {
    const line = raw.trim();
    if (!/^\d+\./.test(line)) continue;
    const match = /\[_(\d+)_[^\]]*\]\(([^"]+?)(?:\s+"[^"]*")?\)$/.exec(line);
    if (!match) continue;
    const url = match[2].trim();
    if (!url.startsWith(`${WN}/book/`)) continue;
    const idMatch = /_(\d+)$/.exec(url);
    if (!idMatch) continue;
    const id = idMatch[1];
    if (seen.has(id)) continue;
    seen.add(id);
    const label = /_(\d+)_\s*\*\*(.+?)\*\*/.exec(match[0]);
    const title = label ? decodeEntities(label[2]) : `Chapter ${chapters.length + 1}`;
    chapters.push({ id, n: parseChapterNumber(title, url.split('/').pop() ?? ''), title });
  }
  if (chapters.length === 0) throw new NovelError('empty', 'WebNovel has no chapter list for this story yet.');
  return chapters;
}

export async function fetchWebNovelChapters(bookId: string): Promise<NovelChapterRef[]> {
  const markdown = await getReaderMarkdown(`${WN}/book/${bookId}/catalog`, '.j_catalog_list', 9000);
  if (!markdown) throw new NovelError('blocked', readerBlockedMessage('WebNovel’s chapter list did not load.'));
  return parseWebNovelCatalog(markdown);
}

const WEB_NOVEL_JUNK = [
  'Load failed, please',
  'Weekly Power Status',
  'You may also Like',
  'You may also like',
  'Report story',
  'Add to Library',
];

export function parseWebNovelChapter(markdown: string, bookId: string, id: string): NovelChapter {
  if (/Just a moment|403: Forbidden/i.test(markdown.slice(0, 400))) {
    throw new NovelError('blocked', 'WebNovel blocked that chapter.');
  }
  const body = markdownBody(markdown);
  let cut = body.length;
  for (const marker of WEB_NOVEL_JUNK) {
    const at = body.indexOf(marker);
    if (at >= 0) cut = Math.min(cut, at);
  }
  const lines = body.slice(0, cut).split('\n');
  const paragraphs: string[] = [];
  let title = '';
  let parsedN = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (/^!\[/.test(line) || /^\[.*\]\(.*\)$/.test(line)) continue;
    const chHeading = /^chapter\s+(\d+(?:\.\d+)?)$/i.exec(line);
    if (chHeading) {
      if (!parsedN) parsedN = Number(chHeading[1]);
      continue;
    }
    if (/^_\d+_$/.test(line)) continue;
    if (/^\*\*.+\*\*$/.test(line)) {
      if (!title) title = cleanMarkdownProse(line);
      continue;
    }
    const cleaned = cleanMarkdownProse(line);
    if (cleaned) paragraphs.push(cleaned);
  }
  const joined = paragraphs.join(' ').trim();
  const looksLocked = joined.length < 700 && /unlock|privilege|coin|subscri/i.test(joined);
  if (looksLocked || joined.length < 120) {
    throw new NovelError('paywall', 'This chapter is locked on WebNovel.');
  }
  const n = parsedN || parseChapterNumber(title) || parseChapterNumber(firstMatch(markdown, /^Title:\s*(.+)$/m));
  return {
    id,
    n,
    title,
    paragraphs,
    url: `${WN}/book/${bookId}/${id}`,
  };
}

export async function fetchWebNovelChapter(bookId: string, id: string): Promise<NovelChapter> {
  const markdown = await getReaderMarkdown(`${WN}/book/${bookId}/${id}`);
  if (!markdown) throw new NovelError('blocked', readerBlockedMessage('WebNovel did not answer just now.'));
  return parseWebNovelChapter(markdown, bookId, id);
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
    // WebNovel's catalog often stalls behind Cloudflare; run the mirror lookup
    // alongside it so stories that exist on the mirror open in ~1-3s instead of
    // waiting for a catalog timeout.
    const wnPromise = fetchWebNovelChapters(novel.sourceId);
    const mirrorPromise = fetchMirrorChaptersFor(novel);
    const first = await new Promise<NovelChapterRef[] | null>((resolve) => {
      let settled = false;
      let pending = 2;
      const done = (rows: NovelChapterRef[] | null) => {
        if (settled) return;
        if (rows && rows.length > 0) {
          settled = true;
          resolve(rows);
          return;
        }
        pending -= 1;
        if (pending === 0) resolve(null);
      };
      wnPromise.then(done, () => done(null));
      mirrorPromise.then(done, () => done(null));
    });
    if (first) return first;
    return await wnPromise;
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
      return { ...chapter, n: ref.n || chapter.n, title: chapter.title || ref.title };
    } catch (e) {
      if (!isReaderProxyPaused() && e instanceof NovelError && ref.n > 0) {
        try {
          const fallback = await fetchFwnChapter(slug, `chapter-${ref.n}`);
          return { ...fallback, id: ref.id, n: ref.n, title: fallback.title || ref.title };
        } catch (fallbackErr) {
          if (isReaderProxyPaused()) throw fallbackErr;
          // Rethrow original error below.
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
    return { ...chapter, n: ref.n || chapter.n, title: chapter.title || ref.title };
  }
  if (novel.source === 'fwn') {
    const chapter = await fetchFwnChapter(novel.slug || novel.sourceId, ref.id);
    return { ...chapter, n: ref.n || chapter.n, title: chapter.title || ref.title };
  }
  if (novel.source === 'nf') {
    const slug = novel.slug || novel.sourceId;
    try {
      const chapter = await fetchNovelFullChapter(slug, ref.id);
      return { ...chapter, n: ref.n || chapter.n, title: chapter.title || ref.title };
    } catch (e) {
      if (!isReaderProxyPaused() && e instanceof NovelError && ref.n > 0) {
        try {
          const fallback = await fetchFwnChapter(slug, `chapter-${ref.n}`);
          return { ...fallback, id: ref.id, n: ref.n, title: fallback.title || ref.title };
        } catch (fallbackErr) {
          if (isReaderProxyPaused()) throw fallbackErr;
          // Rethrow original error below.
        }
      }
      throw e;
    }
  }
  if (novel.source === 'wn') {
    try {
      const chapter = await fetchWebNovelChapter(novel.sourceId, ref.id);
      return { ...chapter, n: ref.n || chapter.n, title: chapter.title || ref.title };
    } catch (e) {
      if (e instanceof NovelError && (e.code === 'paywall' || e.code === 'blocked') && ref.n > 0) {
        for (const slug of mirrorSlugs(novel)) {
          try {
            const chapter = await fetchFwnChapter(slug, `chapter-${ref.n}`);
            return { ...chapter, id: ref.id, n: ref.n, title: chapter.title || ref.title };
          } catch {
            continue;
          }
        }
      }
      throw e;
    }
  }
  const chapter = await fetchDdlChapter(ref.id);
  return { ...chapter, n: ref.n || chapter.n, title: ref.title || chapter.title };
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
