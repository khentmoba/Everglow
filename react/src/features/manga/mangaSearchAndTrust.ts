import { extractChapterNumber, type KatanaBookmark, type KatanaManga } from './katanaService';
import { fuzzyTitleScore, normalizeSearchText, tokenizeQuery } from './mangaFuzzySearch';
import { inferSeriesReadingFormat } from './readerSpread';

export { fuzzyTitleScore, normalizeSearchText, tokenSimilarity } from './mangaFuzzySearch';

export interface OfficialPublisherLink {
  id: string;
  name: string;
  badge: string;
  url: string;
  icon: string;
  category: 'publisher' | 'tracker' | 'registry';
  /** True only when `url` points directly to the exact series page (not a generic search query). */
  directLink: boolean;
  /** True only when the link is an established official publisher or licensed store URL (never true for trackers or search queries). */
  officialSimulpub: boolean;
}

export interface SourceBadgeInfo {
  id: NonNullable<KatanaManga['source']>;
  badge: 'MK' | 'MD' | 'CK' | 'BT';
  shortLabel: string;
  name: string;
  /** Small tie-breaker preference bonus (2–8 pts) used only after title match and metadata completeness signals. */
  searchPreferenceBonus: number;
  /** Plain words for the browse tab: what the reader gets, never the site's brand name. */
  choice: string;
  signals: {
    provenance: string;
    metadataQuality: string;
    specialty: string;
  };
  tooltip: string;
}

export const SOURCE_TRUST_META: Record<NonNullable<KatanaManga['source']>, SourceBadgeInfo> = {
  mangadex: {
    id: 'mangadex',
    badge: 'MD',
    shortLabel: 'MangaDex',
    name: 'MangaDex',
    searchPreferenceBonus: 6,
    choice: 'Many languages',
    signals: {
      provenance: 'Fan-translated chapters',
      metadataQuality: 'Official release links included',
      specialty: 'Several languages to choose from',
    },
    tooltip:
      'MangaDex (MD) — fan-translated chapters, with official release links',
  },
  mangakatana: {
    id: 'mangakatana',
    badge: 'MK',
    shortLabel: 'Katana',
    name: 'MangaKatana',
    searchPreferenceBonus: 8,
    choice: 'Newest chapters',
    signals: {
      provenance: 'Fan uploads',
      metadataQuality: 'Standard title, author, genre & chapter timestamps',
      specialty: 'New chapters usually appear here first',
    },
    tooltip:
      'MangaKatana (MK) — fan-uploaded chapters, usually the fastest for new releases',
  },
  comick: {
    id: 'comick',
    badge: 'CK',
    shortLabel: 'ComicK',
    name: 'ComicK',
    searchPreferenceBonus: 4,
    choice: 'Collected volumes',
    signals: {
      provenance: 'Fan uploads, volumes included',
      metadataQuality: 'Alt-title index & volume cover metadata',
      specialty: 'Collected volumes with their own covers',
    },
    tooltip:
      'ComicK (CK) — fan-uploaded volumes and alternative titles',
  },
  bato: {
    id: 'bato',
    badge: 'BT',
    shortLabel: 'Bato.to',
    name: 'Bato.to',
    searchPreferenceBonus: 2,
    choice: 'Full colour',
    signals: {
      provenance: 'Fan uploads',
      metadataQuality: 'Basic series & chapter metadata',
      specialty: 'Best for full-colour webtoons',
    },
    tooltip:
      'Bato.to (BT) — fan-uploaded chapters, strong on full-colour webtoons',
  },
};

export function getSourceBadgeInfo(
  source?: KatanaManga['source'],
  slug?: string,
): SourceBadgeInfo {
  if (source && SOURCE_TRUST_META[source]) return SOURCE_TRUST_META[source];
  if (slug?.startsWith('md-')) return SOURCE_TRUST_META.mangadex;
  if (slug?.startsWith('ck-')) return SOURCE_TRUST_META.comick;
  if (slug?.startsWith('bt-')) return SOURCE_TRUST_META.bato;
  return SOURCE_TRUST_META.mangakatana;
}

const SOURCE_PREFERENCE_BONUS: Record<NonNullable<KatanaManga['source']>, number> = {
  mangadex: SOURCE_TRUST_META.mangadex.searchPreferenceBonus,
  mangakatana: SOURCE_TRUST_META.mangakatana.searchPreferenceBonus,
  comick: SOURCE_TRUST_META.comick.searchPreferenceBonus,
  bato: SOURCE_TRUST_META.bato.searchPreferenceBonus,
};

