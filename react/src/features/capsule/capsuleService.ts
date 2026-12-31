// Firestore persistence for the couple-only Memory Capsule (stored in couple-only `memories` collection).
import type { DocumentData } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { loadFirestoreLite } from '../../core/services/firebaseApp';
import { parseTimestampOrNull, withGetTimeout } from '../../core/utils/liveSource';
import {
  capsuleAuthorKey,
  type CapsuleYearBundle,
  type ChatImportDoc,
  type ChatPlatform,
  type MonthlyPickDoc,
  type QuarterlyQaDoc,
  type SundayRecapDoc,
} from './capsuleTypes';

function toDate(v: unknown): Date {
  return parseTimestampOrNull(v) ?? new Date(0);
}

function buildDemoBundle(year: number): CapsuleYearBundle {
  return {
    year,
    recaps: [
      {
        id: `capsule_recap_${year}_${year}-W08_khentsgdz`,
        capsuleKind: 'sunday_recap',
        year,
        weekKey: `${year}-W08`,
        author: 'khentsgdz',
        highlight: 'Shared warm ramen after a rainy evening walk and laughed all the way home.',
        moodEmoji: '🥰',
        moodScore: 5,
        locationName: 'Harbor Walk',
        createdAt: new Date(year, 1, 22),
      },
      {
        id: `capsule_recap_${year}_${year}-W12_clairjassen`,
        capsuleKind: 'sunday_recap',
        year,
        weekKey: `${year}-W12`,
        author: 'clairjassen',
        highlight: 'Slow Sunday coffee date and picking out three movies for next weekend.',
        moodEmoji: '✨',
        moodScore: 5,
        locationName: 'Corner Roastery',
        createdAt: new Date(year, 2, 22),
      },
    ],
    monthlyPicks: [
      {
        id: `capsule_month_${year}_02`,
        capsuleKind: 'monthly_pick',
        year,
        month: 2,
        songTitle: 'Velvet Twilight',
        songArtist: 'Luna & The Tides',
        bestDate: 'First Valentine evening walk',
        moment: 'Stayed up past midnight trading playlists.',
        insideJoke: 'Ten-minute movie picker debate every single night.',
        updatedBy: 'khentsgdz',
        updatedAt: new Date(year, 1, 28),
      },
    ],
    quarterlyQa: [
      {
        id: `capsule_qa_${year}_q1_khentsgdz`,
        capsuleKind: 'quarterly_qa',
        year,
        quarter: 1,
        author: 'khentsgdz',
        answers: {
          best_date: 'Rainy evening ramen and harbor lights.',
          funniest: 'Trying to beat each other at trivia at 1 AM.',
          obsession: 'Cozy slice-of-life anime on Friday nights.',
        },
        updatedAt: new Date(year, 2, 25),
      },
      {
        id: `capsule_qa_${year}_q1_clairjassen`,
        capsuleKind: 'quarterly_qa',
        year,
        quarter: 1,
        author: 'clairjassen',
        answers: {
          best_date: 'Iced coffee and bookstore wandering.',
          funniest: 'Khent pretending he was not sleepy during episode 4.',
          obsession: 'Making a shared rainy-day queue.',
        },
        updatedAt: new Date(year, 2, 26),
      },
    ],
    chatImports: [
      {
        id: `capsule_chat_${year}_messenger`,
        capsuleKind: 'chat_import',
        year,
        platform: 'messenger',
        totalMessages: 4280,
        khentCount: 2090,
        clairCount: 2190,
        monthlyCounts: [280, 410, 340, 310, 390, 360, 330, 350, 420, 380, 350, 360],
        hourCounts: [
          120, 70, 30, 10, 5, 10, 25, 80, 140, 180, 210, 230,
          240, 220, 210, 225, 250, 260, 290, 320, 360, 410, 440, 345,
        ],
        activeDays: 298,
        importedBy: 'khentsgdz',
        importedAt: new Date(year, 11, 20),
      },
    ],
  };
}

const demoStore = new Map<number, CapsuleYearBundle>();

function getDemoBundle(year: number): CapsuleYearBundle {
  let hit = demoStore.get(year);
  if (!hit) {
    hit = buildDemoBundle(year);
    demoStore.set(year, hit);
  }
  return hit;
}

