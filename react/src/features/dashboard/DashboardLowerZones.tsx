// Lower dashboard zones: Just Us, Places & Keepsakes, and Sound & Screen.
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { LazyTabBoundary } from '../../core/router/LazyTabBoundary';
import { loadNamedModule } from '../../core/router/routeChunks';
import { useViewport } from '../../core/system/viewport';
import { AppBreakpoint } from '../../core/theme/layout';
import { StarlightJarWidget } from '../starlight_jar/StarlightJarWidget';
import { CalendarPreview } from './CalendarPreview';
import { DASHBOARD_ZONE_BY_ID, type DashboardZoneId } from './dashboardZones';
import { DashboardPair, DashboardZoneHeader } from './DashboardZoneHeader';
import { GalleryPreview } from './GalleryPreview';
import { KeepsakesCluster } from './KeepsakesCluster';
import { TimelineView } from './TimelineView';

const LazyDashboardPlayZone = lazy(() =>
  loadNamedModule(() => import('./DashboardPlayZone'), 'DashboardPlayZone'),
);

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

export function DashboardLowerZones({
  width,
  registerZone,
}: {
  width: number;
  registerZone: (id: DashboardZoneId, el: HTMLDivElement | null) => void;
}) {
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
        <LazyTabBoundary label="Sound & Screen">
          <Suspense fallback={<div style={{ minHeight: DASHBOARD_ZONE_BY_ID['zone-play'].minHeight }} aria-hidden />}>
            <LazyDashboardPlayZone width={width} />
          </Suspense>
        </LazyTabBoundary>
      </DashboardZoneSection>
    </>
  );
}