/**
 * Canonical-title key for dedupe: diacritic-folded, article-stripped.
 * Kept here (not in mangaFuzzySearch) because rankAndMergeMultiSourceCatalog
 * keys on it; delegates the folding to normalizeSearchText.
 */
export function normalizeCanonicalTitle(raw: string): string {
  return normalizeSearchText(raw).replace(/\b(the|a|an)\b/g, ' ').replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf\uac00-\ud7af]+/g, '');
}


/**
 * Fuzzy title-match bonus band (points). Deliberately capped at 280 — below the weakest
 * exact band (+310 alt-includes) — so exact ordering is never overtaken by a typo match:
 * `One Piece` on query `One Pice` (+310+520=830) still beats `One Punch Man` (~+240).
 * Within the fuzzy band: `sulu`->Solo Leveling ~+245, `solo levelling` ~+250,
 * `One Pice`->One Piece ~+240. A no-match still earns 0.
 */
const FUZZY_MATCH_BONUS_CAP = 280;
const FUZZY_MATCH_MIN = 0.55;

/**
 * Scores a catalog item by explainable signals: exact query bands (unchanged),
 * a capped typo-tolerant fuzzy bonus (`fuzzyTitleScore`), metadata completeness
 * (linked tracker IDs, alt titles, author/genre presence, chapter count), reader
 * rating/popularity, and a small catalog search preference tie-breaker.
 */
export function computeMangaSearchRelevance(
  item: KatanaManga,
  query: string,
  orderBy = 'popular',
): number {
  let score = SOURCE_PREFERENCE_BONUS[item.source ?? 'mangakatana'] ?? 4;
  // Explainable metadata completeness & official link availability signals
  if (
    item.externalLinks?.officialEnglishUrl ||
    item.externalLinks?.rawOfficialUrl ||
    item.externalLinks?.bookwalkerPath
  ) {
    score += 14;
  }
  if (
    item.externalLinks?.anilistId ||
    item.externalLinks?.malId ||
    item.externalLinks?.kitsuId ||
    item.externalLinks?.mangaUpdatesId
  ) {
    score += 10;
  }
  if ((item.altNames?.length ?? 0) > 0) score += 6;
  if ((item.authors?.length ?? 0) > 0 && item.genres.length > 0) score += 6;
  const qClean = query.trim().toLowerCase();
  const qNorm = normalizeCanonicalTitle(query);
  const titleLower = item.title.trim().toLowerCase();
  const titleNorm = normalizeCanonicalTitle(item.title);
  const altNorms = (item.altNames ?? []).map(normalizeCanonicalTitle).filter(Boolean);

  if (qNorm.length > 0) {
    if (titleNorm === qNorm || titleLower === qClean) {
      score += 1000;
    } else if (altNorms.includes(qNorm)) {
      score += 880;
    } else if (titleNorm.startsWith(qNorm) || titleLower.startsWith(qClean)) {
      score += 620;
    } else if (altNorms.some((a) => a.startsWith(qNorm))) {
      score += 520;
    } else if (titleNorm.includes(qNorm)) {
      score += 380;
    } else if (altNorms.some((a) => a.includes(qNorm))) {
      score += 310;
    }

    const tokens = tokenizeQuery(query);
    if (tokens.length > 0) {
      const hayTitle = [item.title, ...(item.altNames ?? [])].join(' ').toLowerCase();
      const hayMeta = [...(item.authors ?? []), item.summary ?? ''].join(' ').toLowerCase();
      let titleHits = 0;
      let metaHits = 0;
      for (const tok of tokens) {
        if (hayTitle.includes(tok)) titleHits += 1;
        else if (hayMeta.includes(tok)) metaHits += 1;
      }
      if (titleHits === tokens.length) score += 320;
      score += Math.round((titleHits / tokens.length) * 200);
      score += Math.round((metaHits / tokens.length) * 70);
    }

    // Typo-tolerant / multilingual title match, capped below every exact band so
    // exact ordering is preserved (exact >> fuzzy). Best across title + altNames.
    const fuzzyScore = fuzzyTitleScore(query, item.title, item.altNames ?? []);
    if (fuzzyScore >= FUZZY_MATCH_MIN) {
      score += Math.min(FUZZY_MATCH_BONUS_CAP, Math.round(fuzzyScore * FUZZY_MATCH_BONUS_CAP));
    }

    // Penalize overly long peripheral titles when query is short
    const lenDiff = Math.max(0, titleNorm.length - qNorm.length);
    score -= Math.min(80, Math.floor(lenDiff * 1.5));
  }

  // Quality & popularity signals
  if (typeof item.rating === 'number' && item.rating > 0) {
    score += Math.min(120, Math.round(item.rating * 12));
  }
  if (typeof item.follows === 'number' && item.follows > 0) {
    score += Math.min(85, Math.round(Math.log10(item.follows + 1) * 18));
  }
  const chCount =
    item.chapterCount ??
    extractChapterNumber(item.latestChapter?.num || item.latestChapter?.title || '');
  if (chCount > 0) {
    score += Math.min(55, Math.round(Math.sqrt(chCount) * 3.5));
  }
  if (item.coverUrl && !item.coverUrl.startsWith('data:')) {
    score += 10;
  }

  // Respect explicit sort mode when browsing without a text query
  if (!qNorm) {
    if (orderBy === 'az') {
      return -item.title.toLowerCase().charCodeAt(0) * 100 + score;
    }
    if (orderBy === 'numc') {
      return chCount * 20 + score;
    }
  }

  return score;
}

