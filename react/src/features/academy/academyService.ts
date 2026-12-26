// Port of lib/features/academy/data: models, AcademyService, StudySetService,
// AcademySyncService and TriviaApiService.
import { shuffle } from '../../shared/utils/text';
import {
  collection, doc, documentId, getCountFromServer, getDoc, getDocs, limit, onSnapshot, orderBy, query,
  runTransaction, serverTimestamp, setDoc, Timestamp, updateDoc, where, writeBatch,
  type DocumentData, type DocumentSnapshot,
} from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { auth, db } from '../../core/services/firebase';
import { Logger } from '../../core/system/logger';
import { Prefs } from '../../core/system/prefs';
import { fetchBounded, getIdTokenBounded } from '../../core/utils/abortTimeout';
import { clearOnLogout, logoutEpochNow, serialiseByKey } from '../../core/utils/boundedCache';
import { just, snapshots, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';

export type AcademyQuestion = {
  id: string;
  questionText: string;
  options: string[];
  correctOptionIndex: number;
  category: string;
  explanation: string | null;
};

export type GameMatch = {
  matchId: string;
  hostId: string;
  participantId: string | null;
  hostUsername: string | null;
  participantUsername: string | null;
  hostScore: number;
  guestScore: number;
  status: string;
  currentQuestionId: string;
  questionIndex: number;
  questionIds: string[];
  category: string;
  createdAt: Date;
  winnerId: string | null;
  isReplenishing: boolean;
};

export type SoloStats = {
  lastCategory: string | null;
  lastScore: number;
  lastTotal: number;
  bestByCategory: Record<string, number>;
};

export const MATCH_LENGTH = 10;
const FUNCTIONS = 'https://us-central1-everglow-1c6db.cloudfunctions.net';

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const nullableStr = (v: unknown) => (typeof v === 'string' ? v : null);
const int = (v: unknown) => (typeof v === 'number' ? Math.trunc(v) : 0);

/** Dart's `List.shuffle()`: the same in-place swap order. */
export { shuffle };

export function questionFromMap(map: DocumentData, docId: string): AcademyQuestion {
  const explanation = map.explanation;
  return {
    id: docId,
    questionText: str(map.questionText),
    options: Array.isArray(map.options) ? map.options.map((e: unknown) => String(e)) : [],
    correctOptionIndex: int(map.correctOptionIndex),
    category: str(map.category, 'engineering'),
    explanation: typeof explanation === 'string' && explanation ? explanation : null,
  };
}

function questionToMap(q: AcademyQuestion): DocumentData {
  return {
    id: q.id,
    questionText: q.questionText,
    options: q.options,
    correctOptionIndex: q.correctOptionIndex,
    category: q.category,
    ...(q.explanation ? { explanation: q.explanation } : {}),
  };
}

/** `AcademyQuestion.generateId`: sha256 of the question text, as hex. */
export async function generateQuestionId(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function toDate(v: unknown): Date {
  if (v instanceof Timestamp) return v.toDate();
  if (v instanceof Date) return v;
  if (typeof v === 'number') return new Date(v);
  return new Date();
}

export function matchFromMap(map: DocumentData, docId: string): GameMatch {
  return {
    matchId: docId,
    hostId: str(map.hostId),
    participantId: nullableStr(map.participantId),
    hostUsername: nullableStr(map.hostUsername),
    participantUsername: nullableStr(map.participantUsername),
    hostScore: int(map.hostScore ?? map.khentScore),
    guestScore: int(map.guestScore ?? map.clairScore),
    status: str(map.status, 'waiting'),
    currentQuestionId: str(map.currentQuestionId),
    questionIndex: int(map.questionIndex),
    questionIds: Array.isArray(map.questionIds) ? map.questionIds.map((e: unknown) => String(e)) : [],
    category: str(map.category, 'engineering'),
    createdAt: toDate(map.createdAt),
    winnerId: nullableStr(map.winnerId),
    isReplenishing: typeof map.isReplenishing === 'boolean' ? map.isReplenishing : false,
  };
}

function matchToMap(m: GameMatch): DocumentData {
  return {
    hostId: m.hostId,
    participantId: m.participantId,
    ...(m.hostUsername != null ? { hostUsername: m.hostUsername } : {}),
    ...(m.participantUsername != null ? { participantUsername: m.participantUsername } : {}),
    hostScore: m.hostScore,
    guestScore: m.guestScore,
    status: m.status,
    currentQuestionId: m.currentQuestionId,
    questionIndex: m.questionIndex,
    questionIds: m.questionIds,
    category: m.category,
    createdAt: Timestamp.fromDate(m.createdAt),
    winnerId: m.winnerId,
    isReplenishing: m.isReplenishing,
  };
}

const questionsRef = () => collection(db, 'academy_questions');
const matchesRef = () => collection(db, 'active_matches');

// Demo matches live only in memory (AgentMode): joinOrCreateMatch/submitAnswer/
// watchMatch must complete locally so ?agent=1 proof sessions never create
// real active_matches docs. watchMatch is a LIVE stream (listener registry),
// not a one-shot snapshot — the GameBoard must advance when submitAnswer
// mutates the map, matching the real Source contract.
const demoMatches = new Map<string, GameMatch>();
const demoMatchListeners = new Map<string, Set<(m: GameMatch | null) => void>>();

function emitDemoMatch(matchId: string) {
  const listeners = demoMatchListeners.get(matchId);
  if (!listeners) return;
  const value = demoMatches.get(matchId) ?? null;
  for (const l of listeners) l(value);
}

function demoMatchMap(): GameMatch | null {
  for (const m of demoMatches.values()) {
    if (m.status === 'waiting') return m;
  }
  return null;
}

async function loadDemoQuestions(category: string, max: number): Promise<AcademyQuestion[]> {
  try {
    const data = (await (await fetchBounded('/data/academy_questions_seed.json', undefined, 15_000)).json()) as Array<Record<string, unknown>>;
    // Ids from the UNFILTERED index with the question's own category:
    // producer loads (per-category, filteredIndex) and the whole-file
    // lookup load (getQuestionsByIds) must mint identical ids, or the
    // by-id map silently misses every seed question.
    const mapped = data
      .map((q, i) => questionFromMap(q, `demo_${String(q.category ?? 'general')}_${i}`))
      .filter((q) => !category || q.category === category);
    return shuffle(mapped).slice(0, max);
  } catch {
    return [];
  }
}

export const academyService = {
  async getQuestions(category: string, max = 10): Promise<AcademyQuestion[]> {
    if (AgentMode.demo) return loadDemoQuestions(category, max);
    const snap = await withGetTimeout(
      getDocs(query(questionsRef(), where('category', '==', category), limit(max * 3))),
      'academy questions',
    );
    const questions = shuffle(snap.docs.map((d) => questionFromMap(d.data(), d.id)));
    return questions.slice(0, max);
  },

  async getQuestionsExcluding(category: string, max = 10, excludeIds: Set<string> = new Set()): Promise<AcademyQuestion[]> {
    if (AgentMode.demo) return loadDemoQuestions(category, max);
    const snap = await withGetTimeout(
      getDocs(query(questionsRef(), where('category', '==', category), limit(max * 5))),
      'academy questions excluding seen',
    );
    const questions = shuffle(snap.docs.map((d) => questionFromMap(d.data(), d.id)));
    if (excludeIds.size === 0) return questions.slice(0, max);
    const fresh = questions.filter((q) => !excludeIds.has(q.id));
    if (fresh.length >= max) return fresh.slice(0, max);
    const rest = questions.filter((q) => excludeIds.has(q.id));
    return [...fresh, ...rest].slice(0, max);
  },

  async getQuestionsByIds(ids: string[]): Promise<AcademyQuestion[]> {
    if (ids.length === 0) return [];
    if (AgentMode.demo) {
      // Demo match ids (demo_<cat>_<i> seed ids, or Motchi hash ids a demo
      // upgrade set) never exist in Firestore — resolve them from the local
      // seed set so the demo GameBoard is reachable end-to-end.
      const seed = await loadDemoQuestions('', Number.POSITIVE_INFINITY);
      const byId = new Map(seed.map((q) => [q.id, q]));
      // Motchi-generated demo questions aren't in the seed file; synthesize
      // a stable placeholder per unknown id so the board still renders.
      return ids.map(
        (id) =>
          byId.get(id) ?? {
            id,
            questionText: 'Demo question',
            options: ['A', 'B', 'C', 'D'],
            correctOptionIndex: 0,
            category: 'general',
            explanation: null,
          },
      );
    }
    const found = new Map<string, AcademyQuestion>();
    for (let i = 0; i < ids.length; i += 10) {
      const chunk = ids.slice(i, i + 10);
      const snap = await withGetTimeout(
        getDocs(query(questionsRef(), where(documentId(), 'in', chunk))),
        'academy questions by id',
      );
      for (const d of snap.docs) found.set(d.id, questionFromMap(d.data(), d.id));
    }
    return ids.flatMap((id) => (found.has(id) ? [found.get(id)!] : []));
  },

  async seedQuestions(): Promise<void> {
    try {
      const data = (await (await fetchBounded('/data/academy_questions_seed.json', undefined, 15_000)).json()) as Array<Record<string, unknown>>;
      const prepared = await Promise.all(
        data.map(async (q) => {
          const questionText = str(q.questionText);
          const id = await generateQuestionId(questionText);
          return {
            id,
            questionText,
            options: Array.isArray(q.options) ? q.options.map(String) : [],
            correctOptionIndex: typeof q.correctOptionIndex === 'number' ? q.correctOptionIndex : 0,
            category: str(q.category, 'general'),
            explanation: null,
          } as AcademyQuestion;
        }),
      );
      await saveQuestions(prepared, 'general', 'local_seed', true);
      Logger.i(`Successfully seeded ${data.length} questions to Firestore`);
    } catch (e) {
      Logger.e('Error seeding questions', e);
      throw e;
    }
  },

  async joinOrCreateMatch(userUid: string, username: string, category: string, questionIds?: string[]): Promise<GameMatch> {
    const buildWaitingMatch = async (matchId: string): Promise<GameMatch> => {
      const ids =
        questionIds && questionIds.length > 0
          ? questionIds.slice(0, MATCH_LENGTH)
          : (await academyService.getQuestions(category, MATCH_LENGTH)).map((q) => q.id);
      if (ids.length === 0) throw new Error('No questions found for category');
      return {
        matchId,
        hostId: userUid,
        participantId: null,
        hostUsername: username,
        participantUsername: null,
        hostScore: 0,
        guestScore: 0,
        status: 'waiting',
        currentQuestionId: ids[0],
        questionIndex: 0,
        questionIds: ids,
        category,
        createdAt: new Date(),
        winnerId: null,
        isReplenishing: false,
      };
    };
    if (AgentMode.demo) {
      const waiting = demoMatchMap();
      if (waiting && waiting.hostId !== userUid && waiting.category === category) {
        const claimed: GameMatch = { ...waiting, status: 'active', participantId: userUid, participantUsername: username };
        demoMatches.set(waiting.matchId, claimed);
        emitDemoMatch(waiting.matchId);
        return claimed;
      }
      const match = await buildWaitingMatch(`demo_match_${Date.now()}`);
      demoMatches.set(match.matchId, match);
      emitDemoMatch(match.matchId);
      return match;
    }
    await cleanupStaleMatches(userUid);

    // Newest first so the client-side freshness filter below cannot be
    // masked by stale rooms filling the limit window; the freshness bound
    // also goes in the query itself. Needs the status+category+createdAt
    // composite index (firestore.indexes.json).
    const waiting = await withGetTimeout(
      getDocs(
        query(
          matchesRef(),
          where('status', '==', 'waiting'),
          where('category', '==', category),
          where('createdAt', '>=', Timestamp.fromDate(new Date(Date.now() - 30 * 60 * 1000))),
          orderBy('createdAt', 'desc'),
          limit(5),
        ),
      ),
      'academy waiting match',
    );

    // Skip rooms older than the cleanup window: claiming a days-old room
    // would start a "match" against a host who is long gone.
    const freshAfter = Date.now() - 30 * 60 * 1000;
    const candidate = waiting.docs.find((d) => {
      if (str(d.data().hostId) === userUid) return false;
      const created = d.data().createdAt;
      const createdMs = created instanceof Timestamp ? created.toMillis() : toDate(created).getTime();
      return createdMs >= freshAfter;
    });
    if (candidate) {
      try {
        return await runTransaction(db, async (tx) => {
          const snap = await tx.get(candidate.ref);
          if (!snap.exists()) throw new Error('Match no longer available');
          const match = matchFromMap(snap.data(), snap.id);
          if (match.status === 'waiting' && match.hostId !== userUid) {
            tx.update(candidate.ref, { status: 'active', participantId: userUid, participantUsername: username });
            return { ...match, status: 'active', participantId: userUid, participantUsername: username };
          }
          throw new Error('Match no longer available');
        });
      } catch (e) {
        if (!(e instanceof Error) || e.message !== 'Match no longer available') throw e;
      }
    }

    const ref = doc(matchesRef());
    const match = await buildWaitingMatch(ref.id);
    await withGetTimeout(setDoc(ref, matchToMap(match)), 'academy create match', 15_000, true);
    return match;
  },

  async upgradeWaitingMatchQuestions(matchId: string, questionIds: string[]): Promise<boolean> {
    if (questionIds.length === 0) return false;
    if (AgentMode.demo) {
      const match = demoMatches.get(matchId);
      if (!match || match.status !== 'waiting') return false;
      const ids = questionIds.slice(0, MATCH_LENGTH);
      demoMatches.set(matchId, { ...match, questionIds: ids, currentQuestionId: ids[0], questionIndex: 0 });
      emitDemoMatch(matchId);
      return true;
    }
    try {
      return await withGetTimeout(
        runTransaction(db, async (tx) => {
          const ref = doc(matchesRef(), matchId);
          const snap = await tx.get(ref);
          if (!snap.exists()) return false;
          if (matchFromMap(snap.data(), snap.id).status !== 'waiting') return false;
          const ids = questionIds.slice(0, MATCH_LENGTH);
          tx.update(ref, { questionIds: ids, currentQuestionId: ids[0], questionIndex: 0 });
          return true;
        }),
        'academy upgrade match questions',
        15_000,
        true,
      );
    } catch (e) {
      Logger.e('Error upgrading waiting match questions', e);
      return false;
    }
  },

  async cancelWaitingMatch(matchId: string): Promise<void> {
    if (AgentMode.demo) {
      const match = demoMatches.get(matchId);
      if (match && match.status === 'waiting') {
        demoMatches.delete(matchId);
        emitDemoMatch(matchId);
      }
      return;
    }
    try {
      // Re-read and delete inside one transaction: a plain getDoc→deleteDoc
      // is non-atomic, so a partner's claim (waiting→active) landing between
      // the read and the delete would still let the host delete a live match.
      // The transaction aborts when the claim commits first.
      await withGetTimeout(
        runTransaction(db, async (tx) => {
          const ref = doc(matchesRef(), matchId);
          const snap = await tx.get(ref);
          if (!snap.exists()) return;
          if (matchFromMap(snap.data(), snap.id).status === 'waiting') tx.delete(ref);
        }),
        'academy cancel match',
        15_000,
        true,
      );
    } catch (e) {
      Logger.e('Error cancelling waiting match', e);
    }
  },

  submitAnswer(matchId: string, uid: string, questionId: string): Promise<boolean> {
    if (AgentMode.demo) {
      const match = demoMatches.get(matchId);
      if (!match) return Promise.resolve(false);
      if (match.status !== 'active' || match.currentQuestionId !== questionId) return Promise.resolve(false);
      const isHost = match.hostId === uid;
      if (!isHost && match.participantId !== uid) return Promise.resolve(false);
      const nextIndex = match.questionIndex + 1;
      const isFinished = match.questionIds.length === 0 ? true : nextIndex >= match.questionIds.length;
      const hostScore = match.hostScore + (isHost ? 10 : 0);
      const guestScore = match.guestScore + (!isHost ? 10 : 0);
      const updated: GameMatch = {
        ...match,
        hostScore,
        guestScore,
        questionIndex: nextIndex,
        currentQuestionId: isFinished ? '' : match.questionIds[nextIndex],
        status: isFinished ? 'finished' : 'active',
        winnerId: isFinished ? winner(hostScore, guestScore, match.hostUsername, match.participantUsername) : null,
      };
      demoMatches.set(matchId, updated);
      emitDemoMatch(matchId);
      return Promise.resolve(true);
    }
    const ref = doc(matchesRef(), matchId);
    return withGetTimeout(
      runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists()) return false;
        const match = matchFromMap(snap.data(), snap.id);
        if (match.status !== 'active' || match.currentQuestionId !== questionId) return false;

        // Rules credit strictly by uid (hostId/participantId); comparing
        // display names here could silently credit the wrong side and get
        // the write denied, soft-locking the match with no feedback.
        const isHost = match.hostId === uid;
        if (!isHost && match.participantId !== uid) return false;
        const nextIndex = match.questionIndex + 1;
        const isFinished = match.questionIds.length === 0 ? true : nextIndex >= match.questionIds.length;
        const nextQuestionId = isFinished ? '' : match.questionIds[nextIndex];
        const hostScore = match.hostScore + (isHost ? 10 : 0);
        const guestScore = match.guestScore + (!isHost ? 10 : 0);

        tx.update(ref, {
          hostScore,
          guestScore,
          questionIndex: nextIndex,
          currentQuestionId: nextQuestionId,
          status: isFinished ? 'finished' : 'active',
          winnerId: isFinished ? winner(hostScore, guestScore, match.hostUsername, match.participantUsername) : null,
        });
        return true;
      }),
      'academy submit answer',
      15_000,
      true,
    );
  },

  watchMatch(matchId: string): Source<GameMatch | null> {
    if (AgentMode.demo) {
      return (listener) => {
        let live = true;
        const push = (v: GameMatch | null) => {
          if (live) listener.data(v);
        };
        let set = demoMatchListeners.get(matchId);
        if (!set) {
          set = new Set();
          demoMatchListeners.set(matchId, set);
        }
        set.add(push);
        queueMicrotask(() => push(demoMatches.get(matchId) ?? null));
        return () => {
          live = false;
          set!.delete(push);
          if (set!.size === 0) demoMatchListeners.delete(matchId);
        };
      };
    }
    return withFirestoreTimeout(
      snapshots<DocumentSnapshot, GameMatch | null>(
        (next, error) => onSnapshot(doc(matchesRef(), matchId), next, error),
        (snap) => (snap.exists() ? matchFromMap(snap.data(), snap.id) : null),
      ),
      { label: 'academy-match' },
    );
  },
};

