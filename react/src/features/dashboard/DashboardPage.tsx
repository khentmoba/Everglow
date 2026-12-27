// Everglow Dashboard — intimate night-sanctuary home for Khent & Clair.
import { Component, lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useRememberedScroll } from '../../core/router/scrollMemory';
import { loadNamedModule } from '../../core/router/routeChunks';
import { useAuth } from '../../core/services/auth';
import { Logger } from '../../core/system/logger';
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppBreakpoint, AppRadius, AppSpacing, responsive } from '../../core/theme/layout';
import { Align, insetBorder, letterSpacing, linear, shadowLayer } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { useInstantSource } from '../../core/utils/liveSource';
import { CircularProgress } from '../../shared/widgets/CircularProgress';
import { EverglowBackground, type RadialGlow } from '../../shared/widgets/EverglowBackground';
import { Icon } from '../../shared/widgets/Icon';
import { DailyBloom } from '../daily_bloom/DailyBloom';
import { gardenStore } from '../daily_bloom/gardenService';
import { guardianService } from '../guardian/guardianService';
import { moodController } from '../heartbeat/moodService';
import { XpProgressSection } from '../xp/XpProgressSection';
import { AnniversaryMetrics } from './AnniversaryMetrics';
import { DashboardJumpBar } from './DashboardJumpBar';
import { DASHBOARD_ZONE_BY_ID, ZONE_HEADER_RESERVE_PX, togetherIntrinsicHeight, useDashboardZones, type DashboardZoneId } from './dashboardZones';
import { DashboardLoadVeil, DashboardLoadVeilControl } from './DashboardLoadVeil';
import { BreathingEmblem, DashboardAmbience, PulseHeart, ShimmerTitle } from './DashboardMotion';

// Route through loadNamedModule (same reload-once chunk recovery as routed
// pages): a deploy while Clair's tab is open must not strand the dashboard
// on a 404'd chunk — it reloads once and picks up the fresh build.
const LazyDashboardLowerZones = lazy(() =>
  loadNamedModule(() => import('./DashboardLowerZones'), 'DashboardLowerZones'),
);

/**
 * A failed lower-zones chunk (deploy window, flaky network) used to bubble
 * to the root RouteErrorBoundary and blank Clair's whole home screen, even
 * though only the below-fold zones were affected. Contain it here (shared
 * shape: core/router/LazyTabBoundary.tsx): the error block keeps the
 * placeholder height so scroll position holds.
 */
class LowerZonesBoundary extends Component<
  { children: ReactNode; height: number },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    Logger.e('[Dashboard] lower zones failed to load', error);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return <LazyTabBoundaryFallback height={this.props.height} />;
  }
}

function LazyTabBoundaryFallback({ height }: { height: number }) {
  return (
    <div
      role="alert"
      style={{
        minHeight: height,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        padding: 24,
        textAlign: 'center',
      }}
    >
      <div style={{ fontSize: 16, fontWeight: 700, color: AppColors.petalWhite }}>
        The lower garden didn't load
      </div>
      <div style={{ fontSize: 13.5, color: withAlpha(AppColors.petalWhite, 0.78), maxWidth: 300 }}>
        Your home screen above is fine — this is just the part below.
      </div>
      <button
        type="button"
        className="bare-button"
        onClick={() => window.location.reload()}
        style={{
          padding: '9px 16px',
          borderRadius: 12,
          background: AppColors.deepRose,
          color: AppColors.petalWhite,
          fontWeight: 600,
        }}
      >
        Try again
      </button>
    </div>
  );
}

/**
 * The lower zones pull in Firestore, the jukebox, the manga shelf and the
 * starlight canvas. None of it is visible on first paint, so it mounts only
 * once the placeholder nears the viewport, and right away if a jump-bar pill
 * asks for a zone that lives down there. No idle-timer mount: staying in the
 * Today zone must not pay for lower-zone polls and listeners.
 */