function extractYearQualifier(title: string, slug = ''): string {
  const m = /\b(19[7-9]\d|20[0-3]\d)\b/.exec(`${title} ${slug}`);
  return m ? m[1] : '';
}

function normalizeAuthorToken(authors?: string[]): string {
  if (!authors || authors.length === 0) return '';
  return authors[0]
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

function normalizeCreatorTokens(item: Pick<KatanaManga, 'authors' | 'artists'>): string[] {
  const raw = [...(item.authors ?? []), ...(item.artists ?? [])];
  const tokens: string[] = [];
  for (const name of raw) {
    const base = name
      .replace(/\([^)]*\)/g, ' ')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '')
      .trim();
    if (base.length >= 2) tokens.push(base);
    const full = name.toLowerCase().replace(/[^a-z0-9]+/g, '').trim();
    if (full.length >= 2 && full !== base) tokens.push(full);
  }
  return Array.from(new Set(tokens));
}

export function hasConflictingMetadata(a: KatanaManga, b: KatanaManga): boolean {
  const creatorsA = normalizeCreatorTokens(a);
  const creatorsB = normalizeCreatorTokens(b);
  if (creatorsA.length > 0 && creatorsB.length > 0) {
    const sharesCreator = creatorsA.some((ta) =>
      creatorsB.some(
        (tb) => ta === tb || (ta.length >= 4 && tb.length >= 4 && (ta.includes(tb) || tb.includes(ta))),
      ),
    );
    if (!sharesCreator) return true;
  }
  const demoA = (a.demographic ?? '').trim().toLowerCase();
  const demoB = (b.demographic ?? '').trim().toLowerCase();
  if (demoA && demoB && demoA !== demoB) {
    return true;
  }
  const yearA = extractYearQualifier(a.title, a.slug);
  const yearB = extractYearQualifier(b.title, b.slug);
  if (yearA && yearB && yearA !== yearB) {
    return true;
  }
  return false;
}

function knownChapterNumber(item: KatanaManga): number {
  const fromLatest = extractChapterNumber(item.latestChapter?.num || item.latestChapter?.title || '');
  return Math.max(fromLatest, item.chapterCount ?? 0);
}

/**
 * Picks which duplicate hit owns the merged entry's `slug`, `source`, and
 * `latestChapter`. MangaKatana serves complete, readable chapter lists while
 * MangaDex often caps/omits series, ComicK detail/chapters challenge bots with
 * 403, and Bato.to is closed. Keeping the winner's own chapter count ensures
 * search cards never advertise MangaKatana's count while opening a truncated
 * mirror.
 */
function shouldPreferCandidateForMerge(prev: KatanaManga, next: KatanaManga): boolean {
  const prevSrc = prev.source ?? 'mangakatana';
  const nextSrc = next.source ?? 'mangakatana';
  const prevCh = knownChapterNumber(prev);
  const nextCh = knownChapterNumber(next);

  if (nextSrc === 'mangakatana' && prevSrc !== 'mangakatana') {
    if (nextCh === 0 && prevCh > 0) return false;
    if (prevSrc === 'mangadex') return nextCh >= Math.max(0, prevCh - 2);
    return true;
  }
  if (prevSrc === 'mangakatana' && nextSrc !== 'mangakatana') {
    if (prevCh === 0 && nextCh > 0) return true;
    if (nextSrc === 'mangadex') return nextCh > prevCh + 2;
    return false;
  }
  if (nextSrc === 'mangadex' && prevSrc !== 'mangadex') {
    if (nextCh === 0 && prevCh > 0) return false;
    return true;
  }
  if (prevSrc === 'mangadex' && nextSrc !== 'mangadex') {
    return prevCh === 0 && nextCh > 0;
  }
  return nextCh > prevCh;
}

