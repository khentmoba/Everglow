// Lower dashboard zones: Just Us, Places & Keepsakes, and Sound & Screen.
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AgentMode } from '../../core/agent/agentMode';
import { useAuth } from '../../core/services/auth';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius, AppSpacing } from '../../core/theme/layout';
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

function LazyZone({
  id,
  registerZone,
  scrollRoot,
  forceMount,
  minHeight,
  contain = true,
  children,
}: {
  id: string;
  registerZone: (id: string, el: HTMLDivElement | null) => void;
  scrollRoot?: RefObject<HTMLDivElement | null>;
  forceMount: boolean;
  minHeight: number;
  contain?: boolean;
  children: ReactNode;
}) {
  const [mounted, setMounted] = useState(
    () => forceMount || typeof IntersectionObserver === 'undefined',
  );
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (forceMount && !mounted) setMounted(true);
  }, [forceMount, mounted]);

  useEffect(() => {
    if (mounted) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setMounted(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setMounted(true);
          observer.disconnect();
        }
      },
      { root: scrollRoot?.current ?? null, rootMargin: '400px 0px' },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, [mounted, scrollRoot]);

  return (
    <div
      data-zone-id={id}
      ref={(el) => {
        sentinelRef.current = el;
        registerZone(id, el);
      }}
      style={
        mounted
          ? contain
            ? { contentVisibility: 'auto', containIntrinsicSize: `auto ${minHeight}px` }
            : undefined
          : { minHeight }
      }
    >
      {mounted ? children : null}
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
  scrollRoot,
  requestedZone,
  eagerMount = false,
}: {
  width: number;
  registerZone: (id: string, el: HTMLDivElement | null) => void;
  scrollRoot?: RefObject<HTMLDivElement | null>;
  requestedZone?: string | null;
  eagerMount?: boolean;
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
      <LazyZone
        id="zone-together"
        registerZone={registerZone}
        scrollRoot={scrollRoot}
        forceMount={eagerMount || requestedZone === 'zone-together'}
        minHeight={420}
      >
        <DashboardZoneHeader
          title="Just us"
          subtitle="gratitude, words & the long story of us"
          icon="favorite"
          hue={AppColors.auroraRose}
        />
        <DashboardPair left={<StarlightJarWidget embedded />} right={<TimelineView />} />
      </LazyZone>

      <LazyZone
        id="zone-world"
        registerZone={registerZone}
        scrollRoot={scrollRoot}
        forceMount={eagerMount || requestedZone === 'zone-world'}
        minHeight={520}
      >
        <DashboardZoneHeader
          title="Places & keepsakes"
          subtitle="photos, plans & little universes you built"
          icon="public"
          hue={AppColors.auroraTeal}
        />
        <DashboardPair left={<GalleryPreview />} right={<CalendarPreview />} />
        <div style={{ height: 14 }} />
        <KeepsakesCluster />
      </LazyZone>

      <LazyZone
        id="zone-play"
        registerZone={registerZone}
        scrollRoot={scrollRoot}
        forceMount={eagerMount || requestedZone === 'zone-play'}
        minHeight={900}
        contain={false}
      >
        <DashboardZoneHeader
          title="Sound & screen"
          subtitle="jukebox, watch party, shelves & games"
          icon="videogame_asset"
          hue={AppColors.softLavender}
        />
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
      </LazyZone>
    </>
  );
}
