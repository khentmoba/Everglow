// Shared Firestore streams for Cinema, Anime, Books, and Manga dashboard shelves.
import {
  collection,
  limit,
  onSnapshot,
  orderBy,
  query,
  where,
  type DocumentData,
  type QuerySnapshot,
  type Timestamp,
} from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { db } from '../../core/services/firebase';
import { Logger } from '../../core/system/logger';
import { just, snapshots, withFirestoreTimeout, type Source } from '../../core/utils/liveSource';
import { sharedDashboardSource } from '../dashboard/dashboardLive';

export type WatchMediaItem = {
  id: string;
  tmdbId: number;
  anilistId?: number;
  title: string;
  posterUrl: string;
  backdropPath: string;
  year: string;
  synopsis: string;
  airingStatus: string;
  studio: string;
  genres: string[];
  score?: number;
  userRating?: number;
  ratedAt?: Date;
  mediaType: string;
  format: string;
  source: string;
  status: string;
  isAnime: boolean;
  currentSeason?: number;
  currentEpisode?: number;
  currentTimestamp?: number;
  durationSeconds?: number;
  episodeCount?: number;
  remindMe: boolean;
  trailerYoutubeId?: string;
  originalLanguage?: string;
  userName: string;
  addedAt: Date;
  progressUpdatedAt?: Date;
};

export type OurBooksItem = {
  id: string;
  workKey: string;
  title: string;
  coverUrl: string;
  addedBy: string;
  addedAt: Date;
};

const demoItem = (fields: Partial<WatchMediaItem> & Pick<WatchMediaItem, 'id' | 'tmdbId' | 'title'>): WatchMediaItem => ({
  posterUrl: '',
  backdropPath: '',
  year: '2026',
  synopsis: '',
  airingStatus: '',
  studio: '',
  genres: [],
  mediaType: 'movie',
  format: 'MOVIE',
  source: 'tmdb',
  status: 'watching',
  isAnime: false,
  remindMe: false,
  userName: 'khentsgdz',
  addedAt: new Date(2026, 1, 14),
  ...fields,
});

const DEMO_CINEMA: WatchMediaItem[] = [
  demoItem({ id: 'demo_cinema_1', tmdbId: 550, title: 'Demo Movie Night', posterUrl: '/images/demo/poster-1.jpg' }),
  demoItem({
    id: 'demo_cinema_2',
    tmdbId: 27205,
    title: 'Demo Sunset Story',
    posterUrl: '/images/demo/poster-2.jpg',
    status: 'watched',
    addedAt: new Date(2026, 1, 16),
  }),
];

const DEMO_ANIME: WatchMediaItem[] = [
  demoItem({
    id: 'demo_anime_1',
    tmdbId: 21,
    title: 'Demo Anime Adventure',
    posterUrl: '/images/demo/poster-3.jpg',
    airingStatus: 'RELEASING',
    mediaType: 'tv',
    format: 'TV',
    source: 'jikan',
    isAnime: true,
    currentEpisode: 5,
    episodeCount: 12,
    addedAt: new Date(2026, 1, 15),
  }),
  demoItem({
    id: 'demo_anime_3',
    tmdbId: 22,
    title: 'Demo Nebula Courier',
    posterUrl: '/images/demo/poster-2.jpg',
    airingStatus: 'RELEASING',
    mediaType: 'tv',
    format: 'TV',
    source: 'jikan',
    isAnime: true,
    currentEpisode: 2,
    episodeCount: 24,
    addedAt: new Date(2026, 1, 17),
  }),
  demoItem({
    id: 'demo_anime_4',
    tmdbId: 23,
    title: 'Demo Sugar Rush',
    posterUrl: '/images/demo/poster-1.jpg',
    airingStatus: 'RELEASING',
    mediaType: 'tv',
    format: 'TV',
    source: 'jikan',
    isAnime: true,
    currentEpisode: 7,
    episodeCount: 12,
    addedAt: new Date(2026, 1, 19),
  }),
  demoItem({
    id: 'demo_anime_2',
    tmdbId: 16498,
    title: 'Demo Finished Quest',
    posterUrl: '/images/demo/poster-4.jpg',
    year: '2025',
    airingStatus: 'FINISHED',
    mediaType: 'tv',
    format: 'TV',
    source: 'jikan',
    status: 'watched-self',
    isAnime: true,
    currentEpisode: 25,
    episodeCount: 25,
    addedAt: new Date(2026, 1, 18),
  }),
];

const DEMO_BOOKS: OurBooksItem[] = [
  {
    id: 'demo_book_1',
    workKey: '/works/demo',
    title: 'A fictional reading adventure',
    coverUrl: '/images/demo/poster-1.jpg',
    addedBy: 'khentsgdz',
    addedAt: new Date(2026, 1, 14),
  },
];

const BAD_IMAGE_TOKENS = new Set(['null', 'undefined', 'false', 'none', 'nan']);

