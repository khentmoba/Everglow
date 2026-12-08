// Lower dashboard zones: Just Us, Places & Keepsakes, and Sound & Screen.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AgentMode } from '../../core/agent/agentMode';
import { useAuth } from '../../core/services/auth';
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppBreakpoint, AppRadius, AppSpacing } from '../../core/theme/layout';
import { linear } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { RandomizerCard } from '../date_randomizer/RandomizerCard';
import { ArtistShowdownCard, JukeboxWidget, MusicStatsSection } from '../jukebox/JukeboxCards';
import { LovedTracksCard, OnThisDayMusicCard } from '../jukebox/JukeboxInsightsCards';
import { prefetchMusicData } from '../jukebox/jukeboxService';
import { StarlightJarWidget } from '../starlight_jar/StarlightJarWidget';
import { WatchPartyCard } from '../watch_party/WatchPartyCard';
import { CalendarPreview } from './CalendarPreview';
import { DASHBOARD_ZONE_BY_ID, type DashboardZoneId } from './dashboardZones';
import { DashboardPair, DashboardZoneHeader } from './DashboardZoneHeader';
import { GalleryPreview } from './GalleryPreview';
import { KeepsakesCluster } from './KeepsakesCluster';
import {
  AnimePreview,
  BooksPreview,
  CinemaPreview,
  CurrentlyWatchingPreview,
  MangaPreview,
  WatchListsProvider,
} from './MediaShelves';
import { AcademyPortalCard, PlayZonePortalCard } from './PortalCards';
import { TimelineView } from './TimelineView';

type MusicArchiveTab = 'capsule' | 'loved';

const MUSIC_ARCHIVE_TABS: Array<{ id: MusicArchiveTab; label: string; icon: string }> = [
  { id: 'capsule', label: 'On This Day', icon: 'history' },
  { id: 'loved', label: 'Loved Tracks', icon: 'favorite' },
];

/**
 * Mounts a zone's widgets only once the zone nears the viewport, and keeps
 * them mounted after that. Previously the whole lower-zones chunk mounted
 * at once: every subscription and image download in all three zones started
 * together when Clair merely neared the first one. The placeholder holds
 * the zone's estimated height so the scroller doesn't jump when it fills in.
 */
function DeferredZoneChildren({ minHeight, children }: { minHeight: number; children: ReactNode }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    if (mounted) return;
    const host = hostRef.current;
    if (!host || typeof IntersectionObserver === 'undefined') {
      setMounted(true);
      return;
    }
    // Already scrolled past (e.g. scroll restoration landing deep in the
    // page): the placeholder will never intersect, so mount right away —
    // its content exists above the viewport exactly as before deferral.
    if (host.getBoundingClientRect().bottom < 0) {
      setMounted(true);
      return;
    }
    let done = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (done) return;
        // Intersecting now, or scrolled past during a jump/restore between
        // observer deliveries: either way the zone should be mounted.
        if (!entries.some((e) => e.isIntersecting || e.boundingClientRect.bottom < 0)) return;
        done = true;
        setMounted(true);
        observer.disconnect();
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, [mounted]);

  return <div ref={hostRef}>{mounted ? children : <div style={{ minHeight }} aria-hidden />}</div>;
}

function DashboardZoneSection({
  id,
  registerZone,
  children,
}: {
  id: DashboardZoneId;
  registerZone: (id: DashboardZoneId, el: HTMLDivElement | null) => void;
  children: ReactNode;
}) {
  const zone = DASHBOARD_ZONE_BY_ID[id];
  const { width } = useViewport();
  // The Together pair stacks on phones (Timeline ~452px + jar ~350px +
  // headers), so the 420px placeholder badly underestimates its real height
  // and the scroller jumps as it renders. Use a per-breakpoint estimate;
  // `auto` still takes over with the real size once rendered at this width.
  const intrinsicHeight =
    id === 'zone-together' ? (width >= AppBreakpoint.mobile ? 640 : 1050) : zone.minHeight;
  // containIntrinsicSize estimates the whole section (header included) at
  // intrinsicHeight, so a contained zone's placeholder reserves only the
  // remainder below the header (~113px: 36 top pad + ~50 title/subtitle row
  // + 13 divider + 14 bottom pad in DashboardZoneHeader). Without this,
  // mounting jumps by roughly the header height. Non-contained zones have
  // no intrinsic-size estimate, so their placeholder keeps the full height.
  const placeholderHeight = zone.contain ? Math.max(0, intrinsicHeight - 113) : intrinsicHeight;
  return (
    <div
      data-zone-id={id}
      ref={(el) => registerZone(id, el)}
      style={
        zone.contain
          ? { contentVisibility: 'auto', containIntrinsicSize: `auto ${intrinsicHeight}px` }
          : undefined
      }
    >
      <DashboardZoneHeader
        title={zone.title}
        subtitle={zone.subtitle}
        icon={zone.headerIcon}
        hue={zone.hue}
      />
      <DeferredZoneChildren minHeight={placeholderHeight}>{children}</DeferredZoneChildren>
    </div>
  );
}

