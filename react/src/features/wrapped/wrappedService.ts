// Live 2026 Wrapped aggregator for Khent & Clair (couple-only).
// Every Firestore query is bounded with explicit limit() and timeout; stale
// results are discarded if the account switches or logs out across await.
import type { DocumentData } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { auth, loadFirestoreLite } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';
import { parseTimestampOrNull, withGetTimeout } from '../../core/utils/liveSource';
import { TmdbImages } from '../cinema/cinemaTypes';
import { displayGalleryUrl } from '../gallery/galleryService';
import { fetchLastfmJson, pickLastfmImageUrl } from '../jukebox/jukeboxService';
import { buildDemoWrapped2026 } from './wrappedDemo';
import { loadWrappedExtraSources } from './wrappedExtraSources';
import {
  computeWrapped2026,
  type RawWrappedArtist,
  type RawWrappedBook,
  type RawWrappedBucket,
  type RawWrappedGarden,
  type RawWrappedInputs,
  type RawWrappedJournal,
  type RawWrappedLetter,
  type RawWrappedManga,
  type RawWrappedMessage,
  type RawWrappedMilestone,
  type RawWrappedMood,
  type RawWrappedMotchiFact,
  type RawWrappedPhoto,
  type RawWrappedStar,
  type RawWrappedTrack,
  type RawWrappedTrip,
  type RawWrappedWatchItem,
  type Wrapped2026Data,
} from './wrappedMetrics';

const CACHE_TTL_MS = 5 * 60 * 1000;
const wrappedCache = new Map<string, { at: number; data: Wrapped2026Data }>();
const wrappedInFlight = new Map<string, Promise<Wrapped2026Data>>();
let sessionGen = 0;

clearOnLogout(wrappedCache, wrappedInFlight);
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    sessionGen += 1;
  });
}

const LASTFM_KHENT = 'khentsgdz';
const LASTFM_CLAIR = 'clairjassen';

function asArray<T>(v: unknown): T[] {
  if (Array.isArray(v)) return v as T[];
  if (v && typeof v === 'object') return [v as T];
  return [];
}

function lastfmArtistName(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    return String(rec.name ?? rec['#text'] ?? '');
  }
  return '';
}

function parseTopTracks(data: Record<string, unknown> | null): RawWrappedTrack[] {
  const raw = asArray<Record<string, unknown>>((data?.toptracks as Record<string, unknown> | undefined)?.track);
  return raw
    .map((t) => ({
      trackName: String(t.name ?? '').trim(),
      artistName: lastfmArtistName(t.artist).trim(),
      playCount: Number(t.playcount ?? 0) || 0,
      imageUrl: pickLastfmImageUrl(t.image),
    }))
    .filter((t) => t.trackName.length > 0)
    .sort((a, b) => b.playCount - a.playCount);
}

function parseTopArtists(data: Record<string, unknown> | null): RawWrappedArtist[] {
  const raw = asArray<Record<string, unknown>>((data?.topartists as Record<string, unknown> | undefined)?.artist);
  return raw
    .map((a) => ({
      name: String(a.name ?? '').trim(),
      playCount: Number(a.playcount ?? 0) || 0,
      imageUrl: pickLastfmImageUrl(a.image),
    }))
    .filter((a) => a.name.length > 0)
    .sort((a, b) => b.playCount - a.playCount);
}

function parseUserTotalPlays(data: Record<string, unknown> | null): number {
  const u = data?.user as Record<string, unknown> | undefined;
  return Number(u?.playcount ?? 0) || 0;
}

function strictTimestamp(v: unknown): Date {
  return parseTimestampOrNull(v) ?? new Date(0);
}

function optTimestamp(v: unknown): Date | undefined {
  return parseTimestampOrNull(v) ?? undefined;
}

