// Port of lib/core/router/app_router.dart. Each route loads on demand via React.lazy.
import { Component, lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from 'react-router';
import { AgentMode } from './core/agent/agentMode';
import { LazyPages, loadNamedModule } from './core/router/routeChunks';
import { agentJumpLocation, cinemaOnlyRedirect, sanitizeInternalPath, startupLandingRedirect } from './core/router/routeHelpers';
import { RouteMemory } from './core/router/routeMemory';
import { authService, useAuth } from './core/services/auth';
import { reportError } from './core/system/errorReporting';
import { Logger } from './core/system/logger';
import { useValue } from './core/system/store';
import { AppColors } from './core/theme/colors';
import { AppUpdatePrompt } from './shared/widgets/AppUpdatePrompt';
import { ConnectivityBanner } from './shared/widgets/ConnectivityBanner';
import { DialogHost } from './shared/widgets/Dialogs';
import { showSnackBar, SnackBarHost } from './shared/widgets/SnackBar';

class RouteErrorBoundary extends Component<
  { resetKey: string; onGoHome: () => void; children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    Logger.e('[RouteErrorBoundary] route render failed', error);
    reportError('route-boundary', error);
    // Not clearing instant snapshots: one page's render error must not wipe
    // every section's zero-spinner cache. The boundary already offers
    // reload/home; snapshots only speed up first paint.
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div
        role="alert"
        style={{
          position: 'fixed',
          inset: 0,
          background: AppColors.inkDeep,
          color: AppColors.petalWhite,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 14,
          padding: 24,
          textAlign: 'center',
        }}
      >
        <div style={{ fontSize: 18, fontWeight: 700 }}>Could not open this page</div>
        <div style={{ fontSize: 13.5, opacity: 0.78, maxWidth: 320 }}>
          Check your connection and try again, or head back to your home screen.
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          <button
            type="button"
            className="bare-button"
            onClick={() => window.location.reload()}
            style={{
              padding: '10px 18px',
              borderRadius: 12,
              background: AppColors.deepRose,
              color: AppColors.petalWhite,
              fontWeight: 600,
            }}
          >
            Try again
          </button>
          <button
            type="button"
            className="bare-button"
            onClick={() => {
              this.setState({ hasError: false });
              this.props.onGoHome();
            }}
            style={{
              padding: '10px 18px',
              borderRadius: 12,
              border: `1px solid ${AppColors.roseQuartz}`,
              color: AppColors.petalWhite,
              fontWeight: 600,
            }}
          >
            Home
          </button>
        </div>
      </div>
    );
  }
}

// App-level lazy slots go through loadNamedModule so a deploy-window chunk
// 404 triggers the same reload-once recovery as routed pages, and failures
// are logged instead of swallowed silently. If the reload-once is already
// spent the slot degrades to null for this session (React.lazy caches the
// result) — acceptable for non-critical slots, and now visible in logs.
const LazyAgentHudOverlay = lazy(() =>
  loadNamedModule(() => import('./core/agent/AgentHud'), 'AgentHudOverlay').catch((e) => {
    Logger.e('Agent HUD chunk failed to load', e);
    return { default: () => null };
  }),
);

const LazyIncomingWatchPartyBanner = lazy(() =>
  loadNamedModule(() => import('./features/watch_party/IncomingWatchPartyBanner'), 'IncomingWatchPartyBanner').catch((e) => {
    Logger.e('Incoming watch party banner chunk failed to load', e);
    return { default: () => null };
  }),
);

const LazyWelcomeGiftGate = lazy(() =>
  loadNamedModule(() => import('./features/entry/WelcomeGiftGate'), 'WelcomeGiftGate').catch((e) => {
    Logger.e('Welcome gift gate chunk failed to load', e);
    return { default: () => null };
  }),
);

function IncomingWatchPartySlot() {
  const auth = useAuth();
  if (AgentMode.demo || !auth.isReady || !auth.isCoupleUser || !auth.uid) return null;
  return (
    <Suspense fallback={null}>
      <LazyIncomingWatchPartyBanner />
    </Suspense>
  );
}

function WelcomeGiftSlot() {
  const auth = useAuth();
  if (auth.currentUser !== 'clairjassen' || !auth.uid) return null;
  if (auth.isAgentSession && !AgentMode.giftPreview) return null;
  if (!auth.isAgentSession && !auth.user) return null;
  return (
    <Suspense fallback={null}>
      <LazyWelcomeGiftGate />
    </Suspense>
  );
}