/**
 * Merges and deduplicates multi-source search results (`mangakatana`, `mangadex`, `comick`, `bato`)
 * using tracker IDs and author/year/demographic-aware canonical titles/altNames, keeping the
 * source with the most complete/reliable chapter list and enriching it with metadata from
 * the other hits.
 */
export function rankAndMergeMultiSourceCatalog(args: {
  query: string;
  orderBy?: string;
  katanaItems: KatanaManga[];
  mangadexItems: KatanaManga[];
  comickItems: KatanaManga[];
  batoItems: KatanaManga[];
  bookmarks?: KatanaBookmark[];
}): KatanaManga[] {
  const {
    query,
    orderBy = 'popular',
    katanaItems,
    mangadexItems,
    comickItems,
    batoItems,
    bookmarks = [],
  } = args;

  const trackerKeyBySlug = new Map<string, string>();
  for (const bm of bookmarks) {
    const tKey =
      (bm.anilistId && `al:${bm.anilistId}`) ||
      (bm.malId && `mal:${bm.malId}`) ||
      (bm.kitsuId && `kt:${bm.kitsuId}`) ||
      (bm.mangaUpdatesId && `mu:${bm.mangaUpdatesId}`) ||
      '';
    if (!tKey) continue;
    trackerKeyBySlug.set(bm.slug, tKey);
  }

  const allCandidates = [...katanaItems, ...mangadexItems, ...comickItems, ...batoItems];
  const scored = allCandidates.map((item, idx) => ({
    item,
    score: computeMangaSearchRelevance(item, query, orderBy),
    idx,
  }));

  // Sort highest relevance first before deduplicating so the best-matching source wins the canonical slot
  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

  type MergedEntry = { item: KatanaManga; score: number };
  const mergedEntries: MergedEntry[] = [];
  const byTrackerKey = new Map<string, MergedEntry>();
  const byTitleKey = new Map<string, MergedEntry>();
  const slugSeen = new Set<string>();

  for (const entry of scored) {
    const { item, score } = entry;
    if (slugSeen.has(item.slug)) continue;
    slugSeen.add(item.slug);

    const ext = item.externalLinks;
    const itemTrackerKey =
      trackerKeyBySlug.get(item.slug) ||
      (ext?.anilistId && `al:${ext.anilistId}`) ||
      (ext?.malId && `mal:${ext.malId}`) ||
      (ext?.kitsuId && `kt:${ext.kitsuId}`) ||
      (ext?.mangaUpdatesId && `mu:${ext.mangaUpdatesId}`) ||
      '';

    const normTitle = normalizeCanonicalTitle(item.title);
    const yearQual = extractYearQualifier(item.title, item.slug);
    const baseTitleKey = normTitle ? (yearQual ? `${normTitle}:${yearQual}` : normTitle) : item.slug;
    const altTitleKeys = Array.from(
      new Set(
        (item.altNames ?? [])
          .map((alt) => normalizeCanonicalTitle(alt))
          .filter((k) => k.length >= 4 && k !== normTitle)
          .map((k) => (yearQual ? `${k}:${yearQual}` : k)),
      ),
    );

    let titleKey = baseTitleKey;
    let existing = itemTrackerKey ? byTrackerKey.get(itemTrackerKey) : undefined;
    if (!existing) {
      let titleHit = byTitleKey.get(baseTitleKey);
      if (!titleHit) {
        for (const altKey of altTitleKeys) {
          const hit = byTitleKey.get(altKey);
          if (hit) {
            titleHit = hit;
            break;
          }
        }
      }
      if (titleHit) {
        const hitExt = titleHit.item.externalLinks;
        const hitTrackerKey =
          trackerKeyBySlug.get(titleHit.item.slug) ||
          (hitExt?.anilistId && `al:${hitExt.anilistId}`) ||
          (hitExt?.malId && `mal:${hitExt.malId}`) ||
          (hitExt?.kitsuId && `kt:${hitExt.kitsuId}`) ||
          (hitExt?.mangaUpdatesId && `mu:${hitExt.mangaUpdatesId}`) ||
          '';
        const sameOrUnlinkedTracker = !itemTrackerKey || !hitTrackerKey || itemTrackerKey === hitTrackerKey;
        if (sameOrUnlinkedTracker && !hasConflictingMetadata(titleHit.item, item)) {
          existing = titleHit;
        } else if (hasConflictingMetadata(titleHit.item, item)) {
          const disambiguator =
            normalizeAuthorToken(item.authors) ||
            (item.demographic ?? '').trim().toLowerCase() ||
            extractYearQualifier(item.title, item.slug) ||
            item.slug;
          titleKey = `${baseTitleKey}|${disambiguator}`;
          existing = byTitleKey.get(titleKey);
        }
      }
    }

    if (!existing) {
      const created: MergedEntry = { item, score };
      mergedEntries.push(created);
      if (itemTrackerKey) byTrackerKey.set(itemTrackerKey, created);
      byTitleKey.set(titleKey, created);
      for (const altKey of altTitleKeys) {
        if (!byTitleKey.has(altKey)) byTitleKey.set(altKey, created);
      }
      continue;
    }

    const prev = existing.item;
    const nextWins = shouldPreferCandidateForMerge(prev, item);
    const winner = nextWins ? item : prev;
    const loser = nextWins ? prev : item;

    const mergedGenres = winner.genres.length >= loser.genres.length ? winner.genres : loser.genres;
    const mergedAltNames = Array.from(new Set([...(winner.altNames ?? []), ...(loser.altNames ?? [])])).slice(0, 8);
    const mergedAuthors = winner.authors.length > 0 ? winner.authors : loser.authors;
    const mergedArtists = winner.artists.length > 0 ? winner.artists : loser.artists;

    existing.item = {
      ...winner,
      coverUrl: winner.coverUrl || loser.coverUrl,
      summary: (winner.summary?.length ?? 0) >= (loser.summary?.length ?? 0) ? winner.summary : loser.summary,
      rating: winner.rating ?? loser.rating,
      follows: Math.max(winner.follows ?? 0, loser.follows ?? 0) || winner.follows || loser.follows,
      genres: mergedGenres,
      altNames: mergedAltNames,
      authors: mergedAuthors,
      artists: mergedArtists,
      releaseDay: winner.releaseDay ?? loser.releaseDay,
      externalLinks: {
        ...(loser.externalLinks ?? {}),
        ...(winner.externalLinks ?? {}),
      },
    };
    existing.score = Math.max(existing.score, score);
    if (itemTrackerKey && !byTrackerKey.has(itemTrackerKey)) {
      byTrackerKey.set(itemTrackerKey, existing);
    }
    if (!byTitleKey.has(titleKey)) {
      byTitleKey.set(titleKey, existing);
    }
    for (const altKey of altTitleKeys) {
      if (!byTitleKey.has(altKey)) byTitleKey.set(altKey, existing);
    }
  }

  return mergedEntries
    .sort((a, b) => b.score - a.score)
    .map((e) => e.item);
}