function firstImageUrl(...candidates: unknown[]): string {
  for (const raw of candidates) {
    const trimmed = String(raw ?? '').trim();
    if (trimmed && !BAD_IMAGE_TOKENS.has(trimmed.toLowerCase())) return trimmed;
  }
  return '';
}

function mapWatchSnap(s: QuerySnapshot<DocumentData>): WatchMediaItem[] {
  return s.docs
    .map((d) => {
      const data = d.data();
      const source = String(data.source ?? 'tmdb');
      const addedAt = (data.addedAt as Timestamp | undefined)?.toDate() ?? new Date(0);
      const progressUpdatedAt = (data.progressUpdatedAt as Timestamp | undefined)?.toDate();
      const ratedAt = (data.ratedAt as Timestamp | undefined)?.toDate();
      return {
        id: d.id,
        tmdbId: Number(data.tmdbId ?? 0),
        anilistId: typeof data.anilistId === 'number' ? data.anilistId : undefined,
        title: String(data.title ?? ''),
        posterUrl: firstImageUrl(data.posterUrl, data.posterPath),
        backdropPath: firstImageUrl(data.backdropPath),
        year: String(data.year ?? ''),
        synopsis: String(data.synopsis ?? ''),
        airingStatus: String(data.airingStatus ?? ''),
        studio: String(data.studio ?? ''),
        genres: Array.isArray(data.genres) ? data.genres.map(String) : [],
        score: typeof data.score === 'number' ? data.score : undefined,
        userRating: typeof data.userRating === 'number' ? data.userRating : undefined,
        ratedAt,
        mediaType: String(data.mediaType ?? 'movie'),
        format: String(data.format ?? ''),
        source,
        status: String(data.status ?? ''),
        isAnime: Boolean(data.isAnime) || source === 'jikan',
        currentSeason: typeof data.currentSeason === 'number' ? data.currentSeason : undefined,
        currentEpisode: typeof data.currentEpisode === 'number' ? data.currentEpisode : undefined,
        currentTimestamp: typeof data.currentTimestamp === 'number' ? data.currentTimestamp : undefined,
        durationSeconds: typeof data.durationSeconds === 'number' ? data.durationSeconds : undefined,
        episodeCount: typeof data.episodeCount === 'number' ? data.episodeCount : undefined,
        remindMe: Boolean(data.remindMe),
        trailerYoutubeId: typeof data.trailerYoutubeId === 'string' ? data.trailerYoutubeId : undefined,
        originalLanguage:
          typeof data.originalLanguage === 'string' && data.originalLanguage.trim()
            ? data.originalLanguage.trim().toLowerCase()
            : undefined,
        userName: String(data.userName ?? ''),
        addedAt,
        progressUpdatedAt,
      };
    })
    .sort((a, b) => (b.progressUpdatedAt ?? b.addedAt).getTime() - (a.progressUpdatedAt ?? a.addedAt).getTime());
}

export function watchUserWatchList(userName: string, max = 500): Source<WatchMediaItem[]> {
  if (!userName) return just([]);
  if (AgentMode.demo) {
    return just([...DEMO_CINEMA, ...DEMO_ANIME].map((item) => ({ ...item, userName })));
  }
  // One shared stream per (user, window): the dashboard shelves and the
  // Cinema page previously opened a fresh pair of onSnapshot arms each.
  return sharedDashboardSource(`wl:${userName}:${max}`, () => watchUserWatchListUnshared(userName, max));
}