function winner(hostScore: number, guestScore: number, host: string | null, guest: string | null): string {
  if (hostScore > guestScore) return host ?? 'draw';
  if (guestScore > hostScore) return guest ?? 'draw';
  return 'draw';
}

async function cleanupStaleMatches(userUid: string): Promise<void> {
  const stale = Timestamp.fromDate(new Date(Date.now() - 30 * 60 * 1000));
  // Scope to my own rooms server-side: filtering after a global limit(50)
  // meant my older rooms past that window were never reached once both
  // partners had accumulated stale rooms.
  const snap = await withGetTimeout(
    getDocs(query(matchesRef(), where('hostId', '==', userUid), where('createdAt', '<', stale), limit(50))),
    'academy stale match cleanup',
  );
  let batch = writeBatch(db);
  let pending = 0;
  for (const d of snap.docs) {
    batch.delete(d.ref);
    if (++pending >= 400) {
      await withGetTimeout(batch.commit(), 'academy stale match cleanup commit', 15_000, true);
      batch = writeBatch(db);
      pending = 0;
    }
  }
  if (pending > 0) await withGetTimeout(batch.commit(), 'academy stale match cleanup commit', 15_000, true);
}

// --- StudySetService ---

const DEFAULT_COUNT = 10;
const MAX_SEEN_IDS = 100;
const progressRef = (uid: string) => doc(db, 'users', uid, 'progress', 'academy');

