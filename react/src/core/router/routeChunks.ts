import { lazy, type ComponentType } from 'react';

type ModuleLoader<T> = () => Promise<T>;

const CHUNK_RELOAD_KEY = 'everglow:chunk-reload';

function isChunkLoadError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    /error loading dynamically imported module/i.test(msg) ||
    /Loading chunk [\w-]+ failed/i.test(msg)
  );
}

export async function loadNamedModule<T extends Record<string, unknown>, K extends keyof T>(
  loader: ModuleLoader<T>,
  exportName: K,
): Promise<{ default: ComponentType<any> }> {
  // Scope the reload-once guard to this module: another chunk loading fine
  // (the always-mounted shell) must not clear a guard waiting on a retry.
  const guardKey = `${CHUNK_RELOAD_KEY}:${String(exportName)}`;
  try {
    const module = await loader();
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.removeItem(guardKey);
      } catch {
        // sessionStorage unavailable
      }
    }
    return { default: module[exportName] as ComponentType<any> };
  } catch (err: unknown) {
    if (typeof window !== 'undefined' && isChunkLoadError(err)) {
      try {
        // Offline, reloading cannot fetch the missing chunk; let the caller's
        // boundary show its retry state instead of bouncing the page.
        if (window.navigator?.onLine !== false && window.sessionStorage.getItem(guardKey) !== '1') {
          window.sessionStorage.setItem(guardKey, '1');
          globalThis.setTimeout(() => window.location.reload(), 0);
        }
      } catch {
        // sessionStorage unavailable
      }
    }
    throw err;
  }
}

function lazyNamed<T extends Record<string, unknown>, K extends keyof T>(
  loader: ModuleLoader<T>,
  exportName: K,
) {
  return lazy(() => loadNamedModule(loader, exportName));
}

export const routeLoaders = {
  gateway: () => import('../../features/entry/GatewayPage'),
  dashboard: () => import('../../features/dashboard/DashboardPage'),
  wrapped: () => import('../../features/wrapped/WrappedPage'),
  letterbox: () => import('../../features/dashboard/LetterboxArchivePage'),
  desktopApp: () => import('../../features/dashboard/DesktopAppPage'),
  cinema: () => import('../../features/cinema/CinemaPage'),
  videoPlayer: () => import('../../features/cinema/VideoPlayerPage'),
  watchParty: () => import('../../features/watch_party/WatchPartyPage'),
  globalChat: () => import('../../features/global_chat/GlobalChatPage'),
  anime: () => import('../../features/anime/AnimePage'),
  manga: () => import('../../features/manga/MangaPage'),
  mangaReader: () => import('../../features/manga/MangaReaderPage'),
  books: () => import('../../features/books/BooksPage'),
  bookReader: () => import('../../features/books/BookReaderPage'),
  bookSubPages: () => import('../../features/books/BookSubPages'),
  ourBooks: () => import('../../features/books/OurBooksPage'),
  novels: () => import('../../features/novels/NovelsPage'),
  novelDetail: () => import('../../features/novels/NovelDetailPage'),
  novelReader: () => import('../../features/novels/NovelReaderPage'),
  sanctuary: () => import('../../features/chat/SanctuaryPage'),
  gallery: () => import('../../features/gallery/GalleryPage'),
  journal: () => import('../../features/journal/JournalPage'),
  tonight: () => import('../../features/tonight/TonightPage'),
  calendar: () => import('../../features/calendar/CalendarPage'),
  garden: () => import('../../features/daily_bloom/GardenPage'),
  starlight: () => import('../../features/starlight_jar/StarlightPage'),
  bucketList: () => import('../../features/bucket_list/BucketListPage'),
  money: () => import('../../features/money/MoneyPage'),
  subs: () => import('../../features/subs/SubsPage'),
  canvas: () => import('../../features/canvas/CanvasPage'),
  tripList: () => import('../../features/trips/TripListPage'),
  tripDetail: () => import('../../features/trips/TripDetailPage'),
  jukebox: () => import('../../features/jukebox/JukeboxPage'),
  spotifyCallback: () => import('../../features/jukebox/SpotifyCallbackPage'),
  academyHub: () => import('../../features/academy/AcademyHubPage'),
  soloStudy: () => import('../../features/academy/SoloStudyPage'),
  gameBoard: () => import('../../features/academy/GameBoardPage'),
  podium: () => import('../../features/academy/PodiumPage'),
  motchi: () => import('../../features/ai/MotchiPage'),
  motchiPreferences: () => import('../../features/ai/MotchiPreferencesPage'),
  motchiMinis: () => import('../../features/ai/MotchiMinisPage'),
  motchiToday: () => import('../../features/ai/MotchiTodayPage'),
  memoryTrivia: () => import('../../features/ai/MemoryTriviaPage'),
  memoryBook: () => import('../../features/ai/MemoryBookPage'),
  study: () => import('../../features/ai/StudyPage'),
  playZoneHub: () => import('../../features/play_zone/PlayZoneHubPage'),
  tableTennis: () => import('../../features/play_zone/table_tennis/TableTennisPage'),
  ttLobby: () => import('../../features/play_zone/table_tennis/TTLobbyPage'),
  scribble: () => import('../../features/play_zone/ScribblePage'),
  chess: () => import('../../features/play_zone/chess/ChessPage'),
  error: () => import('./ErrorPage'),
} as const;