function DeferredLowerZones({
  width,
  registerZone,
  forceMount,
}: {
  width: number;
  registerZone: (id: DashboardZoneId, el: HTMLDivElement | null) => void;
  forceMount: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    if (mounted) return;
    if (forceMount) {
      setMounted(true);
      return;
    }
    const host = hostRef.current;
    if (!host || typeof IntersectionObserver === 'undefined') {
      setMounted(true);
      return;
    }
    let done = false;
    const mount = () => {
      if (done) return;
      done = true;
      setMounted(true);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) mount();
      },
      { rootMargin: '240px 0px' },
    );
    observer.observe(host);
    return () => {
      observer.disconnect();
    };
  }, [mounted, forceMount]);

  // Sum the per-zone intrinsic estimates (the same numbers the zone
  // sections reserve via containIntrinsicSize / DeferredZoneChildren).
  // Covered sections (together, world) reserve their full section —
  // header included — inside containIntrinsicSize, so only the
  // non-contained zone-play adds its ~113px header on top.
  const placeholderHeight =
    togetherIntrinsicHeight(width) +
    DASHBOARD_ZONE_BY_ID['zone-world'].minHeight +
    ZONE_HEADER_RESERVE_PX +
    DASHBOARD_ZONE_BY_ID['zone-play'].minHeight;

  return (
    <div ref={hostRef}>
      {mounted ? (
        <LowerZonesBoundary height={placeholderHeight}>
          <Suspense fallback={<div style={{ minHeight: placeholderHeight }} />}>
            <LazyDashboardLowerZones width={width} registerZone={registerZone} />
          </Suspense>
        </LowerZonesBoundary>
      ) : (
        <div style={{ minHeight: placeholderHeight }} aria-hidden />
      )}
    </div>
  );
}

import { DashboardOverlays, kTopActionsReserveCss } from './DashboardOverlays';
import { DashboardPair, DashboardZoneHeader } from './DashboardZoneHeader';
import { DASHBOARD_SNAPSHOT_KEYS, sharedDashboardSource } from './dashboardLive';
import { warmDashboardResources } from './dashboardWarmup';
import { LetterboxView } from './LetterboxView';
import { letterboxService } from './letterboxService';
import { OnThisDayCard } from './OnThisDayCard';
import { QuickActionTile, type QuickAction } from './QuickActionTile';
import { TonightCard } from './TonightCard';
import { UpcomingCountdowns } from './UpcomingCountdowns';
import { WrappedDashboardCard } from '../wrapped/WrappedDashboardCard';

/**
 * Below-fold Today sections mount only once they enter the scroller viewport,
 * matching the lower zones' deferral. The placeholder keeps the section's
 * measured height so the scroller and jump-bar offsets stay stable; the
 * observer is rooted on the scroller so the section mounts at the fold.
 */
function DeferredTodaySection({
  minHeight,
  scrollRef,
  forceMount,
  children,
}: {
  minHeight: number;
  scrollRef: RefObject<HTMLDivElement | null>;
  forceMount: boolean;
  children: ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    if (mounted) return;
    if (forceMount) {
      setMounted(true);
      return;
    }
    const host = hostRef.current;
    const root = scrollRef.current;
    if (!host || !root || typeof IntersectionObserver === 'undefined') {
      setMounted(true);
      return;
    }
    if (host.getBoundingClientRect().bottom < 0) {
      setMounted(true);
      return;
    }
    let done = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (done) return;
        if (!entries.some((e) => e.isIntersecting || e.boundingClientRect.bottom < 0)) return;
        done = true;
        setMounted(true);
        observer.disconnect();
      },
      { root },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, [mounted, scrollRef, forceMount]);

  return <div ref={hostRef}>{mounted ? children : <div style={{ minHeight }} aria-hidden />}</div>;
}

