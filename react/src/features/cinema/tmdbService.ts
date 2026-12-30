import type { Timestamp } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { auth, loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { Prefs } from '../../core/system/prefs';
import { getIdTokenBounded } from '../../core/utils/abortTimeout';
import { buildEdgeTmdbUrl, fetchEdgeWithFallback } from '../../core/network/edgeProxy';
import { clearOnLogout, logoutEpochNow, serialiseByKey, setBoundedCache } from '../../core/utils/boundedCache';
import { Changes, lazySource, withGetTimeout, type Source } from '../../core/utils/liveSource';
import { catalogKeyOf, TmdbImages, type MediaItem } from './cinemaTypes';
import { monthDay } from '../../shared/utils/text';
import { agentTmdbResponse } from './tmdbAgentCatalogue';

const TMDB_BASE = 'https://us-central1-everglow-1c6db.cloudfunctions.net/proxyTmdb';

type FirestoreModule = Awaited<ReturnType<typeof loadFirestore>>['fs'];

/** One duplicate watchlist doc, best-effort (a failed cleanup must not fail the write). */
async function deleteDuplicateWatchlistDoc(fs: FirestoreModule, ref: { path: string }) {
  await withGetTimeout(fs.deleteDoc(ref as Parameters<typeof fs.deleteDoc>[0]), 'watchlist duplicate cleanup', 15_000, true).catch(
    (e) => Logger.w(`Duplicate watchlist cleanup failed: ${String(e)}`),
  );
}

let authReadyWait: Promise<void> | null = null;
// The cached wait is per sign-in: drop it on logout so the next sign-in
// waits again instead of racing a stale resolved promise to a null user.
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    authReadyWait = null;
  });
}
/** Shared auth-readiness wait: one promise per sign-in, bounded at 3s. */
function waitForAuthReadyShared(): Promise<void> {
  authReadyWait ??= (async () => {
    try {
      await Promise.race([
        auth.authStateReady(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('auth-not-ready')), 3000)),
      ]);
    } catch {
      // Bounded wait elapsed: callers fall through to the currentUser check.
    }
  })();
  return authReadyWait;
}

const demoWatchlist = new Map<string, MediaItem[]>();
const demoWatchlistChanges = new Changes<Record<string, MediaItem[]>>(() => {
  const out: Record<string, MediaItem[]> = {};
  for (const [u, list] of demoWatchlist.entries()) out[u] = list;
  return out;
});

function ensureDemoWatchlist(userName: string): MediaItem[] {
  const existing = demoWatchlist.get(userName);
  if (existing) return existing;
  const seeded: MediaItem[] = [
    {
      id: 'demo_anime_watching',
      tmdbId: 21,
      anilistId: 21,
      title: 'Demo Anime Adventure',
      mediaType: 'tv',
      posterPath: '/images/demo/poster-3.jpg',
      backdropPath: '/images/demo/poster-3.jpg',
      year: '2026',
      status: 'watching-self',
      isAnime: true,
      userName,
      addedAt: new Date(2026, 1, 15),
      progressUpdatedAt: new Date(2026, 1, 18),
      source: 'jikan',
      synopsis: 'A fictional ongoing anime demo entry.',
      airingStatus: 'RELEASING',
      format: 'TV',
      studio: 'Demo Studio',
      genres: ['Adventure', 'Fantasy'],
      episodeCount: 12,
      currentEpisode: 5,
      currentTimestamp: 425,
      durationSeconds: 1440,
      remindMe: false,
    },
    {
      id: 'demo_anime_watched',
      tmdbId: 16498,
      anilistId: 16498,
      title: 'Demo Finished Quest',
      mediaType: 'tv',
      posterPath: '/images/demo/poster-4.jpg',
      backdropPath: '/images/demo/poster-4.jpg',
      year: '2025',
      status: 'watched-self',
      isAnime: true,
      userName,
      addedAt: new Date(2026, 1, 10),
      progressUpdatedAt: new Date(2026, 1, 17),
      source: 'jikan',
      synopsis: 'A fictional completed anime demo entry.',
      airingStatus: 'FINISHED',
      format: 'TV',
      studio: 'Demo Studio',
      genres: ['Action'],
      episodeCount: 25,
      currentEpisode: 25,
      currentTimestamp: 1400,
      durationSeconds: 1440,
      remindMe: false,
    },
    {
      id: 'demo_dune',
      tmdbId: 693134,
      title: 'Dune: Part Two',
      mediaType: 'movie',
      posterPath: 'https://image.tmdb.org/t/p/w500/6izwz7rsy95ARzTR3poZ8H6c5pp.jpg',
      backdropPath: 'https://image.tmdb.org/t/p/w780/eZ239CUp1d6OryZEBPnO2n87gMG.jpg',
      year: '2024',
      status: 'watching-self',
      isAnime: false,
      userName,
      addedAt: new Date(2026, 2, 2),
      progressUpdatedAt: new Date(2026, 2, 4),
      source: 'tmdb',
      synopsis: 'Paul Atreides unites with Chani and the Fremen while seeking revenge against the conspirators who destroyed his family.',
      airingStatus: 'Released',
      format: 'Movie',
      studio: '',
      genres: ['Science Fiction', 'Adventure'],
      score: 8.1,
      currentTimestamp: 6180,
      durationSeconds: 10020,
      remindMe: false,
    },
    {
      id: 'demo_stranger',
      tmdbId: 66732,
      title: 'Stranger Things',
      mediaType: 'tv',
      posterPath: 'https://image.tmdb.org/t/p/w500/uOOtwVbSr4QDjAGIifLDwpb2Pdl.jpg',
      backdropPath: 'https://image.tmdb.org/t/p/w780/9P4IIMYY3HifqeruZq0ZZ9g7YUi.jpg',
      year: '2016',
      status: 'watching-self',
      isAnime: false,
      userName,
      addedAt: new Date(2026, 1, 20),
      progressUpdatedAt: new Date(2026, 2, 3),
      source: 'tmdb',
      synopsis: 'A boy vanishes and a small town uncovers a mystery of secret experiments and one strange little girl.',
      airingStatus: 'Returning Series',
      format: 'TV',
      studio: '',
      genres: ['Drama', 'Sci-Fi & Fantasy'],
      score: 8.6,
      episodeCount: 42,
      currentSeason: 4,
      currentEpisode: 3,
      currentTimestamp: 1240,
      durationSeconds: 3300,
      remindMe: false,
    },
    {
      id: 'demo_oppenheimer',
      tmdbId: 872585,
      title: 'Oppenheimer',
      mediaType: 'movie',
      posterPath: 'https://image.tmdb.org/t/p/w500/8Gxv8gSFCU0XGDykEGv7zR1n2ua.jpg',
      backdropPath: 'https://image.tmdb.org/t/p/w780/neeNHeXjMF5fXoCJRsOmkNGC7q.jpg',
      year: '2023',
      status: 'to-watch',
      isAnime: false,
      userName,
      addedAt: new Date(2026, 2, 1),
      source: 'tmdb',
      synopsis: 'The story of J. Robert Oppenheimer and the making of the atomic bomb.',
      airingStatus: 'Released',
      format: 'Movie',
      studio: '',
      genres: ['Drama', 'History'],
      score: 8.1,
      remindMe: false,
    },
    {
      id: 'demo_lastofus',
      tmdbId: 100088,
      title: 'The Last of Us',
      mediaType: 'tv',
      posterPath: 'https://image.tmdb.org/t/p/w500/dmo6TYuuJgaYinXBPjrgG9mB5od.jpg',
      backdropPath: 'https://image.tmdb.org/t/p/w780/lY2DhbA7Hy44fAKddr06UrXWWaQ.jpg',
      year: '2023',
      status: 'to-watch',
      isAnime: false,
      userName,
      addedAt: new Date(2026, 1, 26),
      source: 'tmdb',
      synopsis: 'A hardened survivor escorts a teenage girl across a ruined America.',
      airingStatus: 'Returning Series',
      format: 'TV',
      studio: '',
      genres: ['Drama', 'Sci-Fi & Fantasy'],
      score: 8.5,
      episodeCount: 16,
      remindMe: false,
    },
  ];
  demoWatchlist.set(userName, seeded);
  return seeded;
}

function detectAnime(item: Record<string, unknown>): boolean {
  const lang = String(item.original_language ?? '').toLowerCase();
  const genres = Array.isArray(item.genre_ids)
    ? item.genre_ids.map(Number)
    : Array.isArray(item.genres)
      ? item.genres.map((g) => Number((g as Record<string, unknown>)?.id ?? 0))
      : [];
  return lang === 'ja' && genres.includes(16);
}