function describeOfficialPublisherUrl(
  url: string,
  kind: 'english' | 'raw',
): { name: string; platformKey?: 'mangaplus' | 'viz' | 'webtoon' | 'tapas' | 'bookwalker' } {
  const lower = url.toLowerCase();
  if (lower.includes('mangaplus.shueisha.co.jp')) {
    return { name: 'Read on MANGA Plus (Official)', platformKey: 'mangaplus' };
  }
  if (lower.includes('viz.com')) {
    return { name: 'Read on VIZ / Shonen Jump (Official)', platformKey: 'viz' };
  }
  if (lower.includes('webtoons.com')) {
    return { name: 'Read on WEBTOON (Official)', platformKey: 'webtoon' };
  }
  if (lower.includes('tapas.io')) {
    return { name: 'Read on Tapas (Official)', platformKey: 'tapas' };
  }
  if (lower.includes('bookwalker.jp')) {
    return { name: 'Read on BookWalker (Official)', platformKey: 'bookwalker' };
  }
  if (lower.includes('kodansha.us')) {
    return { name: 'Read on Kodansha (Official)' };
  }
  if (lower.includes('yenpress.com')) {
    return { name: 'Read on Yen Press (Official)' };
  }
  if (lower.includes('sevenseasentertainment.com')) {
    return { name: 'Read on Seven Seas (Official)' };
  }
  if (lower.includes('j-novel.club')) {
    return { name: 'Read on J-Novel Club (Official)' };
  }
  if (lower.includes('shonenjumpplus.com')) {
    return { name: 'Shonen Jump+ (Original Official)' };
  }
  if (lower.includes('kadocomi.jp') || lower.includes('comic-walker.com')) {
    return { name: 'KadoComi (Original Official)' };
  }
  if (lower.includes('pocket.shonenmagazine.com')) {
    return { name: 'Magazine Pocket (Original Official)' };
  }
  return {
    name: kind === 'english' ? 'Read on Official English Publisher' : 'Original Publisher Page (Official)',
  };
}

