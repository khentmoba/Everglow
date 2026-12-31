// Extra bounded Firestore queries for Wrapped (Calendar, Polls, Watch Parties, Table Tennis, Motchi Minis, Canvas, Novels, Budget, Capsule).
import { loadFirestoreLite } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { parseTimestampOrNull, withGetTimeout } from '../../core/utils/liveSource';
import { mapCapsuleDocs } from '../capsule/capsuleService';
import {
  WRAPPED_YEAR,
  type RawWrappedBudgetTx,
  type RawWrappedCalendarEvent,
  type RawWrappedCanvasStroke,
  type RawWrappedChatImport,
  type RawWrappedGameMatch,
  type RawWrappedMonthlyPick,
  type RawWrappedMotchiMini,
  type RawWrappedNovel,
  type RawWrappedPoll,
  type RawWrappedQaHighlight,
  type RawWrappedSundayRecap,
  type RawWrappedWatchParty,
} from './wrappedMetrics';

function strictTs(v: unknown): Date {
  return parseTimestampOrNull(v) ?? new Date(0);
}

function optTs(v: unknown): Date | undefined {
  return parseTimestampOrNull(v) ?? undefined;
}

function settledOr<T>(r: PromiseSettledResult<T>, fallback: T, label: string): T {
  if (r.status === 'fulfilled') return r.value;
  Logger.w(`[Wrapped2026] ${label} unavailable: ${String(r.reason)}`);
  return fallback;
}

export type WrappedExtraSources = {
  calendarEvents: RawWrappedCalendarEvent[];
  polls: RawWrappedPoll[];
  watchParties: RawWrappedWatchParty[];
  canvasStrokes: RawWrappedCanvasStroke[];
  gameMatches: RawWrappedGameMatch[];
  motchiMinis: RawWrappedMotchiMini[];
  novels: RawWrappedNovel[];
  budgetTransactions: RawWrappedBudgetTx[];
  chatImports: RawWrappedChatImport[];
  monthlyPicks: RawWrappedMonthlyPick[];
  qaHighlights: RawWrappedQaHighlight[];
  sundayRecaps: RawWrappedSundayRecap[];
};

