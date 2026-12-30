import type { DocumentData, DocumentSnapshot, QueryDocumentSnapshot, QuerySnapshot, Timestamp } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { auth, loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { Prefs } from '../../core/system/prefs';
import { fetchBounded, getIdTokenBounded } from '../../core/utils/abortTimeout';
import { EDGE_WORKER_BASE, fetchEdgeWithFallback } from '../../core/network/edgeProxy';
import { clearOnLogout, logoutEpochNow, serialiseByKey, setBoundedCache } from '../../core/utils/boundedCache';
import { timestampMillis } from '../../core/utils/timestamp';
import { Changes, just, lazySource, snapshots, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';
import {
  buildReadCandidates,
  isKhent,
  type BookItem,
  type BookSearchResult,
  type OurBooksItem,
} from './bookTypes';
import { FALLBACK_BOOKS } from './fallbackCatalog';
import type { ReaderBookmark, ReaderHighlight, ReaderProgress } from './readerPrefs';

const CATALOG_PROXY = 'https://us-central1-everglow-1c6db.cloudfunctions.net/proxyCatalog';
const BOOK_TEXT_PROXY = 'https://everglow-1c6db.web.app/api/proxyBookText';
const GUTENDEX_PAGE_SIZE = 32;

let lastCatalogFailure = 0;
/** True when a catalogue call failed recently, so an empty result can show a retry instead of "no results". */
export const catalogFailedRecently = (withinMs = 20000): boolean => Date.now() - lastCatalogFailure < withinMs;
export const catalogFailureAt = (): number => lastCatalogFailure;

async function catalogGet(source: 'openlibrary' | 'gutendex' | 'archive', path: string, params?: Record<string, string>): Promise<Record<string, unknown> | null> {
  const user = auth.currentUser;
  const rawQuery = params && Object.keys(params).length ? `?${new URLSearchParams(params).toString()}` : '';
  const qs = new URLSearchParams({ base: source, path: `${path}${rawQuery}` }).toString();
  const url = `${CATALOG_PROXY}?${qs}`;
  const edgeUrl = `${EDGE_WORKER_BASE}/proxyCatalog?${qs}`;
  try {
    const token = await getIdTokenBounded(user);
    const headers: Record<string, string> = { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const resp = await fetchEdgeWithFallback(`proxyCatalog:${source}`, edgeUrl, url, { headers }, 12000);
    if (!resp.ok) {
      lastCatalogFailure = Date.now();
      return null;
    }
    const data = (await resp.json()) as Record<string, unknown>;
    lastCatalogFailure = 0;
    return data;
  } catch (e) {
    Logger.w(`Catalog proxy failed (${source}/${path}): ${String(e)}`);
    lastCatalogFailure = Date.now();
    return null;
  }
}

const BASE_SEARCH_RESULT: BookSearchResult = {
  title: '',
  author: '',
  coverUrl: '',
  year: '',
  language: '',
  publisher: '',
  pageCount: 0,
  filetype: '',
  description: '',
  subjects: [],
  isbn: '',
  isbn13: '',
  categories: [],
  sourceLabel: '',
  workKey: '',
  iaId: '',
  gutenbergId: 0,
  downloadUrls: {},
  readCandidates: [],
};

function bookDocFields(item: BookItem) {
  return {
    workKey: item.workKey,
    editionKey: item.editionKey,
    iaId: item.iaId,
    title: item.title,
    author: item.author,
    coverUrl: item.coverUrl,
    year: item.year,
    publisher: item.publisher,
    isbn: item.isbn,
    pageCount: item.pageCount,
    subjects: item.subjects,
    readSourceUrl: item.readSourceUrl,
    readSourceLabel: item.readSourceLabel,
  };
}

const GUTENDEX_LANG: Record<string, string> = { eng: 'en', spa: 'es', fre: 'fr', ger: 'de', chi: 'zh', jpn: 'ja' };

function mapOlDoc(d: Record<string, unknown>): BookSearchResult {
  const workKey = String(d.key ?? '');
  const title = String(d.title ?? '');
  const authors = Array.isArray(d.author_name) ? d.author_name.map(String) : [];
  const coverId = typeof d.cover_i === 'number' ? d.cover_i : 0;
  const coverOlid = typeof d.cover_edition_key === 'string' ? d.cover_edition_key : '';
  const coverUrl =
    coverId > 0
      ? `https://covers.openlibrary.org/b/id/${coverId}-M.jpg`
      : coverOlid
        ? `https://covers.openlibrary.org/b/olid/${coverOlid}-M.jpg`
        : '';
  const yr = Number(d.first_publish_year ?? 0);
  const year = yr >= 1400 && yr <= new Date().getFullYear() + 1 ? String(yr) : '';
  const iaList = Array.isArray(d.ia) ? d.ia.map(String) : [];
  const iaId = iaList[0] ?? '';
  const subjects = Array.isArray(d.subject) ? d.subject.slice(0, 8).map(String) : [];
  const pubs = Array.isArray(d.publisher) ? d.publisher.map(String) : [];
  const isbns = Array.isArray(d.isbn) ? d.isbn.map(String) : [];
  const langs = Array.isArray(d.language) ? d.language.map(String) : [];
  const ratingAvg = Number(d.ratings_average ?? 0);
  const ratingsCount = Number(d.ratings_count ?? 0);
  return {
    rating: ratingAvg > 0 ? ratingAvg : undefined,
    ratingsCount: ratingsCount > 0 ? ratingsCount : undefined,
    title,
    author: (() => {
      const raw = authors[0] ?? '';
      const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
      return parts.length === 2 ? `${parts[1]} ${parts[0]}` : raw;
    })(),
    coverUrl,
    year,
    language: langs[0] ?? '',
    publisher: pubs[0] ?? '',
    pageCount: 0,
    filetype: '',
    description: '',
    subjects,
    isbn: isbns[0] ?? '',
    isbn13: isbns.find((x) => x.length === 13) ?? '',
    categories: subjects.slice(0, 3),
    sourceLabel: iaId.startsWith('pg') ? 'Project Gutenberg' : iaId ? 'Internet Archive' : 'Open Library',
    workKey,
    iaId,
    gutenbergId: 0,
    downloadUrls: {},
    readCandidates: buildReadCandidates({ readSourceUrl: '', iaId, workKey }),
  };
}

function safeHttpUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : '';
}

function formatUrl(formats: Record<string, string>, prefix: string): string {
  const keys = Object.keys(formats).filter((key) => key.toLowerCase().startsWith(prefix));
  const key = keys.find((k) => /utf-8/i.test(k)) ?? keys[0];
  return key ? safeHttpUrl(formats[key]) : '';
}

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function matchesAllTokens(field: string, filter: string): boolean {
  const needed = normalizeSearchText(filter).split(' ').filter(Boolean);
  if (needed.length === 0) return true;
  const have = normalizeSearchText(field).split(' ').filter(Boolean);
  return needed.every((token) => have.some((word) => word.startsWith(token)));
}

function mapGutendexBook(b: Record<string, unknown>): BookSearchResult {
  const id = Number(b.id ?? 0);
  const title = String(b.title ?? '');
  const authors = Array.isArray(b.authors) ? (b.authors as { name?: string }[]).map((a) => String(a.name ?? '')).filter(Boolean) : [];
  const formats = (b.formats as Record<string, string> | undefined) ?? {};
  const coverUrl = safeHttpUrl(formats['image/jpeg']);
  const downloadUrls: Record<string, string> = {};
  const epub = safeHttpUrl(formats['application/epub+zip']);
  if (epub) downloadUrls.epub = epub;
  const txt = formatUrl(formats, 'text/plain');
  if (txt) downloadUrls.txt = txt;
  const html = formatUrl(formats, 'text/html');
  if (html) downloadUrls.html = html;
  const subjects = Array.isArray(b.subjects)
    ? b.subjects.map((x) => String(x).replace(/\s*--\s*/g, ' · ')).filter((x) => x.trim() !== '').slice(0, 8)
    : [];
  const downloads = Number(b.download_count ?? 0);
  const summaries = Array.isArray(b.summaries) ? b.summaries.map(String).filter((x) => x.trim() !== '') : [];
  const rawAuthor = authors[0] ?? '';
  const authorParts = rawAuthor.split(',').map((s) => s.trim()).filter(Boolean);
  const author = authorParts.length === 2 ? `${authorParts[1]} ${authorParts[0]}` : rawAuthor;
  const workKey = id > 0 ? `pg:${id}` : '';
  const iaId = id > 0 ? `pg${id}` : '';
  return {
    ratingCount: downloads > 0 ? downloads : undefined,
    title,
    author,
    coverUrl,
    year: '',
    language: Array.isArray(b.languages) ? String(b.languages[0] ?? '') : '',
    publisher: 'Project Gutenberg',
    pageCount: 0,
    filetype: downloadUrls.epub ? 'epub' : downloadUrls.txt ? 'txt' : downloadUrls.html ? 'html' : '',
    description: summaries[0] ?? '',
    subjects,
    isbn: '',
    isbn13: '',
    categories: subjects.slice(0, 3),
    sourceLabel: 'Project Gutenberg',
    workKey,
    iaId,
    gutenbergId: id,
    downloadUrls,
    readCandidates: buildReadCandidates({ readSourceUrl: txt ?? '', iaId, workKey }),
  };
}

function demoBooks(limitCount: number): BookSearchResult[] {
  const docs = [
    { key: '/works/demo0', title: 'Frankenstein', author_name: ['Mary Shelley'], first_publish_year: 1818, ia: ['pg84'], subject: ['Gothic'] },
    { key: '/works/demo1', title: 'The Night Garden', author_name: ['A. Lane'], first_publish_year: 2019, ia: ['demo1'], subject: ['Fantasy', 'Adventure'] },
    { key: '/works/demo2', title: 'Letters to Tomorrow', author_name: ['M. Rivera'], first_publish_year: 2021, ia: ['demo2'], subject: ['Romance', 'Literary Fiction'] },
    { key: '/works/demo3', title: 'The Quiet Observatory', author_name: ['S. Okafor'], first_publish_year: 2020, ia: ['demo3'], subject: ['Science Fiction'] },
    { key: '/works/demo4', title: 'A Map of Small Things', author_name: ['J. Bell'], first_publish_year: 2018, ia: ['demo4'], subject: ['Memoir'] },
    { key: '/works/demo5', title: 'Winter Light', author_name: ['K. Adeyemi'], first_publish_year: 2022, ia: ['demo5'], subject: ['Mystery'] },
  ];
  const blurbs: Record<string, string> = {
    '/works/demo0': 'A young scientist discovers the cost of playing God, in a story that still haunts readers two centuries later.',
    '/works/demo1': 'A quiet novel about grief, greenhouses, and the people who grow things back from nothing.',
    '/works/demo2': 'Letters sent into the future carry a love that refuses to be left behind.',
    '/works/demo3': 'At the edge of the known sky, an observatory keeper listens for something that should not exist.',
    '/works/demo4': 'A tender map of ordinary things, and the lives tucked quietly inside them.',
    '/works/demo5': 'When the snows arrive, a small town remembers what it tried to forget.',
  };
  return docs.slice(0, limitCount).map((d) => ({ ...mapOlDoc(d), description: blurbs[d.key] ?? '' }));
}

/**
 * Fetch a window from Gutendex (Project Gutenberg's catalog). Gutendex pages
 * are 32 books, so windows that cross a page boundary fetch the needed pages
 * and slice locally. `mime_type=text/plain` keeps every returned book
 * readable in the in-app reader.
 */
async function fetchGutendexBooks(
  params: Record<string, string>,
  offset = 0,
  limitCount = 12,
): Promise<{ results: BookSearchResult[]; total: number }> {
  const start = Math.max(0, offset);
  const count = Math.max(1, limitCount);
  const end = start + count;
  const firstPage = Math.floor(start / GUTENDEX_PAGE_SIZE) + 1;
  const lastPage = Math.floor((end - 1) / GUTENDEX_PAGE_SIZE) + 1;
  const collected: BookSearchResult[] = [];
  let total = 0;
  for (let page = firstPage; page <= lastPage; page++) {
    const data = await catalogGet('gutendex', 'books', { mime_type: 'text/plain', ...params, page: String(page) });
    if (!data) break;
    total = Number(data.count ?? total);
    if (!Array.isArray(data.results)) break;
    collected.push(
      ...(data.results as Record<string, unknown>[])
        .map(mapGutendexBook)
        .filter((x) => x.title !== '' && x.workKey !== ''),
    );
    if (page * GUTENDEX_PAGE_SIZE >= total) break;
  }
  const skip = start - (firstPage - 1) * GUTENDEX_PAGE_SIZE;
  return { results: collected.slice(skip, skip + count), total };
}

function fallbackForSubject(subject: string): BookSearchResult[] {
  const needle = subject.toLowerCase();
  return FALLBACK_BOOKS.filter((b) => b.subjects.some((s) => s.toLowerCase().includes(needle) || needle.includes(s.toLowerCase())));
}

function fallbackSearch(
  query: string,
  opts: { filetype?: string; language?: string; title?: string; author?: string } | undefined,
): BookSearchResult[] {
  const format = opts?.filetype?.toLowerCase() ?? '';
  const lang = opts?.language ? GUTENDEX_LANG[opts.language] : undefined;
  if (lang && lang !== 'en') return [];
  const tokens = normalizeSearchText(query).split(' ').filter(Boolean);
  const title = opts?.title?.trim() ?? '';
  const author = opts?.author?.trim() ?? '';
  return FALLBACK_BOOKS.filter((b) => {
    if (format && !b.downloadUrls[format]) return false;
    if (title && !matchesAllTokens(b.title, title)) return false;
    if (author && !matchesAllTokens(b.author, author)) return false;
    const haystack = normalizeSearchText(`${b.title} ${b.author} ${b.subjects.join(' ')}`).split(' ').filter(Boolean);
    return tokens.every((token) => haystack.some((word) => word.startsWith(token)));
  });
}

// Most downloaded public-domain books from Project Gutenberg.
export async function fetchPopularBooks(limitCount = 12, offset = 0): Promise<BookSearchResult[]> {
  if (AgentMode.demo) return demoBooks(limitCount + offset).slice(offset);
  const { results } = await fetchGutendexBooks({ sort: 'popular' }, offset, limitCount);
  if (results.length === 0) return FALLBACK_BOOKS.slice(offset, offset + limitCount);
  return results;
}

// Newest additions to Project Gutenberg's public-domain catalog.
export async function fetchRecentBooks(limitCount = 12, offset = 0): Promise<BookSearchResult[]> {
  if (AgentMode.demo) return demoBooks(limitCount + offset).slice(offset);
  const { results } = await fetchGutendexBooks({ sort: 'descending' }, offset, limitCount);
  if (results.length === 0) return FALLBACK_BOOKS.slice().reverse().slice(offset, offset + limitCount);
  return results;
}

export async function fetchBooksBySubject(subject: string, limitCount = 24, offset = 0): Promise<BookSearchResult[]> {
  const topic = subject.split(' · ')[0].trim();
  if (!topic) return [];
  const { results } = await fetchGutendexBooks({ topic, sort: 'popular' }, offset, limitCount);
  if (results.length > 0) return results;
  return fallbackForSubject(topic).slice(offset, offset + limitCount);
}

const SEARCH_FORMATS = new Set(['epub', 'txt', 'html']);
const MAX_SEARCH_WINDOWS = 8;

export async function searchBooksCatalog(
  queryText: string,
  opts?: { filetype?: string; language?: string; title?: string; author?: string; offset?: number; limit?: number; sort?: 'relevant' | 'popular' | 'newest' },
): Promise<{ results: BookSearchResult[]; total: number }> {
  const q = queryText.trim();
  if (!q) return { results: [], total: 0 };
  if (AgentMode.demo) {
    const list = demoBooks(30).filter((r) => r.title.toLowerCase().includes(q.toLowerCase()) || r.author.toLowerCase().includes(q.toLowerCase()));
    return { results: list, total: list.length };
  }
  const format = opts?.filetype?.toLowerCase() ?? '';
  if (format && !SEARCH_FORMATS.has(format)) return { results: [], total: 0 };
  const lim = opts?.limit ?? 30;
  const off = opts?.offset ?? 0;
  const lang = opts?.language ? GUTENDEX_LANG[opts.language] : undefined;
  const params: Record<string, string> = {
    search: [q, opts?.title, opts?.author].map((part) => part?.trim() ?? '').filter(Boolean).join(' '),
    sort: opts?.sort === 'newest' ? 'descending' : 'popular',
    ...(lang ? { languages: lang } : {}),
  };
  const title = opts?.title?.trim() ?? '';
  const author = opts?.author?.trim() ?? '';
  const matches = (r: BookSearchResult) => {
    if (format && !r.downloadUrls[format]) return false;
    if (title && !matchesAllTokens(r.title, title)) return false;
    if (author && !matchesAllTokens(r.author, author)) return false;
    return true;
  };
  const windowSize = Math.max(lim, GUTENDEX_PAGE_SIZE);
  const collected: BookSearchResult[] = [];
  let cursor = off;
  let total = 0;
  let catalogReturned = false;
  for (let window = 0; window < MAX_SEARCH_WINDOWS && collected.length < lim; window++) {
    const page = await fetchGutendexBooks(params, cursor, windowSize);
    if (cursor === off) total = page.total;
    if (page.results.length === 0) break;
    catalogReturned = true;
    for (const r of page.results) {
      if (!matches(r)) continue;
      collected.push(r);
      if (collected.length >= lim) break;
    }
    cursor += page.results.length;
    if (page.total <= 0 || cursor >= page.total) break;
  }
  if (!catalogReturned) {
    const fallback = fallbackSearch(q, opts);
    return { results: fallback.slice(off, off + lim), total: fallback.length };
  }
  return { results: collected, total };
}

/** Resolve a workKey from a deep link (e.g. /books/detail?workKey=pg:84) without router state. */
export async function resolveBookByWorkKey(workKey: string): Promise<BookSearchResult | null> {
  if (!workKey) return null;
  if (workKey.startsWith('pg:')) {
    const id = workKey.slice(3);
    const data = await catalogGet('gutendex', `books/${id}`);
    if (data) return mapGutendexBook(data);
    return FALLBACK_BOOKS.find((b) => b.gutenbergId === Number(id)) ?? null;
  }
  if (workKey.startsWith('/works/')) {
    const data = await catalogGet('openlibrary', `${workKey.slice(1)}.json`);
    if (!data) return null;
    const coverId = Array.isArray(data.covers) ? Number(data.covers[0]) : 0;
    const desc = data.description;
    const subjects = Array.isArray(data.subjects) ? data.subjects.map(String).slice(0, 8) : [];
    const yr = Number(data.first_publish_year ?? 0);
    return {
      ...BASE_SEARCH_RESULT,
      title: String(data.title ?? ''),
      coverUrl: coverId > 0 ? `https://covers.openlibrary.org/b/id/${coverId}-M.jpg` : '',
      year: yr >= 1400 && yr <= new Date().getFullYear() + 1 ? String(yr) : '',
      description: typeof desc === 'string' ? desc : String((desc as Record<string, unknown> | undefined)?.value ?? ''),
      subjects,
      categories: subjects.slice(0, 3),
      sourceLabel: 'Open Library',
      workKey,
    };
  }
  if (workKey.startsWith('ia:')) {
    const id = workKey.slice(3);
    const data = await catalogGet('archive', `metadata/${id}`);
    if (!data) return null;
    const meta = (data.metadata as Record<string, unknown> | undefined) ?? {};
    return {
      ...BASE_SEARCH_RESULT,
      title: String(meta.title ?? id),
      author: String(meta.creator ?? ''),
      year: String(meta.year ?? ''),
      publisher: String(meta.publisher ?? ''),
      description: String(meta.description ?? ''),
      sourceLabel: 'Internet Archive',
      workKey,
      iaId: id,
      readCandidates: buildReadCandidates({ readSourceUrl: '', iaId: id, workKey }),
    };
  }
  return null;
}

export async function fetchBookDetails(result: BookSearchResult): Promise<BookSearchResult> {
  if (result.workKey.startsWith('/works/')) {
    const clean = result.workKey.slice(1);
    const work = await catalogGet('openlibrary', `${clean}.json`);
    if (work) {
      const descRaw = work.description;
      const description =
        typeof descRaw === 'string'
          ? descRaw
          : typeof (descRaw as Record<string, unknown> | undefined)?.value === 'string'
            ? String((descRaw as Record<string, unknown>).value)
            : result.description;
      const subjects = Array.isArray(work.subjects) ? work.subjects.map(String).slice(0, 10) : result.subjects;
      return { ...result, description, subjects };
    }
  }
  if (result.iaId && !result.iaId.startsWith('pg')) {
    const meta = await catalogGet('archive', `metadata/${result.iaId}`);
    if (meta) {
      const m = (meta.metadata as Record<string, unknown> | undefined) ?? {};
      const files = Array.isArray(meta.files) ? (meta.files as Record<string, unknown>[]) : [];
      const downloadUrls: Record<string, string> = { ...result.downloadUrls };
      for (const f of files) {
        const name = String(f.name ?? '');
        const ext = name.split('.').pop()?.toLowerCase() ?? '';
        if (['epub', 'pdf', 'txt'].includes(ext) && !downloadUrls[ext]) {
          downloadUrls[ext] = `https://archive.org/download/${result.iaId}/${encodeURIComponent(name)}`;
        }
      }
      return {
        ...result,
        description: String(m.description ?? result.description),
        publisher: String(m.publisher ?? result.publisher),
        downloadUrls,
      };
    }
  }
  return result;
}

const BOOK_TEXT_CACHE_NAME = 'everglow-book-text-v1';
const bookTextMemoryCache = new Map<string, string>();
const BOOK_TEXT_MEM_MAX = 4;
clearOnLogout(bookTextMemoryCache);

async function writeBookTextCache(url: string, text: string): Promise<void> {
  setBoundedCache(bookTextMemoryCache, url, text, BOOK_TEXT_MEM_MAX);
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(BOOK_TEXT_CACHE_NAME);
    const key = new Request(`https://book-cache.local/${encodeURIComponent(url)}`);
    await cache.put(key, new Response(text, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
    const keys = await cache.keys();
    if (keys.length > 12) {
      for (const old of keys.slice(0, keys.length - 12)) {
        await cache.delete(old);
      }
    }
  } catch {
    // Cache Storage unavailable (e.g. private browsing).
  }
}

async function readBookTextCache(url: string): Promise<string | null> {
  const mem = bookTextMemoryCache.get(url);
  if (mem) return mem;
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(BOOK_TEXT_CACHE_NAME);
      const match = await cache.match(new Request(`https://book-cache.local/${encodeURIComponent(url)}`));
      if (match) {
        const text = await match.text();
        if (text) {
          setBoundedCache(bookTextMemoryCache, url, text, BOOK_TEXT_MEM_MAX);
          return text;
        }
      }
    } catch {
      // ignore
    }
  }
  const legacy = Prefs.get(`book_text::${url}`);
  if (legacy && typeof legacy === 'object' && typeof (legacy as { text?: unknown }).text === 'string') {
    const text = (legacy as { text: string }).text;
    setBoundedCache(bookTextMemoryCache, url, text, BOOK_TEXT_MEM_MAX);
    return text;
  }
  return null;
}

export async function fetchBookText(candidates: string[]): Promise<{ text: string; usedUrl: string; error?: string }> {
  if (!candidates.length) return { text: '', usedUrl: '', error: 'No read source URLs available.' };
  if (AgentMode.demo) {
    const demoText = [
      '*** START OF THE PROJECT GUTENBERG EBOOK FRANKENSTEIN ***',
      '',
      'CHAPTER I',
      'You will rejoice to hear that no disaster has accompanied the commencement of an enterprise which you have regarded with such evil forebodings.',
      '',
      'I arrived here yesterday, and my first task is to assure my dear sister of my welfare and increasing confidence in the success of my undertaking.',
      '',
      'CHAPTER II',
      'I am already far north of London, and as I walk in the streets of Petersburgh, I feel a cold northern breeze play upon my cheeks, which braces my nerves and fills me with delight.',
      '',
      'Do you understand this feeling? This breeze, which has travelled from the regions towards which I am advancing, gives me a foretaste of those icy climes.',
      '',
      '*** END OF THE PROJECT GUTENBERG EBOOK FRANKENSTEIN ***',
    ].join('\n');
    return { text: demoText, usedUrl: 'demo://frankenstein' };
  }
  for (const url of candidates) {
    const cached = await readBookTextCache(url);
    if (cached) {
      return { text: cached, usedUrl: url };
    }
  }
  try {
    const token = (await getIdTokenBounded(auth.currentUser)) ?? '';
    const parts: string[] = [];
    let offset = 0;
    let usedUrl = '';
    let expectedLength = 0;
    let complete = false;
    while (true) {
      // Split header/body budgets: 48s to headers, then an idle deadline for
      // the book body — a slow-but-valid full text must not be discarded.
      const resp = await fetchBounded(
        BOOK_TEXT_PROXY,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            urls: offset > 0 && usedUrl ? [usedUrl] : candidates,
            ...(offset > 0 ? { offset } : {}),
          }),
        },
        48000,
      );
      if (!resp.ok) break;
      const data = (await resp.json()) as {
        text?: string;
        usedUrl?: string;
        error?: string;
        nextOffset?: number;
        length?: number;
      };
      if (!data.text) {
        if (parts.length === 0) return { text: '', usedUrl: '', error: data.error || 'Proxy returned empty response.' };
        break;
      }
      if (offset === 0) {
        usedUrl = data.usedUrl ?? candidates[0];
        if (typeof data.length === 'number' && data.length > 0) expectedLength = data.length;
      } else if (data.usedUrl && data.usedUrl !== usedUrl) {
        break;
      }
      parts.push(data.text);
      const next = typeof data.nextOffset === 'number' && data.nextOffset > offset ? data.nextOffset : 0;
      if (!next) {
        complete = true;
        break;
      }
      offset = next;
    }
    if (!complete) return { text: '', usedUrl: '', error: 'We couldn’t load the complete book right now.' };
    const fullText = parts.join('');
    if (expectedLength > 0 && fullText.length !== expectedLength) {
      return { text: '', usedUrl: '', error: 'We couldn’t load the complete book right now.' };
    }
    void writeBookTextCache(usedUrl || candidates[0], fullText);
    return { text: fullText, usedUrl };
  } catch (e) {
    Logger.w(`proxyBookText failed: ${String(e)}`);
  }
  return { text: '', usedUrl: '', error: 'We couldn’t load the text right now.' };
}