function mapResult(item: Record<string, unknown>, forcedType?: string): MediaItem {
  const mediaType = forcedType ?? String(item.media_type ?? 'movie');
  const title =
    mediaType === 'movie'
      ? String(item.title ?? item.name ?? 'Unknown Title')
      : String(item.name ?? item.title ?? 'Unknown Title');
  const poster = typeof item.poster_path === 'string' ? item.poster_path : '';
  const backdrop = typeof item.backdrop_path === 'string' ? item.backdrop_path : '';
  const releaseDate = String(item.release_date ?? item.first_air_date ?? '');
  return {
    id: '',
    tmdbId: Number(item.id ?? 0) || 0,
    title,
    mediaType,
    posterPath: poster ? `${TmdbImages.poster}${poster}` : '',
    backdropPath: backdrop ? `${TmdbImages.backdrop}${backdrop}` : '',
    year: releaseDate.length >= 4 ? releaseDate.slice(0, 4) : '',
    status: '',
    isAnime: detectAnime(item),
    userName: '',
    addedAt: new Date(),
    source: 'tmdb',
    synopsis: String(item.overview ?? ''),
    airingStatus: '',
    format: '',
    studio: '',
    genres: Array.isArray(item.genres)
      ? item.genres.map((g) => String((g as Record<string, unknown>)?.name ?? '')).filter(Boolean)
      : [],
    score: typeof item.vote_average === 'number' ? item.vote_average : undefined,
    remindMe: false,
    originalLanguage:
      typeof item.original_language === 'string' && item.original_language.trim()
        ? item.original_language.trim().toLowerCase()
        : undefined,
  };
}

function fromFirestoreDoc(data: Record<string, unknown>, id: string): MediaItem {
  const poster = String(data.posterPath ?? '');
  const backdrop = String(data.backdropPath ?? '');
  const tsAdded = data.addedAt as Timestamp | undefined;
  const tsProg = data.progressUpdatedAt as Timestamp | undefined;
  const tsRated = data.ratedAt as Timestamp | undefined;
  return {
    id,
    tmdbId: Number(data.tmdbId ?? 0) || 0,
    title: String(data.title ?? 'Unknown Title'),
    mediaType: String(data.mediaType ?? 'movie'),
    posterPath: poster,
    backdropPath: backdrop,
    year: String(data.year ?? ''),
    status: String(data.status ?? ''),
    isAnime: Boolean(data.isAnime),
    userName: String(data.userName ?? ''),
    addedAt: tsAdded?.toDate ? tsAdded.toDate() : new Date(),
    source: String(data.source ?? 'tmdb'),
    anilistId: typeof data.anilistId === 'number' ? data.anilistId : undefined,
    synopsis: String(data.synopsis ?? ''),
    episodeCount: typeof data.episodeCount === 'number' ? data.episodeCount : undefined,
    airingStatus: String(data.airingStatus ?? ''),
    format: String(data.format ?? ''),
    studio: String(data.studio ?? ''),
    genres: Array.isArray(data.genres) ? data.genres.map(String) : [],
    score: typeof data.score === 'number' ? data.score : undefined,
    userRating: typeof data.userRating === 'number' ? data.userRating : undefined,
    ratedAt: tsRated?.toDate ? tsRated.toDate() : undefined,
    currentSeason: typeof data.currentSeason === 'number' ? data.currentSeason : undefined,
    currentEpisode: typeof data.currentEpisode === 'number' ? data.currentEpisode : undefined,
    currentTimestamp: typeof data.currentTimestamp === 'number' ? data.currentTimestamp : undefined,
    durationSeconds: typeof data.durationSeconds === 'number' ? data.durationSeconds : undefined,
    progressUpdatedAt: tsProg?.toDate ? tsProg.toDate() : undefined,
    remindMe: Boolean(data.remindMe),
    trailerYoutubeId: typeof data.trailerYoutubeId === 'string' ? data.trailerYoutubeId : undefined,
  };
}

const TMDB_CACHE_TTL_MS = 5 * 60 * 1000;
const TMDB_CACHE_MAX = 120;
const TMDB_PERSIST_KEY = 'tmdb_http_cache_v1';
const TMDB_PERSIST_MAX = 40;
const tmdbCache = new Map<string, { data: Record<string, unknown>; ts: number }>();
const tmdbInFlight = new Map<string, Promise<Record<string, unknown> | null>>();
let tmdbPersistLoaded = false;

clearOnLogout(tmdbCache);

if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    tmdbPersistLoaded = false;
    Prefs.remove(TMDB_PERSIST_KEY);
  });
}

function hydrateTmdbCache(): void {
  if (tmdbPersistLoaded) return;
  tmdbPersistLoaded = true;
  try {
    const entries = Prefs.get(TMDB_PERSIST_KEY) as Array<[string, { data: Record<string, unknown>; ts: number }]> | null;
    if (!Array.isArray(entries)) return;
    const now = Date.now();
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [k, v] = entry;
      if (typeof k !== 'string' || !v || typeof v.ts !== 'number' || now - v.ts > TMDB_CACHE_TTL_MS) continue;
      tmdbCache.set(k, v);
    }
  } catch {
    return;
  }
}

let tmdbPersistTimer: number | null = null;
function schedulePersistTmdbCache(): void {
  if (typeof window === 'undefined' || tmdbPersistTimer != null) return;
  tmdbPersistTimer = window.setTimeout(() => {
    tmdbPersistTimer = null;
    try {
      const now = Date.now();
      const fresh: Array<[string, { data: Record<string, unknown>; ts: number }]> = [];
      for (const [k, v] of tmdbCache.entries()) {
        if (now - v.ts <= TMDB_CACHE_TTL_MS) fresh.push([k, v]);
      }
      const trimmed = fresh.slice(-TMDB_PERSIST_MAX);
      Prefs.set(TMDB_PERSIST_KEY, trimmed);
    } catch {
      return;
    }
  }, 500);
}

function getCachedTmdb(key: string): Record<string, unknown> | null {
  hydrateTmdbCache();
  const entry = tmdbCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > TMDB_CACHE_TTL_MS) {
    tmdbCache.delete(key);
    return null;
  }
  tmdbCache.delete(key);
  tmdbCache.set(key, entry);
  return entry.data;
}

function setCachedTmdb(key: string, data: Record<string, unknown>): void {
  setBoundedCache(tmdbCache, key, { data, ts: Date.now() }, TMDB_CACHE_MAX);
  schedulePersistTmdbCache();
}

async function tmdbJson(pathWithQuery: string): Promise<Record<string, unknown> | null> {
  const normalizedPath = pathWithQuery.startsWith('/') ? pathWithQuery : `/${pathWithQuery}`;
  const url = `${TMDB_BASE}${normalizedPath}`;
  if (AgentMode.demo) {
    return agentTmdbResponse(url);
  }
  const cached = getCachedTmdb(normalizedPath);
  if (cached) return cached;
  const pending = tmdbInFlight.get(normalizedPath);
  if (pending) return pending;

  const task = (async (): Promise<Record<string, unknown> | null> => {
    // Bound auth/token acquisition: while pending, this path's in-flight
    // dedupe entry is retained for every later caller, so a hung token
    // refresh (flaky mobile data at first browse) pinned the spinner until
    // reload. On timeout return null — already this fetch's failure mode —
    // which also clears the dedupe entry in the finally below.
    // One shared auth-ready wait (bounded) instead of racing each request
    // against its own 3s clock: on a slow cold sign-in every rail returned
    // null and nothing retried until remount. Feature services must not
    // import core/services/auth (circular-init guard), so the shared wait
    // lives here; getIdTokenBounded already bounds the token fetch below.
    await waitForAuthReadyShared();
    const user = auth.currentUser;
    if (!user) return null;
    try {
      const token = await getIdTokenBounded(user);
      if (!token) return null;
      const edgeUrl = buildEdgeTmdbUrl(normalizedPath);
      const resp = await fetchEdgeWithFallback('proxyTmdb', edgeUrl, url, { headers: { Authorization: `Bearer ${token}` } }, 12000);
      if (!resp.ok) return null;
      const data = (await resp.json()) as Record<string, unknown>;
      setCachedTmdb(normalizedPath, data);
      return data;
    } catch (e) {
      Logger.w(`TMDB fetch failed (${pathWithQuery}): ${String(e)}`);
      return null;
    }
  })();

  tmdbInFlight.set(normalizedPath, task);
  try {
    return await task;
  } finally {
    tmdbInFlight.delete(normalizedPath);
  }
}

export async function fetchTrending(region = 'all', timeWindow = 'week'): Promise<MediaItem[]> {
  const data = await tmdbJson(`/trending/${region}/${timeWindow}`);
  const results = Array.isArray(data?.results) ? (data.results as Record<string, unknown>[]) : [];
  return results.map((r) => mapResult(r));
}

export async function fetchTrendingByCountry(countryCode: string): Promise<MediaItem[]> {
  const data = await tmdbJson(`/trending/all/day?region=${encodeURIComponent(countryCode)}`);
  const results = Array.isArray(data?.results) ? (data.results as Record<string, unknown>[]) : [];
  return results.map((r) => mapResult(r));
}

export async function fetchPopularTVShows(page = 1): Promise<MediaItem[]> {
  const data = await tmdbJson(`/tv/popular?page=${page}`);
  const results = Array.isArray(data?.results) ? (data.results as Record<string, unknown>[]) : [];
  return results.map((r) => mapResult(r, 'tv'));
}