export const LazyPages = {
  GatewayPage: lazyNamed(routeLoaders.gateway, 'GatewayPage'),
  DashboardPage: lazyNamed(routeLoaders.dashboard, 'DashboardPage'),
  WrappedPage: lazyNamed(routeLoaders.wrapped, 'WrappedPage'),
  LetterboxArchivePage: lazyNamed(routeLoaders.letterbox, 'LetterboxArchivePage'),
  DesktopAppPage: lazyNamed(routeLoaders.desktopApp, 'DesktopAppPage'),
  CinemaPage: lazyNamed(routeLoaders.cinema, 'CinemaPage'),
  VideoPlayerPage: lazyNamed(routeLoaders.videoPlayer, 'VideoPlayerPage'),
  WatchPartyPage: lazyNamed(routeLoaders.watchParty, 'WatchPartyPage'),
  GlobalChatPage: lazyNamed(routeLoaders.globalChat, 'GlobalChatPage'),
  AnimePage: lazyNamed(routeLoaders.anime, 'AnimePage'),
  MangaPage: lazyNamed(routeLoaders.manga, 'MangaPage'),
  MangaReaderPage: lazyNamed(routeLoaders.mangaReader, 'MangaReaderPage'),
  BooksPage: lazyNamed(routeLoaders.books, 'BooksPage'),
  BookReaderPage: lazyNamed(routeLoaders.bookReader, 'BookReaderPage'),
  BookDetailPage: lazyNamed(routeLoaders.bookSubPages, 'BookDetailPage'),
  BookListPage: lazyNamed(routeLoaders.bookSubPages, 'BookListPage'),
  BookCategoriesPage: lazyNamed(routeLoaders.bookSubPages, 'BookCategoriesPage'),
  OurBooksPage: lazyNamed(routeLoaders.ourBooks, 'OurBooksPage'),
  NovelsPage: lazyNamed(routeLoaders.novels, 'NovelsPage'),
  NovelDetailPage: lazyNamed(routeLoaders.novelDetail, 'NovelDetailPage'),
  NovelReaderPage: lazyNamed(routeLoaders.novelReader, 'NovelReaderPage'),
  SanctuaryPage: lazyNamed(routeLoaders.sanctuary, 'SanctuaryPage'),
  GalleryPage: lazyNamed(routeLoaders.gallery, 'GalleryPage'),
  JournalPage: lazyNamed(routeLoaders.journal, 'JournalPage'),
  TonightPage: lazyNamed(routeLoaders.tonight, 'TonightPage'),
  CalendarPage: lazyNamed(routeLoaders.calendar, 'CalendarPage'),
  GardenPage: lazyNamed(routeLoaders.garden, 'GardenPage'),
  StarlightPage: lazyNamed(routeLoaders.starlight, 'StarlightPage'),
  BucketListPage: lazyNamed(routeLoaders.bucketList, 'BucketListPage'),
  MoneyPage: lazyNamed(routeLoaders.money, 'MoneyPage'),
  SubsPage: lazyNamed(routeLoaders.subs, 'SubsPage'),
  CanvasPage: lazyNamed(routeLoaders.canvas, 'CanvasPage'),
  TripListPage: lazyNamed(routeLoaders.tripList, 'TripListPage'),
  TripDetailPage: lazyNamed(routeLoaders.tripDetail, 'TripDetailPage'),
  JukeboxPage: lazyNamed(routeLoaders.jukebox, 'JukeboxPage'),
  SpotifyCallbackPage: lazyNamed(routeLoaders.spotifyCallback, 'SpotifyCallbackPage'),
  AcademyHubPage: lazyNamed(routeLoaders.academyHub, 'AcademyHubPage'),
  SoloStudyPage: lazyNamed(routeLoaders.soloStudy, 'SoloStudyPage'),
  GameBoardPage: lazyNamed(routeLoaders.gameBoard, 'GameBoardPage'),
  PodiumPage: lazyNamed(routeLoaders.podium, 'PodiumPage'),
  MotchiPage: lazyNamed(routeLoaders.motchi, 'MotchiPage'),
  MotchiPreferencesPage: lazyNamed(routeLoaders.motchiPreferences, 'MotchiPreferencesPage'),
  MotchiMinisPage: lazyNamed(routeLoaders.motchiMinis, 'MotchiMinisPage'),
  MotchiTodayPage: lazyNamed(routeLoaders.motchiToday, 'MotchiTodayPage'),
  MemoryTriviaPage: lazyNamed(routeLoaders.memoryTrivia, 'MemoryTriviaPage'),
  MemoryBookPage: lazyNamed(routeLoaders.memoryBook, 'MemoryBookPage'),
  StudyPage: lazyNamed(routeLoaders.study, 'StudyPage'),
  PlayZoneHubPage: lazyNamed(routeLoaders.playZoneHub, 'PlayZoneHubPage'),
  TableTennisPage: lazyNamed(routeLoaders.tableTennis, 'TableTennisPage'),
  TTLobbyPage: lazyNamed(routeLoaders.ttLobby, 'TTLobbyPage'),
  ScribblePage: lazyNamed(routeLoaders.scribble, 'ScribblePage'),
  ChessPage: lazyNamed(routeLoaders.chess, 'ChessPage'),
  ErrorPage: lazyNamed(routeLoaders.error, 'ErrorPage'),
};

