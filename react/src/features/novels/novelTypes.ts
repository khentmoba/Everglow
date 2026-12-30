import { AppColors } from '../../core/theme/colors';

/**
 * Novels is the fifth reading world: Bunkobon Pocket Press — serial fiction
 * styled after Japanese pocket paperbacks with sumi-charcoal ground, rice-paper
 * ivory ink, and persimmon obi belly-bands.
 */
export const NovelColors = {
  ground: '#121110',
  surface: '#1A1816',
  surfaceAlt: '#221F1C',
  card: '#1A1816',
  ink: '#EFE9DC',
  white: '#EFE9DC',
  muted: '#B0A79A',
  dim: '#8B8276',
  persimmon: '#D95B38',
  persimmonInk: '#16110E',
  obiCream: '#E3D8C5',
  obiOchre: '#C89B54',
  obiSage: '#7EA88E',
  lilac: '#C89B54',
  gold: '#D95B38',
  hairline: 'rgba(239, 233, 220, 0.12)',
  hairlineStrong: 'rgba(239, 233, 220, 0.24)',
  veil: 'rgba(18, 17, 16, 0.88)',
  error: AppColors.error,
} as const;

export type NovelSourceId = 'ddl' | 'wn' | 'fwn' | 'nf';

export interface NovelSourceMeta {
  id: NovelSourceId;
  label: string;
  short: string;
  code: string;
  accent: string;
  note: string;
}

export const NOVEL_SOURCES: Record<NovelSourceId, NovelSourceMeta> = {
  ddl: {
    id: 'ddl',
    label: 'Divine Dao Library',
    short: 'Divine Dao',
    code: 'DDL',
    accent: NovelColors.persimmon,
    note: 'Every chapter reads here.',
  },
  wn: {
    id: 'wn',
    label: 'WebNovel',
    short: 'WebNovel',
    code: 'WN',
    accent: NovelColors.obiOchre,
    note: 'Reads free chapters and mirrors locked ones when available.',
  },
  fwn: {
    id: 'fwn',
    label: 'WebNovel Mirror',
    short: 'Mirror',
    code: 'MIRROR',
    accent: NovelColors.obiSage,
    note: 'Every chapter reads here.',
  },
  nf: {
    id: 'nf',
    label: 'NovelFull',
    short: 'NovelFull',
    code: 'NF',
    accent: NovelColors.obiOchre,
    note: 'Every chapter reads here.',
  },
};

export interface NovelSummary {
  key: string;
  source: NovelSourceId;
  sourceId: string;
  slug: string;
  title: string;
  author: string;
  coverUrl: string;
  synopsis: string;
  genres: string[];
  status: string;
  chapterCount: number;
  updatedAt: number;
  url: string;
}

export interface NovelChapterRef {
  id: string;
  /** Chapter number parsed from the title, used for ordering and labels. */
  n: number;
  title: string;
}

export interface NovelChapter extends NovelChapterRef {
  paragraphs: string[];
  url: string;
}

export const novelKey = (source: NovelSourceId, sourceId: string): string => `${source}:${sourceId}`;

export function splitNovelKey(key: string): { source: NovelSourceId; sourceId: string } | null {
  const at = key.indexOf(':');
  if (at <= 0) return null;
  const source = key.slice(0, at);
  const sourceId = key.slice(at + 1);
  if ((source !== 'ddl' && source !== 'wn' && source !== 'fwn' && source !== 'nf') || sourceId.length === 0) return null;
  return { source, sourceId };
}

export function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const CHAPTER_NUMBER = /(?:chapter|episode|ep\.?)\s*(\d+(?:\.\d+)?)/i;

/** Chapter numbers live in titles ("Martial Peak – Chapter 122, …") and slugs. */
export function parseChapterNumber(title: string, slug = ''): number {
  const fromTitle = CHAPTER_NUMBER.exec(title);
  if (fromTitle) return Number(fromTitle[1]);
  const fromSlug = CHAPTER_NUMBER.exec(slug.replace(/-/g, ' '));
  if (fromSlug) return Number(fromSlug[1]);
  const bare = /(\d+)/.exec(slug);
  return bare ? Number(bare[1]) : 0;
}