export async function fetchUpcoming(region = 'PH', page = 1): Promise<MediaItem[]> {
  const data = await tmdbJson(`/movie/upcoming?region=${encodeURIComponent(region)}&page=${page}`);
  const results = Array.isArray(data?.results) ? (data.results as Record<string, unknown>[]) : [];
  return results.map((r) => mapResult(r, 'movie'));
}

export async function discoverMedia(opts: {
  mediaType?: 'movie' | 'tv';
  sortBy?: string;
  withGenres?: number[];
  withoutGenres?: number[];
  withOriginalLanguage?: string;
  yearGte?: number;
  yearLte?: number;
  voteAverageGte?: number;
  voteCountGte?: number;
  page?: number;
  /** Throw instead of returning an empty page when the request fails. */
  failOnError?: boolean;
}): Promise<{ results: MediaItem[]; totalPages: number }> {
  const mt = opts.mediaType ?? 'movie';
  const params = new URLSearchParams({
    include_adult: 'false',
    page: String(opts.page ?? 1),
    sort_by: opts.sortBy ?? 'popularity.desc',
  });
  if (opts.withGenres?.length) params.set('with_genres', opts.withGenres.join(','));
  if (opts.withoutGenres?.length) params.set('without_genres', opts.withoutGenres.join(','));
  if (opts.withOriginalLanguage) params.set('with_original_language', opts.withOriginalLanguage);
  if (opts.yearGte) {
    params.set(mt === 'movie' ? 'primary_release_date.gte' : 'first_air_date.gte', `${opts.yearGte}-01-01`);
  }
  if (opts.yearLte) {
    params.set(mt === 'movie' ? 'primary_release_date.lte' : 'first_air_date.lte', `${opts.yearLte}-12-31`);
  }
  if (opts.voteAverageGte) params.set('vote_average.gte', String(opts.voteAverageGte));
  if (opts.voteCountGte) params.set('vote_count.gte', String(opts.voteCountGte));

  const data = await tmdbJson(`/discover/${mt}?${params.toString()}`);
  if (data == null && opts.failOnError) throw new Error(`TMDB discover failed (${mt})`);
  const raw = Array.isArray(data?.results) ? (data.results as Record<string, unknown>[]) : [];
  return {
    results: raw.map((r) => mapResult(r, mt)),
    totalPages: Number(data?.total_pages ?? 1) || 1,
  };
}

export async function searchMulti(
  queryStr: string,
  page = 1,
  { failOnError = false }: { failOnError?: boolean } = {},
): Promise<{ results: MediaItem[]; totalPages: number }> {
  const q = queryStr.trim();
  if (!q) return { results: [], totalPages: 1 };
  const data = await tmdbJson(`/search/multi?query=${encodeURIComponent(q)}&include_adult=false&page=${page}`);
  if (data == null && failOnError) throw new Error('TMDB search failed');
  const raw = Array.isArray(data?.results) ? (data.results as Record<string, unknown>[]) : [];
  const filtered = raw.filter((r) => r.media_type === 'movie' || r.media_type === 'tv' || AgentMode.demo);
  return {
    results: filtered.map((r) => mapResult(r)),
    totalPages: Number(data?.total_pages ?? 1) || 1,
  };
}

export async function fetchMediaDetails(tmdbId: number, mediaType: string): Promise<Record<string, unknown> | null> {
  return tmdbJson(`/${mediaType}/${tmdbId}?append_to_response=videos,release_dates,content_ratings`);
}

export interface CastMember {
  id: number;
  name: string;
  character: string;
  profilePath: string;
}

export async function fetchCredits(tmdbId: number, mediaType: string): Promise<CastMember[]> {
  const data = await tmdbJson(`/${mediaType}/${tmdbId}/credits`);
  const cast = Array.isArray(data?.cast) ? (data.cast as Record<string, unknown>[]) : [];
  return cast.slice(0, 15).map((c) => ({
    id: Number(c.id ?? 0),
    name: String(c.name ?? 'Unknown'),
    character: String(c.character ?? ''),
    profilePath: typeof c.profile_path === 'string' && c.profile_path ? `${TmdbImages.profile}${c.profile_path}` : '',
  }));
}

export async function fetchSimilar(tmdbId: number, mediaType: string): Promise<MediaItem[]> {
  const data = await tmdbJson(`/${mediaType}/${tmdbId}/similar`);
  const raw = Array.isArray(data?.results) ? (data.results as Record<string, unknown>[]) : [];
  return raw.map((r) => mapResult(r, mediaType));
}

export interface TvEpisode {
  id: number;
  episodeNumber: number;
  seasonNumber: number;
  name: string;
  overview: string;
  stillPath: string;
  runtime?: number;
  airDate?: string;
  /** The raw `still_path` (TmdbImages rebases it). */
  stillRaw?: string;
}

export async function fetchSeasonEpisodes(tmdbId: number, seasonNumber: number): Promise<TvEpisode[]> {
  const data = await tmdbJson(`/tv/${tmdbId}/season/${seasonNumber}`);
  const raw = Array.isArray(data?.episodes) ? (data.episodes as Record<string, unknown>[]) : [];
  return raw.map((e) => ({
    id: Number(e.id ?? 0),
    episodeNumber: Number(e.episode_number ?? 1),
    seasonNumber: Number(e.season_number ?? seasonNumber),
    name: String(e.name ?? `Episode ${e.episode_number ?? 1}`),
    overview: String(e.overview ?? ''),
    stillPath: typeof e.still_path === 'string' && e.still_path ? `${TmdbImages.backdrop}${e.still_path}` : '',
    runtime: typeof e.runtime === 'number' ? e.runtime : undefined,
    airDate: typeof e.air_date === 'string' ? e.air_date : undefined,
    stillRaw: typeof e.still_path === 'string' ? e.still_path : undefined,
  }));
}

export function watchCinemaWatchlist(userName: string): Source<MediaItem[]> {
  if (!userName) {
    return (l) => {
      queueMicrotask(() => l.data([]));
      return () => {};
    };
  }
  if (AgentMode.demo) {
    ensureDemoWatchlist(userName);
    return (l) =>
      demoWatchlistChanges.source({
        data: (all) => l.data(all[userName] ?? []),
      });
  }
  // Shares the watchlistService stream (keyed by user+limit) instead of a
  // second live subscription with a different shape. The Cinema page uses a
  // 500-doc window while dashboard shelves use 60; the wrong `max` key on the
  // dashboard would open a second stream, so the page keeps its own window.
  // The 500 cap is contractual: MediaShelves documents that older titles
  // ride this Cinema stream (dashboard keeps only 60/user). Library/My List
  // derives solely from this window, so trimming it silently drops older
  // watched/to-watch titles with no error — keep the full 500 (plus the
  // progress arm's newest 80 inside watchUserWatchList) until a paged
  // Library fetch exists.
  // Lazy-imported to avoid a tmdbService <-> dashboard cycle: watchlistService
  // only needs dashboardLive, not this module.
  return lazySource(async () => {
    // The ownership migration is triggered once per unlock at the Gateway;
    // firing it here too made every weekly Cinema open scan the whole
    // watch_list collection on the phone.
    const { watchUserWatchList } = await import('./watchlistService');
    const shared = watchUserWatchList(userName, 500);
    // Adapt the shared WatchMediaItem shape to MediaItem with explicit field
    // mapping. Detail-only fields (synopsis, genres, scores, backdrop, year)
    // are not carried by the shared stream; rows only need poster/title/
    // status/progress, and tap-through fetches full details by tmdbId, so
    // empty defaults here match docs that never stored those fields.
    const adapted: Source<MediaItem[]> = (listener) =>
      shared({
        data: (items) =>
          listener.data(
            items.map((item) => ({
              id: item.id,
              tmdbId: item.tmdbId,
              anilistId: item.anilistId,
              title: item.title,
              mediaType: item.mediaType,
              posterPath: item.posterUrl,
              backdropPath: item.backdropPath,
              year: item.year,
              status: item.status,
              isAnime: item.isAnime,
              userName: item.userName,
              addedAt: item.addedAt,
              progressUpdatedAt: item.progressUpdatedAt,
              source: item.source,
              synopsis: item.synopsis,
              airingStatus: item.airingStatus,
              format: item.format,
              studio: item.studio,
              genres: item.genres,
              score: item.score,
              userRating: item.userRating,
              ratedAt: item.ratedAt,
              currentSeason: item.currentSeason,
              currentEpisode: item.currentEpisode,
              currentTimestamp: item.currentTimestamp,
              durationSeconds: item.durationSeconds,
              episodeCount: item.episodeCount,
              remindMe: item.remindMe,
              trailerYoutubeId: item.trailerYoutubeId,
              originalLanguage: item.originalLanguage,
            })),
          ),
        error: listener.error,
        done: listener.done,
      });
    return adapted;
  });
}