// ---------- User Book Library & Our Books (Firestore + Agent Mode) ----------

const demoReadlist = new Map<string, BookItem[]>();
const demoFavorites = new Map<string, BookItem[]>();
const demoDownloads = new Map<string, BookItem[]>();
const demoBookChanges = new Changes<number>(() => Date.now());

let demoOurBooks: OurBooksItem[] = [
  {
    id: 'demo_book',
    workKey: '/works/demo',
    editionKey: '',
    iaId: '',
    title: 'A fictional reading adventure',
    author: '',
    coverUrl: '',
    year: '',
    subjects: [],
    addedBy: 'khentsgdz',
    addedAt: new Date(2026, 1, 14),
  },
];
const demoOurBooksChanges = new Changes<OurBooksItem[]>(() => [...demoOurBooks]);

function bookFromDoc(data: Record<string, unknown>, id: string): BookItem {
  const ts = data.addedAt as Timestamp | undefined;
  return {
    id,
    workKey: String(data.workKey ?? ''),
    editionKey: String(data.editionKey ?? ''),
    iaId: String(data.iaId ?? ''),
    title: String(data.title ?? ''),
    author: String(data.author ?? ''),
    coverUrl: String(data.coverUrl ?? ''),
    year: String(data.year ?? ''),
    publisher: String(data.publisher ?? ''),
    isbn: String(data.isbn ?? ''),
    pageCount: Number(data.pageCount ?? 0) || 0,
    subjects: Array.isArray(data.subjects) ? data.subjects.map(String) : [],
    status: String(data.status ?? ''),
    userName: String(data.userName ?? ''),
    addedAt: ts?.toDate ? ts.toDate() : new Date(),
    readSourceUrl: String(data.readSourceUrl ?? ''),
    readSourceLabel: String(data.readSourceLabel ?? ''),
  };
}

