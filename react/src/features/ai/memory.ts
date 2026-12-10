// Port of lib/features/ai/domain/memory: memory_fact.dart, memory_retrieval.dart and today_recap.dart.
import { shuffle } from '../../shared/utils/text';

export type MemoryFact = {
  id: string;
  fact: string;
  category: string;
  subject: string | null;
  relation: string | null;
  object: string | null;
  occurredAt: Date | null;
  createdAt: Date | null;
  confidence: number;
  pinned: boolean;
  accessCount: number;
  source: string;
};

const nullableStr = (v: unknown) => (typeof v === 'string' ? v : null);

function parseDate(v: unknown): Date | null {
  if (v == null) return null;
  if (v instanceof Date) return v;
  // Firestore Timestamp (client or admin SDK): duck-typed toDate().
  if (typeof (v as { toDate?: unknown }).toDate === 'function') {
    const d = (v as { toDate: () => Date }).toDate();
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
  }
  if (typeof v === 'string' && v !== '') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof v === 'number') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function memoryFactFromJson(json: Record<string, unknown>, id = ''): MemoryFact {
  return {
    id: nullableStr(json.id) || id,
    fact: nullableStr(json.fact) ?? '',
    category: nullableStr(json.category) ?? 'fact',
    subject: nullableStr(json.subject),
    relation: nullableStr(json.relation),
    object: nullableStr(json.object),
    occurredAt: parseDate(json.occurredAt),
    createdAt: parseDate(json.createdAt),
    confidence: typeof json.confidence === 'number' ? json.confidence : 1.0,
    pinned: json.pinned === true,
    accessCount: typeof json.accessCount === 'number' ? Math.trunc(json.accessCount) : 0,
    source: nullableStr(json.source) ?? '',
  };
}

/**
 * `monthDay` for a date: local month-day (`MM-DD`), matching `isOnThisDay`
 * below and the server-side `composeTodayRecap` filter. Stored on every new
 * fact so the Today recap can query one day instead of reading 300 facts.
 */
export function monthDayOf(d: Date): string {
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function isOnThisDay(f: MemoryFact, now: Date): boolean {
  const d = f.occurredAt;
  return d != null && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

export function subjectLabel(f: MemoryFact): string {
  if (f.subject != null) return f.subject;
  const lower = f.fact.toLowerCase();
  if (lower.startsWith('khent and clair')) return 'Khent and Clair';
  if (lower.startsWith('clair and khent')) return 'Clair and Khent';
  if (lower.startsWith('khent')) return 'Khent';
  if (lower.startsWith('clair')) return 'Clair';
  return 'Motchi';
}

const KNOWN_VERBS = new RegExp(
  '^(Khent and Clair|Clair and Khent|Khent|Clair)\\s+' +
    '(prefers?|loves?|likes?|dislikes?|hates?|wants?|enjoys?|' +
    'studies?|rides?|plays?|watched?|watches?|read|reads?|' +
    'went to|visited?|dreams? of|is|was|has|had|works at|' +
    'started|finished|learned|learnt)\\s+(.+)$',
  'i',
);

/** `FactStructureParser.parse`: subject, relation and object of a simple fact. */
export function parseFactStructure(fact: string): [string | null, string | null, string | null] {
  const trimmed = fact.trim();
  if (trimmed === '') return [null, null, null];
  const m = KNOWN_VERBS.exec(trimmed);
  if (!m) return [null, null, null];
  return [m[1], m[2], m[3]];
}

export type MemoryTriviaQuestion = { question: string; choices: string[]; answerIndex: number; explanation: string };

/** `MemoryTriviaGenerator.generate`. */
export function generateMemoryTrivia(facts: MemoryFact[], count = 5): MemoryTriviaQuestion[] {
  const candidates = facts.filter((f) => {
    const subject = f.subject ?? subjectLabel(f);
    return f.object != null && f.object.trim() !== '' && subject !== '';
  });
  shuffle(candidates);
  const selected = candidates.slice(0, count);
  const pool = new Set<string>([
    ...candidates.map((f) => f.object ?? '').filter((o) => o !== ''),
    ...candidates.map((f) => subjectLabel(f)).filter((s) => s !== ''),
  ]);
  return selected.map((fact) => {
    const subject = fact.subject ?? subjectLabel(fact);
    const object = fact.object!.trim();
    const question = `${subject.trim()} ${fact.relation ?? ''} _____`.replace(/\s+/g, ' ').trim();
    const choices = [object];
    const distractors = shuffle([...pool].filter((p) => p !== object));
    for (const c of distractors) {
      if (choices.length >= 4) break;
      if (!choices.includes(c)) choices.push(c);
    }
    shuffle(choices);
    return { question, choices, answerIndex: choices.indexOf(object), explanation: fact.fact };
  });
}

export type RelationshipInsight = { title: string; detail: string; category: string };

function top(counts: Map<string, number>): string {
  let best: [string, number] | null = null;
  for (const e of counts) if (best == null || !(best[1] >= e[1])) best = e;
  return best![0];
}

/** `RelationshipInsights.compute`. */
export function relationshipInsights(moods: string[], activities: string[]): RelationshipInsight[] {
  const insights: RelationshipInsight[] = [];
  if (moods.length > 0) {
    const counts = new Map<string, number>();
    for (const mood of moods) {
      const key = mood.trim().toLowerCase();
      if (key === '') continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    if (counts.size > 0) {
      insights.push({
        title: 'Mood signal',
        detail: `"${top(counts)}" shows up most often in recent check-ins.`,
        category: 'mood',
      });
    }
  }
  if (activities.length > 0) {
    const categories = new Map<string, number>();
    const bump = (k: string) => categories.set(k, (categories.get(k) ?? 0) + 1);
    for (const activity of activities) {
      const lower = activity.toLowerCase();
      if (lower.includes('movie') || lower.includes('watch') || lower.includes('anime')) bump('movie night');
      else if (lower.includes('game') || lower.includes('valorant') || lower.includes('mobile legends')) bump('gaming');
      else if (lower.includes('food') || lower.includes('eat') || lower.includes('cook')) bump('food');
      else if (lower.includes('date')) bump('date');
    }
    if (categories.size > 0) {
      insights.push({ title: 'Shared rhythm', detail: `Recent activity leans toward ${top(categories)}.`, category: 'activity' });
    }
  }
  return insights;
}

export type Mood = { uid: string; mood: string };

/** `composeTodayRecap`. */
export function composeTodayRecap({
  dateLabel,
  moods = [],
  activities = [],
  watchlist = [],
  starlight = [],
  memories = [],
  now = new Date(),
}: {
  dateLabel: string;
  moods?: Mood[];
  activities?: string[];
  watchlist?: string[];
  starlight?: string[];
  memories?: MemoryFact[];
  now?: Date;
}): string {
  const parts = [`Today is ${dateLabel}.`];
  parts.push(moods.length === 0 ? 'No mood logged yet today.' : moods.map((m) => `${m.uid} feels ${m.mood}.`).join(' '));
  if (activities.length > 0) parts.push(`Recently: ${activities.slice(0, 3).join(', ')}.`);
  if (starlight.length > 0) parts.push(`A star in the jar: "${starlight[0]}".`);
  if (watchlist.length > 0) parts.push(`On the watchlist: ${watchlist.slice(0, 2).join(', ')}.`);
  const onThisDay = memories.filter((m) => isOnThisDay(m, now));
  if (onThisDay.length > 0) parts.push(`On this day: ${onThisDay[0].fact}.`);
  parts.push('Have a beautiful day together!');
  return parts.join(' ');
}