// Targeted membership lookup: an equality query on tmdbId (+ anilistId for
// anime-shaped docs) finds the doc at any collection size, unlike an
// unordered limit(500) scan that returns an arbitrary ID-sorted subset.
async function watchlistMembershipDocs(item: { tmdbId: number; anilistId?: number | null }, userName: string) {
  const { db, fs } = await loadFirestore();
  const byTmdb = await withGetTimeout(
    fs.getDocs(
      fs.query(fs.collection(db, 'watch_list'), fs.where('tmdbId', '==', item.tmdbId), fs.where('userName', '==', userName), fs.limit(20)),
    ),
    'watchlist membership lookup',
  );
  const docs = [...byTmdb.docs];
  if ((item.anilistId ?? 0) > 0) {
    try {
      const byAnilist = await withGetTimeout(
        fs.getDocs(
          fs.query(fs.collection(db, 'watch_list'), fs.where('anilistId', '==', item.anilistId), fs.where('userName', '==', userName), fs.limit(20)),
        ),
        'watchlist membership lookup',
      );
      const seen = new Set(docs.map((d) => d.id));
      for (const d of byAnilist.docs) if (!seen.has(d.id)) docs.push(d);
    } catch (e) {
      Logger.w(`watchlist anilistId lookup unavailable, using tmdbId results only: ${String(e)}`);
    }
  }
  return docs;
}

const watchlistWriteChains = new Map<string, Promise<unknown>>();
clearOnLogout(watchlistWriteChains);

// Serialised watchlist writes span awaits (lookup, then write). `clearOnLogout`
// empties the chain map but cannot stop an in-flight task, so a pre-logout
// task could write after the next profile signs in (CODING_STANDARDS: capture
// generation/UID across awaits and discard stale work, as aiChat does).
// The guard captures the monotonic logout epoch + UID synchronously in each
// exported wrapper (enqueue time, before serialiseByKey dequeues) and is
// threaded into the Unlocked task; bail once either changes.
function watchGuard(): () => boolean {
  const epoch = logoutEpochNow();
  const uid = auth.currentUser?.uid ?? '';
  return () => epoch !== logoutEpochNow() || (auth.currentUser?.uid ?? '') !== uid;
}

export function setListMembership(
  item: MediaItem,
  userName: string,
  add: boolean,
  opts?: { animeFields?: Record<string, unknown> },
): Promise<void> {
  const guard = watchGuard();
  return serialiseByKey(watchlistWriteChains, `watchlist:${userName}:${catalogKeyOf(item)}`, () => setListMembershipUnlocked(item, userName, add, opts, guard));
}

async function setListMembershipUnlocked(
  item: MediaItem,
  userName: string,
  add: boolean,
  opts: { animeFields?: Record<string, unknown> } | undefined,
  guard: () => boolean,
): Promise<void> {
  const key = catalogKeyOf(item);
  if (AgentMode.demo) {
    const prev = demoWatchlist.get(userName) ?? [];
    if (add) {
      if (!prev.some((x) => catalogKeyOf(x) === key)) {
        demoWatchlist.set(userName, [{ ...item, status: 'to-watch', userName, addedAt: new Date() }, ...prev]);
      }
    } else {
      demoWatchlist.set(
        userName,
        prev.filter((x) => catalogKeyOf(x) !== key),
      );
    }
    demoWatchlistChanges.emit();
    return;
  }

  if (guard()) return;
  const { db, fs } = await loadFirestore();
  if (guard()) return;
  const membershipDocs = await watchlistMembershipDocs(item, userName);
  if (guard()) return;
  const matches = membershipDocs.filter((d) => {
    const data = d.data();
    if (item.isAnime && (item.anilistId ?? 0) > 0 && data.anilistId === item.anilistId) return true;
    return (
      Number(data.tmdbId ?? 0) === item.tmdbId &&
      String(data.source ?? 'tmdb') === (item.source || 'tmdb') &&
      String(data.mediaType ?? 'movie').toLowerCase() === item.mediaType.toLowerCase()
    );
  });
  const existing = matches[0];

  if (add) {
    if (existing) {
      await withGetTimeout(fs.updateDoc(existing.ref, { status: 'to-watch', title: item.title, posterPath: item.posterPath, ...(opts?.animeFields ?? {}) }), 'watchlist membership update', 15_000, true);
      if (guard()) return;
      for (const dup of matches.slice(1)) {
        await deleteDuplicateWatchlistDoc(fs, dup.ref);
        if (guard()) return;
      }
    } else {
      const ref = fs.doc(fs.collection(db, 'watch_list'));
      await withGetTimeout(fs.setDoc(ref, {
        tmdbId: item.tmdbId,
        title: item.title,
        mediaType: item.mediaType,
        posterPath: item.posterPath,
        backdropPath: item.backdropPath,
        year: item.year,
        status: 'to-watch',
        isAnime: item.isAnime,
        userName,
        source: item.source || 'tmdb',
        ...(item.anilistId != null ? { anilistId: item.anilistId } : {}),
        ...(opts?.animeFields ?? {}),
        genres: item.genres,
        score: item.score ?? null,
        addedAt: fs.serverTimestamp(),
        monthDay: monthDay(new Date()),
      }), 'watchlist membership add', 15_000, true);
    }
  } else if (matches.length > 0) {
    const batch = fs.writeBatch(db);
    for (const match of matches) batch.delete(match.ref);
    await withGetTimeout(batch.commit(), 'watchlist membership remove', 15_000, true);
  }
}

export function saveWatchProgress(
  item: Pick<
    MediaItem,
    'tmdbId' | 'title' | 'mediaType' | 'posterPath' | 'backdropPath' | 'year' | 'isAnime' | 'source' | 'anilistId' | 'episodeCount' | 'format'
  >,
  userName: string,
  opts: {
    season?: number;
    episode?: number;
    timestamp?: number;
    durationSeconds?: number;
    status?: string;
  },
): Promise<void> {
  const guard = watchGuard();
  return serialiseByKey(watchlistWriteChains, `watchlist:${userName}:${catalogKeyOf(item)}`, () => saveWatchProgressUnlocked(item, userName, opts, guard));
}

async function saveWatchProgressUnlocked(
  item: Pick<
    MediaItem,
    'tmdbId' | 'title' | 'mediaType' | 'posterPath' | 'backdropPath' | 'year' | 'isAnime' | 'source' | 'anilistId' | 'episodeCount' | 'format'
  >,
  userName: string,
  opts: {
    season?: number;
    episode?: number;
    timestamp?: number;
    durationSeconds?: number;
    status?: string;
  },
  guard: () => boolean,
): Promise<void> {
  if (!userName) return;
  const isMovie = item.mediaType.trim().toLowerCase() !== 'tv' || (item.format ?? '').trim().toLowerCase() === 'movie';
  const finale = !isMovie && item.episodeCount != null && item.episodeCount > 1 && opts.episode != null && opts.episode >= item.episodeCount;
  const effectiveStatus =
    finale && (opts.status == null || opts.status.toLowerCase().includes('watching'))
      ? 'watched-self'
      : (opts.status ?? 'watching-self');

  if (AgentMode.demo) {
    const key = catalogKeyOf(item);
    const prev = demoWatchlist.get(userName) ?? [];
    const idx = prev.findIndex((x) => catalogKeyOf(x) === key);
    const updated: MediaItem = {
      ...(idx >= 0
        ? prev[idx]
        : {
            ...item,
            id: key,
            genres: [],
            synopsis: '',
            airingStatus: '',
            format: item.format ?? '',
            studio: '',
            remindMe: false,
            addedAt: new Date(),
            userName,
          }),
      status: effectiveStatus,
      currentSeason: opts.season,
      currentEpisode: opts.episode,
      currentTimestamp: opts.timestamp,
      durationSeconds: opts.durationSeconds,
      progressUpdatedAt: new Date(),
    };
    const next = [...prev];
    if (idx >= 0) next[idx] = updated;
    else next.unshift(updated);
    demoWatchlist.set(userName, next);
    demoWatchlistChanges.emit();
    return;
  }

  if (guard()) return;
  const { db, fs } = await loadFirestore();
  if (guard()) return;
  const membershipDocs = await watchlistMembershipDocs(item, userName);
  if (guard()) return;
  const matches = membershipDocs.filter((d) => {
    const data = d.data();
    if (item.isAnime && (item.anilistId ?? 0) > 0 && data.anilistId === item.anilistId) return true;
    return (
      Number(data.tmdbId ?? 0) === item.tmdbId && String(data.mediaType ?? 'movie').toLowerCase() === item.mediaType.toLowerCase()
    );
  });
  const existing = matches[0];
  const payload = {
    tmdbId: item.tmdbId,
    title: item.title,
    mediaType: item.mediaType,
    posterPath: item.posterPath,
    backdropPath: item.backdropPath,
    year: item.year,
    isAnime: item.isAnime,
    userName,
    source: item.source || 'tmdb',
    status: effectiveStatus,
    ...(item.anilistId != null ? { anilistId: item.anilistId } : {}),
    ...(item.episodeCount != null ? { episodeCount: item.episodeCount } : {}),
    ...(item.format ? { format: item.format } : {}),
    ...(opts.season != null ? { currentSeason: opts.season } : {}),
    ...(opts.episode != null ? { currentEpisode: opts.episode } : {}),
    ...(opts.timestamp != null ? { currentTimestamp: opts.timestamp } : {}),
    ...(opts.durationSeconds != null ? { durationSeconds: opts.durationSeconds } : {}),
    progressUpdatedAt: fs.serverTimestamp(),
  };
  if (existing) {
    await withGetTimeout(fs.updateDoc(existing.ref, payload), 'watch progress save', 15_000, true);
    if (guard()) return;
    for (const dup of matches.slice(1)) {
      await deleteDuplicateWatchlistDoc(fs, dup.ref);
      if (guard()) return;
    }
  } else {
    const ref = fs.doc(fs.collection(db, 'watch_list'));
    await withGetTimeout(fs.setDoc(ref, { ...payload, addedAt: fs.serverTimestamp(), monthDay: monthDay(new Date()) }), 'watch progress save', 15_000, true);
  }
}