export function mapCapsuleDocs(docs: Array<{ id: string; data: DocumentData }>, year: number): CapsuleYearBundle {
  const recaps: SundayRecapDoc[] = [];
  const monthlyPicks: MonthlyPickDoc[] = [];
  const quarterlyQa: QuarterlyQaDoc[] = [];
  const chatImports: ChatImportDoc[] = [];

  for (const { id, data } of docs) {
    const docYear = Number(data.year ?? 0);
    if (docYear !== year) continue;
    const kind = String(data.capsuleKind ?? '');

    if (kind === 'sunday_recap') {
      recaps.push({
        id,
        capsuleKind: 'sunday_recap',
        year: docYear,
        weekKey: String(data.weekKey ?? ''),
        author: String(data.author ?? ''),
        highlight: String(data.highlight ?? ''),
        moodEmoji: String(data.moodEmoji ?? '💖'),
        moodScore: Number(data.moodScore ?? 4) || 4,
        locationName: typeof data.locationName === 'string' && data.locationName.trim() ? data.locationName.trim() : undefined,
        createdAt: toDate(data.createdAt),
        updatedAt: parseTimestampOrNull(data.updatedAt) ?? undefined,
      });
    } else if (kind === 'monthly_pick') {
      const month = Number(data.month ?? 0);
      if (month >= 1 && month <= 12) {
        monthlyPicks.push({
          id,
          capsuleKind: 'monthly_pick',
          year: docYear,
          month,
          songTitle: String(data.songTitle ?? ''),
          songArtist: String(data.songArtist ?? ''),
          bestDate: String(data.bestDate ?? ''),
          moment: String(data.moment ?? ''),
          insideJoke: String(data.insideJoke ?? ''),
          updatedBy: String(data.updatedBy ?? ''),
          updatedAt: toDate(data.updatedAt),
        });
      }
    } else if (kind === 'quarterly_qa') {
      const q = Number(data.quarter ?? 0);
      if (q === 1 || q === 2 || q === 3 || q === 4) {
        const rawAnswers = (data.answers && typeof data.answers === 'object' ? data.answers : {}) as Record<string, unknown>;
        const answers: Record<string, string> = {};
        for (const [k, v] of Object.entries(rawAnswers)) {
          if (typeof v === 'string' && v.trim()) answers[k] = v.trim();
        }
        quarterlyQa.push({
          id,
          capsuleKind: 'quarterly_qa',
          year: docYear,
          quarter: q,
          author: String(data.author ?? ''),
          answers,
          updatedAt: toDate(data.updatedAt),
        });
      }
    } else if (kind === 'chat_import') {
      const platform = String(data.platform ?? 'messenger') as ChatPlatform;
      const monthly = Array.isArray(data.monthlyCounts)
        ? data.monthlyCounts.slice(0, 12).map((n) => Number(n) || 0)
        : new Array<number>(12).fill(0);
      while (monthly.length < 12) monthly.push(0);
      const hourly = Array.isArray(data.hourCounts)
        ? data.hourCounts.slice(0, 24).map((n) => Number(n) || 0)
        : new Array<number>(24).fill(0);
      while (hourly.length < 24) hourly.push(0);
      chatImports.push({
        id,
        capsuleKind: 'chat_import',
        year: docYear,
        platform,
        totalMessages: Number(data.totalMessages ?? 0) || 0,
        khentCount: Number(data.khentCount ?? 0) || 0,
        clairCount: Number(data.clairCount ?? 0) || 0,
        monthlyCounts: monthly,
        hourCounts: hourly,
        activeDays: Number(data.activeDays ?? 0) || 0,
        activeDayKeys: Array.isArray(data.activeDayKeys) ? data.activeDayKeys.map(String).slice(0, 366) : undefined,
        importedBy: String(data.importedBy ?? ''),
        importedAt: toDate(data.importedAt),
      });
    }
  }

  recaps.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  monthlyPicks.sort((a, b) => a.month - b.month);
  quarterlyQa.sort((a, b) => a.quarter - b.quarter);
  return { year, recaps, monthlyPicks, quarterlyQa, chatImports };
}

