import type {
  DocumentData,
  QueryDocumentSnapshot,
  QuerySnapshot,
  Timestamp,
} from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import {
  Changes,
  lazySource,
  snapshots,
  withFirestoreTimeout,
  withGetTimeout,
  type Source,
} from '../../core/utils/liveSource';

export type KatanaWeekday = 'Mon' | 'Tue' | 'Wed' | 'Thu' | 'Fri' | 'Sat' | 'Sun';

export type KatanaLibraryStatus = 'reading' | 'completed' | 'on_hold' | 'planned' | 'dropped';

export interface KatanaBookmark {
  slug: string;
  title: string;
  coverUrl: string;
  status: string;
  addedAt: Date;
  lastReadAt?: Date;
  lastReadChapterId: string;
  lastReadPage: number;
  lastReadChapterTitle: string;
  latestChapterTitle: string;
  /** Numeric latest chapter (populated by cloud FCM updater or live catalog/detail sync). */
  latestChapterNum?: number;
  latestChapterId?: string;
  recommendedBy: string;
  recommendationNote: string;
  readChapterIds: string[];
  bookmarked: boolean;
  libraryStatus?: KatanaLibraryStatus;
  /** User-defined custom shelf/category names (Mihon-style multi-membership). */
  categories?: string[];
  /** Genre slugs associated with this bookmarked series for offline & explainable recommendations. */
  genres?: string[];
  /** Personal tracker fields synced per user in Firestore. */
  userScore?: number;
  rereadCount?: number;
  startedAt?: Date;
  anilistId?: string;
  anilistScore?: number;
  kitsuId?: string;
  kitsuScore?: number;
  malId?: string;
  mangaUpdatesId?: string;
  shikimoriId?: string;
  bangumiId?: string;
  comickId?: string;
  trackerNote?: string;
  /** Per-series opt-out from automatic background chapter update polling. */
  ignoreUpdates?: boolean;
  /** Live tracker metadata synced via Jikan (MyAnimeList) proxy. */
  malScore?: number;
  malRank?: number;
  malTotalChapters?: number;
  malStatus?: string;
  lastSyncedAt?: Date;
  /** Per-series new-chapter alert opt-in (defaults true for bookmarked series when undefined). */
  notifyOnUpdate?: boolean;
  /** Per-series auto-download opt-in for new unread chapters. */
  autoDownload?: boolean;
  /** Cloud-synced chapter number last notified via FCM (shared dedupe marker). */
  lastNotifiedChapter?: string;
  /** Epoch ms of last cloud FCM notification for this series. */
  lastNotifiedAt?: number;
  /** Epoch ms when the scheduled updater last checked this series. */
  lastCheckedAt?: number;
  /** Mihon Smart Updates predicted next check timestamp (epoch ms) and cadence in hours. */
  nextCheckAt?: number;
  cadenceHours?: number;
  /** Observed or user-pinned release schedule weekday and interval (ms) between chapter drops. */
  releaseDay?: KatanaWeekday;
  releaseIntervalMs?: number;
  nextReleaseAt?: number;
  /** Bidirectional tracker push state (AniList / MAL / Kitsu). */
  lastPushedAt?: Date;
  lastPushedChapter?: number;
  lastPushedStatus?: KatanaLibraryStatus;
  lastPushedScore?: number;
  trackerSyncState?: 'synced' | 'queued' | 'linked';
  /** Set once the reader reaches the last page of the final chapter of a completed series. */
  finishedAt?: Date;
}

export const KATANA_WEEKDAYS: KatanaWeekday[] = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const xmlEscape = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Generates bespoke, high-contrast illustrated SVG cover art per demo series
 * so every card in agent/offline mode has its own distinct editorial illustration,
 * palette, crest, and typography instead of sharing a generic placeholder image.
 */