export async function loadWrappedExtraSources(
  uidToPartner: ReadonlyMap<string, 'khent' | 'clair'> = new Map(),
): Promise<WrappedExtraSources> {
  const { db, fs } = await loadFirestoreLite();
  const [
    calendarRes,
    pollsRes,
    watchPartyRes,
    canvasRes,
    motchiGamesRes,
    ttRoomsRes,
    novelLibRes,
    novelProgRes,
    budgetRes,
    capsuleRes,
  ] = await Promise.allSettled([
    withGetTimeout(fs.getDocs(fs.query(fs.collection(db, 'calendar_events'), fs.orderBy('date', 'desc'), fs.limit(200))), 'wrapped calendar_events', 10_000),
    withGetTimeout(fs.getDocs(fs.query(fs.collection(db, 'calendar_polls'), fs.orderBy('createdAt', 'desc'), fs.limit(60))), 'wrapped calendar_polls', 10_000),
    withGetTimeout(fs.getDocs(fs.query(fs.collection(db, 'watch_party_rooms'), fs.orderBy('updatedAt', 'desc'), fs.limit(60))), 'wrapped watch_party_rooms', 10_000),
    withGetTimeout(fs.getDocs(fs.query(fs.collection(db, 'canvas_strokes'), fs.orderBy('createdAt', 'desc'), fs.limit(300))), 'wrapped canvas_strokes', 10_000),
    withGetTimeout(fs.getDocs(fs.query(fs.collection(db, 'motchi_games'), fs.orderBy('createdAt', 'desc'), fs.limit(60))), 'wrapped motchi_games', 10_000),
    withGetTimeout(fs.getDocs(fs.query(fs.collection(db, 'tt_rooms'), fs.orderBy('updatedAt', 'desc'), fs.limit(100))), 'wrapped tt_rooms', 10_000),
    withGetTimeout(fs.getDocs(fs.query(fs.collection(db, 'novel_library'), fs.orderBy('addedAt', 'desc'), fs.limit(100))), 'wrapped novel_library', 10_000),
    withGetTimeout(fs.getDocs(fs.query(fs.collection(db, 'novel_progress'), fs.orderBy('updatedAt', 'desc'), fs.limit(150))), 'wrapped novel_progress', 10_000),
    withGetTimeout(fs.getDocs(fs.query(fs.collection(db, 'budget_transactions'), fs.orderBy('createdAt', 'desc'), fs.limit(300))), 'wrapped budget_transactions', 10_000),
    withGetTimeout(fs.getDocs(fs.query(fs.collection(db, 'memories'), fs.where('year', '==', WRAPPED_YEAR), fs.limit(250))), 'wrapped capsule memories', 10_000),
  ]);

  const calendarSnap = settledOr(calendarRes, null, 'calendar_events');
  const calendarEvents: RawWrappedCalendarEvent[] = calendarSnap
    ? calendarSnap.docs
        .filter((d) => !d.id.startsWith('poll_'))
        .map((d) => {
          const data = d.data();
          return {
            title: String(data.title ?? ''),
            date: strictTs(data.date),
            eventType: String(data.type ?? data.eventType ?? 'custom'),
          };
        })
    : [];

  const pollsSnap = settledOr(pollsRes, null, 'calendar_polls');
  const polls: RawWrappedPoll[] = pollsSnap
    ? pollsSnap.docs.map((d) => {
        const data = d.data();
        return { question: String(data.question ?? data.title ?? ''), createdAt: strictTs(data.createdAt) };
      })
    : [];

  const wpSnap = settledOr(watchPartyRes, null, 'watch_party_rooms');
  const watchParties: RawWrappedWatchParty[] = wpSnap
    ? wpSnap.docs.map((d) => {
        const data = d.data();
        return { title: String(data.title ?? data.mediaTitle ?? ''), updatedAt: strictTs(data.updatedAt ?? data.createdAt) };
      })
    : [];

  const canvasSnap = settledOr(canvasRes, null, 'canvas_strokes');
  const canvasStrokes: RawWrappedCanvasStroke[] = canvasSnap
    ? canvasSnap.docs.map((d) => ({ createdAt: strictTs(d.data().createdAt) }))
    : [];

  const motchiMinis: RawWrappedMotchiMini[] = [];
  const motchiGamesSnap = settledOr(motchiGamesRes, null, 'motchi_games');
  if (motchiGamesSnap) {
    for (const d of motchiGamesSnap.docs) {
      const data = d.data();
      motchiMinis.push({
        title: String(data.title ?? ''),
        createdAt: strictTs(data.createdAt),
      });
    }
  }

  const gameMatches: RawWrappedGameMatch[] = [];
  const ttSnap = settledOr(ttRoomsRes, null, 'tt_rooms');
  if (ttSnap) {
    for (const d of ttSnap.docs) {
      const data = d.data();
      if (String(data.status ?? '') !== 'finished') continue;
      const hostScore = Number(data.hostScore ?? 0) || 0;
      const guestScore = Number(data.guestScore ?? 0) || 0;
      const hostPartner = uidToPartner.get(String(data.hostUid ?? ''));
      const guestPartner = uidToPartner.get(String(data.guestUid ?? ''));
      let winner: 'khent' | 'clair' | 'draw' | 'other' = 'other';
      if (hostScore > guestScore) winner = hostPartner ?? 'other';
      else if (guestScore > hostScore) winner = guestPartner ?? 'other';
      else if (hostScore === guestScore && (hostScore > 0 || guestScore > 0)) winner = 'draw';
      gameMatches.push({
        kind: 'table_tennis',
        winner,
        createdAt: strictTs(data.updatedAt ?? data.createdAt),
      });
    }
  }

  const novelLibSnap = settledOr(novelLibRes, null, 'novel_library');
  const novelProgSnap = settledOr(novelProgRes, null, 'novel_progress');
  const novelProgByKey = new Map<string, { chaptersRead: number; updatedAt?: Date; title: string; coverUrl: string }>();
  if (novelProgSnap) {
    for (const d of novelProgSnap.docs) {
      const data = d.data();
      const key = String(data.key ?? '').trim();
      if (!key) continue;
      const chapters = Number(data.chapterN ?? 0) || 0;
      const updatedAt = optTs(data.updatedAt);
      const prev = novelProgByKey.get(key);
      if (!prev) {
        novelProgByKey.set(key, {
          chaptersRead: chapters,
          updatedAt,
          title: String(data.title ?? '').trim(),
          coverUrl: String(data.coverUrl ?? ''),
        });
      } else {
        if (chapters > prev.chaptersRead) prev.chaptersRead = chapters;
        if (updatedAt && (!prev.updatedAt || updatedAt.getTime() > prev.updatedAt.getTime())) {
          prev.updatedAt = updatedAt;
        }
        if (!prev.title && data.title) prev.title = String(data.title).trim();
        if (!prev.coverUrl && data.coverUrl) prev.coverUrl = String(data.coverUrl);
      }
    }
  }
  const seenNovelKeys = new Set<string>();
  const novels: RawWrappedNovel[] = [];
  if (novelLibSnap) {
    for (const d of novelLibSnap.docs) {
      const data = d.data();
      const key = String(data.key ?? d.id).trim();
      const title = String(data.title ?? '').trim();
      if (!title || seenNovelKeys.has(key)) continue;
      seenNovelKeys.add(key);
      const prog = novelProgByKey.get(key);
      novels.push({
        id: key,
        title,
        coverUrl: String(data.coverUrl ?? prog?.coverUrl ?? ''),
        chaptersRead: prog?.chaptersRead ?? 0,
        addedAt: strictTs(data.addedAt ?? data.createdAt),
        updatedAt: prog?.updatedAt,
      });
    }
  }
  for (const [key, prog] of novelProgByKey.entries()) {
    if (seenNovelKeys.has(key) || !prog.title) continue;
    novels.push({
      id: key,
      title: prog.title,
      coverUrl: prog.coverUrl,
      chaptersRead: prog.chaptersRead,
      addedAt: prog.updatedAt ?? new Date(0),
      updatedAt: prog.updatedAt,
    });
  }

  const budgetSnap = settledOr(budgetRes, null, 'budget_transactions');
  const budgetTransactions: RawWrappedBudgetTx[] = budgetSnap
    ? budgetSnap.docs.map((d) => {
        const data = d.data();
        return {
          type: String(data.type ?? '').toLowerCase() === 'income' ? 'income' : 'expense',
          amount: Number(data.amount ?? 0) || 0,
          category: String(data.category ?? 'Other'),
          createdAt: strictTs(data.createdAt),
        };
      })
    : [];

  const capsuleSnap = settledOr(capsuleRes, null, 'capsule memories');
  const capsuleBundle = capsuleSnap
    ? mapCapsuleDocs(
        capsuleSnap.docs.map((d) => ({ id: d.id, data: d.data() })),
        WRAPPED_YEAR,
      )
    : null;
  const qaHighlights: RawWrappedQaHighlight[] = capsuleBundle
    ? capsuleBundle.quarterlyQa.flatMap((q) =>
        Object.values(q.answers)
          .filter((ans) => ans.trim().length > 0)
          .map((answer) => ({ quarter: q.quarter, author: q.author, answer })),
      )
    : [];
  const sundayRecaps: RawWrappedSundayRecap[] = capsuleBundle
    ? capsuleBundle.recaps.map((r) => ({
        weekKey: r.weekKey,
        author: r.author,
        highlight: r.highlight,
        moodEmoji: r.moodEmoji,
        moodScore: r.moodScore,
        locationName: r.locationName,
      }))
    : [];

  return {
    calendarEvents,
    polls,
    watchParties,
    canvasStrokes,
    gameMatches,
    motchiMinis,
    novels,
    budgetTransactions,
    chatImports: capsuleBundle?.chatImports ?? [],
    monthlyPicks: capsuleBundle?.monthlyPicks ?? [],
    qaHighlights,
    sundayRecaps,
  };
}