/** Extracts chapter numbers only from structured ids (`#4`, `chapter-100`), never bare opaque IDs. */
export function chapterNumberFromId(id: string): number {
  const hash = /#(\d+(?:\.\d+)?)$/.exec(id);
  if (hash) return Number(hash[1]);
  const slug = /(?:^|[:/])(?:chapter|episode)-(\d+(?:\.\d+)?)(?:$|[-.?#/])/i.exec(id);
  return slug ? Number(slug[1]) : 0;
}

const CHAPTER_TITLE_PREFIX_CACHE = new Map<number, RegExp>();

/** "Martial Peak – Chapter 1, The Servant Who Sweeps" reads as "The Servant Who Sweeps". */
export function chapterDisplayTitle(title: string, n: number): string {
  if (!title) return '';
  if (n > 0) {
    let pattern = CHAPTER_TITLE_PREFIX_CACHE.get(n);
    if (!pattern) {
      pattern = new RegExp(`^.*?chapter\\s*${n}\\s*(?:[:,\\-–—]\\s*)?`, 'i');
      if (CHAPTER_TITLE_PREFIX_CACHE.size >= 256) CHAPTER_TITLE_PREFIX_CACHE.clear();
      CHAPTER_TITLE_PREFIX_CACHE.set(n, pattern);
    }
    const stripped = title.replace(pattern, '');
    if (stripped && stripped !== title) return stripped.trim();
  }
  return title;
}

export function stripHtml(html: string): string {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,noscript').forEach((node) => node.remove());
  const text = (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();
  return text
    .replace(/&#8211;/g, '–')
    .replace(/&#8217;/g, '’')
    .replace(/&#8216;/g, '‘')
    .replace(/&#8220;/g, '“')
    .replace(/&#8221;/g, '”')
    .replace(/&#8230;/g, '…')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ');
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  hellip: '…',
};

let entityTextarea: HTMLTextAreaElement | null = null;

/** Normalises HTML entities the WordPress API leaves in titles without stripping angle-bracketed titles like `<System>`. */
export function decodeEntities(text: string): string {
  if (!text) return '';
  if (!text.includes('&')) {
    return text.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }
  let needsDomFallback = false;
  const decoded = text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body: string) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    const mapped = NAMED_ENTITIES[body.toLowerCase()];
    if (mapped !== undefined) return mapped;
    needsDomFallback = true;
    return match;
  });
  if (!needsDomFallback || typeof document === 'undefined') {
    return decoded.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }
  if (!entityTextarea) entityTextarea = document.createElement('textarea');
  entityTextarea.innerHTML = decoded;
  return entityTextarea.value.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Reads a pasted link. WebNovel links carry two ids: the book id in the path
 * and the chapter id after the last underscore.
 */
export function sourceFromUrl(raw: string): { source: NovelSourceId; sourceId: string; slug: string } | null {
  const value = raw.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');

  if (host === 'webnovel.com' || host.endsWith('.webnovel.com')) {
    const parts = url.pathname.split('/').filter(Boolean);
    const bookAt = parts.indexOf('book');
    if (bookAt < 0 || !parts[bookAt + 1]) return null;
    const segment = parts[bookAt + 1];
    const underscore = segment.lastIndexOf('_');
    const bookId = underscore >= 0 ? segment.slice(underscore + 1) : segment;
    if (!/^\d+$/.test(bookId)) return null;
    const slug = underscore >= 0 ? segment.slice(0, underscore) : '';
    return { source: 'wn', sourceId: bookId, slug };
  }

  if (host === 'divinedaolibrary.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    const storyAt = parts.indexOf('story');
    const slug = storyAt >= 0 ? parts[storyAt + 1] ?? '' : '';
    if (!slug) return null;
    return { source: 'ddl', sourceId: '', slug };
  }

  if (host === 'freewebnovel.com') {
    const parts = url.pathname.split('/').filter(Boolean);
    const novelAt = parts.indexOf('novel');
    const slug = novelAt >= 0 ? parts[novelAt + 1] ?? '' : '';
    if (!slug) return null;
    return { source: 'fwn', sourceId: slug, slug };
  }

  if (host === 'novelfull.net') {
    const parts = url.pathname.split('/').filter(Boolean);
    const rawSlug = (parts[0] ?? '').replace(/\.html$/i, '');
    if (!rawSlug || rawSlug === 'search' || rawSlug === 'genre') return null;
    return { source: 'nf', sourceId: rawSlug, slug: rawSlug };
  }

  return null;
}

export interface NovelReaderRouteState {
  novel?: NovelSummary;
  chapterN?: number;
  chapterTitle?: string;
  percent?: number;
}

/** Builds a reader URL and optional route state so callers always carry chapter metadata across sources. */
export function novelReaderLink(
  key: string,
  chapterId: string,
  opts?: NovelReaderRouteState,
): { to: string; state?: NovelReaderRouteState } {
  const state: NovelReaderRouteState = {
    ...(opts?.novel ? { novel: opts.novel } : {}),
    ...(opts?.chapterN ? { chapterN: opts.chapterN } : {}),
    ...(opts?.chapterTitle ? { chapterTitle: opts.chapterTitle } : {}),
    ...(typeof opts?.percent === 'number' && opts.percent > 0 ? { percent: opts.percent } : {}),
  };
  return {
    to: `/novels/reader?key=${encodeURIComponent(key)}&chapter=${encodeURIComponent(chapterId)}`,
    ...(Object.keys(state).length > 0 ? { state } : {}),
  };
}
