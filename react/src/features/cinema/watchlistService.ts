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

const DEMO_CINEMA: WatchMediaItem[] = [
  {
    id: 'demo_cinema_1',
    tmdbId: 550,
    title: 'Demo Movie Night',
    posterUrl: '/images/demo/poster-1.jpg',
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
  },
  {
    id: 'demo_cinema_2',
    tmdbId: 27205,
    title: 'Demo Sunset Story',
    posterUrl: '/images/demo/poster-2.jpg',
    backdropPath: '',
    year: '2026',
    synopsis: '',
    airingStatus: '',
    studio: '',
    genres: [],
    mediaType: 'movie',
    format: 'MOVIE',
    source: 'tmdb',
    status: 'watched',
    isAnime: false,
    remindMe: false,
    userName: 'khentsgdz',
    addedAt: new Date(2026, 1, 16),
  },
];

const DEMO_ANIME: WatchMediaItem[] = [
  {
    id: 'demo_anime_1',
    tmdbId: 21,
    title: 'Demo Anime Adventure',
    posterUrl: '/images/demo/poster-3.jpg',
    backdropPath: '',
    year: '2026',
    synopsis: '',
    airingStatus: 'RELEASING',
    studio: '',
    genres: [],
    mediaType: 'tv',
    format: 'TV',
    source: 'jikan',
    status: 'watching',
    isAnime: true,
    currentEpisode: 5,
    episodeCount: 12,
    remindMe: false,
    userName: 'khentsgdz',
    addedAt: new Date(2026, 1, 15),
  },
  {
    id: 'demo_anime_3',
    tmdbId: 22,
    title: 'Demo Nebula Courier',
    posterUrl: '/images/demo/poster-2.jpg',
    backdropPath: '',
    year: '2026',
    synopsis: '',
    airingStatus: 'RELEASING',
    studio: '',
    genres: [],
    mediaType: 'tv',
    format: 'TV',
    source: 'jikan',
    status: 'watching',
    isAnime: true,
    currentEpisode: 2,
    episodeCount: 24,
    remindMe: false,
    userName: 'khentsgdz',
    addedAt: new Date(2026, 1, 17),
  },
  {
    id: 'demo_anime_4',
    tmdbId: 23,
    title: 'Demo Sugar Rush',
    posterUrl: '/images/demo/poster-1.jpg',
    backdropPath: '',
    year: '2026',
    synopsis: '',
    airingStatus: 'RELEASING',
    studio: '',
    genres: [],
    mediaType: 'tv',
    format: 'TV',
    source: 'jikan',
    status: 'watching',
    isAnime: true,
    currentEpisode: 7,
    episodeCount: 12,
    remindMe: false,
    userName: 'khentsgdz',
    addedAt: new Date(2026, 1, 19),
  },
  {
    id: 'demo_anime_2',
    tmdbId: 16498,
    title: 'Demo Finished Quest',
    posterUrl: '/images/demo/poster-4.jpg',
    backdropPath: '',
    year: '2025',
    synopsis: '',
    airingStatus: 'FINISHED',
    studio: '',
    genres: [],
    mediaType: 'tv',
    format: 'TV',
    source: 'jikan',
    status: 'watched-self',
    isAnime: true,
    currentEpisode: 25,
    episodeCount: 25,
    remindMe: false,
    userName: 'khentsgdz',
    addedAt: new Date(2026, 1, 18),
  },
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
        posterUrl: String(data.posterUrl ?? data.posterPath ?? ''),
        backdropPath: String(data.backdropPath ?? ''),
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