const DASHBOARD_GLOWS: RadialGlow[] = [
  { color: AppColors.deepRose, alignment: [-0.7, -0.85], size: 0.9, opacity: 0.16 },
  { color: AppColors.softLavender, alignment: [0.85, 0.95], size: 0.8, opacity: 0.11 },
  { color: AppColors.auroraGold, alignment: [0.1, 0.4], size: 0.65, opacity: 0.06 },
];

const PRIMARY_QUICK_ACTIONS: QuickAction[] = [
  { label: 'Cinema', icon: 'movie', route: '/cinema', hue: AppColors.cinemaRed },
  { label: 'Sanctuary', icon: 'chat_bubble', route: '/sanctuary', hue: AppColors.auroraRose },
  { label: 'Gallery', icon: 'photo_library', route: '/gallery', hue: AppColors.roseQuartz },
  { label: 'Motchi', icon: 'auto_awesome', route: '/motchi', hue: AppColors.auroraGold },
  { label: 'Letterbox', icon: 'mail_outline', route: '/letterbox', hue: AppColors.blushGold },
  { label: 'Calendar', icon: 'calendar_month', route: '/calendar', hue: AppColors.warmAmber },
  { label: 'Tonight', icon: 'nightlife', route: '/tonight', hue: AppColors.auroraRose },
  { label: 'Journal', icon: 'menu_book', route: '/journal', hue: AppColors.softLavender },
];

const MORE_QUICK_ACTIONS: QuickAction[] = [
  { label: 'Canvas', icon: 'brush', route: '/canvas', hue: AppColors.softLavender },
  { label: 'Starlight', icon: 'auto_awesome_mosaic', route: '/starlight', hue: AppColors.auroraLilac },
  { label: 'Bucket List', icon: 'card_travel', route: '/bucket-list', hue: AppColors.auroraTeal },
  { label: 'Trip Kit', icon: 'luggage', route: '/trips', hue: AppColors.warmAmber },
  { label: 'Money', icon: 'savings', route: '/money', hue: AppColors.auroraGold },
  { label: 'Subs', icon: 'subscriptions', route: '/subs', hue: AppColors.warmAmber },
  { label: 'Novels', icon: 'local_library', route: '/novels', hue: AppColors.auroraLilac },
  { label: 'Desktop App', icon: 'desktop_windows', route: '/desktop-app', hue: AppColors.blushGold },
];