function AgentHudSlot() {
  const active = useValue(AgentMode.isActive);
  const show = useValue(AgentMode.showHud);
  if (!active || !show) return null;
  return (
    <Suspense fallback={null}>
      <LazyAgentHudOverlay />
    </Suspense>
  );
}

function RouteFallback() {
  const [stalled, setStalled] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setStalled(true), 4000);
    return () => window.clearTimeout(t);
  }, []);
  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: AppColors.inkDeep,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 14,
        padding: 24,
        textAlign: 'center',
      }}
      aria-busy="true"
    >
      <div style={{ fontSize: 14, color: AppColors.petalWhite, opacity: 0.85 }}>Opening Everglow…</div>
      {stalled && (
        <>
          <div style={{ fontSize: 12, color: AppColors.petalWhite, opacity: 0.65, maxWidth: 300 }}>
            This is taking a while. If nothing loads, reload the page.
          </div>
          <button
            type="button"
            className="bare-button"
            onClick={() => window.location.reload()}
            style={{
              padding: '10px 18px',
              borderRadius: 12,
              background: AppColors.deepRose,
              color: AppColors.petalWhite,
              fontWeight: 600,
            }}
          >
            Reload
          </button>
        </>
      )}
    </div>
  );
}

/** Computes a synchronous redirect for the current location. Agent-session
 * activation is reported back as `activateProfile` and performed in an
 * effect (enableAgentSession notifies subscribers; calling it during
 * render updates components mid-render). AgentMode.enable/RouteMemory.clear
 * still run here — idempotent and agent/demo-only. */
function computeGuardSync(
  pathname: string,
  search: string,
): { redirectTo: string | null; needsAuthWait: boolean; activateProfile: string | null } {
  const params = new URLSearchParams(search);
  const agentParam = params.get('agent') ?? params.get('demo');
  const jumpParam = params.get('jump') ?? params.get('to');
  let target: string | null = null;
  let activateProfile: string | null = null;

  if (agentParam != null) {
    const lower = agentParam.toLowerCase().trim();
    if (lower in AgentMode.routeAliases) {
      target = AgentMode.routeAliases[lower];
      const profile = lower === 'cinema' ? 'breyan' : 'khentsgdz';
      if (AgentMode.enable(profile)) activateProfile = profile;
      else target = null;
    } else {
      const profile = AgentMode.parseProfile(agentParam);
      if (AgentMode.enable(profile)) activateProfile = profile;
    }
  } else if (AgentMode.isActive.value && authService.currentUser == null) {
    activateProfile = AgentMode.activeProfile.value;
  }

  if (jumpParam && (AgentMode.canActivate || AgentMode.isActive.value)) {
    const trimmed = jumpParam.trim();
    const lower = trimmed.toLowerCase();
    const candidate = AgentMode.routeAliases[lower] ?? (trimmed.startsWith('/') ? trimmed : `/${trimmed}`);
    target = sanitizeInternalPath(candidate);
  }

  if (pathname === '/' && target != null && target !== '/') {
    return { redirectTo: agentJumpLocation(search, target), needsAuthWait: false, activateProfile };
  }

  const isPublic = pathname === '/' || AgentMode.isActive.value;
  if (!authService.isSessionLoaded) return { redirectTo: null, needsAuthWait: false, activateProfile };
  if (!AgentMode.isActive.value && !(pathname === '/' && authService.currentUser == null) && !authService.hasResolvedAuthState) {
    if (authService.hasOptimisticSession) {
      if (pathname === '/' && target == null) {
        const landing = startupLandingRedirect(pathname, true, true, authService.isCinemaOnlyUser);
        if (landing != null) {
          RouteMemory.clear();
          return { redirectTo: landing, needsAuthWait: false, activateProfile };
        }
      }
      if (authService.isCinemaOnlyUser) {
        const bounce = cinemaOnlyRedirect(pathname);
        if (bounce != null && bounce !== pathname) return { redirectTo: bounce, needsAuthWait: false, activateProfile };
      }
      return { redirectTo: null, needsAuthWait: false, activateProfile };
    }
    return { redirectTo: null, needsAuthWait: true, activateProfile };
  }
  const authed = authService.hasActiveSession;
  if (!authed && !isPublic) {
    return { redirectTo: `/?${new URLSearchParams({ from: pathname + search })}`, needsAuthWait: false, activateProfile };
  }
  if (pathname === '/' && !AgentMode.isActive.value && target == null) {
    const landing = startupLandingRedirect(pathname, authed, authService.currentUser != null, authService.isCinemaOnlyUser);
    if (landing != null) {
      RouteMemory.clear();
      return { redirectTo: landing, needsAuthWait: false, activateProfile };
    }
  }
  if (authed && authService.isCinemaOnlyUser && !AgentMode.isActive.value) {
    const bounce = cinemaOnlyRedirect(pathname);
    if (bounce != null && bounce !== pathname) return { redirectTo: bounce, needsAuthWait: false, activateProfile };
  }
  return { redirectTo: null, needsAuthWait: false, activateProfile };
}