function watchUserBookCol(colName: string, userName: string, demoStore: Map<string, BookItem[]>, max = 500): Source<BookItem[]> {
  if (!userName) {
    return (l) => {
      queueMicrotask(() => l.data([]));
      return () => {};
    };
  }
  if (AgentMode.demo) {
    return (l) =>
      demoBookChanges.source({
        data: () => l.data(demoStore.get(userName) ?? []),
      });
  }
  return lazySource(async () => {
    const { db, fs } = await loadFirestore();
    // ci:dynamic-collection read_list/book_favorites/book_download_history (call sites below)
    const q = fs.query(fs.collection(db, colName), fs.where('userName', '==', userName), fs.orderBy('addedAt', 'desc'), fs.limit(max));
    return withFirestoreTimeout(
      snapshots<QuerySnapshot<DocumentData>, BookItem[]>(
        (next, err) => fs.onSnapshot(q, next, err),
        (s) => s.docs.map((d) => bookFromDoc(d.data(), d.id)).sort((a, b) => b.addedAt.getTime() - a.addedAt.getTime()),
      ),
      { label: `${colName}-${userName}` },
    );
  });
}

// Live first page is 100 (was 500): the Books page pages older entries with
// fetchOlderUserBooks instead of syncing the whole shelf on every open.
export const watchReadList = (u: string) => watchUserBookCol('read_list', u, demoReadlist, 100);
export const watchBookFavorites = (u: string) => watchUserBookCol('book_favorites', u, demoFavorites, 100);

