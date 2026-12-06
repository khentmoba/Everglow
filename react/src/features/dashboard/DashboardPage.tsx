// Everglow Dashboard — intimate night-sanctuary home for Khent & Clair.
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { scheduleIdleMediaPrefetch } from '../../core/router/routeChunks';
import { useRememberedScroll } from '../../core/router/scrollMemory';
import { useAuth } from '../../core/services/auth';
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
import { guardianService } from '../guardian/guardianService';
import { moodController } from '../heartbeat/moodService';
import { XpProgressSection } from '../xp/XpProgressSection';
import { AnniversaryMetrics } from './AnniversaryMetrics';
import { DashboardJumpBar } from './DashboardJumpBar';
import { DashboardLoadVeil, DashboardLoadVeilControl } from './DashboardLoadVeil';
import { BreathingEmblem, DashboardAmbience, PulseHeart, ShimmerTitle } from './DashboardMotion';

const LazyDashboardLowerZones = lazy(() =>
  import('./DashboardLowerZones').then((m) => ({ default: m.DashboardLowerZones })),
);
import { DashboardOverlays, kTopActionsReserveCss } from './DashboardOverlays';
import { DashboardPair, DashboardZoneHeader } from './DashboardZoneHeader';
import { sharedDashboardSource, warmDashboardResources } from './dashboardWarmup';
import { LetterboxView } from './LetterboxView';
import { isNoteUnlocked, letterboxService } from './letterboxService';
import { OnThisDayCard } from './OnThisDayCard';
import { QuickActionTile, type QuickAction } from './QuickActionTile';
import { TonightCard } from './TonightCard';
import { UpcomingCountdowns } from './UpcomingCountdowns';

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
  { label: 'Desktop App', icon: 'desktop_windows', route: '/desktop-app', hue: AppColors.blushGold },
];

export function DashboardPage() {
  const auth = useAuth();
  const { width } = useViewport();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [showLoadVeil, setShowLoadVeil] = useState(() => DashboardLoadVeilControl.consumePasscodeLoaderRequest());
  const [requestedZone, setRequestedZone] = useState<string | null>(null);
  const [activeZone, setActiveZone] = useState<string>('zone-today');
  const zoneRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const zoneObserverRef = useRef<IntersectionObserver | null>(null);
  const pendingJumpRef = useRef<string | null>(null);
  useRememberedScroll('dashboard', scrollRef, auth.isReady, { persist: false });

  const registerZone = useCallback((id: string, el: HTMLDivElement | null) => {
    const prev = zoneRefs.current[id];
    if (prev && prev !== el) {
      zoneObserverRef.current?.unobserve(prev);
    }
    zoneRefs.current[id] = el;
    if (el) {
      el.setAttribute('data-zone-id', id);
      zoneObserverRef.current?.observe(el);
      if (pendingJumpRef.current === id) {
        pendingJumpRef.current = null;
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }, []);

  // Track which zone is currently in view to highlight the jump bar.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || typeof IntersectionObserver === 'undefined') return;
    const ids = ['zone-today', 'zone-together', 'zone-world', 'zone-play'];
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const id = entry.target.getAttribute('data-zone-id');
            if (id) setActiveZone(id);
          }
        }
      },
      { root: scroller, rootMargin: '-25% 0px -65% 0px' },
    );
    zoneObserverRef.current = observer;
    for (const id of ids) {
      const node = zoneRefs.current[id];
      if (node) {
        node.setAttribute('data-zone-id', id);
        observer.observe(node);
      }
    }
    return () => {
      if (zoneObserverRef.current === observer) zoneObserverRef.current = null;
      observer.disconnect();
    };
  }, [auth.isReady]);

  const dismissLoadVeil = useCallback(() => setShowLoadVeil(false), []);

  useEffect(() => {
    if (!showLoadVeil) return;
    const failSafe = window.setTimeout(() => setShowLoadVeil(false), 10_000);
    return () => window.clearTimeout(failSafe);
  }, [showLoadVeil]);

  useEffect(() => {
    if (!auth.isReady) return;
    warmDashboardResources();
    scheduleIdleMediaPrefetch();
    const t = window.setTimeout(() => void guardianService.initialize(), 600);
    const user = auth.currentUser;
    if (user) {
      void moodController.checkTodayStatus(user);
    }
    return () => clearTimeout(t);
  }, [auth.isReady, auth.currentUser]);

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

  const jumpTo = (id: string) => {
    setRequestedZone(id);
    setActiveZone(id);
    const el = zoneRefs.current[id];
    if (el) {
      pendingJumpRef.current = null;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    pendingJumpRef.current = id;
  };

  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden' }}>
      <EverglowBackground baseColor={AppColors.inkDeep} glows={DASHBOARD_GLOWS} />
      <DashboardAmbience scrollRef={scrollRef} />

      <div
        ref={scrollRef}
        className="no-scrollbar"
        style={{ position: 'relative', height: '100%', overflowY: 'auto', overflowX: 'hidden' }}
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
          <div style={{ padding: `${kTopActionsReserveCss} ${hPad}px 0` }}>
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

          {/* Quick Spaces Grid */}
          <div style={{ padding: `16px ${hPad}px 0` }}>
            <QuickActionsSection width={width} />
          </div>

          {/* Zone Navigation Rail */}
          <div style={{ padding: `16px ${hPad}px 0` }}>
            <DashboardJumpBar onJump={jumpTo} activeZone={activeZone} />
          </div>

          {/* Zone 1: Alive today */}
          <div ref={(el) => registerZone('zone-today', el)} data-zone-id="zone-today" />
          <DashboardZoneHeader
            title="Alive today"
            subtitle="memories, dates & letters waiting for you"
            icon="wb_twilight"
            hue={AppColors.auroraGold}
          />
          <OnThisDayCard />
          <div style={{ padding: `0 ${hPad}px` }}>
            <TonightCard />
          </div>
          <div style={{ height: 14 }} />
          <DashboardPair left={<UpcomingCountdowns />} right={<LetterboxView />} />
          <div style={{ height: 14 }} />
          <DailyBloom />

          <Suspense fallback={<div style={{ minHeight: 1840 }} />}>
            <LazyDashboardLowerZones
              width={width}
              registerZone={registerZone}
              scrollRoot={scrollRef}
              requestedZone={requestedZone}
              eagerMount
            />
          </Suspense>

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
              src="/images/logo.jpg"
              alt="Everglow"
              fetchPriority="high"
              decoding="sync"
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
  const bp = AppBreakpoint.of(width);
  const columns = bp === 'mobile' ? 4 : 8;
  const [showMore, setShowMore] = useState(false);
  const letters = useInstantSource(
    'dash:letterbox:10',
    () => sharedDashboardSource('dash:letterbox:10', () => letterboxService.notesPreview(10)),
    [],
    letterboxService.cachedNotes,
  );
  const unreadLetters = letters.filter((n) => isNoteUnlocked(n) && !n.isRead).length;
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
            padding: '5px 11px',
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