export async function loadCapsuleYear(year: number): Promise<CapsuleYearBundle> {
  if (AgentMode.demo) {
    const b = getDemoBundle(year);
    return {
      year: b.year,
      recaps: [...b.recaps],
      monthlyPicks: [...b.monthlyPicks],
      quarterlyQa: [...b.quarterlyQa],
      chatImports: [...b.chatImports],
    };
  }
  const { db, fs } = await loadFirestoreLite();
  const snap = await withGetTimeout(
    fs.getDocs(fs.query(fs.collection(db, 'memories'), fs.where('year', '==', year), fs.limit(250))),
    'capsule load year',
    12_000,
  );
  return mapCapsuleDocs(
    snap.docs.map((d) => ({ id: d.id, data: d.data() })),
    year,
  );
}

export async function saveSundayRecap(input: {
  year: number;
  weekKey: string;
  author: string;
  highlight: string;
  moodEmoji: string;
  moodScore: number;
  locationName?: string;
  editing?: boolean;
}): Promise<void> {
  const who = capsuleAuthorKey(input.author);
  const id = `capsule_recap_${input.year}_${input.weekKey}_${who}`;
  const cleanHighlight = input.highlight.trim();
  const cleanLocation = input.locationName?.trim() || '';
  const editing = Boolean(input.editing);

  if (AgentMode.demo) {
    const bundle = getDemoBundle(input.year);
    const existing = bundle.recaps.find((r) => r.id === id);
    const next: SundayRecapDoc = {
      id,
      capsuleKind: 'sunday_recap',
      year: input.year,
      weekKey: input.weekKey,
      author: who,
      highlight: cleanHighlight,
      moodEmoji: input.moodEmoji,
      moodScore: input.moodScore,
      locationName: cleanLocation || undefined,
      createdAt: existing?.createdAt ?? new Date(),
      updatedAt: editing ? new Date() : existing?.updatedAt,
    };
    bundle.recaps = [next, ...bundle.recaps.filter((r) => r.id !== id)];
    return;
  }

  const { db, fs } = await loadFirestoreLite();
  await withGetTimeout(
    fs.setDoc(
      fs.doc(db, 'memories', id),
      {
        capsuleKind: 'sunday_recap',
        year: input.year,
        weekKey: input.weekKey,
        author: who,
        highlight: cleanHighlight,
        moodEmoji: input.moodEmoji,
        moodScore: input.moodScore,
        locationName: cleanLocation,
        ...(editing ? { updatedAt: fs.serverTimestamp() } : { createdAt: fs.serverTimestamp() }),
      },
      { merge: editing },
    ),
    'capsule save sunday recap',
    12_000,
    true,
  );
}

export async function deleteSundayRecap(input: { year: number; weekKey: string; author: string }): Promise<void> {
  const who = capsuleAuthorKey(input.author);
  const id = `capsule_recap_${input.year}_${input.weekKey}_${who}`;

  if (AgentMode.demo) {
    const bundle = getDemoBundle(input.year);
    bundle.recaps = bundle.recaps.filter((r) => r.id !== id);
    return;
  }

  const { db, fs } = await loadFirestoreLite();
  await withGetTimeout(fs.deleteDoc(fs.doc(db, 'memories', id)), 'capsule delete sunday recap', 12_000, true);
}

export async function getMonthlyPickOwner(year: number, month: number): Promise<string | null> {
  if (AgentMode.demo) {
    const bundle = getDemoBundle(year);
    return bundle.monthlyPicks.find((m) => m.month === month)?.updatedBy ?? null;
  }
  const mm = String(month).padStart(2, '0');
  const id = `capsule_month_${year}_${mm}`;
  const { db, fs } = await loadFirestoreLite();
  const snap = await withGetTimeout(fs.getDoc(fs.doc(db, 'memories', id)), 'capsule monthly pick owner', 8_000, true);
  if (!snap.exists()) return null;
  const owner = String(snap.data().updatedBy ?? '');
  return owner || null;
}