/**
 * Point lookup by workKey — the capped live streams above must not double
 * as the saved-state oracle on detail pages (a book past the newest 100
 * would read as unsaved). Mirrors the save-path lookup shape.
 */
export async function findUserBookByWorkKey(
  colName: 'read_list' | 'book_favorites',
  userName: string,
  workKey: string,
): Promise<BookItem | null> {
  if (!userName || !workKey) return null;
  if (AgentMode.demo) {
    const store = colName === 'read_list' ? demoReadlist : demoFavorites;
    return (store.get(userName) ?? []).find((b) => b.workKey === workKey) ?? null;
  }
  const { db, fs } = await loadFirestore();
  // ci:dynamic-collection read_list/book_favorites (colName union above)
  const snap = await withGetTimeout(
    fs.getDocs(
      fs.query(
        fs.collection(db, colName),
        fs.where('workKey', '==', workKey),
        fs.where('userName', '==', userName),
        fs.limit(1),
      ),
    ),
    'book point lookup',
  );
  const doc = snap.docs[0];
  return doc ? bookFromDoc(doc.data(), doc.id) : null;
}
// Download history is append-only and grows without bound; the Books page
// only shows recent entries, so cap the live stream at 100 instead of 500.
export const watchBookDownloads = (u: string) => watchUserBookCol('book_download_history', u, demoDownloads, 100);