export function buildDemoMangaCoverDataUrl(
  title: string,
  subtitle: string,
  tag: string,
  variantIdx: number,
): string {
  const palettes = [
    { bg0: '#090D1A', bg1: '#1A2442', accent: '#F59E0B', sub: '#38BDF8', ink: '#FEF3C7' },
    { bg0: '#140C14', bg1: '#2C1620', accent: '#FB923C', sub: '#F87171', ink: '#FFEDD5' },
    { bg0: '#0A131C', bg1: '#152A3C', accent: '#60A5FA', sub: '#A78BFA', ink: '#E0F2FE' },
    { bg0: '#071714', bg1: '#10312B', accent: '#2DD4BF', sub: '#FBBF24', ink: '#CCFBF1' },
    { bg0: '#100B1C', bg1: '#251742', accent: '#38BDF8', sub: '#818CF8', ink: '#E0F2FE' },
    { bg0: '#16130C', bg1: '#2D2415', accent: '#FBBF24', sub: '#34D399', ink: '#FEF3C7' },
    { bg0: '#190B10', bg1: '#36131E', accent: '#F87171', sub: '#FBBF24', ink: '#FEE2E2' },
    { bg0: '#0D1512', bg1: '#1D332B', accent: '#34D399', sub: '#F59E0B', ink: '#D1FAE5' },
  ];
  const p = palettes[Math.abs(variantIdx) % palettes.length];
  const motifs = [
    // 0: Constellation blade & astrolabe
    `<polygon points="200,52 218,165 200,295 182,165" fill="${p.accent}" opacity="0.88"/>
     <polygon points="145,165 255,165 200,182" fill="${p.sub}" opacity="0.9"/>
     <circle cx="200" cy="165" r="78" fill="none" stroke="${p.accent}" stroke-width="2.5" stroke-dasharray="8 6" opacity="0.7"/>
     <circle cx="110" cy="88" r="3" fill="${p.ink}"/><circle cx="296" cy="108" r="4" fill="${p.accent}"/><circle cx="270" cy="64" r="2.5" fill="${p.sub}"/>`,
    // 1: Ashen monolith gate & rising embers
    `<path d="M110,310 L128,102 L272,102 L290,310 Z" fill="none" stroke="${p.accent}" stroke-width="6" opacity="0.85"/>
     <path d="M148,310 L158,136 L242,136 L252,310 Z" fill="${p.accent}" opacity="0.22"/>
     <polygon points="200,148 228,225 200,260 172,225" fill="${p.sub}" opacity="0.85"/>
     <circle cx="160" cy="82" r="4" fill="${p.accent}"/><circle cx="238" cy="70" r="3" fill="${p.sub}"/>`,
    // 2: Crescent paper moon & coastal reflections
    `<path d="M235,82 A76,76 0 1,0 265,212 A60,60 0 1,1 235,82 Z" fill="${p.accent}" opacity="0.92"/>
     <line x1="88" y1="248" x2="312" y2="248" stroke="${p.sub}" stroke-width="2.5" opacity="0.7"/>
     <line x1="118" y1="266" x2="282" y2="266" stroke="${p.accent}" stroke-width="2" opacity="0.55"/>
     <line x1="148" y1="284" x2="252" y2="284" stroke="${p.sub}" stroke-width="1.5" opacity="0.45"/>`,
    // 3: Jade mountain peaks & calligraphy sword stroke
    `<polygon points="60,310 152,138 238,310" fill="${p.sub}" opacity="0.32"/>
     <polygon points="150,310 246,108 345,310" fill="${p.accent}" opacity="0.42"/>
     <path d="M92,232 Q200,90 314,152" fill="none" stroke="${p.ink}" stroke-width="5" stroke-linecap="round" opacity="0.9"/>
     <circle cx="138" cy="96" r="24" fill="${p.accent}" opacity="0.8"/>`,
    // 4: Cyberpunk neon grid & skyline towers
    `<rect x="92" y="132" width="38" height="178" fill="${p.sub}" opacity="0.38"/>
     <rect x="144" y="96" width="52" height="214" fill="${p.accent}" opacity="0.48"/>
     <rect x="210" y="118" width="44" height="192" fill="${p.sub}" opacity="0.52"/>
     <rect x="266" y="154" width="36" height="156" fill="${p.accent}" opacity="0.32"/>
     <line x1="60" y1="226" x2="340" y2="178" stroke="${p.ink}" stroke-width="4" opacity="0.92"/>`,
    // 5: Botanical bookshop arch & glowing lantern
    `<path d="M122,310 L122,158 A78,78 0 0,1 278,158 L278,310 Z" fill="none" stroke="${p.accent}" stroke-width="4" opacity="0.86"/>
     <rect x="166" y="146" width="68" height="88" rx="6" fill="${p.accent}" opacity="0.82"/>
     <line x1="200" y1="80" x2="200" y2="146" stroke="${p.ink}" stroke-width="2.5"/>
     <circle cx="200" cy="190" r="16" fill="${p.ink}" opacity="0.95"/>`,
    // 6: Crimson harbor waves & beacon
    `<circle cx="200" cy="148" r="56" fill="${p.accent}" opacity="0.86"/>
     <path d="M50,242 Q125,208 200,242 T350,242 L350,320 L50,320 Z" fill="${p.sub}" opacity="0.46"/>
     <path d="M50,276 Q125,244 200,276 T350,276 L350,320 L50,320 Z" fill="${p.accent}" opacity="0.52"/>`,
    // 7: Cloud sect alchemy seal & lotus
    `<polygon points="200,82 284,228 116,228" fill="none" stroke="${p.accent}" stroke-width="3.5" opacity="0.85"/>
     <polygon points="200,256 284,110 116,110" fill="none" stroke="${p.sub}" stroke-width="3.5" opacity="0.72"/>
     <circle cx="200" cy="169" r="32" fill="${p.accent}" opacity="0.85"/>`,
  ];
  const motif = motifs[Math.abs(variantIdx) % motifs.length];
  const words = title.trim().split(/\s+/);
  const line1 = xmlEscape(words.slice(0, 2).join(' ').toUpperCase());
  const line2 = xmlEscape(words.slice(2, 5).join(' ').toUpperCase());
  const safeSub = xmlEscape(subtitle.toUpperCase());
  const safeTag = xmlEscape(tag.toUpperCase());
  const fitFont = (text: string, base: number, maxWidth: number) =>
    Math.max(18, Math.min(base, Math.floor((maxWidth - text.length * 1.2) / Math.max(1, text.length) / 0.6)));
  const tagSize = Math.max(9, Math.min(11.5, Math.floor(300 / Math.max(1, safeTag.length) / 0.62)));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.8" y2="1">
      <stop offset="0%" stop-color="${p.bg1}"/>
      <stop offset="100%" stop-color="${p.bg0}"/>
    </linearGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${p.bg0}" stop-opacity="0.1"/>
      <stop offset="55%" stop-color="${p.bg0}" stop-opacity="0.25"/>
      <stop offset="100%" stop-color="${p.bg0}" stop-opacity="0.95"/>
    </linearGradient>
  </defs>
  <rect width="400" height="600" fill="url(#bg)"/>
  <rect x="0" y="0" width="10" height="600" fill="${p.accent}"/>
  <rect x="22" y="20" width="356" height="560" rx="8" fill="none" stroke="${p.accent}" stroke-opacity="0.32" stroke-width="1.5"/>
  ${motif}
  <rect width="400" height="600" fill="url(#fade)"/>
  <text x="38" y="458" font-family="sans-serif" font-size="14" font-weight="700" letter-spacing="2" fill="${p.accent}">${safeSub}</text>
  <text x="38" y="502" font-family="sans-serif" font-size="${fitFont(line1, 34, 324)}" font-weight="900" letter-spacing="0.8" fill="#F8FAFC">${line1}</text>
  ${line2 ? `<text x="38" y="540" font-family="sans-serif" font-size="${fitFont(line2, 28, 324)}" font-weight="800" letter-spacing="0.6" fill="${p.ink}">${line2}</text>` : ''}
  <text x="38" y="576" font-family="sans-serif" font-size="${tagSize}" font-weight="700" letter-spacing="1.4" fill="${p.accent}" opacity="0.9">${safeTag}</text>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const demoProgress = (
  slug: string,
  title: string,
  coverUrl: string,
  chapter: number,
  finishedAt?: Date,
  latestChapterTitle = '',
  lastReadAt?: Date,
  releaseDay?: KatanaWeekday,
  nextOffsetHours = 4,
  genres: string[] = ['fantasy', 'action'],
  userScore?: number,
): KatanaBookmark => {
  const todayDay = KATANA_WEEKDAYS[new Date().getDay()];
  const assignedDay = finishedAt ? undefined : releaseDay ?? todayDay;
  return {
    slug,
    title,
    coverUrl,
    status: finishedAt ? 'completed' : 'ongoing',
    addedAt: new Date(2026, 1, 14),
    lastReadAt: lastReadAt ?? finishedAt ?? new Date(2026, 2, 10),
    lastReadChapterId: `c${chapter}`,
    lastReadPage: 1,
    lastReadChapterTitle: `Chapter ${chapter}`,
    latestChapterTitle,
    recommendedBy: '',
    recommendationNote: '',
    readChapterIds: Array.from({ length: chapter }, (_, i) => `c${i + 1}`),
    bookmarked: true,
    libraryStatus: finishedAt ? 'completed' : 'reading',
    genres,
    ...(userScore != null ? { userScore } : {}),
    releaseDay: assignedDay,
    releaseIntervalMs: finishedAt ? undefined : 7 * 86_400_000,
    cadenceHours: finishedAt ? undefined : 168,
    nextCheckAt: finishedAt ? undefined : Date.now() + nextOffsetHours * 3600_000,
    nextReleaseAt: finishedAt ? undefined : Date.now() + nextOffsetHours * 3600_000,
    finishedAt,
  };
};

// Agent mode keeps bookmarks in memory, per user, seeded with made-up reading progress.
export const demoBookmarks = new Map<string, KatanaBookmark[]>([
  [
    'khentsgdz',
    [
      demoProgress(
        'demo-starlight-manga',
        'Fictional Starlight Manga',
        buildDemoMangaCoverDataUrl('Fictional Starlight Manga', 'Hoshikuzu Senki', 'MANGA · VOL 5', 0),
        42,
        undefined,
        'Chapter 43',
        new Date(2026, 2, 12, 20, 0),
        undefined,
        4,
        ['fantasy', 'adventure'],
        9.5,
      ),
      demoProgress(
        'demo-iron-sovereign',
        'Iron Sovereign of the Ashen Gate',
        buildDemoMangaCoverDataUrl('Iron Sovereign Ashen Gate', 'Cheolwang-ui Mun', 'MANHWA · S2', 1),
        114,
        undefined,
        'Chapter 118',
        new Date(2026, 2, 12, 17, 30),
        undefined,
        8,
        ['action', 'fantasy', 'manhwa'],
        9.0,
      ),
      demoProgress(
        'demo-neon-courier',
        'Neon Courier 2099',
        buildDemoMangaCoverDataUrl('Neon Courier 2099', 'Shinjuku Express', 'SCI-FI · MANGA', 4),
        51,
        undefined,
        'Chapter 54',
        new Date(2026, 2, 11, 22, 15),
        undefined,
        14,
        ['sci-fi', 'action'],
      ),
      demoProgress(
        'demo-paper-moon',
        'Demo Paper Moon',
        buildDemoMangaCoverDataUrl('Demo Paper Moon', 'Kami no Tsuki', 'SEINEN · COMPLETE', 2),
        120,
        new Date(2026, 2, 1),
        'Chapter 120',
        new Date(2026, 2, 1, 18, 0),
        undefined,
        4,
        ['drama', 'slice-of-life'],
        9.2,
      ),
    ],
  ],
  [
    'clairjassen',
    [
      demoProgress(
        'demo-starlight-manga',
        'Fictional Starlight Manga',
        buildDemoMangaCoverDataUrl('Fictional Starlight Manga', 'Hoshikuzu Senki', 'MANGA · VOL 5', 0),
        12,
        undefined,
        'Chapter 43',
        new Date(2026, 2, 11, 21, 0),
        undefined,
        4,
        ['fantasy', 'adventure'],
        9.5,
      ),
      demoProgress(
        'demo-garden-of-letters',
        'Demo Garden of Letters',
        buildDemoMangaCoverDataUrl('Demo Garden of Letters', 'Tegami no Niwa', 'JOSEI · VOL 3', 5),
        7,
        undefined,
        'Chapter 28',
        new Date(2026, 2, 9, 15, 0),
        undefined,
        12,
        ['romance', 'slice-of-life', 'drama'],
        9.0,
      ),
      demoProgress(
        'demo-crimson-tides',
        'Crimson Tides of Busan',
        buildDemoMangaCoverDataUrl('Crimson Tides of Busan', 'Bulgeun Pado', 'MANHWA · MYSTERY', 6),
        64,
        undefined,
        'Chapter 67',
        new Date(2026, 2, 8, 19, 45),
        undefined,
        18,
        ['mystery', 'manhwa', 'drama'],
        8.8,
      ),
    ],
  ],
]);

export const demoChanges = new Changes<Record<string, KatanaBookmark[]>>(() => {
  const out: Record<string, KatanaBookmark[]> = {};
  for (const [user, list] of demoBookmarks.entries()) out[user] = list;
  return out;
});

export function bookmarkFromDoc(data: DocumentData, id: string): KatanaBookmark {
  const ts = data.addedAt as Timestamp | undefined;
  const lastReadTs = data.lastReadAt as Timestamp | undefined;
  return {
    slug: String(data.slug ?? id),
    title: String(data.title ?? ''),
    coverUrl: String(data.coverUrl ?? ''),
    status: String(data.status ?? 'ongoing'),
    addedAt: ts?.toDate ? ts.toDate() : new Date(0),
    lastReadAt: lastReadTs?.toDate ? lastReadTs.toDate() : undefined,
    lastReadChapterId: String(data.lastReadChapterId ?? ''),
    lastReadPage: Number(data.lastReadPage ?? 0) || 0,
    lastReadChapterTitle: String(data.lastReadChapterTitle ?? ''),
    latestChapterTitle: String(data.latestChapterTitle ?? ''),
    latestChapterNum:
      typeof data.latestChapterNum === 'number' && Number.isFinite(data.latestChapterNum)
        ? data.latestChapterNum
        : typeof data.latestChapterNum === 'string' && Number.isFinite(Number.parseFloat(data.latestChapterNum))
          ? Number.parseFloat(data.latestChapterNum)
          : undefined,
    latestChapterId: typeof data.latestChapterId === 'string' && data.latestChapterId.trim() ? data.latestChapterId.trim() : undefined,
    recommendedBy: String(data.recommendedBy ?? ''),
    recommendationNote: String(data.recommendationNote ?? ''),
    readChapterIds: Array.isArray(data.readChapterIds) ? data.readChapterIds.map(String) : [],
    bookmarked: data.bookmarked !== false,
    libraryStatus:
      data.libraryStatus === 'reading' ||
      data.libraryStatus === 'completed' ||
      data.libraryStatus === 'on_hold' ||
      data.libraryStatus === 'planned' ||
      data.libraryStatus === 'dropped'
        ? data.libraryStatus
        : undefined,
    categories: Array.isArray(data.categories) ? data.categories.map(String).filter(Boolean) : [],
    genres: Array.isArray(data.genres) ? data.genres.map(String).filter(Boolean) : undefined,
    userScore: typeof data.userScore === 'number' && data.userScore >= 1 && data.userScore <= 10 ? data.userScore : undefined,
    rereadCount: typeof data.rereadCount === 'number' && data.rereadCount >= 0 ? data.rereadCount : undefined,
    startedAt: (data.startedAt as Timestamp | undefined)?.toDate?.(),
    anilistId: typeof data.anilistId === 'string' && data.anilistId.trim() ? data.anilistId.trim() : undefined,
    anilistScore: typeof data.anilistScore === 'number' && data.anilistScore > 0 ? data.anilistScore : undefined,
    kitsuId: typeof data.kitsuId === 'string' && data.kitsuId.trim() ? data.kitsuId.trim() : undefined,
    kitsuScore: typeof data.kitsuScore === 'number' && data.kitsuScore > 0 ? data.kitsuScore : undefined,
    malId: typeof data.malId === 'string' && data.malId.trim() ? data.malId.trim() : undefined,
    mangaUpdatesId: typeof data.mangaUpdatesId === 'string' && data.mangaUpdatesId.trim() ? data.mangaUpdatesId.trim() : undefined,
    shikimoriId: typeof data.shikimoriId === 'string' && data.shikimoriId.trim() ? data.shikimoriId.trim() : undefined,
    bangumiId: typeof data.bangumiId === 'string' && data.bangumiId.trim() ? data.bangumiId.trim() : undefined,
    comickId: typeof data.comickId === 'string' && data.comickId.trim() ? data.comickId.trim() : undefined,
    trackerNote: typeof data.trackerNote === 'string' && data.trackerNote.trim() ? data.trackerNote.trim() : undefined,
    ignoreUpdates: typeof data.ignoreUpdates === 'boolean' ? data.ignoreUpdates : undefined,
    malScore: typeof data.malScore === 'number' && data.malScore > 0 ? data.malScore : undefined,
    malRank: typeof data.malRank === 'number' && data.malRank > 0 ? data.malRank : undefined,
    malTotalChapters: typeof data.malTotalChapters === 'number' && data.malTotalChapters > 0 ? data.malTotalChapters : undefined,
    malStatus: typeof data.malStatus === 'string' && data.malStatus.trim() ? data.malStatus.trim() : undefined,
    lastSyncedAt: (data.lastSyncedAt as Timestamp | undefined)?.toDate?.(),
    notifyOnUpdate: typeof data.notifyOnUpdate === 'boolean' ? data.notifyOnUpdate : undefined,
    autoDownload: typeof data.autoDownload === 'boolean' ? data.autoDownload : undefined,
    lastNotifiedChapter: typeof data.lastNotifiedChapter === 'string' ? data.lastNotifiedChapter : undefined,
    lastNotifiedAt: typeof data.lastNotifiedAt === 'number' ? data.lastNotifiedAt : undefined,
    lastCheckedAt: typeof data.lastCheckedAt === 'number' ? data.lastCheckedAt : undefined,
    nextCheckAt: typeof data.nextCheckAt === 'number' ? data.nextCheckAt : undefined,
    cadenceHours: typeof data.cadenceHours === 'number' ? data.cadenceHours : undefined,
    releaseDay:
      data.releaseDay === 'Mon' ||
      data.releaseDay === 'Tue' ||
      data.releaseDay === 'Wed' ||
      data.releaseDay === 'Thu' ||
      data.releaseDay === 'Fri' ||
      data.releaseDay === 'Sat' ||
      data.releaseDay === 'Sun'
        ? data.releaseDay
        : undefined,
    releaseIntervalMs:
      typeof data.releaseIntervalMs === 'number' && data.releaseIntervalMs > 0 ? data.releaseIntervalMs : undefined,
    nextReleaseAt:
      typeof data.nextReleaseAt === 'number' && data.nextReleaseAt > 0
        ? data.nextReleaseAt
        : typeof data.nextCheckAt === 'number' && data.nextCheckAt > 0
          ? data.nextCheckAt
          : undefined,
    lastPushedAt: (data.lastPushedAt as Timestamp | undefined)?.toDate?.(),
    lastPushedChapter: typeof data.lastPushedChapter === 'number' ? data.lastPushedChapter : undefined,
    lastPushedStatus:
      data.lastPushedStatus === 'reading' ||
      data.lastPushedStatus === 'completed' ||
      data.lastPushedStatus === 'on_hold' ||
      data.lastPushedStatus === 'planned' ||
      data.lastPushedStatus === 'dropped'
        ? data.lastPushedStatus
        : undefined,
    lastPushedScore: typeof data.lastPushedScore === 'number' ? data.lastPushedScore : undefined,
    trackerSyncState:
      data.trackerSyncState === 'synced' || data.trackerSyncState === 'queued' || data.trackerSyncState === 'linked'
        ? data.trackerSyncState
        : undefined,
    finishedAt: (data.finishedAt as Timestamp | undefined)?.toDate?.(),
  };
}

// One-time backfill of missing addedAt on katana_bookmarks (from lastReadAt,
// else epoch) so the ordered stream below never excludes reading-progress
// docs — Firestore drops docs missing the ordered field. Mirrors the
// watchlist migration gating in tmdbService.ts; runs fire-and-forget from
// the stream, at most weekly per device. Scoped to the signed-in user's own
// docs: cinema-profile rules only allow reading and updating own docs, so an
// unscoped scan is denied forever and its marker is never set.
const KATANA_BOOKMARK_MIGRATION_MARKER_KEY = 'katana_bookmark_addedat_migration_v1';
const KATANA_BOOKMARK_MIGRATION_TTL_MS = 7 * 24 * 60 * 60_000;
const KATANA_MIGRATION_MAX_PAGES = 8;
const KATANA_MIGRATION_DEADLINE_MS = 8_000;
const katanaBookmarkMigrationPromises = new Map<string, Promise<number>>();
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    katanaBookmarkMigrationPromises.clear();
  });
}