function soloStatsFromMap(map: DocumentData): SoloStats {
  const best: Record<string, number> = {};
  const raw = map.bestByCategory;
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) if (typeof v === 'number') best[k] = Math.trunc(v);
  }
  return {
    lastCategory: typeof map.lastCategory === 'string' ? map.lastCategory : null,
    lastScore: int(map.lastScore),
    lastTotal: int(map.lastTotal),
    bestByCategory: best,
  };
}

async function readSeenIds(): Promise<Set<string>> {
  try {
    const uid = auth.currentUser?.uid;
    if (!uid) return new Set();
    const snap = await withGetTimeout(getDoc(progressRef(uid)), 'academy seen ids read');
    const raw = snap.data()?.seenIds;
    if (!Array.isArray(raw)) return new Set();
    return new Set(raw.map(String));
  } catch (e) {
    Logger.e('Error reading seen ids', e);
    return new Set();
  }
}

const seenChains = new Map<string, Promise<unknown>>();
clearOnLogout(seenChains);

// Same stale-write guard as the cinema/books chains: capture the logout
// epoch + UID at enqueue time and bail if either changes across an await
// (checked again after the read, before the write).
function seenGuard(): () => boolean {
  const epoch = logoutEpochNow();
  const uid = auth.currentUser?.uid ?? '';
  return () => epoch !== logoutEpochNow() || (auth.currentUser?.uid ?? '') !== uid;
}