export function DashboardPage() {
  const auth = useAuth();
  const { width } = useViewport();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showLoadVeil, setShowLoadVeil] = useState(() => DashboardLoadVeilControl.consumePasscodeLoaderRequest());
  useRememberedScroll('dashboard', scrollRef, auth.isReady, { persist: false });
  const { activeZone, registerZone, jumpTo } = useDashboardZones(scrollRef, auth.isReady);
  const [lowerZonesRequested, setLowerZonesRequested] = useState(false);
  // Keyboard users tab through the whole Today zone: mount deferred sections
  // on the first Tab so no link is skipped from the tab order.
  const [keyboardNav, setKeyboardNav] = useState(false);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') setKeyboardNav(true);
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);
  const jump = useCallback(
    (id: DashboardZoneId) => {
      if (id !== 'zone-today') setLowerZonesRequested(true);
      jumpTo(id);
    },
    [jumpTo],
  );

  const dismissLoadVeil = useCallback(() => setShowLoadVeil(false), []);
  const heroRef = useRef<HTMLDivElement>(null);
  const [heroOffscreen, setHeroOffscreen] = useState(false);

  useEffect(() => {
    const el = heroRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => setHeroOffscreen(!(entries[0]?.isIntersecting ?? true)),
      { threshold: 0 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [auth.isReady]);

  useEffect(() => {
    if (!showLoadVeil) return;
    const failSafe = window.setTimeout(() => setShowLoadVeil(false), 10_000);
    return () => window.clearTimeout(failSafe);
  }, [showLoadVeil]);

  useEffect(() => {
    if (!auth.isReady) return;
    warmDashboardResources();
    const t = window.setTimeout(() => void guardianService.initialize(), 600);
    const user = auth.currentUser;
    if (user) {
      void moodController.checkTodayStatus(user);
    }
    return () => clearTimeout(t);
  }, [auth.isReady, auth.currentUser]);

  // dashboard_screen.dart `_syncGarden`: count today's visit 1.5s after the
  // uid arrives. Kept here (not inside the deferred garden card) so opening
  // Home without scrolling still advances the streak and daily XP.
  useEffect(() => {
    if (!auth.uid) return;
    const timer = window.setTimeout(() => void gardenStore.recordInteraction(), 1500);
    return () => window.clearTimeout(timer);
  }, [auth.uid]);

  if (!auth.isReady) {
    return (
      <div style={{ position: 'fixed', inset: 0 }}>
        <EverglowBackground baseColor={AppColors.inkDeep} />
        <div style={{ position: 'relative', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <CircularProgress size={24} strokeWidth={2} color={AppColors.deepRose} />
        </div>
      </div>
    );
  }

  const contentMaxWidth = responsive(width, { mobile: 600, tablet: 860, desktop: 1020 });
  const hPad = AppSpacing.pageH(width);
  const isWide = width >= AppBreakpoint.mobile;
  const todayZone = DASHBOARD_ZONE_BY_ID['zone-today'];

  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden' }}>
      <EverglowBackground baseColor={AppColors.inkDeep} glows={DASHBOARD_GLOWS} />
      <DashboardAmbience scrollRef={scrollRef} />

      <div
        ref={scrollRef}
        className="no-scrollbar"
        // Scroll position is managed by useRememberedScroll's restore loop;
        // browser scroll anchoring would fight it by shifting scrollTop when
        // deferred zones above the viewport mount and grow the page.
        style={{ position: 'relative', height: '100%', overflowY: 'auto', overflowX: 'hidden', overflowAnchor: 'none' }}
      >
        <div
          style={{
            margin: '0 auto',
            width: '100%',
            maxWidth: contentMaxWidth,
            paddingLeft: 'var(--safe-left, env(safe-area-inset-left, 0px))',
            paddingRight: 'var(--safe-right, env(safe-area-inset-right, 0px))',
          }}
        >
          {/* Hero Sanctuary + Anniversary Timepiece (side-by-side on tablet, compact stack on phone) */}
          <div
            ref={heroRef}
            className={heroOffscreen ? 'eg-hero-paused' : undefined}
            style={{ padding: `${kTopActionsReserveCss} ${hPad}px 0` }}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: isWide ? 'minmax(0, 1fr) minmax(0, 1.15fr)' : 'minmax(0, 1fr)',
                gap: isWide ? 20 : 14,
                alignItems: 'center',
              }}
            >
              <DashboardHeader width={width} isWide={isWide} />
              <AnniversaryMetrics />
            </div>
          </div>

          {/* Slim Level & XP Ribbon */}
          <div style={{ padding: `12px ${hPad}px 0` }}>
            <XpProgressSection uid={auth.uid} />
          </div>

          {/* Seasonal 2026 Wrapped Card (couple-only) */}
          <div style={{ padding: `14px ${hPad}px 0` }}>
            <WrappedDashboardCard />
          </div>

          {/* Quick Spaces Grid */}
          <div style={{ padding: `16px ${hPad}px 0` }}>
            <QuickActionsSection width={width} />
          </div>

          {/* Zone Navigation Rail */}
          <div style={{ padding: `16px ${hPad}px 0` }}>
            <DashboardJumpBar onJump={jump} activeZone={activeZone} />
          </div>

          {/* Zone 1: Alive today */}
          <div ref={(el) => registerZone('zone-today', el)} data-zone-id="zone-today" />
          <DashboardZoneHeader
            title={todayZone.title}
            subtitle={todayZone.subtitle}
            icon={todayZone.headerIcon}
            hue={todayZone.hue}
          />
          <OnThisDayCard />
          <div style={{ padding: `0 ${hPad}px` }}>
            <TonightCard />
          </div>
          <div style={{ height: 14 }} />
          <DeferredTodaySection minHeight={isWide ? 256 : 525} scrollRef={scrollRef} forceMount={keyboardNav}>
            <DashboardPair left={<UpcomingCountdowns />} right={<LetterboxView />} />
          </DeferredTodaySection>
          <div style={{ height: 14 }} />
          <DeferredTodaySection minHeight={auth.isCoupleUser ? 531 : 489} scrollRef={scrollRef} forceMount={keyboardNav}>
            <DailyBloom />
          </DeferredTodaySection>

          <DeferredLowerZones width={width} registerZone={registerZone} forceMount={lowerZonesRequested} />

          <div style={{ height: 'calc(116px + var(--safe-bottom, env(safe-area-inset-bottom, 0px)))' }} />
        </div>
      </div>

      <DashboardOverlays />
      <DashboardLoadVeil visible={showLoadVeil} onSkip={dismissLoadVeil} onComplete={dismissLoadVeil} />
    </div>
  );
}