/**
 * Resolves verified direct series deep links (when an exact official English URL, raw publisher URL,
 * BookWalker path, AniList ID, MyAnimeList ID, Kitsu ID, or MangaUpdates ID is known) FIRST,
 * followed by clearly separated and labeled publisher catalog search queries (MANGA Plus, VIZ,
 * WEBTOON, Tapas, BookWalker).
 */
export function resolveOfficialPublisherLinks(
  manga: Pick<KatanaManga, 'slug' | 'title' | 'genres' | 'demographic' | 'altNames' | 'externalLinks'>,
  bookmark?: Pick<KatanaBookmark, 'malId' | 'anilistId' | 'kitsuId' | 'mangaUpdatesId'> | null,
): OfficialPublisherLink[] {
  const q = encodeURIComponent(manga.title.trim());
  const format = inferSeriesReadingFormat(
    manga.genres.map((g) => g.name),
    manga.title,
    manga.demographic,
    manga.altNames,
    manga.slug,
  );
  const ext = manga.externalLinks;
  const anilistId = bookmark?.anilistId || ext?.anilistId;
  const malId = bookmark?.malId || ext?.malId;
  const kitsuId = bookmark?.kitsuId || ext?.kitsuId;
  const muId = bookmark?.mangaUpdatesId || ext?.mangaUpdatesId;

  const links: OfficialPublisherLink[] = [];
  const coveredPlatforms = new Set<string>();

  if (ext?.officialEnglishUrl && /^https?:\/\//i.test(ext.officialEnglishUrl)) {
    const desc = describeOfficialPublisherUrl(ext.officialEnglishUrl, 'english');
    if (desc.platformKey) coveredPlatforms.add(desc.platformKey);
    links.push({
      id: 'official-en',
      name: desc.name,
      badge: 'Verified Official Series Link',
      url: ext.officialEnglishUrl,
      icon: 'verified',
      category: 'publisher',
      directLink: true,
      officialSimulpub: true,
    });
  }
  if (ext?.rawOfficialUrl && /^https?:\/\//i.test(ext.rawOfficialUrl)) {
    const desc = describeOfficialPublisherUrl(ext.rawOfficialUrl, 'raw');
    if (desc.platformKey) coveredPlatforms.add(desc.platformKey);
    links.push({
      id: 'official-raw',
      name: desc.name,
      badge: 'Verified Official Publisher Page',
      url: ext.rawOfficialUrl,
      icon: 'verified',
      category: 'publisher',
      directLink: true,
      officialSimulpub: true,
    });
  }

  const bwPath = ext?.bookwalkerPath?.replace(/^\/+/, '');
  if (bwPath) {
    coveredPlatforms.add('bookwalker');
    links.push({
      id: 'bookwalker',
      name: 'BookWalker Official Store',
      badge: 'Verified Direct Store Page',
      url: `https://bookwalker.jp/${bwPath}`,
      icon: 'collections_bookmark',
      category: 'publisher',
      directLink: true,
      officialSimulpub: true,
    });
  }

  if (format === 'webtoon') {
    if (!coveredPlatforms.has('webtoon')) {
      links.push({
        id: 'webtoon',
        name: 'WEBTOON Catalog Search',
        badge: 'Catalog search query only — not a verified official chapter',
        url: `https://www.webtoons.com/en/search?keyword=${q}`,
        icon: 'search',
        category: 'publisher',
        directLink: false,
        officialSimulpub: false,
      });
    }
    if (!coveredPlatforms.has('tapas')) {
      links.push({
        id: 'tapas',
        name: 'Tapas Catalog Search',
        badge: 'Catalog search query only — not a verified official chapter',
        url: `https://tapas.io/search?q=${q}`,
        icon: 'search',
        category: 'publisher',
        directLink: false,
        officialSimulpub: false,
      });
    }
  } else {
    if (!coveredPlatforms.has('mangaplus')) {
      links.push({
        id: 'mangaplus',
        name: 'MANGA Plus Catalog Search',
        badge: 'Catalog search query only — not a verified official chapter',
        url: `https://mangaplus.shueisha.co.jp/search_result?keyword=${q}`,
        icon: 'search',
        category: 'publisher',
        directLink: false,
        officialSimulpub: false,
      });
    }
    if (!coveredPlatforms.has('viz')) {
      links.push({
        id: 'viz',
        name: 'VIZ Catalog Search',
        badge: 'Catalog search query only — not a verified official chapter',
        url: `https://www.viz.com/search?search=${q}`,
        icon: 'search',
        category: 'publisher',
        directLink: false,
        officialSimulpub: false,
      });
    }
  }

  if (!coveredPlatforms.has('bookwalker')) {
    links.push({
      id: 'bookwalker',
      name: 'BookWalker Catalog Search',
      badge: 'Catalog search query only — not a verified official chapter',
      url: `https://global.bookwalker.jp/search/?word=${q}`,
      icon: 'search',
      category: 'publisher',
      directLink: false,
      officialSimulpub: false,
    });
  }

  if (anilistId) {
    links.push({
      id: 'anilist-direct',
      name: `AniList #${anilistId}`,
      badge: 'Tracker Entry (Matched ID)',
      url: `https://anilist.co/manga/${encodeURIComponent(anilistId)}`,
      icon: 'query_stats',
      category: 'tracker',
      directLink: true,
      officialSimulpub: false,
    });
  }
  if (malId) {
    links.push({
      id: 'mal-direct',
      name: `MyAnimeList #${malId}`,
      badge: 'Tracker Entry (Matched ID)',
      url: `https://myanimelist.net/manga/${encodeURIComponent(malId)}`,
      icon: 'query_stats',
      category: 'tracker',
      directLink: true,
      officialSimulpub: false,
    });
  }
  if (kitsuId) {
    links.push({
      id: 'kitsu-direct',
      name: `Kitsu #${kitsuId}`,
      badge: 'Tracker Entry (Matched ID)',
      url: `https://kitsu.app/manga/${encodeURIComponent(kitsuId)}`,
      icon: 'query_stats',
      category: 'tracker',
      directLink: true,
      officialSimulpub: false,
    });
  }
  if (muId) {
    links.push({
      id: 'mangaupdates',
      name: 'MangaUpdates',
      badge: 'Release & License Database',
      url: `https://www.mangaupdates.com/series/${encodeURIComponent(muId)}`,
      icon: 'fact_check',
      category: 'registry',
      directLink: true,
      officialSimulpub: false,
    });
  }

  return links;
}

