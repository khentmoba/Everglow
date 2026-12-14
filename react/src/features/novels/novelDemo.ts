import { AppColors } from '../../core/theme/colors';
import { novelKey, type NovelChapterRef, type NovelSummary } from './novelTypes';

/**
 * Agent-mode fixtures. Every screenshot and demo run uses these, never a live
 * novel: the proof harness must not show someone else's story as if it were
 * Clair's shelf.
 */
const DEMO_NOVELS: Array<Omit<NovelSummary, 'key' | 'source' | 'sourceId' | 'slug' | 'url'>> = [
  {
    title: 'The Lantern Keeper',
    author: 'Mira Vale',
    coverUrl: '',
    synopsis:
      'A quiet keeper lights one lantern for every promise the city forgets. On the night the last lantern refuses to burn, she goes looking for the person who made it.',
    genres: ['Fantasy', 'Slow Burn'],
    status: 'Ongoing',
    chapterCount: 48,
    updatedAt: 0,
  },
  {
    title: 'Tea at the Edge of Winter',
    author: 'Sora Lin',
    coverUrl: '',
    synopsis:
      'Two rivals open rival tea houses on the same frozen street. Neither will admit the other makes the better pot — or that the winter is warmer with company.',
    genres: ['Romance', 'Slice of Life'],
    status: 'Ongoing',
    chapterCount: 31,
    updatedAt: 0,
  },
  {
    title: 'A Ledger of Small Gods',
    author: 'Idris Fen',
    coverUrl: '',
    synopsis:
      'An accountant discovers the city’s forgotten gods are all on her balance sheet, and one of them is very late on rent.',
    genres: ['Comedy', 'Urban Fantasy'],
    status: 'Completed',
    chapterCount: 62,
    updatedAt: 0,
  },
  {
    title: 'The Cartographer’s Widow',
    author: 'Nell Arden',
    coverUrl: '',
    synopsis:
      'He mapped a coastline that should not exist. She sails out to finish the drawing, one careful lie at a time.',
    genres: ['Mystery', 'Adventure'],
    status: 'Ongoing',
    chapterCount: 27,
    updatedAt: 0,
  },
  {
    title: 'Paper Moon Over Tamsui',
    author: 'Yu Hsien',
    coverUrl: '',
    synopsis:
      'A night-market fortune teller starts reading the wrong futures, and every one of them ends with the same stranger.',
    genres: ['Romance', 'Magical Realism'],
    status: 'Ongoing',
    chapterCount: 19,
    updatedAt: 0,
  },
  {
    title: 'The Last Quiet Room',
    author: 'Tomas Rell',
    coverUrl: '',
    synopsis:
      'In a city that never stops broadcasting, one soundproof room keeps the world honest. Someone just booked it for a year.',
    genres: ['Science Fiction'],
    status: 'Ongoing',
    chapterCount: 40,
    updatedAt: 0,
  },
];

export const demoNovels: NovelSummary[] = DEMO_NOVELS.map((novel, i) => {
  const sourceId = `demo-${i + 1}`;
  return {
    ...novel,
    key: novelKey('ddl', sourceId),
    source: 'ddl' as const,
    sourceId,
    slug: sourceId,
    url: '',
  };
});

export const demoNovelByKey = (key: string): NovelSummary | null =>
  demoNovels.find((novel) => novel.key === key) ?? null;

export function demoChapters(key: string): NovelChapterRef[] {
  const novel = demoNovelByKey(key);
  const count = Math.min(novel?.chapterCount ?? 12, 24);
  return Array.from({ length: count }, (_, i) => ({
    id: `${key}#${i + 1}`,
    n: i + 1,
    title: `Chapter ${i + 1}: ${DEMO_TITLES[i % DEMO_TITLES.length]}`,
  }));
}

const DEMO_TITLES = [
  'A Small Light',
  'What the River Kept',
  'Two Cups, One Winter',
  'The Ledger Balances',
  'North by Lantern',
  'A Promise With Hinges',
  'The Quiet Room',
  'Salt and Ink',
];

const DEMO_PARAGRAPHS = [
  'The street was quiet in the way that only old cities manage, the kind of quiet that has been practised for centuries and still gets it slightly wrong.',
  'She set the lantern down and listened. Somewhere above the roofs a shutter knocked twice, then thought better of it.',
  '“You are late,” she said, without turning around. “The tea went cold an hour ago.”',
  'He did not apologise. That was one of the things she had learned to read as affection.',
  'Outside, the rain began — not heavily, just enough to give the pavement an opinion.',
  '“I found the room,” he said at last. “It is smaller than the map promised.”',
  'She laughed, once, and the sound surprised them both. It had been a long winter.',
  'The lantern guttered. Neither of them moved to light it again.',
];

export function demoChapterText(n: number): string[] {
  const start = (n * 3) % DEMO_PARAGRAPHS.length;
  return Array.from({ length: 8 }, (_, i) => DEMO_PARAGRAPHS[(start + i) % DEMO_PARAGRAPHS.length]);
}

/** A stable accent for demo covers so the grid still has colour. */
export const demoCoverAccents = [AppColors.auroraLilac, AppColors.auroraGold, AppColors.auroraRose, AppColors.auroraTeal];
