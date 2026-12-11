// Port of lib/features/ai/data/services/motchi_today_service.dart.
import { collection, doc, getDocs, limit, orderBy, query, where, type QuerySnapshot } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { db } from '../../core/services/firebase';
import { Logger } from '../../core/system/logger';
import { withGetTimeout } from '../../core/utils/liveSource';
import { memoryFactFromJson, monthDayOf, type MemoryFact, type Mood } from './memory';

export type TodaySnapshot = {
  date: Date;
  moods: Mood[];
  activities: string[];
  watchlist: string[];
  starlight: string[];
  memories: MemoryFact[];
};

const str = (v: unknown) => (typeof v === 'string' ? v : null);
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
export const isoDay = (d: Date) => `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Per-day in-module cache for the memories union: the stamped (<10 docs)
// fast path otherwise re-downloads the newest 300 facts (may carry embedding
// vectors) on almost every Today-page open. Keyed by local day; a new day or
// logout misses naturally. Cached docs are the union snapshot; each entry is
// replaced wholesale on refresh.
let memoriesCache: { day: string; docs: QuerySnapshot['docs'] } | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    memoriesCache = null;
  });
}

// Services must not import the auth module (circular-init crashes), so the
// couple check reads the same localStorage identity the session uses.
function currentIsCouple(): boolean {
  try {
    const name = window.localStorage.getItem('everglow:username') || '';
    return name === 'khentsgdz' || name === 'clairjassen';
  } catch {
    return false;
  }
}

export async function fetchToday(now = new Date()): Promise<TodaySnapshot> {
  if (AgentMode.demo || !currentIsCouple()) {
    return { date: now, moods: [], activities: [], watchlist: [], starlight: [], memories: [] };
  }
  // Per-leg settle: one slow leg (e.g. the memories read timing out)
  // must not discard the other four. Each failed leg falls back to empty.
  const leg = async <T>(p: Promise<T>, label: string, fallback: T): Promise<T> => {
    try {
      return await p;
    } catch (e) {
      Logger.w(`[MotchiTodayService] ${label} failed, using empty: ${e}`);
      return fallback;
    }
  };
  const emptySnap = { docs: [] } as unknown as QuerySnapshot;
  // On-this-day facts carry a `monthDay` stamp (local MM-DD) at write time.
  // Legacy facts without the stamp are unioned in from a bounded scan
  // whenever the stamped leg is not full (see fetchMemories), so an
  // unstamped fact never disappears behind the stamped fast path.
  const monthDay = monthDayOf(now);
  const day = isoDay(now);
  const fetchMemories = async (): Promise<QuerySnapshot> => {
    if (memoriesCache?.day === day) {
      return { docs: memoriesCache.docs } as unknown as QuerySnapshot;
    }
    const factsRef = collection(doc(db, 'ai_memories', 'shared'), 'facts');
    const stamped = await withGetTimeout(
      getDocs(query(factsRef, where('monthDay', '==', monthDay), limit(10))),
      'today recap memories stamped',
    );
    // The legacy scan stays as the union's second leg, but only when the
    // stamped leg did not fill its limit: a full stamped page means every
    // today-fact was found by stamp, so the 300-doc scan is pure cost.
    // A partial stamped page still needs the scan — unstamped legacy facts
    // (nightly sweep backfills embeddings only, never monthDay) whose
    // occurredAt is today are only reachable through it, and the recap
    // filters on occurredAt, not the stamp. Each inner read gets its own
    // timeout so the outer race does not leave reads running after timeout.
    const legacy =
      stamped.docs.length >= 10
        ? { docs: [] }
        : await withGetTimeout(
            getDocs(query(factsRef, orderBy('createdAt', 'desc'), limit(300))),
            'today recap memories legacy scan',
          );
    const seen = new Set<string>();
    const docs: QuerySnapshot['docs'] = [];
    for (const d of [...stamped.docs, ...legacy.docs]) {
      if (seen.has(d.id)) continue;
      seen.add(d.id);
      docs.push(d);
    }
    memoriesCache = { day, docs };
    return { docs } as unknown as QuerySnapshot;
  };
  try {
    const [moods, activity, cinema, stars, memories] = await Promise.all([
      leg(
        withGetTimeout(
          getDocs(query(collection(db, 'moods'), where('date', '==', isoDay(now)), limit(10))),
          'today recap moods',
        ),
        'moods',
        emptySnap,
      ),
      leg(
        withGetTimeout(
          getDocs(query(collection(db, 'recent_activity'), orderBy('timestamp', 'desc'), limit(5))),
          'today recap activity',
        ),
        'activity',
        emptySnap,
      ),
      leg(
        withGetTimeout(
          getDocs(query(collection(db, 'watch_list'), where('userName', 'in', ['khentsgdz', 'clairjassen']), limit(5))),
          'today recap watchlist',
        ),
        'watchlist',
        emptySnap,
      ),
      leg(
        withGetTimeout(
          getDocs(query(collection(db, 'starlight_jar'), orderBy('timestamp', 'desc'), limit(3))),
          'today recap starlight',
        ),
        'starlight',
        emptySnap,
      ),
      leg(
        withGetTimeout(fetchMemories(), 'today recap memories'),
        'memories',
        emptySnap,
      ),
    ]);
    return {
      date: now,
      moods: moods.docs.map((d) => ({
        uid: str(d.data().uid) ?? str(d.data().username) ?? 'someone',
        mood: str(d.data().mood) ?? str(d.data().moodEmoji) ?? 'okay',
      })),
      activities: activity.docs.map((d) => str(d.data().activity) ?? str(d.data().description) ?? '').filter((v) => v !== ''),
      watchlist: cinema.docs.map((d) => str(d.data().title) ?? '').filter((v) => v !== ''),
      starlight: stars.docs.map((d) => str(d.data().content) ?? '').filter((v) => v !== ''),
      memories: memories.docs.map((d) => memoryFactFromJson({ ...d.data() }, d.id)).filter((f) => f.fact !== ''),
    };
  } catch (e) {
    Logger.w(`[MotchiTodayService] Failed to fetch recap: ${e}`);
    return { date: now, moods: [], activities: [], watchlist: [], starlight: [], memories: [] };
  }
}
