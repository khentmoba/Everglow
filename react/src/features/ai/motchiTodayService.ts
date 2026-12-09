// Port of lib/features/ai/data/services/motchi_today_service.dart.
import { collection, doc, getDocs, limit, orderBy, query, where, type QuerySnapshot } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { db } from '../../core/services/firebase';
import { Logger } from '../../core/system/logger';
import { withGetTimeout } from '../../core/utils/liveSource';
import { memoryFactFromJson, type MemoryFact, type Mood } from './memory';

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

export async function fetchToday(now = new Date()): Promise<TodaySnapshot> {
  if (AgentMode.demo) {
    return { date: now, moods: [], activities: [], watchlist: [], starlight: [], memories: [] };
  }
  // Per-leg settle: one slow leg (e.g. the 300-doc memories read timing out)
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
        withGetTimeout(
          getDocs(query(collection(doc(db, 'ai_memories', 'shared'), 'facts'), orderBy('createdAt', 'desc'), limit(300))),
          'today recap memories',
        ),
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