/**
 * One older page past the live first page, journal-style: window on the
 * boundary timestamp, then startAfter the last boundary doc so
 * same-millisecond neighbours are not skipped.
 */
export async function fetchOlderUserBooks(
  colName: 'read_list' | 'book_favorites' | 'book_download_history',
  userName: string,
  after: Date,
  max = 100,
): Promise<{ items: BookItem[]; nextCursor: Date | null }> {
  if (!userName) return { items: [], nextCursor: null };
  if (AgentMode.demo) return { items: [], nextCursor: null };
  const { db, fs } = await loadFirestore();
  // ci:dynamic-collection read_list/book_favorites/book_download_history (colName union above)
  const base = () =>
    fs.query(
      fs.collection(db, colName),
      fs.where('userName', '==', userName),
      fs.orderBy('addedAt', 'desc'),
    );
  const boundaryTs = fs.Timestamp.fromDate(after);
  const windowSnap = await withGetTimeout(
    fs.getDocs(fs.query(base(), fs.where('addedAt', '==', boundaryTs), fs.limit(50))),
    'books older boundary',
  );
  const boundary = windowSnap.docs[windowSnap.docs.length - 1];
  const snap = boundary
    ? await withGetTimeout(fs.getDocs(fs.query(base(), fs.startAfter(boundary), fs.limit(max))), 'books older page')
    : await withGetTimeout(
        fs.getDocs(fs.query(base(), fs.startAfter(boundaryTs), fs.limit(max))),
        'books older page',
      );
  const items = snap.docs.map((d) => bookFromDoc(d.data(), d.id));
  const last = items[items.length - 1];
  return { items, nextCursor: items.length < max || !last ? null : last.addedAt };
}

export interface SyncedReaderState {
  progress: ReaderProgress | null;
  bookmarks: ReaderBookmark[];
  highlights: ReaderHighlight[];
  updatedAt: number;
}

const EMPTY_READER_STATE: SyncedReaderState = { progress: null, bookmarks: [], highlights: [], updatedAt: 0 };
const READER_STATE_COL = 'reader_state';
const readerStateId = (userName: string, workKey: string) => `${encodeURIComponent(userName)}__${encodeURIComponent(workKey)}`;

function mapReaderState(data: Record<string, unknown> | undefined): SyncedReaderState {
  if (!data) return EMPTY_READER_STATE;
  const rawProgress = data.progress as ReaderProgress | undefined;
  return {
    progress: rawProgress ? { ...rawProgress, updatedAt: timestampMillis(rawProgress.updatedAt) } : null,
    bookmarks: Array.isArray(data.bookmarks) ? (data.bookmarks as ReaderBookmark[]) : [],
    highlights: Array.isArray(data.highlights) ? (data.highlights as ReaderHighlight[]) : [],
    updatedAt: timestampMillis(data.updatedAt),
  };
}

