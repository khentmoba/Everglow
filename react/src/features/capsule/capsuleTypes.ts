// Shared types and constants for the couple-only Memory Capsule (2026 & 2027 Wrapped capture).

export type CapsuleYear = 2026 | 2027;

export type ChatPlatform = 'messenger' | 'instagram' | 'discord' | 'whatsapp';

export type SundayRecapDoc = {
  id: string;
  capsuleKind: 'sunday_recap';
  year: number;
  weekKey: string;
  author: string;
  highlight: string;
  moodEmoji: string;
  moodScore: number;
  locationName?: string;
  createdAt: Date;
};

export type MonthlyPickDoc = {
  id: string;
  capsuleKind: 'monthly_pick';
  year: number;
  month: number; // 1..12
  songTitle: string;
  songArtist: string;
  bestDate: string;
  moment: string;
  insideJoke: string;
  updatedBy: string;
  updatedAt: Date;
};

export type QuarterlyQaDoc = {
  id: string;
  capsuleKind: 'quarterly_qa';
  year: number;
  quarter: 1 | 2 | 3 | 4;
  author: string;
  answers: Record<string, string>;
  updatedAt: Date;
};

export type ChatImportDoc = {
  id: string;
  capsuleKind: 'chat_import';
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
  importedAt: Date;
};

export type CapsuleYearBundle = {
  year: number;
  recaps: SundayRecapDoc[];
  monthlyPicks: MonthlyPickDoc[];
  quarterlyQa: QuarterlyQaDoc[];
  chatImports: ChatImportDoc[];
};

export const CAPSULE_MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export const SUNDAY_MOODS: ReadonlyArray<{ emoji: string; label: string; score: number }> = [
  { emoji: '🥰', label: 'Adored', score: 5 },
  { emoji: '✨', label: 'Glowing', score: 5 },
  { emoji: '😊', label: 'Cozy', score: 4 },
  { emoji: '😌', label: 'Peaceful', score: 4 },
  { emoji: '🥺', label: 'Soft', score: 3 },
  { emoji: '😴', label: 'Sleepy', score: 3 },
];

export type QuarterPrompt = { key: string; question: string; placeholder: string };

export const QUARTER_PROMPTS: Record<1 | 2 | 3 | 4, ReadonlyArray<QuarterPrompt>> = {
  1: [
    { key: 'best_date', question: 'Best date or hangout this quarter?', placeholder: 'e.g. Late-night coffee after the rain' },
    { key: 'funniest', question: 'Funniest moment or inside joke?', placeholder: 'e.g. When we got lost finding the ramen shop' },
    { key: 'obsession', question: 'Favorite show, song, or shared obsession?', placeholder: 'e.g. Rewatching our comfort anime every Friday' },
  ],
  2: [
    { key: 'best_date', question: 'Favorite memory or outing this season?', placeholder: 'e.g. Sunset walk and iced matcha' },
    { key: 'funniest', question: 'Something that made you laugh way too hard?', placeholder: 'e.g. Midnight kitchen experiment' },
    { key: 'obsession', question: 'Little habit or ritual you loved most?', placeholder: 'e.g. Goodnight calls even when exhausted' },
  ],
  3: [
    { key: 'best_date', question: 'Highlight moment of the quarter?', placeholder: 'e.g. Anniversary dinner and long drive' },
    { key: 'funniest', question: 'Best inside joke or quote to remember?', placeholder: 'e.g. The exact phrase you keep repeating' },
    { key: 'obsession', question: 'Favorite meal, snack, or coffee order together?', placeholder: 'e.g. Extra-spicy ramen + iced Spanish latte' },
  ],
  4: [
    { key: 'best_date', question: 'Coziest memory of the holiday season?', placeholder: 'e.g. December movie marathon under blankets' },
    { key: 'funniest', question: 'Most chaotic or funny moment to close the year?', placeholder: 'e.g. Wrapping gifts at 1 AM' },
    { key: 'obsession', question: 'One wish for us heading into next year?', placeholder: 'e.g. Our first big trip together' },
  ],
};

export function isoWeekKey(date: Date = new Date()): string {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function isoWeeksInYear(year: number): number {
  const dec28 = new Date(year, 11, 28);
  const key = isoWeekKey(dec28);
  const match = /-W(\d+)$/.exec(key);
  return match ? Number.parseInt(match[1], 10) : 52;
}