function MusicArchiveTabs() {
  const [tab, setTab] = useState<MusicArchiveTab>('capsule');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div
        role="tablist"
        aria-label="Music memories"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gap: 5,
          padding: 4,
          borderRadius: AppRadius.lg,
          background: withAlpha(AppColors.velvet, 0.56),
          border: `1px solid ${withAlpha(AppColors.moonlight, 0.1)}`,
        }}
      >
        {MUSIC_ARCHIVE_TABS.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              className="bare-button"
              onClick={() => setTab(t.id)}
              style={{
                padding: '8px 10px',
                borderRadius: AppRadius.sm,
                background: active
                  ? linear([withAlpha(AppColors.softLavender, 0.24), withAlpha(AppColors.softLavender, 0.08)])
                  : 'transparent',
                boxShadow: active ? `inset 0 0 0 1px ${withAlpha(AppColors.softLavender, 0.4)}` : 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                minWidth: 0,
              }}
            >
              <Icon
                name={t.icon}
                size={15}
                color={active ? AppColors.softLavender : withAlpha(AppColors.petalWhite, 0.55)}
              />
              <span
                className="ellipsis"
                style={{
                  ...AppTypography.outfitBold,
                  fontSize: 12,
                  color: active ? AppColors.petalWhite : withAlpha(AppColors.petalWhite, 0.68),
                }}
              >
                {t.label}
              </span>
            </button>
          );
        })}
      </div>

      {tab === 'capsule' && <OnThisDayMusicCard />}
      {tab === 'loved' && <LovedTracksCard />}
    </div>
  );
}

export function DashboardLowerZones({
  width,
  registerZone,
}: {
  width: number;
  registerZone: (id: DashboardZoneId, el: HTMLDivElement | null) => void;
}) {
  const auth = useAuth();
  const hPad = AppSpacing.pageH(width);

  useEffect(() => {
    if (!auth.uid || !auth.isCoupleUser || AgentMode.demo) return;
    const warm = () => prefetchMusicData(auth.currentUser);
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(warm, { timeout: 1500 });
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = window.setTimeout(warm, 800);
    return () => window.clearTimeout(timer);
  }, [auth.uid, auth.isCoupleUser, auth.currentUser]);

  return (
    <>
      <DashboardZoneSection id="zone-together" registerZone={registerZone}>
        <DashboardPair left={<StarlightJarWidget embedded />} right={<TimelineView />} />
      </DashboardZoneSection>

      <DashboardZoneSection id="zone-world" registerZone={registerZone}>
        <DashboardPair left={<GalleryPreview />} right={<CalendarPreview />} />
        <div style={{ height: 14 }} />
        <KeepsakesCluster />
      </DashboardZoneSection>

      <DashboardZoneSection id="zone-play" registerZone={registerZone}>
        <div style={{ padding: `0 ${hPad}px` }}>
          <JukeboxWidget />
        </div>
        <div style={{ height: 14 }} />
        <div style={{ padding: `0 ${hPad}px` }}>
          <MusicStatsSection />
        </div>
        <div style={{ height: 14 }} />
        <div style={{ padding: `0 ${hPad}px` }}>
          <ArtistShowdownCard />
        </div>
        <div style={{ height: 14 }} />
        <div style={{ padding: `0 ${hPad}px` }}>
          <MusicArchiveTabs />
        </div>
        <div style={{ height: 14 }} />
        <RandomizerCard />
        <div style={{ height: 16 }} />
        <WatchListsProvider>
          <DashboardPair left={<CurrentlyWatchingPreview />} right={<WatchPartyCard />} />
          <div style={{ height: 14 }} />
          <CinemaPreview />
          <div style={{ height: 14 }} />
          <AnimePreview />
        </WatchListsProvider>
        <div style={{ height: 14 }} />
        <BooksPreview />
        <div style={{ height: 14 }} />
        <MangaPreview />
        <div style={{ height: 18 }} />
        <DashboardPair left={<AcademyPortalCard />} right={<PlayZonePortalCard />} />
      </DashboardZoneSection>
    </>
  );
}