async function migrateKatanaBookmarkAddedAt(userName: string): Promise<number> {
  if (AgentMode.demo || !userName) return 0;
  const inFlight = katanaBookmarkMigrationPromises.get(userName);
  if (inFlight) return inFlight;
  const markerKey = `${KATANA_BOOKMARK_MIGRATION_MARKER_KEY}:${userName}`;
  const lastRun = Number(localStorage.getItem(markerKey) ?? 0);
  if (Number.isFinite(lastRun) && lastRun > 0 && lastRun <= Date.now() && Date.now() - lastRun < KATANA_BOOKMARK_MIGRATION_TTL_MS) return 0;
  const run = (async () => {
    try {
      const { db, fs: mod } = await loadFirestore();
      let migrated = 0;
      let skipped = 0;
      let cursor: QueryDocumentSnapshot<DocumentData> | undefined;
      const deadline = Date.now() + KATANA_MIGRATION_DEADLINE_MS;
      let hitCap = false;
      for (let page = 0; page < KATANA_MIGRATION_MAX_PAGES; page++) {
        if (Date.now() > deadline) {
          hitCap = true;
          break;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          hitCap = true;
          break;
        }
        const pageQuery = cursor
          ? mod.query(mod.collection(db, 'katana_bookmarks'), mod.where('userName', '==', userName), mod.startAfter(cursor), mod.limit(500))
          : mod.query(mod.collection(db, 'katana_bookmarks'), mod.where('userName', '==', userName), mod.limit(500));
        const snap = await withGetTimeout(mod.getDocs(pageQuery), 'katana bookmark addedAt migration scan', remaining, true);
        if (snap.empty) break;
        cursor = snap.docs[snap.docs.length - 1];
        const patches: Array<{ ref: import('firebase/firestore').DocumentReference; added: Date }> = [];
        for (const d of snap.docs) {
          const data = d.data();
          if (data.addedAt != null) continue;
          const lastRead = (data.lastReadAt as Timestamp | undefined)?.toDate?.();
          const added = lastRead && !Number.isNaN(lastRead.getTime()) ? lastRead : new Date(0);
          patches.push({ ref: d.ref, added });
        }
        for (let i = 0; i < patches.length; i += 450) {
          const chunk = patches.slice(i, i + 450);
          try {
            const batch = mod.writeBatch(db);
            for (const { ref, added } of chunk) batch.update(ref, { addedAt: mod.Timestamp.fromDate(added) });
            await withGetTimeout(batch.commit(), 'katana bookmark migration patch', 15_000, true);
            migrated += chunk.length;
          } catch (e) {
            skipped += chunk.length;
            Logger.w(`[KatanaBookmarkMigration] skipped batch at ${i}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        if (snap.docs.length < 500) break;
        if (page === KATANA_MIGRATION_MAX_PAGES - 1) hitCap = true;
      }
      if (migrated > 0) Logger.i(`Backfilled addedAt on ${migrated} katana_bookmarks docs.`);
      if (skipped === 0 && !hitCap) {
        try {
          localStorage.setItem(markerKey, String(Date.now()));
        } catch {
          // Storage blocked; the backfill just re-runs next mount.
        }
      }
      return migrated;
    } catch (e) {
      Logger.e('Katana bookmark migration error', e);
      katanaBookmarkMigrationPromises.delete(userName);
      return 0;
    }
  })();
  katanaBookmarkMigrationPromises.set(userName, run);
  void run.finally(() => {
    if (katanaBookmarkMigrationPromises.get(userName) === run) katanaBookmarkMigrationPromises.delete(userName);
  });
  return run;
}

export function watchKatanaBookmarks(userName: string, max = 500, runMigration = max >= 500): Source<KatanaBookmark[]> {
  if (!userName) {
    return (l) => {
      queueMicrotask(() => l.data([]));
      return () => {};
    };
  }
  if (AgentMode.demo)
    return (l) => demoChanges.source({ data: (all) => l.data((all[userName] ?? []).slice(0, max)) });
  return lazySource(async () => {
    if (runMigration) void migrateKatanaBookmarkAddedAt(userName).catch(() => 0);
    const { db, fs: mod } = await loadFirestore();
    const META_ALLOWANCE = 8;
    const q = mod.query(
      mod.collection(db, 'katana_bookmarks'),
      mod.where('userName', '==', userName),
      mod.orderBy('addedAt', 'desc'),
      mod.limit(max + META_ALLOWANCE),
    );
    return withFirestoreTimeout(
      snapshots(
        (next: (s: QuerySnapshot<DocumentData>) => void, error) => mod.onSnapshot(q, next, error),
        (snap) =>
          snap.docs
            .filter((d) => !String(d.data().kind ?? '').endsWith('_meta'))
            .map((d) => bookmarkFromDoc(d.data(), d.id))
            .slice(0, max),
      ),
      { label: `katana-bookmarks-${userName}` },
    );
  });
}