function watchUserWatchListUnshared(userName: string, max = 500): Source<WatchMediaItem[]> {
  // Two bounded arms merged client-side: newest by addedAt, plus newest by
  // progressUpdatedAt — otherwise a long-added, actively-watched series
  // falls outside the addedAt window and vanishes from the dashboard.
  // Docs lacking a field are excluded from that arm only. If the
  // progress arm fails (e.g. its index is still building after deploy),
  // the addedAt arm alone still emits instead of blanking the shelves.
  const byAdded = query(collection(db, 'watch_list'), where('userName', '==', userName), orderBy('addedAt', 'desc'), limit(max));
  const byProgress = query(
    collection(db, 'watch_list'),
    where('userName', '==', userName),
    orderBy('progressUpdatedAt', 'desc'),
    limit(Math.min(max, 80)),
  );
  const merged: Source<WatchMediaItem[]> = (l) => {
    let active = true;
    let addedItems: WatchMediaItem[] = [];
    let progressItems: WatchMediaItem[] = [];
    // A snapshot where neither arm changed anything new (e.g. pending-write
    // metadata echoes) must not re-merge and re-sort up to 580 items or
    // re-render the rails for nothing. armKey tracks each arm's last
    // signature; emit only runs the merge/sort when one of them moved.
    let armKey = '';
    let progressUnsub: (() => void) | null = null;
    let progressRetryTimer = 0;
    let progressFailures = 0;
    let progressDeferred = false;
    const onVisible = () => {
      if (!progressDeferred) return;
      progressDeferred = false;
      subscribeProgress();
    };
    const emit = () => {
      if (!active) return;
      // Signature over every mapped scalar a consumer can render. A pending
      // serverTimestamp echo reads progressUpdatedAt as null (mapWatchSnap),
      // so a key on timestamps alone would swallow resume/season updates
      // until the echo confirms; full scalars keep those saves visible.
      const sig = (i: WatchMediaItem) =>
        [
          i.id,
          i.progressUpdatedAt?.getTime() ?? '',
          i.addedAt.getTime(),
          i.status,
          i.currentEpisode ?? '',
          i.currentSeason ?? '',
          i.currentTimestamp ?? '',
          i.durationSeconds ?? '',
          i.episodeCount ?? '',
          i.userRating ?? '',
          i.ratedAt?.getTime() ?? '',
          i.title,
          i.posterUrl,
          i.mediaType,
          i.isAnime ? 1 : 0,
          i.remindMe ? 1 : 0,
          // Remaining mapped scalars (D6): writers update several on existing
          // docs (progress/status saves, membership re-add), so omitting them
          // would swallow a metadata-only change until an unrelated field
          // moved. Unit-separator join keeps raw title/URL strings
          // unambiguous (a ':' or ',' inside one field can't fake a boundary).
          i.backdropPath,
          i.year,
          i.source,
          i.anilistId ?? '',
          i.format,
          i.synopsis,
          i.airingStatus,
          i.studio,
          i.genres.join(','),
          i.score ?? '',
          i.trailerYoutubeId ?? '',
          i.originalLanguage ?? '',
        ].join('\u001f');
      const key = addedItems.map(sig).join(',') + '|' + progressItems.map(sig).join(',');
      if (key === armKey) return;
      armKey = key;
      const byId = new Map<string, WatchMediaItem>();
      for (const item of [...addedItems, ...progressItems]) byId.set(item.id, item);
      l.data(
        [...byId.values()].sort(
          (a, b) => (b.progressUpdatedAt ?? b.addedAt).getTime() - (a.progressUpdatedAt ?? a.addedAt).getTime(),
        ),
      );
    };
    const unsubAdded = onSnapshot(
      byAdded,
      (s) => {
        addedItems = mapWatchSnap(s);
        emit();
      },
      (e) => active && l.error?.(e),
    );
    // An onSnapshot error is terminal for that listener: without resubscribing,
    // one progress-arm blip (index building, transient error) silently loses
    // actively-watched older series until reload. Keep the addedAt arm live,
    // clear progress items, and retry just this arm with backoff.
    const subscribeProgress = () => {
      if (!active) return;
      progressUnsub?.();
      progressUnsub = onSnapshot(
        byProgress,
        (s) => {
          progressFailures = 0;
          progressItems = mapWatchSnap(s);
          emit();
        },
        (e) => {
          if (!active) return;
          Logger.e(`watch-list progress arm failed for ${userName} (addedAt arm still live)`, e);
          progressItems = [];
          progressUnsub?.();
          progressUnsub = null;
          emit();
          progressFailures += 1;
          // No give-up cap: keep retrying at the 30s ceiling indefinitely, so
          // a slowly-building index recovers without a page reload. While
          // backgrounded the retry waits for visibility instead of spinning.
          const backoff = Math.min(30_000, 2_000 * 2 ** (progressFailures - 1));
          window.clearTimeout(progressRetryTimer);
          progressRetryTimer = window.setTimeout(() => {
            if (document.hidden) {
              progressDeferred = true;
              return;
            }
            subscribeProgress();
          }, backoff);
        },
      );
    };
    subscribeProgress();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
      window.clearTimeout(progressRetryTimer);
      progressUnsub?.();
      unsubAdded();
    };
  };
  return withFirestoreTimeout(merged, { label: `watch-list-${userName}`, idleMs: 240_000 });
}

export function watchOurBooks(max = 24): Source<OurBooksItem[]> {
  if (AgentMode.demo) return just(DEMO_BOOKS);
  const q = query(collection(db, 'our_books'), orderBy('addedAt', 'desc'), limit(max));
  return withFirestoreTimeout(
    snapshots<QuerySnapshot<DocumentData>, OurBooksItem[]>(
      (next, error) => onSnapshot(q, next, error),
      (s) =>
        s.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            workKey: String(data.workKey ?? ''),
            title: String(data.title ?? ''),
            coverUrl: String(data.coverUrl ?? ''),
            addedBy: String(data.addedBy ?? ''),
            addedAt: (data.addedAt as Timestamp | undefined)?.toDate() ?? new Date(0),
          };
        }),
    ),
    { label: 'our-books-preview', idleMs: 240_000 },
  );
}