async function recordSeen(ids: string[]): Promise<void> {
  // Demo: skip real progress writes (mirrors watchSoloStats' demo branch).
  if (AgentMode.demo) return;
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const guard = seenGuard();
  try {
    await serialiseByKey(seenChains, `seen:${uid}`, async () => {
      if (guard()) return;
      const next = [...(await readSeenIds()), ...ids];
      if (guard()) return;
      const unique: string[] = [];
      const seenNow = new Set<string>();
      for (let i = next.length - 1; i >= 0; i--) {
        const id = next[i]!;
        if (seenNow.has(id)) continue;
        seenNow.add(id);
        unique.push(id);
      }
      unique.reverse();
      const trimmed = unique.length > MAX_SEEN_IDS ? unique.slice(unique.length - MAX_SEEN_IDS) : unique;
      // Bounded: this runs inside the serialised seen-ids chain, so one hung
      // write blocks every later recordSeen call for the session.
      await withGetTimeout(
        setDoc(progressRef(uid), { seenIds: trimmed, updatedAt: serverTimestamp() }, { merge: true }),
        'academy seen-ids write',
        15_000,
        true,
      );
    });
  } catch (e) {
    Logger.e('Error recording seen ids', e);
  }
}

async function generateViaMotchi(category: string, count: number, topic = ''): Promise<AcademyQuestion[]> {
  const token = (await getIdTokenBounded(auth.currentUser)) ?? '';
  if (!token) throw new Error('Not signed in');
  let response: Response;
  let body: string;
  try {
    response = await fetchBounded(
      `${FUNCTIONS}/generateStudySet`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ category, count, ...(topic.trim() ? { topic: topic.trim() } : {}) }),
      },
      75_000,
    );
    body = await response.text();
  } catch (e) {
    throw new Error(`Study generator request failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (response.status !== 200) throw new Error(`Study generator ${response.status}: ${body}`);
  const raw = (JSON.parse(body) as { questions?: unknown }).questions;
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('Empty study set');
  return Promise.all(
    raw.map(async (item: Record<string, unknown>) => {
      const text = String(item.questionText ?? '');
      const explanation = String(item.explanation ?? '');
      return {
        id: await generateQuestionId(text),
        questionText: text,
        options: (item.options as unknown[]).map(String),
        correctOptionIndex: Math.trunc(item.correctOptionIndex as number),
        category,
        explanation: explanation ? explanation : null,
      };
    }),
  );
}

async function saveQuestions(
  questions: AcademyQuestion[],
  category: string,
  source: string,
  keepItemCategory = false,
): Promise<void> {
  // Demo: never persist generated questions to real academy_questions docs.
  if (AgentMode.demo) return;
  if (questions.length === 0) return;
  const unique = new Map<string, AcademyQuestion>();
  for (const q of questions) {
    if (!unique.has(q.id)) unique.set(q.id, q);
  }
  const existing = await academyService.getQuestionsByIds([...unique.keys()]);
  const existingIds = new Set(existing.map((q) => q.id));
  const toCreate = [...unique.values()].filter((q) => !existingIds.has(q.id));
  if (toCreate.length === 0) return;
  let batch = writeBatch(db);
  let pending = 0;
  for (const q of toCreate) {
    batch.set(doc(questionsRef(), q.id), {
      ...questionToMap(q),
      id: q.id,
      category: keepItemCategory ? q.category : category,
      createdAt: serverTimestamp(),
      source,
    });
    if (++pending >= 400) {
      await withGetTimeout(batch.commit(), 'academy questions batch commit', 15_000, true);
      batch = writeBatch(db);
      pending = 0;
    }
  }
  if (pending > 0) await withGetTimeout(batch.commit(), 'academy questions batch commit', 15_000, true);
}

export const studySetService = {
  async buildSoloSet(category: string, topic = '', count = DEFAULT_COUNT): Promise<AcademyQuestion[]> {
    const seen = await readSeenIds();
    let fresh: AcademyQuestion[] = [];
    try {
      fresh = await generateViaMotchi(category, count, topic);
      await saveQuestions(fresh, category, 'motchi');
    } catch (e) {
      Logger.e('Motchi set failed, falling back to cache', e);
    }

    const freshUnseen = fresh.filter((q) => !seen.has(q.id));
    const useFresh = freshUnseen.length >= 5 ? freshUnseen : fresh;
    if (useFresh.length >= count) {
      const picked = useFresh.slice(0, count);
      await recordSeen(picked.map((q) => q.id));
      return picked;
    }
    const cached = await academyService.getQuestionsExcluding(category, count, new Set([...seen, ...useFresh.map((q) => q.id)]));
    const combined = [...useFresh, ...cached].slice(0, count);
    await recordSeen(combined.map((q) => q.id));
    return combined;
  },

  async buildMatchSet(category: string): Promise<string[]> {
    try {
      const fresh = await generateViaMotchi(category, MATCH_LENGTH);
      await saveQuestions(fresh, category, 'motchi');
      if (fresh.length >= 5) return fresh.slice(0, MATCH_LENGTH).map((q) => q.id);
    } catch (e) {
      Logger.e('Motchi match set failed, falling back to cache', e);
    }
    return (await academyService.getQuestions(category, MATCH_LENGTH)).map((q) => q.id);
  },

  async saveSoloResult(category: string, score: number, total: number): Promise<boolean> {
    // Demo: no real progress docs under the agent identity.
    if (AgentMode.demo) return false;
    try {
      const uid = auth.currentUser?.uid;
      if (!uid) return false;
      const ref = progressRef(uid);
      const snap = await withGetTimeout(getDoc(ref), 'academy progress read');
      const best = { ...((snap.data()?.bestByCategory as Record<string, unknown>) ?? {}) };
      const prev = typeof best[category] === 'number' ? Math.trunc(best[category] as number) : 0;
      const isBest = score > prev;
      // Bounded: the caller awaits this before showing the finished view, so
      // a hung offline write would strand the user on the final question.
      await withGetTimeout(
        setDoc(
          ref,
          {
            bestByCategory: { ...best, [category]: isBest ? score : prev },
            lastCategory: category,
            lastScore: score,
            lastTotal: total,
            lastPlayedAt: serverTimestamp(),
          },
          { merge: true },
        ),
        'academy solo result write',
        15_000,
        true,
      );
      return isBest;
    } catch (e) {
      Logger.e('Error saving solo result', e);
      return false;
    }
  },

  watchSoloStats(): Source<SoloStats | null> {
    if (AgentMode.demo) return just(null);
    const uid = auth.currentUser?.uid;
    if (!uid) return just(null);
    return withFirestoreTimeout(
      snapshots<DocumentSnapshot, SoloStats | null>(
        (next, error) => onSnapshot(progressRef(uid), next, error),
        (snap) => {
          if (!snap.exists()) return null;
          try {
            return soloStatsFromMap(snap.data() ?? {});
          } catch (e) {
            Logger.e('Error reading solo stats', e);
            return null;
          }
        },
      ),
      { label: 'academy-solo-stats' },
    );
  },
};

// --- AcademySyncService + TriviaApiService (OpenTDB through proxyCatalog) ---

const TOKEN_KEY = 'opentdb_session_token';
const TOKEN_TIME_KEY = 'opentdb_token_timestamp';
let sessionToken: string | null = null;

async function opentdb(
  path: string,
  params: Record<string, string>,
  timeoutMs: number,
): Promise<{ status: number; body: string }> {
  const rawQuery = `?${new URLSearchParams(params).toString()}`;
  const url = `${FUNCTIONS}/proxyCatalog?${new URLSearchParams({ base: 'opentdb', path: `${path}${rawQuery}` }).toString()}`;
  const token = await getIdTokenBounded(auth.currentUser);
  const resp = await fetchBounded(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} }, timeoutMs);
  const body = await resp.text().catch(() => '');
  return { status: resp.status, body };
}

function parseOpentdbJson(body: string): Record<string, unknown> | null {
  try {
    const data: unknown = JSON.parse(body);
    return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

let tokenInitFlight: Promise<void> | null = null;

async function requestNewToken(): Promise<void> {
  const r = await opentdb('api_token.php', { command: 'request' }, 10_000);
  if (r.status !== 200) return;
  const data = parseOpentdbJson(r.body);
  if (!data || data.response_code !== 0) return;
  const token = typeof data.token === 'string' && data.token ? data.token : null;
  if (!token) return;
  sessionToken = token;
  Prefs.set(TOKEN_KEY, token);
  Prefs.set(TOKEN_TIME_KEY, Date.now());
}

function initSession(): Promise<void> {
  if (!tokenInitFlight) {
    tokenInitFlight = (async () => {
      sessionToken = Prefs.getString(TOKEN_KEY);
      const stamp = Prefs.get(TOKEN_TIME_KEY);
      if (sessionToken == null || typeof stamp !== 'number' || Date.now() - stamp > 6 * 60 * 60 * 1000) {
        await requestNewToken();
        if (!sessionToken) sessionToken = Prefs.getString(TOKEN_KEY);
      }
    })().finally(() => {
      tokenInitFlight = null;
    });
  }
  return tokenInitFlight;
}

async function resetSession(): Promise<void> {
  if (sessionToken == null) return;
  const r = await opentdb('api_token.php', { command: 'reset', token: sessionToken }, 10_000);
  const data = r.status === 200 ? parseOpentdbJson(r.body) : null;
  if (data?.response_code === 0) Prefs.set(TOKEN_TIME_KEY, Date.now());
}

const COMMON_HTML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
};

function unescapeHtml(s: string): string {
  if (!s || !s.includes('&')) return s;
  let needsDomFallback = false;
  const fast = s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);?/g, (match, body: string) => {
    if (!match.endsWith(';')) {
      needsDomFallback = true;
      return match;
    }
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    const mapped = COMMON_HTML_ENTITIES[body.toLowerCase()];
    if (mapped !== undefined) return mapped;
    needsDomFallback = true;
    return match;
  });
  if (!needsDomFallback) return fast;
  return new DOMParser().parseFromString(s, 'text/html').documentElement.textContent ?? s;
}

const API_CATEGORY: Record<string, string> = {
  18: 'engineering',
  19: 'engineering',
  22: 'tourism',
  23: 'tourism',
  12: 'music',
  9: 'general',
  32: 'cartoons',
  26: 'celebrities',
  11: 'film',
  10: 'books',
};

export function apiCategoryIds(category: string): number[] {
  const ids: Record<string, number[]> = {
    engineering: [18, 19],
    tourism: [22, 23],
    music: [12],
    general: [9],
    cartoons: [32],
    celebrities: [26],
    film: [11],
    books: [10],
  };
  return ids[category] ?? [9];
}

async function fetchTrivia(categoryId: number, amount = 50, retry = 0): Promise<AcademyQuestion[]> {
  if (sessionToken == null) await initSession();
  if (!sessionToken) throw new Error('OpenTDB session unavailable — try again in a moment.');
  const r = await opentdb(
    'api.php',
    { amount: `${amount}`, category: `${categoryId}`, type: 'multiple', token: sessionToken },
    15_000,
  );
  if (r.status !== 200) throw new Error(`Failed to load trivia: ${r.status}`);
  const data = parseOpentdbJson(r.body);
  if (!data) throw new Error('OpenTDB returned an unreadable response.');
  const code = data.response_code as number;
  switch (code) {
    case 0:
      return Promise.all(
        (data.results as Array<Record<string, unknown>>).map(async (json) => {
          const questionText = unescapeHtml(json.question as string);
          const correct = unescapeHtml(json.correct_answer as string);
          const options = shuffle([...(json.incorrect_answers as string[]).map(unescapeHtml), correct]);
          return {
            id: await generateQuestionId(questionText),
            questionText,
            options,
            correctOptionIndex: options.indexOf(correct),
            category: API_CATEGORY[categoryId] ?? 'general',
            explanation: null,
          };
        }),
      );
    case 3:
      if (retry >= 3) throw new Error('OpenTDB session recovery failed after retries.');
      await requestNewToken();
      return fetchTrivia(categoryId, amount, retry + 1);
    case 4:
      if (retry >= 3) throw new Error('OpenTDB session recovery failed after retries.');
      await resetSession();
      return fetchTrivia(categoryId, amount, retry + 1);
    case 5:
      if (retry < 3) {
        await new Promise((r) => setTimeout(r, 5000 * (retry + 1)));
        return fetchTrivia(categoryId, amount, retry + 1);
      }
      throw new Error('OpenTDB Rate Limit exceeded after retries.');
    default:
      throw new Error(`OpenTDB API Error: Code ${code}`);
  }
}

export const academySyncService = {
  async triggerAutoFill(category: string, isHost = true, matchId?: string): Promise<void> {
    if (!isHost) return;
    // Demo: no Firestore counts, no match docs, no real question writes.
    if (AgentMode.demo) return;
    const ids = apiCategoryIds(category);
    if (ids.length === 0) return;
    const apiCategoryId = shuffle([...ids])[0];
    const count = (
      await withGetTimeout(
        getCountFromServer(query(questionsRef(), where('category', '==', category))),
        'academy unused question count',
      )
    ).data().count;
    if (count >= 10) return;
    try {
      if (matchId)
        await withGetTimeout(updateDoc(doc(matchesRef(), matchId), { isReplenishing: true }), 'academy replenish flag set', 15_000, true);
      const fresh = await fetchTrivia(apiCategoryId, 50);
      await saveQuestions(fresh, category, 'opentdb');
    } catch (e) {
      Logger.e('Error replenishing questions', e);
      throw e;
    } finally {
      if (matchId)
        await withGetTimeout(updateDoc(doc(matchesRef(), matchId), { isReplenishing: false }), 'academy replenish flag clear', 15_000, true).catch(
          (e) => Logger.e('Academy: isReplenishing clear failed', e),
        );
    }
  },
};

export { displayNameFor } from '../../shared/utils/text';