/** Reading position and marks follow the couple across phone and tablet. */
export function watchReaderState(userName: string, workKey: string): Source<SyncedReaderState> {
  if (!userName || !workKey || AgentMode.demo) return just(EMPTY_READER_STATE);
  return lazySource(async () => {
    const { db, fs } = await loadFirestore();
    return withFirestoreTimeout(
      (l) =>
        fs.onSnapshot(
          fs.doc(db, READER_STATE_COL, readerStateId(userName, workKey)),
          (snap) => l.data(mapReaderState(snap.data())),
          (e) => l.error?.(e),
        ),
      { label: 'reader-state' },
    );
  });
}

/** A single goal shared by both partners, stored for the couple rather than per device. */
export function watchCoupleGoal(): Source<number> {
  if (AgentMode.demo) return just(12);
  return lazySource(async () => {
    const { db, fs } = await loadFirestore();
    return withFirestoreTimeout(
      snapshots<DocumentSnapshot, number>(
        (next, err) => fs.onSnapshot(fs.doc(db, 'couple_prefs', 'main'), next, err),
        (s) => {
          const value = Number(s.data()?.goal ?? 12);
          return Number.isFinite(value) && value > 0 ? value : 12;
        },
      ),
      { label: 'couple-goal' },
    );
  });
}

export async function saveCoupleGoal(goal: number): Promise<void> {
  if (AgentMode.demo) return;
  try {
    const { db, fs } = await loadFirestore();
    await withGetTimeout(fs.setDoc(fs.doc(db, 'couple_prefs', 'main'), { goal }, { merge: true }), 'couple goal save', 15_000, true);
  } catch (e) {
    Logger.w(`saveCoupleGoal failed: ${String(e)}`);
    throw e;
  }
}

/** Recent reading states, newest first — feeds Home's Continue Reading.
 * Bounded paging: fetch pages newest-first until `limitCount` book
 * progresses are collected (or 3 pages), so manga docs sharing this
 * collection cannot crowd book progress out of the list; then keep the
 * merged window live with one listener on the first page. */
export function watchAllReaderProgress(limitCount = 20, userName?: string): Source<ReaderProgress[]> {
  if (AgentMode.demo) return just([]);
  return lazySource(async () => {
    const { db, fs } = await loadFirestore();
    // Manga reader docs share this collection but carry no book `progress`
    // (no progress.title/workKey), so the shape filter already drops them —
    // intentionally NOT coupled to manga's internal `kind` strings
    // (kind: 'manga_reader_*'): a manga rename would silently break book
    // filtering here.
    const PAGE_SIZE = Math.max(10, limitCount * 2);
    const MAX_PAGES = 3;
    const baseQuery = () => {
      const col = fs.collection(db, READER_STATE_COL);
      return userName
        ? fs.query(col, fs.where('userName', '==', userName), fs.orderBy('updatedAt', 'desc'))
        : fs.query(col, fs.orderBy('updatedAt', 'desc'));
    };
    const toProgress = (d: DocumentData): { docUpdatedAt: number; progress: ReaderProgress } | null => {
      const raw = d.data().progress as ReaderProgress | undefined;
      if (!raw) return null;
      const progress = { ...raw, updatedAt: timestampMillis(raw.updatedAt) };
      if (!progress.title || !progress.workKey) return null;
      return { docUpdatedAt: timestampMillis(d.data().updatedAt), progress };
    };
    const sortProgress = (items: { docUpdatedAt: number; progress: ReaderProgress }[]): ReaderProgress[] =>
      items
        .slice()
        .sort((a, b) => b.docUpdatedAt - a.docUpdatedAt)
        .map((x) => x.progress)
        .slice(0, limitCount);
    return withFirestoreTimeout(
      (listener) => {
        let cancelled = false;
        let unsubLive: (() => void) | null = null;
        // Static tail: filtered items from pages 2..N. Sliced by the
        // FILTERED count page one contributed (not the raw page size) —
        // slicing by PAGE_SIZE here dropped page-2 head items whenever
        // page one contained manga docs that were filtered out.
        let extraPages: { docUpdatedAt: number; progress: ReaderProgress }[] = [];
        const mergeFresh = (
          fresh: { docUpdatedAt: number; progress: ReaderProgress }[],
        ): ReaderProgress[] => {
          const seen = new Set(fresh.map((x) => x.progress.workKey));
          const tail = extraPages.filter((x) => !seen.has(x.progress.workKey));
          return sortProgress([...fresh, ...tail]);
        };
        const start = async (): Promise<void> => {
          const collected: { docUpdatedAt: number; progress: ReaderProgress }[] = [];
          let pageOneFiltered = 0;
          let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
          let page = 0;
          while (page < MAX_PAGES) {
            const pageQuery = cursor
              ? fs.query(baseQuery(), fs.startAfter(cursor), fs.limit(PAGE_SIZE))
              : fs.query(baseQuery(), fs.limit(PAGE_SIZE));
            let snap: QuerySnapshot<DocumentData>;
            try {
              snap = await withGetTimeout(fs.getDocs(pageQuery), 'reader-state page', 15_000, true);
            } catch (e) {
              if (!cancelled) listener.error?.(e);
              return;
            }
            if (cancelled) return;
            let pageFiltered = 0;
            for (const d of snap.docs) {
              const item = toProgress(d);
              if (item) {
                collected.push(item);
                pageFiltered++;
              }
            }
            if (page === 0) {
              pageOneFiltered = pageFiltered;
              // Emit after page 1: three sequential pages can exceed
              // withFirestoreTimeout's 25s first-event budget, which would
              // cancel and restart the whole paging from scratch.
              listener.data?.(sortProgress(collected));
            }
            page++;
            if (collected.length >= limitCount || snap.docs.length < PAGE_SIZE) break;
            cursor = snap.docs[snap.docs.length - 1] ?? null;
            if (!cursor) break;
          }
          if (cancelled) return;
          // Everything past page one is static within this subscription;
          // the live listener below refreshes the newest page and the
          // deduped tail only fills gaps while the window is short.
          extraPages = collected.slice(pageOneFiltered);
          listener.data?.(sortProgress(collected));
          const liveQuery = fs.query(baseQuery(), fs.limit(PAGE_SIZE));
          unsubLive = fs.onSnapshot(
            liveQuery,
            (live) => {
              if (cancelled) return;
              const fresh = live.docs
                .map(toProgress)
                .filter((x): x is { docUpdatedAt: number; progress: ReaderProgress } => x != null);
              try {
                listener.data?.(mergeFresh(fresh));
              } catch (e) {
                Logger.e('watchAllReaderProgress mapper threw', e);
                listener.error?.(e);
              }
            },
            (e) => {
              if (!cancelled) listener.error?.(e);
            },
          );
        };
        void start();
        return () => {
          cancelled = true;
          unsubLive?.();
        };
      },
      { label: userName ? `reader-state-${userName}` : 'all-reader-state' },
    );
  });
}