function greetingFor(username: string | null, hour: number): string {
  const name = username === 'clairjassen' ? 'Clair' : username === 'khentsgdz' ? 'Khent' : null;
  if (name == null) return 'welcome home';
  if (hour >= 5 && hour < 12) return `good morning, ${name}`;
  if (hour >= 12 && hour < 18) return `good afternoon, ${name}`;
  if (hour >= 18 && hour < 22) return `good evening, ${name}`;
  return `still up, ${name}?`;
}

function DashboardHeader({ width, isWide }: { width: number; isWide: boolean }) {
  const auth = useAuth();
  const titleSize = width < 380 ? 34 : isWide ? 44 : 40;
  const greeting = greetingFor(auth.currentUser, new Date().getHours());
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: isWide ? 'column' : 'row',
        alignItems: 'center',
        justifyContent: isWide ? 'center' : 'flex-start',
        gap: isWide ? 10 : 14,
        padding: isWide ? '8px 6px' : '4px 2px',
        textAlign: isWide ? 'center' : 'left',
      }}
    >
      <BreathingEmblem>
        <div style={{ position: 'relative', width: isWide ? 84 : 70, height: isWide ? 84 : 70, flexShrink: 0 }}>
          <div
            style={shadowLayer({ color: withAlpha(AppColors.deepRose, 0.28), blur: 26, spread: -4 }, { circle: true })}
            aria-hidden
          />
          <div
            style={{
              position: 'relative',
              width: '100%',
              height: '100%',
              borderRadius: '50%',
              background: linear(
                [withAlpha(AppColors.moonlight, 0.2), withAlpha(AppColors.deepRose, 0.14), withAlpha(AppColors.inkDeep, 0.9)],
                { begin: Align.topLeft, end: Align.bottomRight, stops: [0, 0.55, 1] },
              ),
              ...insetBorder(withAlpha(AppColors.blushGold, 0.35), 1.2),
              padding: 7,
            }}
          >
            <img
              src="/images/logo.webp"
              alt="Everglow"
              fetchPriority="high"
              decoding="async"
              style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover', display: 'block' }}
            />
          </div>
        </div>
      </BreathingEmblem>

      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: isWide ? 'center' : 'flex-start',
          minWidth: 0,
        }}
      >
        <span
          style={{
            ...AppTypography.handwrittenBody,
            fontSize: 21,
            color: withAlpha(AppColors.blushGold, 0.94),
            lineHeight: 1.05,
            letterSpacing: 0.2,
          }}
        >
          {greeting}
        </span>
        <ShimmerTitle>
          <span
            style={{
              ...AppTypography.cormorantBlack,
              fontSize: titleSize,
              lineHeight: 1.02,
              letterSpacing: -0.6,
              display: 'block',
              textShadow: `0 0 18px ${withAlpha(AppColors.deepRose, 0.22)}`,
            }}
          >
            Forever In Bloom
          </span>
        </ShimmerTitle>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 6 }}>
          <PulseHeart>
            <Icon name="favorite" size={12} color={AppColors.auroraRose} />
          </PulseHeart>
          <span
            style={{
              ...AppTypography.outfitWhite,
              fontSize: 11.5,
              color: withAlpha(AppColors.petalWhite, 0.68),
              fontWeight: 500,
              ...letterSpacing(1.4),
            }}
          >
            since February 14, 2026
          </span>
        </div>
      </div>
    </div>
  );
}