function mapWatchDoc(id: string, data: DocumentData): RawWrappedWatchItem {
  const rawPoster = String(data.posterUrl ?? data.posterPath ?? '');
  return {
    id,
    tmdbId: Number(data.tmdbId ?? 0),
    anilistId: typeof data.anilistId === 'number' ? data.anilistId : undefined,
    title: String(data.title ?? '').trim(),
    posterUrl: rawPoster ? TmdbImages.cardFor(rawPoster) : '',
    mediaType: String(data.mediaType ?? 'movie'),
    isAnime: Boolean(data.isAnime),
    status: String(data.status ?? ''),
    genres: Array.isArray(data.genres) ? data.genres.map(String) : [],
    userRating: typeof data.userRating === 'number' ? data.userRating : undefined,
    durationSeconds: typeof data.durationSeconds === 'number' ? data.durationSeconds : undefined,
    episodeCount: typeof data.episodeCount === 'number' ? data.episodeCount : undefined,
    currentEpisode: typeof data.currentEpisode === 'number' ? data.currentEpisode : undefined,
    userName: String(data.userName ?? ''),
    addedAt: strictTimestamp(data.addedAt),
    progressUpdatedAt: optTimestamp(data.progressUpdatedAt),
    ratedAt: optTimestamp(data.ratedAt),
  };
}

function settledOr<T>(r: PromiseSettledResult<T>, fallback: T, label: string): T {
  if (r.status === 'fulfilled') return r.value;
  Logger.w(`[Wrapped2026] ${label} unavailable: ${String(r.reason)}`);
  return fallback;
}

function wrappedCacheKey(uid: string, partnerUid?: string | null, currentUser?: string | null): string {
  return `${uid}:${partnerUid ?? ''}:${currentUser ?? ''}`;
}

export function getCachedWrapped2026(
  uid: string | null,
  partnerUid?: string | null,
  currentUser?: string | null,
): Wrapped2026Data | null {
  if (AgentMode.demo) return buildDemoWrapped2026();
  if (!uid) return null;
  const hit = wrappedCache.get(wrappedCacheKey(uid, partnerUid, currentUser));
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
  return null;
}

export type WrappedSessionContext = {
  uid: string | null;
  partnerUid?: string | null;
  currentUser?: string | null;
  isCoupleUser: boolean;
};