export async function saveReaderState(userName: string, workKey: string, state: SyncedReaderState): Promise<void> {
  if (!userName || !workKey || AgentMode.demo) return;
  try {
    const { db, fs } = await loadFirestore();
    const stampedProgress = state.progress ? { ...state.progress, updatedAt: fs.serverTimestamp() } : state.progress;
    await withGetTimeout(fs.setDoc(
      fs.doc(db, READER_STATE_COL, readerStateId(userName, workKey)),
      { ...state, progress: stampedProgress, userName, workKey, updatedAt: fs.serverTimestamp() },
      { merge: true },
    ), 'reader state save', 15_000, true);
  } catch (e) {
    Logger.w(`saveReaderState failed: ${String(e)}`);
    throw e;
  }
}

const bookWriteChains = new Map<string, Promise<unknown>>();
clearOnLogout(bookWriteChains);

// Same stale-write guard as the cinema watchlist (tmdbService.watchGuard):
// `clearOnLogout` empties the chain map but cannot stop an in-flight task,
// so capture the monotonic logout epoch + UID at enqueue time and bail if
// either changes across an await.
function bookGuard(): () => boolean {
  const epoch = logoutEpochNow();
  const uid = auth.currentUser?.uid ?? '';
  return () => epoch !== logoutEpochNow() || (auth.currentUser?.uid ?? '') !== uid;
}

export function saveToReadList(item: BookItem, status: string, userName: string): Promise<void> {
  const guard = bookGuard();
  return serialiseByKey(bookWriteChains, `readlist:${userName}:${item.workKey}`, () => saveToReadListUnlocked(item, status, userName, guard));
}

async function saveToReadListUnlocked(item: BookItem, status: string, userName: string, guard: () => boolean): Promise<void> {
  if (!userName) return;
  if (AgentMode.demo) {
    const prev = demoReadlist.get(userName) ?? [];
    const idx = prev.findIndex((b) => b.workKey === item.workKey);
    const updated: BookItem = { ...item, status, userName, addedAt: new Date() };
    const next = [...prev];
    if (idx >= 0) next[idx] = updated;
    else next.unshift(updated);
    demoReadlist.set(userName, next);
    demoBookChanges.emit();
    return;
  }
  if (guard()) return;
  const { db, fs } = await loadFirestore();
  if (guard()) return;
  const col = fs.collection(db, 'read_list');
  const existing = await withGetTimeout(
    fs.getDocs(fs.query(col, fs.where('workKey', '==', item.workKey), fs.where('userName', '==', userName), fs.limit(10))),
    'readlist lookup',
  );
  if (guard()) return;
  if (existing.docs.length > 0) {
    await withGetTimeout(fs.updateDoc(existing.docs[0].ref, { status, addedAt: fs.serverTimestamp() }), 'readlist save', 15_000, true);
    if (guard()) return;
    if (existing.docs.length > 1) {
      const batch = fs.writeBatch(db);
      for (const dup of existing.docs.slice(1)) batch.delete(dup.ref);
      await withGetTimeout(batch.commit(), 'readlist duplicate cleanup', 15_000, true).catch((e) => Logger.w(`Duplicate readlist cleanup failed: ${String(e)}`));
      if (guard()) return;
    }
  } else {
    await withGetTimeout(fs.addDoc(col, { ...bookDocFields(item), status, userName, addedAt: fs.serverTimestamp() }), 'readlist save', 15_000, true);
  }
}

export function removeFromReadList(workKey: string, userName: string): Promise<void> {
  const guard = bookGuard();
  return serialiseByKey(bookWriteChains, `readlist:${userName}:${workKey}`, () => removeFromReadListUnlocked(workKey, userName, guard));
}

async function removeFromReadListUnlocked(workKey: string, userName: string, guard: () => boolean): Promise<void> {
  if (!userName || !workKey) return;
  if (AgentMode.demo) {
    demoReadlist.set(userName, (demoReadlist.get(userName) ?? []).filter((b) => b.workKey !== workKey));
    demoBookChanges.emit();
    return;
  }
  if (guard()) return;
  const { db, fs } = await loadFirestore();
  if (guard()) return;
  const existing = await withGetTimeout(
    fs.getDocs(fs.query(fs.collection(db, 'read_list'), fs.where('workKey', '==', workKey), fs.where('userName', '==', userName), fs.limit(10))),
    'readlist removal lookup',
  );
  if (guard()) return;
  if (existing.docs.length === 0) return;
  const batch = fs.writeBatch(db);
  for (const d of existing.docs) batch.delete(d.ref);
  await withGetTimeout(batch.commit(), 'readlist remove', 15_000, true);
}

export function toggleBookFavorite(item: BookItem, userName: string, add: boolean): Promise<void> {
  const guard = bookGuard();
  return serialiseByKey(bookWriteChains, `bookfav:${userName}:${item.workKey}`, () => toggleBookFavoriteUnlocked(item, userName, add, guard));
}

async function toggleBookFavoriteUnlocked(item: BookItem, userName: string, add: boolean, guard: () => boolean): Promise<void> {
  if (!userName) return;
  if (AgentMode.demo) {
    const prev = demoFavorites.get(userName) ?? [];
    demoFavorites.set(
      userName,
      add
        ? prev.some((x) => x.workKey === item.workKey) ? prev : [{ ...item, status: 'favorite', userName, addedAt: new Date() }, ...prev]
        : prev.filter((x) => x.workKey !== item.workKey),
    );
    demoBookChanges.emit();
    return;
  }
  if (guard()) return;
  const { db, fs } = await loadFirestore();
  if (guard()) return;
  const col = fs.collection(db, 'book_favorites');
  const existing = await withGetTimeout(
    fs.getDocs(fs.query(col, fs.where('workKey', '==', item.workKey), fs.where('userName', '==', userName), fs.limit(10))),
    'book favorite lookup',
  );
  if (guard()) return;
  if (add && existing.docs.length > 1) {
    const batch = fs.writeBatch(db);
    for (const dup of existing.docs.slice(1)) batch.delete(dup.ref);
    await withGetTimeout(batch.commit(), 'book favorite duplicate cleanup', 15_000, true).catch((e) => Logger.w(`Duplicate book favorite cleanup failed: ${String(e)}`));
    if (guard()) return;
  }
  if (add && existing.docs.length === 0) {
    await withGetTimeout(fs.addDoc(col, {
      workKey: item.workKey,
      iaId: item.iaId,
      title: item.title,
      author: item.author,
      coverUrl: item.coverUrl,
      year: item.year,
      status: 'favorite',
      userName,
      addedAt: fs.serverTimestamp(),
    }), 'book favorite save', 15_000, true);
  } else if (!add && existing.docs.length > 0) {
    const batch = fs.writeBatch(db);
    for (const d of existing.docs) batch.delete(d.ref);
    await withGetTimeout(batch.commit(), 'book favorite remove', 15_000, true);
  }
}