function QuickActionsSection({ width }: { width: number }) {
  const me = useAuth().currentUser ?? 'none';
  const bp = AppBreakpoint.of(width);
  const columns = bp === 'mobile' ? 4 : 8;
  const [showMore, setShowMore] = useState(false);
  const [unreadRetryKey, setUnreadRetryKey] = useState(0);
  const [unreadStreamFailed, setUnreadStreamFailed] = useState(false);
  // Badge from the dedicated unread query, not the 10-note preview: the
  // preview is oldest-first, so it undercounts once >10 letters are unread.
  // onError + retryKey: a dead stream must not silently leave a stale badge
  // on screen forever (finding 5) — surface "couldn't refresh" and retry.
  const unreadLetters = useInstantSource(
    DASHBOARD_SNAPSHOT_KEYS.letterboxUnread(me),
    () => sharedDashboardSource(DASHBOARD_SNAPSHOT_KEYS.letterboxUnread(me), () => letterboxService.unreadCount()),
    [unreadRetryKey],
    0,
    () => setUnreadStreamFailed(true),
  );
  // Clear the failure flag when a fresh count lands.
  useEffect(() => {
    setUnreadStreamFailed(false);
  }, [unreadLetters]);
  const visibleActions = showMore ? [...PRIMARY_QUICK_ACTIONS, ...MORE_QUICK_ACTIONS] : PRIMARY_QUICK_ACTIONS;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
        <span style={{ ...AppTypography.cormorantBoldWhite, fontSize: 19, lineHeight: 1 }}>Quick Access</span>
        <button
          type="button"
          className="bare-button"
          aria-expanded={showMore}
          onClick={() => setShowMore((open) => !open)}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            minHeight: 44,
            padding: '10px 14px',
            borderRadius: AppRadius.full,
            background: withAlpha(AppColors.moonlight, 0.06),
            ...insetBorder(withAlpha(AppColors.blushGold, 0.24), 1),
            ...AppTypography.outfitBold,
            fontSize: 11,
            color: withAlpha(AppColors.blushGold, 0.92),
          }}
        >
          <span>{showMore ? 'Show less' : `More spaces (${MORE_QUICK_ACTIONS.length})`}</span>
          <Icon name={showMore ? 'expand_less' : 'expand_more'} size={15} color={AppColors.blushGold} />
        </button>
      </div>

      {unreadStreamFailed && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <span style={{ fontSize: 12, color: withAlpha(AppColors.petalWhite, 0.8), flex: 1 }}>Couldn't refresh unread letters.</span>
          <button
            type="button"
            className="bare-button"
            onClick={() => {
              setUnreadStreamFailed(false);
              setUnreadRetryKey((k) => k + 1);
            }}
            style={{ minHeight: 44, padding: '6px 14px', borderRadius: 999, background: withAlpha(AppColors.blushGold, 0.16), color: AppColors.petalWhite, ...AppTypography.outfitBold, fontSize: 12 }}
          >
            Retry
          </button>
        </div>
      )}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gap: 8,
        }}
      >
        {visibleActions.map((action) => (
          <QuickActionTile key={action.route} action={action} badge={action.route === '/letterbox' ? unreadLetters : 0} />
        ))}
      </div>
    </div>
  );
}
