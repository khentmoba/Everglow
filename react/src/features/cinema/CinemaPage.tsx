// Port of lib/features/cinema/presentation/screens/cinema_screen.dart and tabs/*.dart.
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { loadNamedModule } from '../../core/router/routeChunks';
import { LazyTabBoundary } from '../../core/router/LazyTabBoundary';
import { useAuth } from '../../core/services/auth';
import { useValue } from '../../core/system/store';
import { TvMode } from '../../core/system/tvMode';
import { useTvSpatialNav } from '../../core/system/tvSpatialNav';
import { useViewport } from '../../core/system/viewport';
import { withAlpha } from '../../core/theme/colors';
import { AppBreakpoint } from '../../core/theme/layout';
import { AppTypography } from '../../core/theme/typography';
import { useSourceState } from '../../core/utils/liveSource';
import { Icon } from '../../shared/widgets/Icon';
import { TvMediaNavHeader } from '../../shared/widgets/shelf/TvMediaNavHeader';
import { showSnackBar } from '../../shared/widgets/SnackBar';
import { Logger } from '../../core/system/logger';
import { CinemaHomeCache } from './cinemaHomeCache';
import { CinemaHomeSkeleton } from './CinemaHomeSkeleton';
import { HomeTab } from './CinemaHomeTab';
import { CinemaTvRail, type TvRailItem } from './CinemaTvRail';

// Tab-level chunks go through loadNamedModule (reload-once recovery) and a
// local boundary, so a deploy-window chunk 404 degrades to this tab only
// instead of blanking the whole Cinema page.
const CinemaSearchTab = lazy(() => loadNamedModule(() => import('./CinemaSearchTab'), 'CinemaSearchTab'));
const CinemaBrowseTab = lazy(() => loadNamedModule(() => import('./CinemaBrowseTab'), 'CinemaBrowseTab'));
const CinemaDownloadsTab = lazy(() => loadNamedModule(() => import('./CinemaDownloadsTab'), 'CinemaDownloadsTab'));
const CinemaLibraryTab = lazy(() => loadNamedModule(() => import('./CinemaLibraryTab'), 'CinemaLibraryTab'));
const CinemaWatchTogetherTab = lazy(() =>
  loadNamedModule(() => import('../watch_party/CinemaWatchTogetherTab'), 'CinemaWatchTogetherTab'),
);
const CinemaEpisodeDrawer = lazy(() =>
  loadNamedModule(() => import('./CinemaEpisodeDrawer'), 'CinemaEpisodeDrawer'),
);
import { NetflixColors, catalogKeyOf, resumeSecondsOf, type MediaItem } from './cinemaTypes';
import { DISCOVERY_SHELVES } from './cinemaShelves';
import {
  MediaSectionMenuButton,
  NetflixBottomNav,
  NetflixCinemaTopBar,
  cinemaMobileNavItems,
  cinemaNavLinks,
  hidesTogetherTab,
} from './NetflixUi';
import {
  clearWatchProgress,
  discoverMedia,
  fetchPopularTVShows,
  fetchTrending,
  fetchTrendingByCountry,
  fetchUpcoming,
  saveToWatchList,
  saveWatchProgress,
  setListMembership,
  watchCinemaWatchlist,
} from './tmdbService';