export function recordBookDownload(item: BookItem, format: string, userName: string): Promise<void> {
  const guard = bookGuard();
  return serialiseByKey(bookWriteChains, `bookdl:${userName}:${item.workKey}:${format}`, () => recordBookDownloadUnlocked(item, format, userName, guard));
}

async function recordBookDownloadUnlocked(item: BookItem, format: string, userName: string, guard: () => boolean): Promise<void> {
  if (!userName || !item.workKey) return;
  if (AgentMode.demo) {
    const prev = demoDownloads.get(userName) ?? [];
    const entry: BookItem = { ...item, status: 'downloaded', userName, addedAt: new Date() };
    demoDownloads.set(userName, [entry, ...prev.filter((x) => x.workKey !== item.workKey)]);
    demoBookChanges.emit();
    return;
  }
  try {
    if (guard()) return;
    const { db, fs } = await loadFirestore();
    if (guard()) return;
    const col = fs.collection(db, 'book_download_history');
    const existing = await withGetTimeout(
      fs.getDocs(
        fs.query(col, fs.where('workKey', '==', item.workKey), fs.where('userName', '==', userName), fs.where('format', '==', format), fs.limit(10)),
      ),
      'book download history lookup',
    );
    if (guard()) return;
    if (existing.docs.length > 0) {
      await withGetTimeout(fs.updateDoc(existing.docs[0].ref, { addedAt: fs.serverTimestamp() }), 'book download record', 15_000, true);
      if (guard()) return;
      for (const dup of existing.docs.slice(1)) {
        await withGetTimeout(fs.deleteDoc(dup.ref), 'book download duplicate cleanup', 15_000, true).catch((e) => Logger.w(`Duplicate book download cleanup failed: ${String(e)}`));
        if (guard()) return;
      }
      return;
    }
    await withGetTimeout(fs.addDoc(col, { ...bookDocFields(item), format, status: 'downloaded', userName, addedAt: fs.serverTimestamp() }), 'book download record', 15_000, true);
  } catch (e) {
    Logger.w(`recordBookDownload failed: ${String(e)}`);
    throw e;
  }
}

export function watchOurBooks(limitCount = 300): Source<OurBooksItem[]> {
  if (AgentMode.demo) {
    return (l) =>
      demoOurBooksChanges.source({
        data: (list) => l.data(list.slice(0, limitCount)),
      });
  }
  return lazySource(async () => {
    const { db, fs } = await loadFirestore();
    const q = fs.query(fs.collection(db, 'our_books'), fs.orderBy('addedAt', 'desc'), fs.limit(limitCount));
    return withFirestoreTimeout(
      snapshots<QuerySnapshot<DocumentData>, OurBooksItem[]>(
        (next, err) => fs.onSnapshot(q, next, err),
        (s) =>
          s.docs.map((d) => {
            const data = d.data();
            const tsAdded = data.addedAt as Timestamp | undefined;
            const tsK = data.khentReadAt as Timestamp | undefined;
            const tsC = data.clairReadAt as Timestamp | undefined;
            return {
              id: d.id,
              workKey: String(data.workKey ?? ''),
              editionKey: String(data.editionKey ?? ''),
              iaId: String(data.iaId ?? ''),
              title: String(data.title ?? ''),
              author: String(data.author ?? ''),
              coverUrl: String(data.coverUrl ?? ''),
              year: String(data.year ?? ''),
              subjects: Array.isArray(data.subjects) ? data.subjects.map(String) : [],
              addedBy: String(data.addedBy ?? ''),
              addedAt: tsAdded?.toDate ? tsAdded.toDate() : new Date(),
              sourceLabel: String(data.sourceLabel ?? ''),
              khentReadAt: tsK?.toDate ? tsK.toDate() : undefined,
              clairReadAt: tsC?.toDate ? tsC.toDate() : undefined,
            };
          }),
      ),
      { label: 'our-books' },
    );
  });
}

export async function addToOurBooks(item: BookItem, addedBy: string): Promise<void> {
  if (AgentMode.demo) {
    if (!demoOurBooks.some((b) => b.workKey === item.workKey)) {
      demoOurBooks = [
        {
          id: `demo_${Date.now()}`,
          workKey: item.workKey,
          editionKey: item.editionKey,
          iaId: item.iaId,
          title: item.title,
          author: item.author,
          coverUrl: item.coverUrl,
          year: item.year,
          subjects: item.subjects,
          addedBy,
          addedAt: new Date(),
          sourceLabel: item.readSourceLabel,
        },
        ...demoOurBooks,
      ];
      demoOurBooksChanges.emit();
    }
    return;
  }
  const { db, fs } = await loadFirestore();
  const key = item.workKey || `ia:${item.iaId}`;
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const docId = Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  const ref = fs.doc(db, 'our_books', docId);
  await withGetTimeout(fs.runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) {
      tx.set(ref, {
        workKey: key,
        editionKey: item.editionKey,
        iaId: item.iaId,
        title: item.title,
        author: item.author,
        coverUrl: item.coverUrl,
        year: item.year,
        subjects: item.subjects,
        addedBy,
        addedAt: fs.serverTimestamp(),
        sourceLabel: item.readSourceLabel,
      });
    }
  }), 'our books add', 15_000, true);
}

export async function setOurBookReadFlag(workKey: string, userName: string, read: boolean): Promise<void> {
  if (AgentMode.demo) {
    demoOurBooks = demoOurBooks.map((b) =>
      b.workKey === workKey
        ? {
            ...b,
            ...(isKhent(userName)
              ? { khentReadAt: read ? new Date() : undefined }
              : { clairReadAt: read ? new Date() : undefined }),
          }
        : b,
    );
    demoOurBooksChanges.emit();
    return;
  }
  const { db, fs } = await loadFirestore();
  const snap = await withGetTimeout(
    fs.getDocs(fs.query(fs.collection(db, 'our_books'), fs.where('workKey', '==', workKey), fs.limit(1))),
    'our books lookup',
  );
  if (!snap.docs.length) return;
  const field = isKhent(userName) ? 'khentReadAt' : 'clairReadAt';
  await withGetTimeout(fs.updateDoc(snap.docs[0].ref, { [field]: read ? fs.serverTimestamp() : null }), 'our books read flag', 15_000, true);
}

export async function removeFromOurBooks(workKey: string): Promise<void> {
  if (AgentMode.demo) {
    demoOurBooks = demoOurBooks.filter((b) => b.workKey !== workKey);
    demoOurBooksChanges.emit();
    return;
  }
  const { db, fs } = await loadFirestore();
  const snap = await withGetTimeout(
    fs.getDocs(fs.query(fs.collection(db, 'our_books'), fs.where('workKey', '==', workKey), fs.limit(1))),
    'our books lookup',
  );
  for (const d of snap.docs) await withGetTimeout(fs.deleteDoc(d.ref), 'our books remove', 15_000, true);
}