export async function loadWrapped2026(
  session: WrappedSessionContext,
  options?: { force?: boolean },
): Promise<Wrapped2026Data> {
  if (AgentMode.demo) return buildDemoWrapped2026();
  if (!session.isCoupleUser || !session.uid) {
    throw new Error('Wrapped 2026 is only available for Khent and Clair.');
  }

  const uid = session.uid;
  const cacheKey = wrappedCacheKey(uid, session.partnerUid, session.currentUser);
  const gen = sessionGen;
  const isCurrent = () => gen === sessionGen && auth.currentUser?.uid === uid;

  if (!options?.force) {
    const cached = wrappedCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.data;
    const pending = wrappedInFlight.get(cacheKey);
    if (pending) return pending;
  }

  const task = (async (): Promise<Wrapped2026Data> => {
    const { db, fs } = await loadFirestoreLite();
    if (!isCurrent()) throw new Error('Session changed while loading Wrapped 2026.');

    const uidToPartner = new Map<string, 'khent' | 'clair'>();
    const selfIsClair = (session.currentUser ?? '').toLowerCase().includes('clair');
    if (session.uid) uidToPartner.set(session.uid, selfIsClair ? 'clair' : 'khent');
    if (session.partnerUid) uidToPartner.set(session.partnerUid, selfIsClair ? 'khent' : 'clair');

    const MSG_LIMIT = 1000;
    const [
      msgRes,
      photoRes,
      milestoneRes,
      watchKRes,
      watchCRes,
      booksRes,
      readListKRes,
      readListCRes,
      mangaKRes,
      mangaCRes,
      journalRes,
      letterRes,
      starRes,
      moodRes,
      tripRes,
      bucketRes,
      motchiRes,
      gardenRes,
      musicRes,
      extraRes,
    ] = await Promise.allSettled([
      withGetTimeout(
        fs.getDocs(fs.query(fs.collection(db, 'sanctuary_messages'), fs.orderBy('timestamp', 'desc'), fs.limit(MSG_LIMIT))),
        'wrapped messages',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(fs.query(fs.collection(db, 'gallery'), fs.orderBy('uploadedAt', 'desc'), fs.limit(400))),
        'wrapped gallery',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(fs.query(fs.collection(db, 'milestones'), fs.orderBy('date', 'desc'), fs.limit(200))),
        'wrapped milestones',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(
          fs.query(
            fs.collection(db, 'watch_list'),
            fs.where('userName', '==', LASTFM_KHENT),
            fs.orderBy('addedAt', 'desc'),
            fs.limit(300),
          ),
        ),
        'wrapped khent watch_list',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(
          fs.query(
            fs.collection(db, 'watch_list'),
            fs.where('userName', '==', LASTFM_CLAIR),
            fs.orderBy('addedAt', 'desc'),
            fs.limit(300),
          ),
        ),
        'wrapped clair watch_list',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(fs.query(fs.collection(db, 'our_books'), fs.orderBy('addedAt', 'desc'), fs.limit(150))),
        'wrapped our_books',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(
          fs.query(
            fs.collection(db, 'read_list'),
            fs.where('userName', '==', LASTFM_KHENT),
            fs.orderBy('addedAt', 'desc'),
            fs.limit(150),
          ),
        ),
        'wrapped khent read_list',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(
          fs.query(
            fs.collection(db, 'read_list'),
            fs.where('userName', '==', LASTFM_CLAIR),
            fs.orderBy('addedAt', 'desc'),
            fs.limit(150),
          ),
        ),
        'wrapped clair read_list',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(
          fs.query(
            fs.collection(db, 'katana_bookmarks'),
            fs.where('userName', '==', LASTFM_KHENT),
            fs.orderBy('addedAt', 'desc'),
            fs.limit(150),
          ),
        ),
        'wrapped khent manga',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(
          fs.query(
            fs.collection(db, 'katana_bookmarks'),
            fs.where('userName', '==', LASTFM_CLAIR),
            fs.orderBy('addedAt', 'desc'),
            fs.limit(150),
          ),
        ),
        'wrapped clair manga',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(fs.query(fs.collection(db, 'journal_entries'), fs.orderBy('createdAt', 'desc'), fs.limit(250))),
        'wrapped journal',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(fs.query(fs.collection(db, 'notes'), fs.orderBy('unlockDate', 'desc'), fs.limit(200))),
        'wrapped notes',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(fs.query(fs.collection(db, 'starlight_jar'), fs.orderBy('timestamp', 'desc'), fs.limit(250))),
        'wrapped starlight',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(fs.query(fs.collection(db, 'moods'), fs.orderBy('timestamp', 'desc'), fs.limit(400))),
        'wrapped moods',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(fs.query(fs.collection(db, 'travel_trips'), fs.orderBy('createdAt', 'desc'), fs.limit(100))),
        'wrapped trips',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(fs.query(fs.collection(db, 'bucket_list'), fs.orderBy('createdAt', 'desc'), fs.limit(200))),
        'wrapped bucket_list',
        12_000,
      ),
      withGetTimeout(
        fs.getDocs(
          fs.query(
            fs.collection(fs.doc(db, 'ai_memories', 'shared'), 'facts'),
            fs.orderBy('createdAt', 'desc'),
            fs.limit(150),
          ),
        ),
        'wrapped motchi facts',
        12_000,
      ),
      (async (): Promise<RawWrappedGarden[]> => {
        const gardens: RawWrappedGarden[] = [];
        const uids = [session.uid, session.partnerUid].filter((x): x is string => Boolean(x));
        const reads = await Promise.allSettled(
          uids.map((id) =>
            withGetTimeout(fs.getDoc(fs.doc(db, 'users', id, 'garden_stats', 'stats')), 'wrapped garden', 8_000),
          ),
        );
        for (const r of reads) {
          if (r.status === 'fulfilled' && r.value.exists()) {
            const d = r.value.data();
            gardens.push({
              plantType: String(d.plantType ?? 'lily'),
              streakCount: Number(d.streakCount ?? 0) || 0,
              totalInteractions: Number(d.totalInteractions ?? 0) || 0,
              currentStage: Number(d.currentStage ?? 0) || 0,
            });
          }
        }
        return gardens;
      })(),
      (async () => {
        const [kTracks12, cTracks12, kArtists12, cArtists12, kInfo, cInfo] = await Promise.all([
          fetchLastfmJson({ method: 'user.gettoptracks', user: LASTFM_KHENT, period: '12month', limit: '8', page: '1' }),
          fetchLastfmJson({ method: 'user.gettoptracks', user: LASTFM_CLAIR, period: '12month', limit: '8', page: '1' }),
          fetchLastfmJson({ method: 'user.gettopartists', user: LASTFM_KHENT, period: '12month', limit: '8', page: '1' }),
          fetchLastfmJson({ method: 'user.gettopartists', user: LASTFM_CLAIR, period: '12month', limit: '8', page: '1' }),
          fetchLastfmJson({ method: 'user.getinfo', user: LASTFM_KHENT }),
          fetchLastfmJson({ method: 'user.getinfo', user: LASTFM_CLAIR }),
        ]);
        let kTracks = parseTopTracks(kTracks12);
        let cTracks = parseTopTracks(cTracks12);
        let kArtists = parseTopArtists(kArtists12);
        let cArtists = parseTopArtists(cArtists12);
        let periodLabel = 'Last 12 Months';
        if (kTracks.length === 0 && cTracks.length === 0) {
          const [kOv, cOv, kaOv, caOv] = await Promise.all([
            fetchLastfmJson({ method: 'user.gettoptracks', user: LASTFM_KHENT, period: 'overall', limit: '8', page: '1' }),
            fetchLastfmJson({ method: 'user.gettoptracks', user: LASTFM_CLAIR, period: 'overall', limit: '8', page: '1' }),
            fetchLastfmJson({ method: 'user.gettopartists', user: LASTFM_KHENT, period: 'overall', limit: '8', page: '1' }),
            fetchLastfmJson({ method: 'user.gettopartists', user: LASTFM_CLAIR, period: 'overall', limit: '8', page: '1' }),
          ]);
          kTracks = parseTopTracks(kOv);
          cTracks = parseTopTracks(cOv);
          kArtists = parseTopArtists(kaOv);
          cArtists = parseTopArtists(caOv);
          periodLabel = 'All-Time Last.fm';
        }
        return {
          khentTopTracks: kTracks,
          clairTopTracks: cTracks,
          khentTopArtists: kArtists,
          clairTopArtists: cArtists,
          khentTotalPlays: parseUserTotalPlays(kInfo),
          clairTotalPlays: parseUserTotalPlays(cInfo),
          musicPeriodLabel: periodLabel,
        };
      })(),
      loadWrappedExtraSources(uidToPartner),
    ]);

    if (!isCurrent()) throw new Error('Session changed while loading Wrapped 2026.');

    const msgSnap = settledOr(msgRes, null, 'messages');
    const messages: RawWrappedMessage[] = msgSnap
      ? msgSnap.docs.map((d) => {
          const data = d.data();
          return {
            sender: String(data.sender ?? ''),
            text: String(data.text ?? ''),
            timestamp: strictTimestamp(data.timestamp),
          };
        })
      : [];

    const photoSnap = settledOr(photoRes, null, 'gallery');
    const photos: RawWrappedPhoto[] = photoSnap
      ? photoSnap.docs.map((d) => {
          const data = d.data();
          const rawImg = String(data.imageUrl ?? '');
          const rawThumb = String(data.thumbUrl ?? '');
          return {
            id: d.id,
            imageUrl: rawImg ? displayGalleryUrl(rawImg) : '',
            thumbUrl: rawThumb ? displayGalleryUrl(rawThumb, true) : undefined,
            caption: String(data.caption ?? ''),
            uploadedBy: String(data.uploadedBy ?? ''),
            uploadedAt: strictTimestamp(data.uploadedAt),
            takenAt: optTimestamp(data.takenAt),
            locationName: typeof data.locationName === 'string' ? data.locationName : undefined,
            tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
          };
        })
      : [];

    const milestoneSnap = settledOr(milestoneRes, null, 'milestones');
    const milestones: RawWrappedMilestone[] = milestoneSnap
      ? milestoneSnap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            title: String(data.title ?? '').trim(),
            date: strictTimestamp(data.date),
            category: String(data.category ?? 'memory'),
            imageUrl: typeof data.imageUrl === 'string' ? data.imageUrl : undefined,
          };
        })
      : [];

    const watchKSnap = settledOr(watchKRes, null, 'khent watch_list');
    const watchCSnap = settledOr(watchCRes, null, 'clair watch_list');
    const watchItems: RawWrappedWatchItem[] = [
      ...(watchKSnap ? watchKSnap.docs.map((d) => mapWatchDoc(d.id, d.data())) : []),
      ...(watchCSnap ? watchCSnap.docs.map((d) => mapWatchDoc(d.id, d.data())) : []),
    ].filter((w) => w.title.length > 0);

    const booksSnap = settledOr(booksRes, null, 'our_books');
    const readListKSnap = settledOr(readListKRes, null, 'khent read_list');
    const readListCSnap = settledOr(readListCRes, null, 'clair read_list');
    const seenBookKeys = new Set<string>();
    const books: RawWrappedBook[] = [];
    for (const snap of [booksSnap, readListKSnap, readListCSnap]) {
      if (!snap) continue;
      for (const d of snap.docs) {
        const data = d.data();
        const title = String(data.title ?? '').trim();
        const key = String(data.workKey ?? title.toLowerCase());
        if (!title || seenBookKeys.has(key)) continue;
        seenBookKeys.add(key);
        books.push({
          id: d.id,
          title,
          coverUrl: String(data.coverUrl ?? ''),
          addedBy: typeof data.addedBy === 'string' ? data.addedBy : typeof data.userName === 'string' ? data.userName : undefined,
          addedAt: strictTimestamp(data.addedAt),
        });
      }
    }

    const mangaKSnap = settledOr(mangaKRes, null, 'khent manga');
    const mangaCSnap = settledOr(mangaCRes, null, 'clair manga');
    const seenManga = new Set<string>();
    const manga: RawWrappedManga[] = [];
    for (const snap of [mangaKSnap, mangaCSnap]) {
      if (!snap) continue;
      for (const d of snap.docs) {
        const data = d.data();
        const slug = String(data.slug ?? d.id);
        const title = String(data.title ?? '').trim();
        if (!title || seenManga.has(slug)) continue;
        seenManga.add(slug);
        const readIds = Array.isArray(data.readChapterIds) ? data.readChapterIds : [];
        manga.push({
          slug,
          title,
          coverUrl: String(data.coverUrl ?? ''),
          chaptersRead: readIds.length,
          status: String(data.libraryStatus ?? data.status ?? 'reading'),
          lastReadAt: optTimestamp(data.lastReadAt),
          addedAt: strictTimestamp(data.addedAt),
        });
      }
    }

    const journalSnap = settledOr(journalRes, null, 'journal');
    const journals: RawWrappedJournal[] = journalSnap
      ? journalSnap.docs.map((d) => {
          const data = d.data();
          const content = String(data.content ?? '');
          const wordCount =
            typeof data.wordCount === 'number'
              ? data.wordCount
              : content.trim()
                ? content.trim().split(/\s+/).length
                : 0;
          return {
            id: d.id,
            title: String(data.title ?? ''),
            content,
            author: String(data.author ?? ''),
            wordCount,
            createdAt: strictTimestamp(data.createdAt),
          };
        })
      : [];

    const letterSnap = settledOr(letterRes, null, 'letterbox');
    const letters: RawWrappedLetter[] = letterSnap
      ? letterSnap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            title: String(data.title ?? ''),
            unlockDate: strictTimestamp(data.unlockDate),
            isRead: Boolean(data.isRead),
          };
        })
      : [];

    const starSnap = settledOr(starRes, null, 'starlight_jar');
    const stars: RawWrappedStar[] = starSnap
      ? starSnap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            content: String(data.content ?? ''),
            author: String(data.author ?? ''),
            category: String(data.category ?? 'gratitude'),
            timestamp: strictTimestamp(data.timestamp),
          };
        })
      : [];

    const moodSnap = settledOr(moodRes, null, 'moods');
    const moods: RawWrappedMood[] = moodSnap
      ? moodSnap.docs.map((d) => {
          const data = d.data();
          return {
            username: String(data.username ?? ''),
            moodScore: Number(data.moodScore ?? 3) || 3,
            moodEmoji: String(data.moodEmoji ?? '💖'),
            need: typeof data.need === 'string' ? data.need : null,
            acknowledgedBy: typeof data.acknowledgedBy === 'string' ? data.acknowledgedBy : null,
            timestamp: strictTimestamp(data.timestamp),
          };
        })
      : [];

    const tripSnap = settledOr(tripRes, null, 'trips');
    const trips: RawWrappedTrip[] = tripSnap
      ? tripSnap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            title: String(data.title ?? ''),
            destination: String(data.destination ?? ''),
            startDate: optTimestamp(data.startDate) ?? null,
            createdAt: strictTimestamp(data.createdAt),
            placesCount: Array.isArray(data.places) ? data.places.length : 0,
          };
        })
      : [];

    const bucketSnap = settledOr(bucketRes, null, 'bucket_list');
    const bucketItems: RawWrappedBucket[] = bucketSnap
      ? bucketSnap.docs.map((d) => {
          const data = d.data();
          return {
            id: d.id,
            title: String(data.title ?? '').trim(),
            status: String(data.status ?? 'wish'),
            category: String(data.category ?? 'other'),
            createdAt: strictTimestamp(data.createdAt),
          };
        })
      : [];

    const motchiSnap = settledOr(motchiRes, null, 'motchi facts');
    const motchiFacts: RawWrappedMotchiFact[] = motchiSnap
      ? motchiSnap.docs
          .map((d) => {
            const data = d.data();
            return {
              text: String(data.text ?? data.content ?? data.fact ?? '').trim(),
              createdAt: strictTimestamp(data.createdAt ?? data.updatedAt),
            };
          })
          .filter((f) => f.text.length > 0)
      : [];

    const gardens = settledOr(gardenRes, [], 'garden');
    const music = settledOr(
      musicRes,
      {
        khentTopTracks: [],
        clairTopTracks: [],
        khentTopArtists: [],
        clairTopArtists: [],
        khentTotalPlays: 0,
        clairTotalPlays: 0,
        musicPeriodLabel: 'Last 12 Months',
      },
      'music stats',
    );

    const extra = settledOr(
      extraRes,
      {
        calendarEvents: [],
        polls: [],
        watchParties: [],
        canvasStrokes: [],
        gameMatches: [],
        motchiMinis: [],
        novels: [],
        budgetTransactions: [],
        chatImports: [],
        monthlyPicks: [],
        qaHighlights: [],
        sundayRecaps: [],
      },
      'extra sources',
    );

    const inputs: RawWrappedInputs = {
      messages,
      messagesHitCap: Boolean(msgSnap && msgSnap.docs.length >= MSG_LIMIT),
      photos,
      milestones,
      watchItems,
      ...music,
      books,
      manga,
      journals,
      letters,
      stars,
      moods,
      trips,
      bucketItems,
      gardens,
      motchiFacts,
      ...extra,
    };

    const result = computeWrapped2026(inputs);
    if (isCurrent()) {
      setBoundedCache(wrappedCache, cacheKey, { at: Date.now(), data: result }, 4);
    }
    return result;
  })();

  setBoundedCache(wrappedInFlight, cacheKey, task, 4);
  try {
    return await task;
  } finally {
    if (wrappedInFlight.get(cacheKey) === task) wrappedInFlight.delete(cacheKey);
  }
}