function GuardedOutlet() {
  const location = useLocation();
  useAuth();
  const [, setReadyTick] = useState(0);
  const [authWaitTimedOut, setAuthWaitTimedOut] = useState(false);
  const { redirectTo, needsAuthWait, activateProfile } = computeGuardSync(location.pathname, location.search);

  // Agent-session activation notifies auth subscribers (incl. this
  // component via useAuth), so it must run in an effect, not during render.
  useEffect(() => {
    if (activateProfile != null) authService.enableAgentSession(activateProfile);
  }, [activateProfile]);

  useEffect(() => {
    if (!needsAuthWait) return;
    // Fresh wait episode: clear a previous episode's timeout so a later
    // deep link in this page session gets its own full wait window.
    setAuthWaitTimedOut(false);
    let alive = true;
    let timer = 0;
    // Cap the total wait: if the auth chunk never settles (hung import on
    // bad data), re-arming every ~500ms would strand Clair on "Opening
    // Everglow…" forever. After ~15s, stop waiting and route to the gateway
    // with the deep link preserved in `from` so sign-in returns her there.
    const startedAt = Date.now();
    const arm = () => {
      // waitForAuthReady races a 2.5s timeout: if it resolves by timeout
      // while auth is still pending, re-arm instead of leaving recovery to
      // a later auth notify() that may never come — the deep link would sit
      // on the fallback screen indefinitely.
      void authService.waitForAuthReady().then(() => {
        if (!alive) return;
        if (authService.hasResolvedAuthState) setReadyTick((t) => t + 1);
        else if (Date.now() - startedAt > 15_000) setAuthWaitTimedOut(true);
        else timer = window.setTimeout(arm, 500);
      });
    };
    arm();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [needsAuthWait]);

  if (authWaitTimedOut && needsAuthWait) {
    const from = location.pathname + location.search;
    return <Navigate to={`/?${new URLSearchParams({ from })}`} replace />;
  }
  if (redirectTo != null) return <Navigate to={redirectTo} replace />;
  if (needsAuthWait) return <RouteFallback />;
  return <Outlet />;
}

function RootLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    RouteMemory.clear();
  }, []);
  useEffect(() => {
    const checkSession = () => {
      if (
        location.pathname === '/' ||
        AgentMode.isActive.value ||
        !authService.hasResolvedAuthState ||
        authService.hasActiveSession
      ) {
        return;
      }
      void navigate(`/?${new URLSearchParams({ from: location.pathname + location.search })}`, { replace: true });
    };
    checkSession();
    const unsub = authService.subscribe(checkSession);
    return () => {
      unsub();
    };
  }, [location.pathname, location.search, navigate]);
  useEffect(() => {
    let timer: number | undefined;
    let active = true;
    let notifMod: typeof import('./core/services/notifications') | null = null;
    const maybeInit = () => {
      if (AgentMode.demo || !authService.isReady || !authService.isCoupleUser || timer != null) return;
      timer = window.setTimeout(() => {
        void import('./core/services/notifications')
          .then((m) => {
            if (!active) return;
            notifMod = m;
            m.notificationService.setForegroundHandler((n) => {
              const label = [n.title, n.body].filter(Boolean).join(' — ');
              showSnackBar(label, {
                duration: 4000,
                action: n.route ? { label: 'View', onPressed: () => navigate(n.route!) } : undefined,
              });
            });
            void m.notificationService.initialize();
          })
          .catch((e) => {
            // A failed chunk load must not wedge `timer` non-null forever —
            // maybeInit would never retry notifications this mount.
            Logger.e('Notifications chunk failed to load', e);
            timer = undefined;
          });
      }, 1500);
    };
    maybeInit();
    const unsubAuth = authService.subscribe(maybeInit);
    return () => {
      active = false;
      unsubAuth();
      if (timer != null) window.clearTimeout(timer);
      notifMod?.notificationService.setForegroundHandler(null);
    };
  }, [navigate]);
  useEffect(() => {
    let activeUid: string | null = null;
    let activeUsername: string | null = null;
    let presenceMod: typeof import('./core/services/presence') | null = null;
    let alive = true;

    const loadPresence = () =>
      presenceMod
        ? Promise.resolve(presenceMod)
        : import('./core/services/presence')
            .then((m) => {
              presenceMod = m;
              return m;
            })
            .catch((e) => {
              Logger.e('Presence chunk failed to load', e);
              return null;
            });

    const sync = () => {
      if (AgentMode.demo || !authService.isReady || !authService.isCoupleUser || !authService.uid || !authService.currentUser) {
        if (activeUid) {
          activeUid = null;
          activeUsername = null;
          if (presenceMod) void presenceMod.presenceService.stopHeartbeat();
        }
        return;
      }
      const uid = authService.uid;
      const username = authService.currentUser;
      if (uid === activeUid && username === activeUsername) return;
      activeUid = uid;
      activeUsername = username;
      if (!document.hidden) {
        void loadPresence().then((m) => {
          if (m && alive && activeUid === uid && !document.hidden) m.presenceService.startHeartbeat(uid, username);
        });
      }
    };

    const onVis = () => {
      if (!activeUid || !activeUsername) return;
      const uid = activeUid;
      const username = activeUsername;
      void loadPresence().then((m) => {
        if (!m || !alive || activeUid !== uid || authService.uid !== uid) return;
        if (document.hidden) void m.presenceService.setOffline(uid);
        else m.presenceService.startHeartbeat(uid, username);
      });
    };
    const onLeave = () => {
      if (activeUid && presenceMod) void presenceMod.presenceService.stopHeartbeat();
    };

    sync();
    const unsubAuth = authService.subscribe(sync);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onLeave);
    window.addEventListener('beforeunload', onLeave);
    return () => {
      alive = false;
      unsubAuth();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onLeave);
      window.removeEventListener('beforeunload', onLeave);
      if (activeUid && presenceMod) void presenceMod.presenceService.stopHeartbeat();
    };
  }, []);
  return (
    <>
      <RouteErrorBoundary
        resetKey={`${location.pathname}${location.search}${location.key ?? ''}`}
        onGoHome={() => {
          const home = !authService.hasActiveSession ? '/' : authService.isCinemaOnlyUser ? '/cinema' : '/dashboard';
          if (location.pathname === home) window.location.reload();
          else void navigate(home);
        }}
      >
        <Suspense fallback={<RouteFallback />}>
          <GuardedOutlet />
        </Suspense>
      </RouteErrorBoundary>
      <AppUpdatePrompt />
      <div
        style={{
          position: 'fixed',
          top: 'calc(var(--safe-top, env(safe-area-inset-top, 0px)) + 10px)',
          left: '50%',
          transform: 'translateX(-50%)',
          zIndex: 1350,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 8,
          width: 'min(92vw, 440px)',
          pointerEvents: 'none',
        }}
      >
        <ConnectivityBanner />
        <IncomingWatchPartySlot />
      </div>
      <AgentHudSlot />
      <DialogHost />
      <SnackBarHost />
      <WelcomeGiftSlot />
    </>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<RootLayout />}>
          <Route path="/" element={<LazyPages.GatewayPage />} />
          <Route path="/dashboard" element={<LazyPages.DashboardPage />} />
          <Route path="/wrapped" element={<LazyPages.WrappedPage />} />
          <Route path="/wrapped/2026" element={<LazyPages.WrappedPage />} />
          <Route path="/capsule" element={<LazyPages.CapsulePage />} />
          <Route path="/letterbox" element={<LazyPages.LetterboxArchivePage />} />
          <Route path="/desktop-app" element={<LazyPages.DesktopAppPage />} />
          <Route path="/cinema" element={<LazyPages.CinemaPage />} />
          <Route path="/cinema/video/:id" element={<LazyPages.VideoPlayerPage />} />
          <Route path="/watch-party" element={<LazyPages.WatchPartyPage />} />
          <Route path="/global-chat" element={<LazyPages.GlobalChatPage />} />
          <Route path="/anime" element={<LazyPages.AnimePage />} />
          <Route path="/manga" element={<LazyPages.MangaPage />} />
          <Route path="/manga/reader" element={<LazyPages.MangaReaderPage />} />
          <Route path="/manga/series/:slug" element={<LazyPages.MangaPage />} />
          <Route path="/manga/series/:slug/:chapterId" element={<LazyPages.MangaPage />} />
          <Route path="/manga/series/:slug/read/:chapterId" element={<LazyPages.MangaPage />} />
          <Route path="/books" element={<LazyPages.BooksPage />} />
          <Route path="/books/reader" element={<LazyPages.BookReaderPage />} />
          <Route path="/books/listen" element={<LazyPages.BookReaderPage startListening />} />
          <Route path="/books/detail" element={<LazyPages.BookDetailPage />} />
          <Route path="/books/list" element={<LazyPages.BookListPage />} />
          <Route path="/books/category" element={<LazyPages.BookListPage />} />
          <Route path="/books/categories" element={<LazyPages.BookCategoriesPage />} />
          <Route path="/our-books" element={<LazyPages.OurBooksPage />} />
          <Route path="/novels" element={<LazyPages.NovelsPage />} />
          <Route path="/novels/detail" element={<LazyPages.NovelDetailPage />} />
          <Route path="/novels/reader" element={<LazyPages.NovelReaderPage />} />
          <Route path="/sanctuary" element={<LazyPages.SanctuaryPage />} />
          <Route path="/gallery" element={<LazyPages.GalleryPage />} />
          <Route path="/journal" element={<LazyPages.JournalPage />} />
          <Route path="/tonight" element={<LazyPages.TonightPage />} />
          <Route path="/calendar" element={<LazyPages.CalendarPage />} />
          <Route path="/garden" element={<LazyPages.GardenPage />} />
          <Route path="/starlight" element={<LazyPages.StarlightPage />} />
          <Route path="/bucket-list" element={<LazyPages.BucketListPage />} />
          <Route path="/money" element={<LazyPages.MoneyPage />} />
          <Route path="/subs" element={<LazyPages.SubsPage />} />
          <Route path="/canvas" element={<LazyPages.CanvasPage />} />
          <Route path="/trips" element={<LazyPages.TripListPage />} />
          <Route path="/trips/:id" element={<LazyPages.TripDetailPage />} />
          <Route path="/jukebox" element={<LazyPages.JukeboxPage />} />
          <Route path="/spotify/callback" element={<LazyPages.SpotifyCallbackPage />} />
          <Route path="/academy" element={<LazyPages.AcademyHubPage />} />
          <Route path="/academy/solo" element={<LazyPages.SoloStudyPage />} />
          <Route path="/academy/match" element={<LazyPages.GameBoardPage />} />
          <Route path="/academy/podium" element={<LazyPages.PodiumPage />} />
          <Route path="/motchi" element={<LazyPages.MotchiPage />} />
          <Route path="/motchi-preferences" element={<LazyPages.MotchiPreferencesPage />} />
          <Route path="/motchi-minis" element={<LazyPages.MotchiMinisPage />} />
          <Route path="/motchi-today" element={<LazyPages.MotchiTodayPage />} />
          <Route path="/motchi-trivia" element={<LazyPages.MemoryTriviaPage />} />
          <Route path="/motchi-memory" element={<LazyPages.MemoryBookPage />} />
          <Route path="/study" element={<LazyPages.StudyPage />} />
          <Route path="/play-zone" element={<LazyPages.PlayZoneHubPage />} />
          <Route path="/play-zone/tt" element={<LazyPages.TableTennisPage />} />
          <Route path="/play-zone/tt/lobby" element={<LazyPages.TTLobbyPage />} />
          <Route path="/play-zone/scribble" element={<LazyPages.ScribblePage />} />
          <Route path="/play-zone/chess" element={<LazyPages.ChessPage />} />
          <Route path="*" element={<LazyPages.ErrorPage />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