export async function saveMonthlyPick(input: {
  year: number;
  month: number;
  songTitle: string;
  songArtist: string;
  bestDate: string;
  moment: string;
  insideJoke: string;
  updatedBy: string;
}): Promise<void> {
  const mm = String(input.month).padStart(2, '0');
  const id = `capsule_month_${input.year}_${mm}`;
  const who = capsuleAuthorKey(input.updatedBy);

  if (AgentMode.demo) {
    const bundle = getDemoBundle(input.year);
    const next: MonthlyPickDoc = {
      id,
      capsuleKind: 'monthly_pick',
      year: input.year,
      month: input.month,
      songTitle: input.songTitle.trim(),
      songArtist: input.songArtist.trim(),
      bestDate: input.bestDate.trim(),
      moment: input.moment.trim(),
      insideJoke: input.insideJoke.trim(),
      updatedBy: who,
      updatedAt: new Date(),
    };
    bundle.monthlyPicks = [...bundle.monthlyPicks.filter((m) => m.id !== id), next].sort((a, b) => a.month - b.month);
    return;
  }

  const { db, fs } = await loadFirestoreLite();
  await withGetTimeout(
    fs.setDoc(fs.doc(db, 'memories', id), {
      capsuleKind: 'monthly_pick',
      year: input.year,
      month: input.month,
      songTitle: input.songTitle.trim(),
      songArtist: input.songArtist.trim(),
      bestDate: input.bestDate.trim(),
      moment: input.moment.trim(),
      insideJoke: input.insideJoke.trim(),
      updatedBy: who,
      updatedAt: fs.serverTimestamp(),
    }),
    'capsule save monthly pick',
    12_000,
    true,
  );
}

export async function saveQuarterlyQa(input: {
  year: number;
  quarter: 1 | 2 | 3 | 4;
  author: string;
  answers: Record<string, string>;
}): Promise<void> {
  const who = capsuleAuthorKey(input.author);
  const id = `capsule_qa_${input.year}_q${input.quarter}_${who}`;
  const cleaned: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.answers)) {
    if (v.trim()) cleaned[k] = v.trim();
  }

  if (AgentMode.demo) {
    const bundle = getDemoBundle(input.year);
    const next: QuarterlyQaDoc = {
      id,
      capsuleKind: 'quarterly_qa',
      year: input.year,
      quarter: input.quarter,
      author: who,
      answers: cleaned,
      updatedAt: new Date(),
    };
    bundle.quarterlyQa = [...bundle.quarterlyQa.filter((q) => q.id !== id), next].sort((a, b) => a.quarter - b.quarter);
    return;
  }

  const { db, fs } = await loadFirestoreLite();
  await withGetTimeout(
    fs.setDoc(fs.doc(db, 'memories', id), {
      capsuleKind: 'quarterly_qa',
      year: input.year,
      quarter: input.quarter,
      author: who,
      answers: cleaned,
      updatedAt: fs.serverTimestamp(),
    }),
    'capsule save quarterly qa',
    12_000,
    true,
  );
}

export async function saveChatImportSummary(input: {
  year: number;
  platform: ChatPlatform;
  totalMessages: number;
  khentCount: number;
  clairCount: number;
  monthlyCounts: number[];
  hourCounts: number[];
  activeDays: number;
  activeDayKeys?: string[];
  importedBy: string;
}): Promise<void> {
  const id = `capsule_chat_${input.year}_${input.platform}`;
  const who = capsuleAuthorKey(input.importedBy);
  const dayKeys = input.activeDayKeys?.slice(0, 366);

  if (AgentMode.demo) {
    const bundle = getDemoBundle(input.year);
    const next: ChatImportDoc = {
      id,
      capsuleKind: 'chat_import',
      year: input.year,
      platform: input.platform,
      totalMessages: input.totalMessages,
      khentCount: input.khentCount,
      clairCount: input.clairCount,
      monthlyCounts: input.monthlyCounts.slice(0, 12),
      hourCounts: input.hourCounts.slice(0, 24),
      activeDays: input.activeDays,
      ...(dayKeys ? { activeDayKeys: dayKeys } : {}),
      importedBy: who,
      importedAt: new Date(),
    };
    bundle.chatImports = [...bundle.chatImports.filter((c) => c.id !== id), next];
    return;
  }

  const { db, fs } = await loadFirestoreLite();
  await withGetTimeout(
    fs.setDoc(fs.doc(db, 'memories', id), {
      capsuleKind: 'chat_import',
      year: input.year,
      platform: input.platform,
      totalMessages: input.totalMessages,
      khentCount: input.khentCount,
      clairCount: input.clairCount,
      monthlyCounts: input.monthlyCounts.slice(0, 12),
      hourCounts: input.hourCounts.slice(0, 24),
      activeDays: input.activeDays,
      ...(dayKeys ? { activeDayKeys: dayKeys } : {}),
      importedBy: who,
      importedAt: fs.serverTimestamp(),
    }),
    'capsule save chat import',
    12_000,
    true,
  );
}
