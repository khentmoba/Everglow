import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { AppBreakpoint } from '../../core/theme/layout';
import { AppColors } from '../../core/theme/colors';

/** Together-zone header reserve (36 pad + ~50 title row + 13 divider + 14 pad). */
export const ZONE_HEADER_RESERVE_PX = 113;

/** Together-zone intrinsic estimate by width; single source for the page
 * placeholder and the zone's containIntrinsicSize (drift = scroll jump).
 * Phone stack: zone header 113 + jar header ~70 + jar 378 + footer ~40
 * + Timeline header ~60 + Timeline 452 + gap 14 + spacer 20 ≈ 1147. */
export function togetherIntrinsicHeight(width: number): number {
  return width >= AppBreakpoint.mobile ? 640 : 1150;
}

export const DASHBOARD_ZONES = [
  {
    id: 'zone-today',
    jumpLabel: 'Today',
    jumpAriaLabel: 'Jump to Today',
    jumpIcon: 'wb_twilight',
    title: 'Alive today',
    subtitle: 'memories, dates & letters waiting for you',
    headerIcon: 'wb_twilight',
    hue: AppColors.auroraGold,
    minHeight: 0,
    contain: false,
  },
  {
    id: 'zone-together',
    jumpLabel: 'Together',
    jumpAriaLabel: 'Jump to Together',
    jumpIcon: 'favorite',
    title: 'Just us',
    subtitle: 'gratitude, words & the long story of us',
    headerIcon: 'favorite',
    hue: AppColors.auroraRose,
    minHeight: 420,
    contain: true,
  },
  {
    id: 'zone-world',
    jumpLabel: 'Places',
    jumpAriaLabel: 'Jump to Our World',
    jumpIcon: 'public',
    title: 'Places & keepsakes',
    subtitle: 'photos, plans & little universes you built',
    headerIcon: 'public',
    hue: AppColors.auroraTeal,
    minHeight: 520,
    contain: true,
  },
  {
    id: 'zone-play',
    jumpLabel: 'Play',
    jumpAriaLabel: 'Jump to Play',
    jumpIcon: 'music_note',
    title: 'Sound & screen',
    subtitle: 'jukebox, watch party, shelves & games',
    headerIcon: 'videogame_asset',
    hue: AppColors.softLavender,
    minHeight: 900,
    contain: false,
  },
] as const;

export type DashboardZoneDef = (typeof DASHBOARD_ZONES)[number];
export type DashboardZoneId = DashboardZoneDef['id'];

export const DASHBOARD_ZONE_BY_ID: Record<DashboardZoneId, DashboardZoneDef> = Object.fromEntries(
  DASHBOARD_ZONES.map((z) => [z.id, z]),
) as Record<DashboardZoneId, DashboardZoneDef>;

export function isDashboardZoneId(value: string | null | undefined): value is DashboardZoneId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DASHBOARD_ZONE_BY_ID, value);
}

export function useDashboardZones(scrollRef: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [activeZone, setActiveZone] = useState<DashboardZoneId>('zone-today');
  const zoneRefs = useRef<Partial<Record<DashboardZoneId, HTMLDivElement | null>>>({});
  const observerRef = useRef<IntersectionObserver | null>(null);
  const pendingJumpRef = useRef<DashboardZoneId | null>(null);

  const registerZone = useCallback((id: DashboardZoneId, el: HTMLDivElement | null) => {
    const prev = zoneRefs.current[id];
    if (prev && prev !== el) {
      observerRef.current?.unobserve(prev);
    }
    zoneRefs.current[id] = el;
    if (el) {
      el.setAttribute('data-zone-id', id);
      observerRef.current?.observe(el);
      if (pendingJumpRef.current === id) {
        pendingJumpRef.current = null;
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }, []);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!enabled || !scroller || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const id = entry.target.getAttribute('data-zone-id');
            if (isDashboardZoneId(id)) setActiveZone(id);
          }
        }
      },
      { root: scroller, rootMargin: '-25% 0px -65% 0px' },
    );
    observerRef.current = observer;
    for (const zone of DASHBOARD_ZONES) {
      const node = zoneRefs.current[zone.id];
      if (node) {
        node.setAttribute('data-zone-id', zone.id);
        observer.observe(node);
      }
    }
    return () => {
      if (observerRef.current === observer) observerRef.current = null;
      observer.disconnect();
    };
  }, [enabled, scrollRef]);

  const jumpTo = useCallback((id: DashboardZoneId) => {
    setActiveZone(id);
    const el = zoneRefs.current[id];
    if (el) {
      pendingJumpRef.current = null;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    pendingJumpRef.current = id;
  }, []);

  return { activeZone, registerZone, jumpTo };
}