export function clearWatchProgress(item: MediaItem, userName: string): Promise<void> {
  const guard = watchGuard();
  return serialiseByKey(watchlistWriteChains, `watchlist:${userName}:${catalogKeyOf(item)}`, () => clearWatchProgressUnlocked(item, userName, guard));
}

async function clearWatchProgressUnlocked(item: MediaItem, userName: string, guard: () => boolean): Promise<void> {
  if (!userName) return;
  if (AgentMode.demo) {
    const key = catalogKeyOf(item);
    demoWatchlist.set(
      userName,
      (demoWatchlist.get(userName) ?? []).map((x) =>
        catalogKeyOf(x) === key ? { ...x, status: 'to-watch', currentTimestamp: undefined, durationSeconds: undefined } : x,
      ),
    );
    demoWatchlistChanges.emit();
    return;
  }
  if (item.id) {
    if (guard()) return;
    const { db, fs } = await loadFirestore();
    if (guard()) return;
    await withGetTimeout(fs.updateDoc(fs.doc(db, 'watch_list', item.id), {
      status: 'to-watch',
      currentTimestamp: null,
      durationSeconds: null,
      progressUpdatedAt: null,
    }), 'watch progress clear', 15_000, true);
  }
}

const WATCHED = new Set(['watched', 'watched-khent', 'watched-clair', 'watched-both', 'watched-self']);
const WATCHING = new Set(['watching', 'watching-khent', 'watching-clair', 'watching-both', 'watching-self', 'watching-together']);

export function isSeriesCompleted(
  item: Pick<MediaItem, 'mediaType' | 'format' | 'episodeCount' | 'currentEpisode'>,
): boolean {
  const isMovie = item.mediaType.trim().toLowerCase() !== 'tv' || item.format.trim().toLowerCase() === 'movie';
  if (isMovie || item.episodeCount == null || item.episodeCount <= 1 || item.currentEpisode == null) return false;
  return item.currentEpisode >= item.episodeCount;
}

/** `MediaItem.isWatched`: a watched status, or a series whose last episode is reached. */
export function isWatchedItem(item: MediaItem): boolean {
  if (WATCHED.has(item.status.trim().toLowerCase())) return true;
  return isSeriesCompleted(item);
}

/** `MediaItem.isCurrentlyWatching`: actively watching and not yet completed. */
export function isCurrentlyWatchingItem(item: MediaItem): boolean {
  if (isWatchedItem(item)) return false;
  const s = item.status.trim().toLowerCase();
  return WATCHING.has(s) || s.includes('watching');
}