export function CinemaPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const [params, setSearchParams] = useSearchParams();
  const { width, height } = useViewport();

  const selectedBrowseId = params.get('browse');
  const rawTab = selectedBrowseId ? 2 : Math.max(0, Math.min(5, Number(params.get('tab') ?? 0) || 0));
  // Cinema-only guests must never land on the couple-framed Together tab via a deep-linked ?tab=4.
  // Until auth has resolved, treat the session as cinema-only: the persisted
  // profile can belong to a previous couple user on a shared phone, and the
  // Together chrome must never flash for family guests.
  const authResolved = auth.hasResolvedAuthState && auth.isReady;
  const hideTogether = hidesTogetherTab(auth.isCinemaOnlyUser, authResolved);
  const currentTab = hideTogether && rawTab === 4 ? 0 : rawTab;

  const [browseSeed, setBrowseSeed] = useState(selectedBrowseId ? 1 : 0);
  const [scrolled, setScrolled] = useState(false);

  const userName = auth.currentUser ?? '';
  const isCoupleUser = auth.isCoupleUser;
  const isCinemaOnlyUser = auth.isCinemaOnlyUser;
  const isTv = useValue(TvMode.isTvMode);
  const rootRef = useRef<HTMLDivElement>(null);
  const [tvFocusedItem, setTvFocusedItem] = useState<MediaItem | null>(null);
  const isDesktop = isTv || width >= AppBreakpoint.tablet;
  // An 820px iPad is not a phone: it gets the top bar and wider rails.
  const isTablet = !isDesktop && width >= 700;
  const isWide = isDesktop || isTablet;

  // useSourceState: a dead watchlist stream must not empty Continue/My List.
  const [watchlistRetryKey, setWatchlistRetryKey] = useState(0);
  const watchlistState = useSourceState(() => watchCinemaWatchlist(userName), [userName, watchlistRetryKey], []);
  const watchlist = watchlistState.value;
  const watchingList = useMemo(
    () =>
      watchlist
        .filter((m) => !m.isAnime && m.status.toLowerCase().includes('watching'))
        .sort((a, b) => (b.progressUpdatedAt ?? b.addedAt).getTime() - (a.progressUpdatedAt ?? a.addedAt).getTime()),
    [watchlist],
  );
  const savedList = useMemo(() => watchlist.filter((m) => !m.isAnime && m.status.toLowerCase() === 'to-watch'), [watchlist]);

  // Warm session cache fills the rails at once.
  const [cached] = useState(() => CinemaHomeCache.read() ?? {});
  const [isLoadingHome, setIsLoadingHome] = useState(true);
  const [trendingGlobal, setTrendingGlobal] = useState<MediaItem[]>(cached.trendingGlobal ?? []);
  const [topTenToday, setTopTenToday] = useState<MediaItem[]>(cached.topTenToday ?? []);
  const [popularTV, setPopularTV] = useState<MediaItem[]>(cached.popularTVShows ?? []);
  const [newlyReleased, setNewlyReleased] = useState<MediaItem[]>(cached.newlyReleased ?? []);
  const [discoveryRows, setDiscoveryRows] = useState<Record<string, MediaItem[]>>(() =>
    Object.fromEntries(DISCOVERY_SHELVES.map((shelf) => [shelf.title, cached[shelf.title] ?? []])),
  );
  const [drawerItem, setDrawerItem] = useState<MediaItem | null>(null);
  const [drawerSeq, setDrawerSeq] = useState(0);
  const homeRequest = useRef(0);
  const alive = useRef(true);

  const loadHome = useCallback(async () => {
    const request = ++homeRequest.current;
    setIsLoadingHome(true);
    const year = new Date().getFullYear();
    const live: Record<string, MediaItem[]> = {};
    const fetchedEmpty = new Set<string>(); // rails fetched empty this round (cache drops after 2 strikes)
    // A rail only changes when the fetch brings visible titles.
    const loadRow = async (key: string, fetch: Promise<MediaItem[]>, apply: (items: MediaItem[]) => void) => {
      try {
        const items = await fetch;
        if (!alive.current || request !== homeRequest.current) return;
        const visible = items.filter((m) => !m.isAnime);
        if (visible.length === 0) return void fetchedEmpty.add(key);
        live[key] = visible;
        apply(visible);
      } catch (e) {
        Logger.e('Cinema: home rail fetch failed', e);
      }
    };
    await Promise.all([
      loadRow('trendingGlobal', fetchTrending('all', 'week'), setTrendingGlobal),
      loadRow('topTenToday', fetchTrendingByCountry('PH'), setTopTenToday),
      loadRow('popularTVShows', fetchPopularTVShows(), setPopularTV),
      loadRow(
        'newlyReleased',
        fetchUpcoming('PH').then((items) => items.filter((m) => !m.year || Number(m.year) >= year - 1)),
        setNewlyReleased,
      ),
    ]);
    if (!alive.current || request !== homeRequest.current) return;
    setIsLoadingHome(false);

    const BATCH_SIZE = 4;
    for (let i = 0; i < DISCOVERY_SHELVES.length; i += BATCH_SIZE) {
      if (!alive.current || request !== homeRequest.current) return;
      const slice = DISCOVERY_SHELVES.slice(i, i + BATCH_SIZE);
      // Apply each shelf as it settles instead of batching: a fast shelf in a
      // batch used to wait for its slowest sibling (up to the 12s fetch
      // timeout) before any posters appeared. The batch loop stays only as a
      // concurrency limiter.
      await Promise.all(
        slice.map((shelf) =>
          loadRow(
            shelf.title,
            discoverMedia({
              mediaType: shelf.type,
              sortBy: shelf.genre == null ? 'vote_average.desc' : 'popularity.desc',
              withGenres: shelf.genre == null ? undefined : [shelf.genre],
              withOriginalLanguage: shelf.language,
              voteCountGte: shelf.genre == null ? 1000 : 100,
            }).then((r) => r.results),
            (items) => {
              if (!alive.current || request !== homeRequest.current) return;
              setDiscoveryRows((rows) => ({ ...rows, [shelf.title]: items }));
            },
          ),
        ),
      );
    }
    if (!alive.current || request !== homeRequest.current) return;
    CinemaHomeCache.save(live, fetchedEmpty);
  }, []);

  // Home rails load on first show, or not at all while cache <10m old.
  // Re-check on every return to Home: a long session that left for another
  // tab used to show one mount's rails forever, hours past the 10-minute
  // cache window. A fresh cache still skips the fetch; a stale one
  // refetches (loadHome's request token supersedes any in-flight load).
  useEffect(() => {
    if (currentTab !== 0) return;
    if (CinemaHomeCache.isFresh(10 * 60 * 1000)) setIsLoadingHome(false);
    else void loadHome();
  }, [currentTab, loadHome]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // Each tab keeps its own place.
  const scrollRef = useRef<HTMLDivElement>(null);
  const [hideBack, setHideBack] = useState(false);
  const tabScroll = useRef<Record<string, number>>({});
  // Collections inside Browse keep their own offset.
  const scrollKey = (tab: number, browse: string | null) => (tab === 2 && browse ? `browse:${browse}` : `tab:${tab}`);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = tabScroll.current[scrollKey(currentTab, selectedBrowseId)] ?? 0;
  }, [currentTab, selectedBrowseId]);

  const tabHistory = useRef<number[]>([]);
  // True while the back control is navigating: that move must not record the tab
  // it is leaving, or Back and the push undo each other and the trail ping-pongs.
  const backNavigating = useRef(false);
  const handleNavSelect = useCallback(
    (tab: number, browseOptionId?: string) => {
      const clampedRaw = Math.max(0, Math.min(5, tab));
      // Read the gate from the live auth snapshot, not the render-time
      // booleans: this callback can outlive the render that created it, and
      // a stale `authResolved=false` would clamp Together to Home forever.
      const resolvedNow = auth.hasResolvedAuthState && auth.isReady;
      const clamped = hidesTogetherTab(auth.isCinemaOnlyUser, resolvedNow) && clampedRaw === 4 ? 0 : clampedRaw;
      if (clamped !== currentTab && !backNavigating.current) {
        tabHistory.current = [...tabHistory.current.slice(-8), currentTab];
      }
      backNavigating.current = false;
      if (browseOptionId) setBrowseSeed((n) => n + 1);
      const next = new URLSearchParams(params);
      if (browseOptionId) {
        next.set('browse', browseOptionId);
        next.delete('tab');
      } else {
        next.delete('browse');
        if (clamped === 0) next.delete('tab');
        else next.set('tab', String(clamped));
      }
      if (next.toString() !== params.toString()) {
        setSearchParams(next);
      }
    },
    [currentTab, params, setSearchParams, authResolved, auth.isCinemaOnlyUser],
  );

  const launchPlayer = (item: MediaItem, season?: number, episode?: number, opts?: { restart?: boolean }) => {
    const resume = opts?.restart ? 0 : resumeSecondsOf(item);
    const qs = new URLSearchParams({
      type: item.mediaType,
      title: item.title,
      anime: 'false',
    });
    if (item.mediaType === 'tv') {
      qs.set('season', String(season ?? item.currentSeason ?? 1));
      qs.set('episode', String(episode ?? item.currentEpisode ?? 1));
    }
    if (resume != null && resume > 0) qs.set('start', String(resume));
    if (item.originalLanguage) qs.set('lang', item.originalLanguage);
    void navigate(`/cinema/video/${item.tmdbId}?${qs.toString()}`);
  };

  // Tapping a Continue Watching tile resumes; in TV mode OK opens the quick
  // playback sheet (with Resume pre-focused) so Restart/Episodes/Remove stay reachable.
  const handleContinueTap = (item: MediaItem) => {
    if (isTv) void handleContinueOptions(item);
    else launchPlayer(item);
  };

  const handleContinueOptions = async (item: MediaItem) => {
    const { showCinemaPlaybackSheet } = await import('./CinemaPlaybackSheet');
    const action = await showCinemaPlaybackSheet(item);
    if (!action) return;
    if (action === 'resume') launchPlayer(item);
    else if (action === 'restart') launchPlayer(item, undefined, undefined, { restart: true });
    else if (action === 'episodes') setDrawerItem(item);
    else if (action === 'finished') void saveToWatchList(item, 'watched-self', userName);
    else if (action === 'remove') {
      const snapshot = watchlistByKey.get(catalogKeyOf(item));
      void clearWatchProgress(item, userName);
      // Removing progress is one tap, so it carries an Undo.
      showSnackBar('Removed from Continue Watching', {
        action: snapshot
          ? {
              label: 'Undo',
              onPressed: () =>
                void saveWatchProgress(item, userName, {
                  season: snapshot.currentSeason,
                  episode: snapshot.currentEpisode,
                  timestamp: snapshot.currentTimestamp,
                  durationSeconds: snapshot.durationSeconds,
                  status: snapshot.status,
                }),
            }
          : undefined,
      });
    }
  };

  // `_showMediaDetails`: the drawer opens with the saved status and progress.
  const withSavedProgress = (item: MediaItem): MediaItem => {
    const saved = watchlistByKey.get(catalogKeyOf(item));
    if (!saved) return item;
    return {
      ...item,
      id: saved.id,
      status: saved.status,
      userName: saved.userName,
      currentSeason: saved.currentSeason,
      currentEpisode: saved.currentEpisode,
      currentTimestamp: saved.currentTimestamp,
      durationSeconds: saved.durationSeconds,
      progressUpdatedAt: saved.progressUpdatedAt,
    };
  };
  // Back means back: the tab you came from, then Home, then out of Cinema.
  // Every branch below moves the page, so each one flags the move as a back step.
  const goBackTo = (tab: number) => {
    backNavigating.current = true;
    handleNavSelect(tab);
  };
  const handleBack = () => {
    if (selectedBrowseId) {
      goBackTo(2);
      return;
    }
    const previous = tabHistory.current.pop();
    if (previous != null && previous !== currentTab) {
      const resolvedNow = auth.hasResolvedAuthState && auth.isReady;
      goBackTo(previous === 4 && hidesTogetherTab(auth.isCinemaOnlyUser, resolvedNow) ? 0 : previous);
      return;
    }
    if (currentTab !== 0) {
      goBackTo(0);
      return;
    }
    if (isCoupleUser) void navigate('/dashboard');
    else void navigate('/');
  };

  const handleLogout = async () => {
    await auth.logout();
    void navigate('/');
  };

  const handleTvBack = useCallback(() => {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const inSidebar = active?.closest('[data-tv-sidebar="true"]') != null;
    if (selectedBrowseId) {
      backNavigating.current = true;
      handleNavSelect(2);
      return;
    }
    if (currentTab !== 0) {
      backNavigating.current = true;
      handleNavSelect(0);
      return;
    }
    if (!inSidebar) {
      const sidebar = rootRef.current?.querySelector<HTMLElement>('[data-tv-sidebar="true"]');
      const target =
        sidebar?.querySelector<HTMLElement>('[aria-current="page"]') ??
        sidebar?.querySelector<HTMLElement>('button');
      if (target) {
        target.focus();
        return;
      }
    }
    if (isCoupleUser) void navigate('/dashboard');
  }, [currentTab, handleNavSelect, isCoupleUser, navigate, selectedBrowseId]);

  const homeHeroReady = authResolved && currentTab === 0 && trendingGlobal.length > 0;
  useTvSpatialNav({
    enabled: isTv,
    scopeRef: rootRef,
    onBack: handleTvBack,
    resetKey: `${currentTab}:${selectedBrowseId ?? ''}:${homeHeroReady ? 'ready' : 'loading'}`,
  });

  const tvRailItems: TvRailItem[] = useMemo(
    () => [
      { id: 'search', label: 'Search', icon: 'search', active: currentTab === 1, onSelect: () => handleNavSelect(1) },
      { id: 'home', label: 'Home', icon: 'home', active: currentTab === 0, onSelect: () => handleNavSelect(0) },
      {
        id: 'movies',
        label: 'Movies',
        icon: 'movie',
        active: currentTab === 2 && selectedBrowseId === 'collection-movies',
        onSelect: () => handleNavSelect(2, 'collection-movies'),
      },
      {
        id: 'tv',
        label: 'TV Shows',
        icon: 'tv',
        active: currentTab === 2 && selectedBrowseId === 'collection-tv',
        onSelect: () => handleNavSelect(2, 'collection-tv'),
      },
      { id: 'list', label: 'My List', icon: 'bookmark', active: currentTab === 3, onSelect: () => handleNavSelect(3) },
      {
        id: 'browse',
        label: 'Browse',
        icon: 'explore',
        active: currentTab === 2 && !selectedBrowseId,
        onSelect: () => handleNavSelect(2),
      },
      { id: 'anime', label: 'Anime', icon: 'animation', active: false, onSelect: () => void navigate('/anime') },
      ...(!hideTogether
        ? [
            {
              id: 'together',
              label: 'Watch Together',
              icon: 'live_tv',
              active: currentTab === 4,
              onSelect: () => handleNavSelect(4),
            },
          ]
        : []),
      ...(authResolved && isCoupleUser
        ? [
            {
              id: 'dashboard',
              label: 'Dashboard',
              icon: 'space_dashboard',
              active: false,
              onSelect: () => void navigate('/dashboard'),
            },
          ]
        : []),
    ],
    [authResolved, currentTab, handleNavSelect, hideTogether, isCoupleUser, navigate, selectedBrowseId],
  );

  const watchlistByKey = useMemo(() => {
    const map = new Map<string, MediaItem>();
    for (const w of watchlist) {
      const k = catalogKeyOf(w);
      if (!map.has(k)) map.set(k, w);
    }
    return map;
  }, [watchlist]);
  const topTenRankByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < Math.min(10, topTenToday.length); i++) {
      const k = catalogKeyOf(topTenToday[i]);
      if (!map.has(k)) map.set(k, i + 1);
    }
    return map;
  }, [topTenToday]);

  const links = cinemaNavLinks(isCinemaOnlyUser, authResolved);
  const inList = (m: MediaItem) => watchlistByKey.has(catalogKeyOf(m));
  const rankOf = (m: MediaItem) => topTenRankByKey.get(catalogKeyOf(m)) ?? null;
  const progressOf = (m: MediaItem) => {
    const pos = m.currentTimestamp ?? 0;
    const dur = m.durationSeconds ?? 0;
    // A saved place without a stored duration has no bar: a made-up length would
    // show a progress the app cannot honour.
    if (pos <= 0 || dur <= 0) return null;
    return Math.min(1, Math.max(0, pos / dur));
  };

  return (
    <div
      ref={rootRef}
      style={{
        position: 'fixed',
        inset: 0,
        background: NetflixColors.background,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      {isTv ? (
        <CinemaTvRail
          userName={userName}
          items={tvRailItems}
          onLogout={() => void handleLogout()}
          onExitTvMode={() => TvMode.toggle()}
        />
      ) : (
        <TvMediaNavHeader currentRoute="/cinema" onLogout={() => void handleLogout()} />
      )}
      {isWide && !isTv && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 20 }}>
          <NetflixCinemaTopBar
            currentIndex={currentTab}
            currentBrowseId={selectedBrowseId}
            links={links}
            scrolled={scrolled}
            userName={userName}
            showAnime={hidesTogetherTab(isCinemaOnlyUser, authResolved)}
            onSelect={handleNavSelect}
            onAnimeTap={() => navigate('/anime')}
            onDashboardTap={authResolved && isCoupleUser ? () => navigate('/dashboard') : undefined}
            onLogout={() => void handleLogout()}
          />
        </div>
      )}

      {!isWide && (
        <>
          <div
            style={{
              position: 'fixed',
              top: 'calc(10px + env(safe-area-inset-top, 0px))',
              left: 'calc(12px + env(safe-area-inset-left, 0px))',
              zIndex: 25,
            }}
          >
            <button
              type="button"
              className="bare-button"
              aria-label={
                !isCoupleUser
                  ? 'Logout'
                  : currentTab === 0 && !selectedBrowseId
                    ? 'Exit Cinema'
                    : 'Back to Home'
              }
              onClick={isCoupleUser ? handleBack : () => void handleLogout()}
              style={{
                transition: 'opacity 200ms ease, transform 200ms ease, background 200ms ease',
                // Readable over posters: the surface does the separating, not opacity.
                background: scrolled ? withAlpha(NetflixColors.background, 0.86) : NetflixColors.surface,
                opacity: hideBack ? 0 : 1,
                transform: hideBack ? 'translateY(-8px)' : 'none',
                pointerEvents: hideBack ? 'none' : 'auto',
                width: 48,
                height: 48,
                borderRadius: '50%',
                border: `1px solid ${NetflixColors.hairline}`,
                boxShadow: '0 4px 12px rgba(0,0,0,0.45)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Icon
                // A tab root has nothing behind it inside Cinema, so the glyph is
                // an exit there, not a back arrow.
                name={!isCoupleUser || (currentTab === 0 && !selectedBrowseId) ? 'logout' : 'arrow_back'}
                size={22}
                color="#FFFFFF"
              />
            </button>
          </div>
          {isCinemaOnlyUser && (
            <div
              style={{
                position: 'fixed',
                top: 'calc(10px + env(safe-area-inset-top, 0px))',
                right: 'calc(12px + env(safe-area-inset-right, 0px))',
                zIndex: 25,
              }}
            >
              <MediaSectionMenuButton currentRoute="/cinema" />
            </div>
          )}
        </>
      )}

      <div
        ref={scrollRef}
        className="no-scrollbar"
        onScroll={(e) => {
          const top = e.currentTarget.scrollTop;
          setScrolled(top > 60);
          // The control belongs to the first screen. Past it, no rail heading or
          // poster ever has a floating button sitting on top of it.
          setHideBack(top > 80);
          tabScroll.current[scrollKey(currentTab, selectedBrowseId)] = top;
        }}
        style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden', marginLeft: isTv ? 76 : 0 }}
      >
        {watchlistState.error != null && (
          <div
            role="alert"
            style={{
              margin: 'calc(72px + env(safe-area-inset-top, 0px)) 16px 0',
              padding: '12px 16px',
              borderRadius: 12,
              background: NetflixColors.surfaceElevated,
              display: 'flex',
              alignItems: 'center',
              gap: 10,
            }}
          >
            <Icon name="cloud_off" variant="outlined" size={20} color={NetflixColors.textPrimary} />
            <span style={{ ...AppTypography.outfitWhite, color: NetflixColors.textPrimary, flex: 1 }}>
              Your list couldn’t load. Continue Watching may be missing.
            </span>
            <button
              type="button"
              className="bare-button eg-press"
              onClick={() => setWatchlistRetryKey((k) => k + 1)}
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                background: NetflixColors.surface,
                ...AppTypography.outfitBold,
                color: NetflixColors.textPrimary,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                flexShrink: 0,
              }}
            >
              <Icon name="refresh" size={15} color={NetflixColors.textPrimary} />
              Retry
            </button>
          </div>
        )}
        {!authResolved && (
          <CinemaHomeSkeleton isDesktop={isDesktop} viewportHeight={height} viewportWidth={width} />
        )}
        {authResolved && currentTab === 0 && (
          <HomeTab
            isDesktop={isDesktop}
            viewportHeight={height}
            viewportWidth={width}
            isLoading={isLoadingHome}
            trendingGlobal={trendingGlobal}
            topTenToday={topTenToday}
            popularTV={popularTV}
            newlyReleased={newlyReleased}
            discoveryRows={discoveryRows}
            watchingList={watchingList}
            savedList={savedList}
            onRefresh={loadHome}
            onTapItem={setDrawerItem}
            onTapContinue={handleContinueTap}
            onContinueOptions={(item) => void handleContinueOptions(item)}
            onPlay={(item) => launchPlayer(item)}
            onRestart={(item) => launchPlayer(item, undefined, undefined, { restart: true })}
            onToggleList={async (item, add) => {
              try {
                await setListMembership(item, userName, add);
                return true;
              } catch (e) {
                Logger.e('Cinema: list update failed', e);
                showSnackBar('Could not update your list — try again.');
                return false;
              }
            }}
            isInList={inList}
            rankOf={rankOf}
            progressOf={progressOf}
            onExploreBrowse={() => handleNavSelect(2)}
            onFocusItem={isTv ? setTvFocusedItem : undefined}
          />
        )}
        <LazyTabBoundary key={currentTab} label="This tab didn't load">
          <Suspense fallback={null}>
            <div key={currentTab} className="eg-view-enter">
            {currentTab === 1 && (
              <CinemaSearchTab
                width={width}
                height={height}
                trendingGlobal={trendingGlobal}
                onMediaTap={setDrawerItem}
                onBrowse={() => handleNavSelect(2)}
              />
            )}
            {currentTab === 2 && (
              <CinemaBrowseTab
                key={`browse-${selectedBrowseId ?? 'none'}-${browseSeed}`}
                width={width}
                initialOptionId={selectedBrowseId}
                onMediaTap={setDrawerItem}
              />
            )}
            {currentTab === 3 && (
              <CinemaLibraryTab
                width={width}
                watchlist={watchlist}
                onMediaTap={setDrawerItem}
                onSwitchTab={handleNavSelect}
              />
            )}
            {currentTab === 4 && (
              <CinemaWatchTogetherTab
                isDesktop={isDesktop}
                width={width}
                watchlist={watchlist}
                onMediaTap={setDrawerItem}
                onSwitchTab={handleNavSelect}
              />
            )}
            {currentTab === 5 && <CinemaDownloadsTab width={width} onBrowseCinema={() => handleNavSelect(0)} />}
            </div>
          </Suspense>
        </LazyTabBoundary>
        <div style={{ height: 100 }} />
      </div>

      {!isWide && !isTv && (
        <NetflixBottomNav
          currentIndex={currentTab}
          items={cinemaMobileNavItems(isCinemaOnlyUser, true, authResolved)}
          onSelect={handleNavSelect}
          onAnimeTap={() => navigate('/anime')}
        />
      )}

      {isTv && !drawerItem && (
        <div
          aria-hidden
          style={{
            position: 'fixed',
            right: 28,
            bottom: 18,
            zIndex: 40,
            padding: '8px 14px',
            borderRadius: 999,
            background: 'rgba(12,12,12,0.84)',
            border: `1px solid ${NetflixColors.hairline}`,
            boxShadow: '0 8px 24px rgba(0,0,0,0.65)',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            pointerEvents: 'none',
            maxWidth: 'calc(100vw - 120px)',
          }}
        >
          {tvFocusedItem && currentTab === 0 && (
            <span
              className="ellipsis"
              style={{
                ...AppTypography.outfitHeading,
                fontSize: 12.5,
                color: NetflixColors.textPrimary,
                maxWidth: 260,
              }}
            >
              {tvFocusedItem.title}
              {tvFocusedItem.year ? ` (${tvFocusedItem.year})` : ''}
            </span>
          )}
          <span style={{ ...AppTypography.outfitMedium, fontSize: 11.5, color: NetflixColors.textSecondary, whiteSpace: 'nowrap' }}>
            Arrows Move · OK Open · Back Menu
          </span>
        </div>
      )}

      {drawerItem && (
        <LazyTabBoundary label="This drawer didn't load">
          <Suspense fallback={null}>
            <CinemaEpisodeDrawer
              key={`${drawerItem.mediaType}:${drawerItem.tmdbId}:${drawerSeq}`}
              item={withSavedProgress(drawerItem)}
              topTenItems={topTenToday}
              onClose={() => setDrawerItem(null)}
              onShowItem={(it: MediaItem) => {
                setDrawerSeq((n) => n + 1);
                setDrawerItem(it);
              }}
            />
          </Suspense>
        </LazyTabBoundary>
      )}
    </div>
  );
}