/**
 * Estimates offline download size (in MB) before queuing 1 or more chapters, using observed
 * average chapter size on this device when available, or realistic format-specific defaults
 * (~4.2 MB/ch for paged manga, ~6.4 MB/ch for long-strip webtoons).
 */
export function estimateMangaBatchMegabytes(
  chaptersCount: number,
  isWebtoon = false,
  downloadedItems?: ReadonlyArray<{ downloadedBytes?: number; totalBytes?: number }>,
): { megabytes: number; perChapterMb: number; label: string } {
  const count = Math.max(0, Math.floor(chaptersCount));
  let avgBytes = isWebtoon ? 6.4 * 1024 * 1024 : 4.2 * 1024 * 1024;
  if (downloadedItems && downloadedItems.length > 0) {
    const valid = downloadedItems
      .map((it) => (it.downloadedBytes && it.downloadedBytes > 100_000 ? it.downloadedBytes : it.totalBytes || 0))
      .filter((b) => b > 100_000);
    if (valid.length >= 2) {
      const sum = valid.reduce((a, b) => a + b, 0);
      avgBytes = Math.min(18 * 1024 * 1024, Math.max(1.5 * 1024 * 1024, sum / valid.length));
    }
  }
  const perChapterMb = Number((avgBytes / (1024 * 1024)).toFixed(1));
  const megabytes = Number(((avgBytes * count) / (1024 * 1024)).toFixed(count <= 2 ? 1 : 0));
  const label =
    count <= 0
      ? '0 MB'
      : megabytes >= 1000
        ? `~${(megabytes / 1024).toFixed(1)} GB`
        : `~${megabytes} MB`;
  return { megabytes, perChapterMb, label };
}

export interface ChapterGapSegment {
  afterNum: number;
  beforeNum: number;
  missingNums: number[];
  label: string;
  beforeChapterId: string;
  afterChapterId: string;
}

/**
 * Uchiyomi-style Chapter Health scan: inspects a series' chapter list for missing integer chapter
 * numbers so the detail page can list exact gaps and offer one-tap jump or cross-source repair.
 */