/** `getWatchListFromThisDay`: titles added on today's date in earlier years (none in agent mode). */
export async function getWatchListFromThisDay(): Promise<MediaItem[]> {
  if (AgentMode.isActive.value) return [];
  const now = new Date();
  const md = `${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  try {
    const { db, fs } = await loadFirestore();
    const col = fs.collection(db, 'watch_list');
    let snap = await withGetTimeout(fs.getDocs(fs.query(col, fs.where('monthDay', '==', md), fs.limit(200))), 'watchlist on-this-day');
    if (snap.empty) {
      // Fallback for pre-monthDay legacy docs only. Bounded tight: the old
      // 500-doc scan ran on every dashboard mount because the fast-path
      // field was never written. New writes carry monthDay and the weekly
      // migration backfills the rest, so this shrinks to a no-op over time.
      snap = await withGetTimeout(fs.getDocs(fs.query(col, fs.orderBy('addedAt', 'desc'), fs.limit(50))), 'watchlist on-this-day fallback');
    }
    const seen = new Set<string>();
    const out: MediaItem[] = [];
    for (const d of snap.docs) {
      const item = fromFirestoreDoc(d.data(), d.id);
      const key = catalogKeyOf(item);
      if (
        item.addedAt.getMonth() === now.getMonth() &&
        item.addedAt.getDate() === now.getDate() &&
        item.addedAt.getFullYear() !== now.getFullYear() &&
        !seen.has(key)
      ) {
        seen.add(key);
        out.push(item);
      }
    }
    return out;
  } catch (e) {
    // Propagate: the only caller (On This Day) must distinguish failure
    // from a genuine empty result, or it overwrites its cache with [].
    Logger.e('Error getting on-this-day watchlist items', e);
    throw e;
  }
}

export interface CinemaReview {
  id: string;
  author: string;
  content: string;
  rating?: number;
  avatar: string;
}

export async function fetchReviews(tmdbId: number, mediaType: string): Promise<CinemaReview[]> {
  const data = await tmdbJson(`/${mediaType}/${tmdbId}/reviews`);
  const raw = Array.isArray(data?.results) ? (data.results as Record<string, unknown>[]) : [];
  return raw.slice(0, 8).map((r) => {
    const details = (r.author_details ?? {}) as Record<string, unknown>;
    return {
      id: String(r.id ?? ''),
      author: String(r.author ?? 'Anonymous'),
      content: String(r.content ?? ''),
      rating: typeof details.rating === 'number' ? details.rating : undefined,
      avatar: typeof details.avatar_path === 'string' ? `${TmdbImages.profile}${details.avatar_path}` : '',
    };
  });
}

const trailerCache = new Map<string, string | null>();
const TRAILER_CACHE_MAX = 80;
clearOnLogout(tmdbCache, trailerCache);

/** TMDBTrailerService.fetchTrailerKey: official YouTube trailer, then any trailer, then any YouTube video. */
export async function fetchTrailerKey(tmdbId: number, mediaType: string): Promise<string | null> {
  const cacheKey = `${mediaType}_${tmdbId}`;
  if (trailerCache.has(cacheKey)) return trailerCache.get(cacheKey)!;
  const data = await tmdbJson(`/${mediaType}/${tmdbId}/videos`);
  if (data == null) return null;
  const results = Array.isArray(data.results) ? (data.results as Record<string, unknown>[]) : [];
  const trailer =
    results.find((v) => v.site === 'YouTube' && v.type === 'Trailer' && v.official === true) ??
    results.find((v) => v.site === 'YouTube' && v.type === 'Trailer') ??
    results.find((v) => v.site === 'YouTube');
  const key = typeof trailer?.key === 'string' ? trailer.key : null;
  setBoundedCache(trailerCache, cacheKey, key, TRAILER_CACHE_MAX);
  return key;
}

export async function isAnimeByTmdbId(tmdbId: number, mediaType: string): Promise<boolean> {
  const details = await fetchMediaDetails(tmdbId, mediaType);
  return details != null && detectAnime(details);
}

const COUPLE_USERS = new Set(['khentsgdz', 'clairjassen']);
const COUPLE_STATUSES = new Set(['watching-khent', 'watching-clair', 'watching-both', 'watched-khent', 'watched-clair', 'watched-both']);

/** TMDBWatchlistService.resolveStatusOwner: partner statuses live on that partner's doc. */
export function resolveStatusOwner(status: string): string | null {
  if (status === 'watched-clair' || status === 'watching-clair') return 'clairjassen';
  if (status === 'watched-khent' || status === 'watching-khent') return 'khentsgdz';
  return null;
}

function toSelfStatus(status: string): string {
  if (status === 'watched-clair' || status === 'watched-khent') return 'watched-self';
  if (status === 'watching-clair' || status === 'watching-khent') return 'watching-self';
  return status;
}

const catalogIdOf = (item: MediaItem) => (item.tmdbId > 0 ? item.tmdbId : (item.anilistId ?? 0));

async function findCatalogDocs(item: MediaItem, userName: string) {
  const { db, fs } = await loadFirestore();
  const id = catalogIdOf(item);
  const snap = await withGetTimeout(
    fs.getDocs(fs.query(fs.collection(db, 'watch_list'), fs.where('tmdbId', '==', id), fs.where('userName', '==', userName), fs.limit(20))),
    'watchlist catalog lookup',
  );
  const mt = (v: unknown) => (String(v ?? 'movie').trim().toLowerCase() === 'tv' ? 'tv' : 'movie');
  return snap.docs.filter((d) => {
    const data = d.data();
    return data.tmdbId === id && (data.source ?? 'tmdb') === item.source && mt(data.mediaType) === mt(item.mediaType);
  });
}

function demoUpsert(item: MediaItem, userName: string, status: string | null) {
  const key = catalogKeyOf(item);
  const prev = demoWatchlist.get(userName) ?? [];
  const rest = prev.filter((x) => catalogKeyOf(x) !== key);
  const old = prev.find((x) => catalogKeyOf(x) === key);
  demoWatchlist.set(userName, status == null ? rest : [{ ...(old ?? item), status, userName, addedAt: new Date() }, ...rest]);
  demoWatchlistChanges.emit();
}

/** TMDBWatchlistService.saveToWatchList. */
export function saveToWatchList(
  item: MediaItem,
  status: string,
  userName: string,
  opts: { isAnimeOverride?: boolean | null; statusOwner?: string | null } = {},
): Promise<void> {
  const owner = opts.statusOwner ?? userName;
  const guard = watchGuard();
  return serialiseByKey(watchlistWriteChains, `watchlist:${owner}:${catalogKeyOf(item)}`, () => saveToWatchListUnlocked(item, status, userName, opts, guard));
}

async function saveToWatchListUnlocked(
  item: MediaItem,
  status: string,
  userName: string,
  opts: { isAnimeOverride?: boolean | null; statusOwner?: string | null },
  guard: () => boolean,
): Promise<void> {
  if (!userName) return;
  const isCoupleOwner = COUPLE_USERS.has(userName);
  if (!isCoupleOwner && COUPLE_STATUSES.has(status)) return;
  if (opts.statusOwner != null && (!isCoupleOwner || !COUPLE_USERS.has(opts.statusOwner))) return;
  const owner = opts.statusOwner ?? userName;
  const effectiveStatus = toSelfStatus(status);
  if (AgentMode.demo) {
    demoUpsert(item, owner, effectiveStatus);
    return;
  }
  const isAnime = opts.isAnimeOverride ?? item.isAnime;
  if (guard()) return;
  const { db, fs } = await loadFirestore();
  if (guard()) return;
  const matches = await findCatalogDocs(item, owner);
  if (guard()) return;
  const existing = matches[0];
  if (existing) {
    await withGetTimeout(fs.updateDoc(existing.ref, {
      status: effectiveStatus,
      isAnime,
      addedAt: fs.serverTimestamp(),
      backdropPath: item.backdropPath,
      title: item.title,
      year: item.year,
      mediaType: item.mediaType,
      source: item.source,
      ...(item.anilistId != null ? { anilistId: item.anilistId } : {}),
      ...(item.posterPath ? { posterPath: item.posterPath } : {}),
    }), 'watchlist status save', 15_000, true);
    if (guard()) return;
    for (const dup of matches.slice(1)) {
      await deleteDuplicateWatchlistDoc(fs, dup.ref);
      if (guard()) return;
    }
  } else {
    await withGetTimeout(fs.setDoc(fs.doc(fs.collection(db, 'watch_list')), {
      tmdbId: catalogIdOf(item),
      title: item.title,
      mediaType: item.mediaType,
      posterPath: item.posterPath,
      backdropPath: item.backdropPath,
      year: item.year,
      status: effectiveStatus,
      isAnime,
      userName: owner,
      source: item.source || 'tmdb',
      ...(item.anilistId != null ? { anilistId: item.anilistId } : {}),
      synopsis: item.synopsis,
      genres: item.genres,
      ...(item.score != null ? { score: item.score } : {}),
      addedAt: fs.serverTimestamp(),
      monthDay: monthDay(new Date()),
    }), 'watchlist status save', 15_000, true);
  }
}

/** TMDBWatchlistService.removeFromWatchList. */
export function removeFromWatchList(item: MediaItem, userName: string): Promise<void> {
  const guard = watchGuard();
  return serialiseByKey(watchlistWriteChains, `watchlist:${userName}:${catalogKeyOf(item)}`, () => removeFromWatchListUnlocked(item, userName, guard));
}

async function removeFromWatchListUnlocked(item: MediaItem, userName: string, guard: () => boolean): Promise<void> {
  if (!userName) return;
  if (AgentMode.demo) {
    demoUpsert(item, userName, null);
    return;
  }
  if (guard()) return;
  const { db, fs } = await loadFirestore();
  if (guard()) return;
  const matches = await findCatalogDocs(item, userName);
  if (guard() || matches.length === 0) return;
  const batch = fs.writeBatch(db);
  for (const match of matches) batch.delete(match.ref);
  await withGetTimeout(batch.commit(), 'watchlist remove', 15_000, true);
}

/** TMDBWatchlistService.cleanStalePartnerStatus: drop the opposite watching/watched status left on the viewer's doc. */
export function cleanStalePartnerStatus(item: MediaItem, userName: string, newStatus: string): Promise<void> {
  const guard = watchGuard();
  return serialiseByKey(watchlistWriteChains, `watchlist:${userName}:${catalogKeyOf(item)}`, () => cleanStalePartnerStatusUnlocked(item, userName, newStatus, guard));
}

async function cleanStalePartnerStatusUnlocked(item: MediaItem, userName: string, newStatus: string, guard: () => boolean): Promise<void> {
  if (AgentMode.demo) return;
  const companion: Record<string, string> = {
    'watched-clair': 'watching-clair',
    'watched-khent': 'watching-khent',
    'watching-clair': 'watched-clair',
    'watching-khent': 'watched-khent',
  };
  try {
    if (guard()) return;
    const { db, fs } = await loadFirestore();
    if (guard()) return;
    const matches = await findCatalogDocs(item, userName);
    if (guard()) return;
    const stale = companion[newStatus];
    if (!stale) return;
    const toClean = matches.filter((match) => match.data().status === stale);
    if (toClean.length === 0) return;
    const batch = fs.writeBatch(db);
    for (const match of toClean) batch.update(match.ref, { status: 'to-watch' });
    await withGetTimeout(batch.commit(), 'watchlist stale-status cleanup', 15_000, true);
  } catch (e) {
    Logger.e('[WatchList] Error cleaning stale partner status', e);
  }
}

const imdbIds = new Map<string, string>();
const IMDB_ID_CACHE_MAX = 200;
clearOnLogout(imdbIds);

/** TMDBDetailsService.fetchImdbId. */
export async function fetchImdbId(id: number, mediaType: string): Promise<string | null> {
  if (id <= 0) return null;
  const key = `${mediaType}:${id}`;
  const known = imdbIds.get(key);
  if (known != null) return known || null;
  let value = '';
  try {
    if (mediaType === 'movie') {
      const d = await fetchMediaDetails(id, mediaType);
      if (typeof d?.imdb_id === 'string') value = d.imdb_id;
    } else {
      const d = await tmdbJson(`/${mediaType}/${id}/external_ids`);
      if (typeof d?.imdb_id === 'string') value = d.imdb_id;
    }
  } catch (e) {
    Logger.e(`TMDB IMDB id lookup failed for ${key}`, e);
    return null;
  }
  setBoundedCache(imdbIds, key, value, IMDB_ID_CACHE_MAX);
  return value || null;
}

const sameCatalogDoc = (data: Record<string, unknown>, id: number, source: string, mediaType: string) => {
  const mt = (v: unknown) => (String(v ?? 'movie').trim().toLowerCase() === 'tv' ? 'tv' : 'movie');
  return data.tmdbId === id && (data.source ?? 'tmdb') === source && mt(data.mediaType) === mt(mediaType);
};

async function catalogDocsFor(id: number, userName: string, source: string, mediaType: string) {
  const { db, fs } = await loadFirestore();
  const snap = await withGetTimeout(
    fs.getDocs(fs.query(fs.collection(db, 'watch_list'), fs.where('tmdbId', '==', id), fs.where('userName', '==', userName), fs.limit(20))),
    'watch progress lookup',
  );
  return snap.docs.filter((d) => sameCatalogDoc(d.data(), id, source, mediaType));
}

async function catalogDocFor(id: number, userName: string, source: string, mediaType: string) {
  const docs = await catalogDocsFor(id, userName, source, mediaType);
  return docs[0];
}

/** TMDBWatchlistService.getSavedProgress (TMDB titles; none in agent mode). */
export async function getSavedProgress(
  catalogId: number,
  userName: string,
  opts: { source: string; mediaType: string },
): Promise<MediaItem | null> {
  if (AgentMode.demo || !userName || catalogId <= 0) return null;
  try {
    const d = await catalogDocFor(catalogId, userName, opts.source, opts.mediaType);
    return d ? fromFirestoreDoc(d.data(), d.id) : null;
  } catch (e) {
    Logger.e('Error reading saved watch progress', e);
    return null;
  }
}

/** TMDBWatchlistService.updateProgress: the player's first save for this episode. */
export function updateProgress(
  item: MediaItem,
  userName: string,
  opts: { season?: number; episode?: number; timestamp?: number; durationSeconds?: number; status?: string },
): Promise<void> {
  const guard = watchGuard();
  return serialiseByKey(watchlistWriteChains, `watchlist:${userName}:${catalogKeyOf(item)}`, () => updateProgressUnlocked(item, userName, opts, guard));
}

async function updateProgressUnlocked(
  item: MediaItem,
  userName: string,
  opts: { season?: number; episode?: number; timestamp?: number; durationSeconds?: number; status?: string },
  guard: () => boolean,
): Promise<void> {
  if (!userName) return;
  if (AgentMode.demo) {
    await saveWatchProgressUnlocked(item, userName, opts, guard);
    return;
  }
  try {
    const id = catalogIdOf(item);
    if (id <= 0) return;
    if (guard()) return;
    const { db, fs } = await loadFirestore();
    if (guard()) return;
    const matchDocs = item.tmdbId > 0 ? await catalogDocsFor(item.tmdbId, userName, item.source, item.mediaType) : [];
    if (guard()) return;
    const existing = matchDocs[0];
    let status = opts.status == null ? null : toSelfStatus(opts.status);
    const isMovie = item.mediaType.trim().toLowerCase() !== 'tv' || item.format.trim().toLowerCase() === 'movie';
    const finale = !isMovie && item.episodeCount != null && item.episodeCount > 1 && opts.episode != null && opts.episode >= item.episodeCount;
    if (finale && (status == null || status.startsWith('watching'))) status = 'watched-self';
    const data: Record<string, unknown> = {
      currentSeason: opts.season ?? null,
      currentEpisode: opts.episode ?? null,
      currentTimestamp: opts.timestamp ?? null,
      durationSeconds: opts.durationSeconds ?? null,
      progressUpdatedAt: fs.serverTimestamp(),
    };
    if (status != null) data.status = status;
    if (item.episodeCount != null) data.episodeCount = item.episodeCount;
    if (existing) {
      const old = existing.data();
      if (item.posterPath && !old.posterPath) data.posterPath = item.posterPath;
      if (item.backdropPath && !old.backdropPath) data.backdropPath = item.backdropPath;
      if (item.title && !old.title) data.title = item.title;
      await withGetTimeout(fs.updateDoc(existing.ref, data), 'watch progress update', 15_000, true);
      if (guard()) return;
      for (const dup of matchDocs.slice(1)) {
        await withGetTimeout(fs.deleteDoc(dup.ref), 'watchlist duplicate cleanup', 15_000, true).catch((e) => Logger.w(`Duplicate watchlist cleanup failed: ${String(e)}`));
        if (guard()) return;
      }
    } else {
      await withGetTimeout(fs.setDoc(fs.doc(fs.collection(db, 'watch_list')), {
        tmdbId: id,
        title: item.title,
        mediaType: item.mediaType,
        posterPath: item.posterPath,
        backdropPath: item.backdropPath,
        year: item.year,
        isAnime: item.isAnime,
        userName,
        source: item.source || 'tmdb',
        ...(item.anilistId != null ? { anilistId: item.anilistId } : {}),
        ...data,
        status: status ?? 'watching-self',
        addedAt: fs.serverTimestamp(),
        monthDay: monthDay(new Date()),
      }), 'watch progress update', 15_000, true);
    }
  } catch (e) {
    Logger.e('Error updating watch progress', e);
    throw e;
  }
}

/** TMDBWatchlistService.heartbeatProgress: moves the saved spot without touching the status. */
export function heartbeatProgress(
  catalogId: number,
  userName: string,
  opts: { source: string; mediaType: string; season?: number; episode?: number; timestamp?: number; durationSeconds?: number },
): Promise<void> {
  const mt = opts.mediaType.trim().toLowerCase() === 'tv' ? 'tv' : 'movie';
  const key = `watchlist:${userName}:${opts.source || 'tmdb'}:${mt}:${catalogId}`;
  const guard = watchGuard();
  return serialiseByKey(watchlistWriteChains, key, () => heartbeatProgressUnlocked(catalogId, userName, opts, guard));
}

async function heartbeatProgressUnlocked(
  catalogId: number,
  userName: string,
  opts: { source: string; mediaType: string; season?: number; episode?: number; timestamp?: number; durationSeconds?: number },
  guard: () => boolean,
): Promise<void> {
  if (AgentMode.demo || !userName) return;
  try {
    if (guard()) return;
    const { fs } = await loadFirestore();
    if (guard()) return;
    const existing = await catalogDocFor(catalogId, userName, opts.source, opts.mediaType);
    if (!existing) return;
    if (guard()) return;
    const data: Record<string, unknown> = { progressUpdatedAt: fs.serverTimestamp() };
    if (opts.season != null) data.currentSeason = opts.season;
    if (opts.episode != null) data.currentEpisode = opts.episode;
    if (opts.timestamp != null) data.currentTimestamp = opts.timestamp;
    if (opts.durationSeconds != null) data.durationSeconds = opts.durationSeconds;
    await withGetTimeout(fs.updateDoc(existing.ref, data), 'watch progress heartbeat', 15_000, true);
  } catch (e) {
    Logger.e('Error heartbeating progress', e);
  }
}

// The migration scan reads the whole collection unfiltered, so it runs at most
// weekly per device (marker below), not on every login or subscription mount.
let watchlistMigrationPromise: Promise<number> | null = null;
const COUPLE_USERNAMES = new Set(['khentsgdz', 'clairjassen']);
let migrationIdentity: { uid: string; username: string } | null = null;
// A failed scan must not re-run on every next subscription (full-collection
// rescans on flaky data): back off for 15 minutes in-session after a failure.
let watchlistMigrationFailedAt = 0;
const WATCHLIST_MIGRATION_FAILURE_BACKOFF_MS = 15 * 60_000;
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    watchlistMigrationPromise = null;
    migrationIdentity = null;
    watchlistMigrationFailedAt = 0;
  });
}

function cachedCinemaOnly(): boolean {
  const me = auth.currentUser;
  return Boolean(
    me &&
    migrationIdentity &&
    migrationIdentity.uid === me.uid &&
    !COUPLE_USERNAMES.has(migrationIdentity.username),
  );
}

// v2: the monthDay backfill joined the migration in the audit-fix pass, so
// devices that completed v1 within the last week must run once more.
const WATCHLIST_MIGRATION_MARKER_KEY = 'watchlist_migration_done_at_v2';
const WATCHLIST_MIGRATION_TTL_MS = 7 * 24 * 60 * 60_000;
// One run's budget, mirroring the katana migration: without a cap a large
// watch_list re-scans every 500-doc page unbounded on every weekly trigger
// (and after any single patch failure +15min backoff) even when zero patches
// are needed. Partial progress is kept; a capped run leaves the marker unset.
const WATCHLIST_MIGRATION_MAX_PAGES = 8;
const WATCHLIST_MIGRATION_DEADLINE_MS = 8_000;

export async function migrateWatchListOwnership(): Promise<number> {
  if (AgentMode.demo) return 0;
  if (cachedCinemaOnly()) return 0;
  if (watchlistMigrationPromise) return watchlistMigrationPromise;
  const lastRun = Number(Prefs.get(WATCHLIST_MIGRATION_MARKER_KEY) ?? 0);
  if (Number.isFinite(lastRun) && lastRun > 0 && lastRun <= Date.now() && Date.now() - lastRun < WATCHLIST_MIGRATION_TTL_MS) return 0;
  if (watchlistMigrationFailedAt > 0 && Date.now() - watchlistMigrationFailedAt < WATCHLIST_MIGRATION_FAILURE_BACKOFF_MS) return 0;
  const run = runWatchlistMigration();
  watchlistMigrationPromise = run;
  // A failed run must not be cached for the session; clear the promise so a
  // later caller can retry (after the failure backoff above) instead of
  // reusing the rejection. Identity check: after a logout/relogin a newer run
  // may already be in flight.
  // The derived finally-branch promise needs its own handler: callers catch
  // `run` itself, not this branch, so a rethrowing migration would otherwise
  // raise an unhandledrejection on every failure.
  void run
    .finally(() => {
      const last = Number(Prefs.get(WATCHLIST_MIGRATION_MARKER_KEY) ?? 0);
      if (last > 0 && Date.now() - last < WATCHLIST_MIGRATION_TTL_MS) {
        watchlistMigrationFailedAt = 0;
      } else if (watchlistMigrationPromise === run) {
        watchlistMigrationFailedAt = Date.now();
      }
      if (
        watchlistMigrationPromise === run &&
        !(last > 0 && Date.now() - last < WATCHLIST_MIGRATION_TTL_MS)
      ) {
        watchlistMigrationPromise = null;
      }
    })
    .catch(() => undefined);
  return run;
}

async function runWatchlistMigration(): Promise<number> {
  try {
    const { db, fs } = await loadFirestore();
    try {
      const me = auth.currentUser;
      if (me && (!migrationIdentity || migrationIdentity.uid !== me.uid)) {
        const snap = await withGetTimeout(fs.getDoc(fs.doc(db, 'users', me.uid)), 'watchlist migration identity');
        const data = snap.data();
        if (data && typeof data.username === 'string' && data.username) {
          migrationIdentity = { uid: me.uid, username: data.username };
        }
      }
    } catch {
      // Identity lookup failed; fall through with the last known value.
    }
    if (cachedCinemaOnly()) return 0;
    let migrated = 0;
    let failedPatches = 0;
    // Paginate the collection, batched writes (≤450/batch) instead of one
    // awaited updateDoc per legacy doc. A failed batch falls back to per-doc
    // updates; the success marker is only set when nothing failed, so
    // leftovers retry next run.
    let cursor: import('firebase/firestore').QueryDocumentSnapshot | undefined;
    const deadline = Date.now() + WATCHLIST_MIGRATION_DEADLINE_MS;
    let hitCap = false;
    for (let page = 0; page < WATCHLIST_MIGRATION_MAX_PAGES; page++) {
      if (Date.now() > deadline) {
        hitCap = true;
        break;
      }
      const pageQuery = cursor
        ? fs.query(fs.collection(db, 'watch_list'), fs.startAfter(cursor), fs.limit(500))
        : fs.query(fs.collection(db, 'watch_list'), fs.limit(500));
      const snap = await withGetTimeout(fs.getDocs(pageQuery), 'watchlist ownership migration scan');
      if (snap.empty) break;
      cursor = snap.docs[snap.docs.length - 1];
      const patches: Array<{ ref: import('firebase/firestore').DocumentReference; patch: Record<string, unknown>; isAdd?: boolean; splitFrom?: string }> = [];
      // `*-both` legacy stamps held back until their copies are known-good
      // (second pass below); splitCopies counts successes per legacy doc.
      const splitStamps: Array<{ ref: import('firebase/firestore').DocumentReference; patch: Record<string, unknown>; legacyId: string }> = [];
      const splitCopies = new Map<string, number>();
      for (const d of snap.docs) {
        const data = d.data();
        const needsUserName = !(typeof data.userName === 'string' && data.userName !== '');
        // The watchlist streams order by addedAt; docs lacking it would be
        // excluded from ordered results entirely, so backfill epoch (sorts last).
        const needsAddedAt = data.addedAt == null;
        // On This Day's monthDay fast path: backfill from addedAt when the
        // field is missing (older docs predate writers storing it).
        const needsMonthDay = !(typeof data.monthDay === 'string' && data.monthDay !== '') && data.addedAt != null;
        // A `*-both` legacy doc already split by an earlier run: skip it
        // entirely (see the split branch below) so later runs never
        // re-merge stale copies over the owners' live docs.
        if (data.splitMigratedAt != null) continue;
        if (!needsUserName && !needsAddedAt && !needsMonthDay) continue;
        const patch: Record<string, unknown> = {};
        if (needsAddedAt) patch.addedAt = fs.Timestamp.fromDate(new Date(0));
        if (needsMonthDay) {
          const added = (data.addedAt as Timestamp | undefined)?.toDate();
          if (added && !Number.isNaN(added.getTime())) patch.monthDay = monthDay(added);
        }
        if (needsUserName) {
          const status = typeof data.status === 'string' ? data.status : 'to-watch';
          const owner = resolveStatusOwner(status);
          if (owner) {
            patches.push({ ref: d.ref, patch: { ...patch, userName: owner } });
          } else if (/both$/.test(status)) {
            // `*-both` items live on two docs (one per partner) in the
            // current model, so emit one add per owner in the same batch.
            // The legacy doc gets a one-time `splitMigratedAt` stamp (second
            // pass below, only once both copies landed): without it every
            // weekly run would re-merge this stale snapshot over each
            // owner's live doc (rolling back progress/status and
            // resurrecting items both users deleted). The mediaType in the
            // id keeps a movie and a series sharing a catalog id apart.
            const mediaType = typeof data.mediaType === 'string' ? data.mediaType : 'movie';
            for (const bothOwner of ['khentsgdz', 'clairjassen']) {
              // Full copy of the legacy doc (minus any stale userName),
              // so the new per-owner docs render identically in streams.
              const { userName: _legacyOwner, ...legacyRest } = data as Record<string, unknown>;
              const copy = { ...legacyRest, userName: bothOwner, ...patch, status };
              patches.push({
                ref: fs.doc(db, 'watch_list', `${bothOwner}:${status}:${mediaType}:${String(data.tmdbId ?? data.anilistId ?? d.id)}`),
                patch: copy,
                isAdd: true,
                splitFrom: d.id,
              });
            }
            // The legacy stamp is held back (splitStamps below) and written
            // in a second pass only for docs whose BOTH copies succeeded:
            // queue order can't guarantee that (per-doc fallback continues
            // past a failed copy; 450-chunks can separate stamp from copies).
            splitStamps.push({ ref: d.ref, patch: { ...patch, splitMigratedAt: fs.serverTimestamp() }, legacyId: d.id });
          } else {
            // Never invent an owner as a fallback: stamping `khentsgdz`
            // mis-files Clair's legacy item as Khent-only, and every
            // stream filters by userName so it vanishes for her. Skip the
            // ownership patch (logged once per doc per run); the
            // addedAt/monthDay backfills above still land.
            Logger.w(`[WatchlistMigration] ambiguous legacy doc ${d.id} (status ${status}), skipping ownership patch`);
            if ('addedAt' in patch || 'monthDay' in patch) patches.push({ ref: d.ref, patch });
          }
        } else {
          patches.push({ ref: d.ref, patch });
        }
      }
      for (let i = 0; i < patches.length; i += 450) {
        const chunk = patches.slice(i, i + 450);
        try {
          const batch = fs.writeBatch(db);
          for (const { ref, patch, isAdd } of chunk) {
            if (isAdd) batch.set(ref, patch, { merge: true });
            else batch.update(ref, patch);
          }
          await withGetTimeout(batch.commit(), 'watchlist migration patch', 15_000, true);
          migrated += chunk.length;
          for (const { splitFrom } of chunk) {
            if (splitFrom) splitCopies.set(splitFrom, (splitCopies.get(splitFrom) ?? 0) + 1);
          }
        } catch (e) {
          // One bad doc must not poison its whole chunk: fall back to per-doc
          // updates so the rest still land; count whatever still fails.
          Logger.w(`[WatchlistMigration] batch at ${i} failed, falling back per-doc: ${e instanceof Error ? e.message : String(e)}`);
          for (const { ref, patch, isAdd, splitFrom } of chunk) {
            try {
              if (isAdd) await withGetTimeout(fs.setDoc(ref, patch, { merge: true }), 'watchlist migration patch', 15_000, true);
              else await withGetTimeout(fs.updateDoc(ref, patch), 'watchlist migration patch', 15_000, true);
              migrated++;
              if (splitFrom) splitCopies.set(splitFrom, (splitCopies.get(splitFrom) ?? 0) + 1);
            } catch (e2) {
              failedPatches++;
              Logger.w(`[WatchlistMigration] skipped doc ${ref.id}: ${e2 instanceof Error ? e2.message : String(e2)}`);
            }
          }
        }
      }
      // Second pass: stamp only legacy docs whose BOTH owner copies landed.
      for (const { ref, patch, legacyId } of splitStamps) {
        if ((splitCopies.get(legacyId) ?? 0) < 2) {
          Logger.w(`[WatchlistMigration] split of legacy doc ${legacyId} incomplete, leaving unstamped for retry`);
          continue;
        }
        try {
          await withGetTimeout(fs.updateDoc(ref, patch), 'watchlist migration split stamp', 15_000, true);
          migrated++;
        } catch (e) {
          failedPatches++;
          Logger.w(`[WatchlistMigration] split stamp failed for ${legacyId}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
      if (snap.docs.length < 500) break;
      if (page === WATCHLIST_MIGRATION_MAX_PAGES - 1) hitCap = true;
    }
    if (migrated > 0) Logger.i(`Migrated ${migrated} legacy watch_list items to user-scoped ownership.`);
    // Mirror katana: only stamp the 7-day marker on a complete, clean run.
    // A capped or failed run leaves the marker unset so the next trigger
    // resumes; a single unpatchable doc must not trigger a full-collection
    // rescan every week forever, so the cap above bounds each run.
    if (failedPatches === 0 && !hitCap) Prefs.set(WATCHLIST_MIGRATION_MARKER_KEY, Date.now());
    return migrated;
  } catch (e) {
    // No success marker on failure: the next run retries (after the in-session
    // failure backoff in migrateWatchListOwnership). Setting the 7-day marker
    // here would silently skip legacy docs for a week; rethrow so callers'
    // finally handlers see the failure instead of a resolved 0.
    Logger.e('Watchlist migration error', e);
    throw e;
  }
}