const ROUTE_PREFETCH_MAP: Record<string, () => Promise<unknown>> = {
  '/': routeLoaders.gateway,
  '/dashboard': routeLoaders.dashboard,
  '/wrapped': routeLoaders.wrapped,
  '/wrapped/2026': routeLoaders.wrapped,
  '/letterbox': routeLoaders.letterbox,
  '/desktop-app': routeLoaders.desktopApp,
  '/cinema': routeLoaders.cinema,
  '/watch-party': routeLoaders.watchParty,
  '/global-chat': routeLoaders.globalChat,
  '/anime': routeLoaders.anime,
  '/manga': routeLoaders.manga,
  '/books': routeLoaders.books,
  '/our-books': routeLoaders.ourBooks,
  '/novels': routeLoaders.novels,
  '/sanctuary': routeLoaders.sanctuary,
  '/gallery': routeLoaders.gallery,
  '/journal': routeLoaders.journal,
  '/tonight': routeLoaders.tonight,
  '/calendar': routeLoaders.calendar,
  '/garden': routeLoaders.garden,
  '/starlight': routeLoaders.starlight,
  '/bucket-list': routeLoaders.bucketList,
  '/money': routeLoaders.money,
  '/subs': routeLoaders.subs,
  '/canvas': routeLoaders.canvas,
  '/trips': routeLoaders.tripList,
  '/jukebox': routeLoaders.jukebox,
  '/academy': routeLoaders.academyHub,
  '/motchi': routeLoaders.motchi,
  '/play-zone': routeLoaders.playZoneHub,
};

const prefetched = new Set<string>();

export function prefetchRoute(route: string): void {
  const path = route.split('?')[0];
  if (prefetched.has(path)) return;
  const loader = ROUTE_PREFETCH_MAP[path];
  if (!loader) return;
  prefetched.add(path);
  void loader().catch((e) => {
    prefetched.delete(path);
    // console.warn with Logger's prefix: this module is unit-tested directly
    // in Node type-stripping, where extensionless logger imports fail.
    console.warn(`[Everglow] prefetchRoute ${path} failed; navigation will retry (${e instanceof Error ? e.message : String(e)})`);
  });
}