export function detectSeriesMissingChapters(
  chapters: ReadonlyArray<{ id: string; num: string; title: string }>,
): { missingNumbers: number[]; segments: ChapterGapSegment[] } {
  if (!chapters || chapters.length < 2) return { missingNumbers: [], segments: [] };
  const byIntNum = new Map<number, string>();
  for (const ch of chapters) {
    const n = extractChapterNumber(ch.num || ch.title || ch.id);
    if (Number.isFinite(n) && n >= 1 && n <= 5000 && Number.isInteger(n)) {
      if (!byIntNum.has(n)) byIntNum.set(n, ch.id);
    }
  }
  const nums = Array.from(byIntNum.keys()).sort((a, b) => a - b);
  if (nums.length < 2) return { missingNumbers: [], segments: [] };

  const missingNumbers: number[] = [];
  const segments: ChapterGapSegment[] = [];
  for (let i = 0; i < nums.length - 1; i++) {
    const low = nums[i];
    const high = nums[i + 1];
    const gap = high - low - 1;
    if (gap >= 1 && gap <= 25) {
      const segMissing: number[] = [];
      for (let m = low + 1; m < high && missingNumbers.length < 60; m++) {
        segMissing.push(m);
        missingNumbers.push(m);
      }
      if (segMissing.length > 0) {
        const label =
          segMissing.length === 1
            ? `Ch. ${segMissing[0]}`
            : `Ch. ${segMissing[0]}–${segMissing[segMissing.length - 1]} (${segMissing.length})`;
        segments.push({
          afterNum: low,
          beforeNum: high,
          missingNums: segMissing,
          label,
          afterChapterId: byIntNum.get(low) ?? '',
          beforeChapterId: byIntNum.get(high) ?? '',
        });
      }
    }
  }
  return { missingNumbers, segments };
}

export interface HeatmapDayCell {
  dateKey: string;
  shortLabel: string;
  count: number;
}

/**
 * Computes truthful reading statistics from library bookmarks and history entries:
 * never fabricates minimums when 0 chapters have been read, computes a real consecutive-day
 * streak ending today or yesterday, and builds a 28-day Wrapped-style reading activity heatmap.
 */
export function computeTruthfulReadingStats(
  bookmarks: ReadonlyArray<Pick<KatanaBookmark, 'readChapterIds'>>,
  historyEntries: ReadonlyArray<{ readAt: number }>,
  nowMs = Date.now(),
): {
  totalChaptersRead: number;
  estHours: number;
  estTimeLabel: string;
  weekChapters: number;
  streakDays: number;
  activeDaysTotal: number;
  heatmapDays: HeatmapDayCell[];
} {
  const totalChaptersRead = bookmarks.reduce((acc, b) => acc + (b.readChapterIds?.length ?? 0), 0);
  const totalSeconds = totalChaptersRead * 18 * 25;
  const estHours = totalChaptersRead === 0 ? 0 : Math.round(totalSeconds / 360) / 10;
  const estTimeLabel =
    totalChaptersRead === 0
      ? '0h'
      : totalSeconds < 3600
        ? `${Math.max(1, Math.round(totalSeconds / 60))}m`
        : `${estHours}h`;

  const sevenDaysAgo = nowMs - 7 * 86_400_000;
  const weekChapters = historyEntries.filter((h) => Number.isFinite(h.readAt) && h.readAt >= sevenDaysAgo).length;

  const toLocalDayKey = (ms: number): string => {
    const d = new Date(ms);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  const countsByDay = new Map<string, number>();
  for (const h of historyEntries) {
    if (!Number.isFinite(h.readAt) || h.readAt <= 0) continue;
    const key = toLocalDayKey(h.readAt);
    countsByDay.set(key, (countsByDay.get(key) ?? 0) + 1);
  }

  const activeDaysTotal = countsByDay.size;

  // Consecutive-day streak must include today or yesterday; otherwise current streak is 0.
  let streakDays = 0;
  const todayKey = toLocalDayKey(nowMs);
  const yesterdayKey = toLocalDayKey(nowMs - 86_400_000);
  if (countsByDay.has(todayKey) || countsByDay.has(yesterdayKey)) {
    let cursorMs = countsByDay.has(todayKey) ? nowMs : nowMs - 86_400_000;
    while (countsByDay.has(toLocalDayKey(cursorMs))) {
      streakDays += 1;
      cursorMs -= 86_400_000;
    }
  }

  // Build 28-day (4-week) Wrapped-style activity heatmap oldest -> newest (ending today)
  const heatmapDays: HeatmapDayCell[] = [];
  for (let offset = 27; offset >= 0; offset--) {
    const dayMs = nowMs - offset * 86_400_000;
    const dateKey = toLocalDayKey(dayMs);
    const d = new Date(dayMs);
    const shortLabel = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    heatmapDays.push({
      dateKey,
      shortLabel,
      count: countsByDay.get(dateKey) ?? 0,
    });
  }

  return {
    totalChaptersRead,
    estHours,
    estTimeLabel,
    weekChapters,
    streakDays,
    activeDaysTotal,
    heatmapDays,
  };
}

