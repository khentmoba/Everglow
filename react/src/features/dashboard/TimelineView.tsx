// Port of lib/features/dashboard/presentation/widgets/timeline_view.dart
// and milestone_photo.dart.
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Curves, reduceAmbientMotion } from '../../core/theme/motion';
import { useViewport } from '../../core/system/viewport';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius, AppSpacing } from '../../core/theme/layout';
import { Align, linear } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { useAuth } from '../../core/services/auth';
import { useVisibleInterval } from '../../core/utils/liveSource';
import { CircularProgress } from '../../shared/widgets/CircularProgress';
import { EverglowSectionHeader } from '../../shared/widgets/EverglowSectionHeader';
import { Icon } from '../../shared/widgets/Icon';
import { useDialogFocus } from '../../shared/utils/focusTrap';
import { DASHBOARD_SNAPSHOT_KEYS, useDashboardSection } from './dashboardLive';
import {
  MILESTONE_META,
  getCachedMilestoneImageUrl,
  invalidateCachedMilestoneImageUrl,
  milestoneService,
  resolveMilestoneImageUrl,
  type Milestone,
} from './milestoneService';

const CARD_WIDTH = 300;
const CARD_GAP = 16;

/** Card width clamped to the viewport so narrow phones (≤360px, split
 *  screen) never get a card wider than their column. Recomputed on resize. */
function useTimelineCardWidth(): number {
  const [w, setW] = useState(() => (typeof window !== 'undefined' ? Math.min(CARD_WIDTH, window.innerWidth - 32) : CARD_WIDTH));
  useEffect(() => {
    const onResize = () => setW(Math.min(CARD_WIDTH, window.innerWidth - 32));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return w;
}

function NavChevronButton({
  side,
  label,
  onClick,
  size,
  iconSize,
  inset,
  top = '50%',
  background,
  border,
  zIndex,
}: {
  side: 'left' | 'right';
  label: string;
  onClick: (e: React.MouseEvent) => void;
  size: number;
  iconSize: number;
  inset: number;
  top?: number | string;
  background: string;
  border?: string;
  zIndex?: number;
}) {
  return (
    <button
      type="button"
      className="bare-button"
      aria-label={label}
      onClick={onClick}
      style={{
        position: 'absolute',
        [side]: inset,
        top,
        transform: 'translateY(-50%)',
        width: size,
        height: size,
        borderRadius: '50%',
        background,
        border,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex,
      }}
    >
      <Icon name={side === 'left' ? 'chevron_left' : 'chevron_right'} size={iconSize} color={AppColors.petalWhite} />
    </button>
  );
}

function MilestonePhoto({ path, alt }: { path: string; alt: string }) {
  const [src, setSrc] = useState<string | null>(() => getCachedMilestoneImageUrl(path));
  const [failed, setFailed] = useState(false);
  const retriedRef = useRef(false);

  useEffect(() => {
    setFailed(false);
    retriedRef.current = false;
    if (!path) {
      setSrc(null);
      return;
    }
    const cached = getCachedMilestoneImageUrl(path);
    if (cached) {
      setSrc(cached);
      return;
    }
    let alive = true;
    setSrc(null);
    void resolveMilestoneImageUrl(path).then((resolved) => {
      if (!alive) return;
      if (resolved) setSrc(resolved);
      else setFailed(true);
    });
    return () => {
      alive = false;
    };
  }, [path]);

  if (!path || failed || !src) {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          background: withAlpha(AppColors.deepRose, 0.08),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Icon
          name={failed ? 'broken_image' : 'image'}
          size={28}
          color={withAlpha(AppColors.roseQuartz, 0.4)}
        />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => {
        if (!retriedRef.current && !/^(https?:|data:|blob:|\/)/i.test(path.trim())) {
          retriedRef.current = true;
          invalidateCachedMilestoneImageUrl(path);
          void resolveMilestoneImageUrl(path).then((fresh) => {
            if (fresh && fresh !== src) setSrc(fresh);
            else setFailed(true);
          });
          return;
        }
        setFailed(true);
      }}
      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
    />
  );
}

export function TimelineView() {
  const me = useAuth().currentUser ?? 'none';
  const { data: milestones, phase, retry } = useDashboardSection<Milestone[] | null>(
    DASHBOARD_SNAPSHOT_KEYS.milestones(me),
    () => milestoneService.milestonesPreview(12),
    null,
  );
  const [selected, setSelected] = useState<Milestone | null>(null);
  const [modalPhotoIdx, setModalPhotoIdx] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const closeModal = useCallback(() => setSelected(null), []);
  const openMilestone = useCallback((milestone: Milestone) => {
    restoreFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setModalPhotoIdx(0);
    setSelected(milestone);
  }, []);
  useDialogFocus(selected != null, dialogRef, closeModal, restoreFocusRef);
  const [carouselHovered, setCarouselHovered] = useState(false);
  // True while Clair's finger (or wheel) is on the carousel: the autoplay
  // interval must not start a fresh glide mid-drag and fight her.
  const [carouselTouched, setCarouselTouched] = useState(false);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const cardSlotRefs = useRef<(HTMLDivElement | null)[]>([]);
  const slotCentersRef = useRef<number[]>([]);
  const activeCardRef = useRef(0);
  const [activeCardIdx, setActiveCardIdx] = useState(0);
  const glideRafRef = useRef<number | null>(null);
  const focusRafRef = useRef<number | null>(null);
  const isGlidingRef = useRef(false);
  const { width: viewportWidth, height: viewportHeight } = useViewport();
  const reduceAmbient = reduceAmbientMotion(viewportWidth, viewportHeight);
  const cardWidth = useTimelineCardWidth();

  // Latest milestones length for callbacks/effects that must not re-run on
  // every Firestore emission (fresh array identity each snapshot). Only the
  // count is needed off the fast path: glide/autoplay/drag behaviour is
  // unchanged, just no timer/listener teardown churn per emission.
  const milestonesLenRef = useRef(0);
  useEffect(() => {
    milestonesLenRef.current = milestones?.length ?? 0;
  }, [milestones]);

  const measureSlotCenters = useCallback(() => {
    const centers: number[] = [];
    for (let i = 0; i < cardSlotRefs.current.length; i++) {
      const slot = cardSlotRefs.current[i];
      centers.push(slot ? slot.offsetLeft + slot.offsetWidth / 2 : Number.NaN);
    }
    slotCentersRef.current = centers;
    return centers;
  }, []);

  const updateCardFocus = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const viewportCenter = el.scrollLeft + el.clientWidth / 2;
    let nearestIdx = 0;
    let nearestDist = Number.POSITIVE_INFINITY;
    const cached = slotCentersRef.current;
    const centers = cached.length === cardSlotRefs.current.length && cached.every((c) => Number.isFinite(c))
      ? cached
      : measureSlotCenters();

    for (let i = 0; i < cardSlotRefs.current.length; i++) {
      const slot = cardSlotRefs.current[i];
      if (!slot) continue;
      const center = centers[i];
      if (!Number.isFinite(center)) continue;
      const dist = Math.abs(viewportCenter - center);
      if (dist < nearestDist) {
        nearestDist = dist;
        nearestIdx = i;
      }
      if (!reduceAmbient) {
        const norm = Math.min(1, dist / (cardWidth + CARD_GAP));
        const scale = 1 - norm * 0.1;
        const opacity = 1 - norm * 0.34;
        slot.style.transform = `scale(${scale.toFixed(4)})`;
        slot.style.opacity = opacity.toFixed(3);
      } else {
        slot.style.transform = '';
        slot.style.opacity = '';
      }
    }

    if (!isGlidingRef.current) {
      activeCardRef.current = nearestIdx;
      setActiveCardIdx((prev) => (prev === nearestIdx ? prev : nearestIdx));
    }
    // While gliding, updateCardFocus runs every frame: DOM transforms above
    // are the per-frame work; React state syncs once at glide end below.
  }, [cardWidth, measureSlotCenters, reduceAmbient]);

  const cancelGlide = useCallback(() => {
    if (glideRafRef.current != null) {
      cancelAnimationFrame(glideRafRef.current);
      glideRafRef.current = null;
    }
    if (isGlidingRef.current) {
      isGlidingRef.current = false;
      const el = scrollerRef.current;
      if (el) el.style.scrollSnapType = 'x mandatory';
    }
  }, []);

  const glideToCard = useCallback(
    (index: number, durationMs?: number) => {
      const el = scrollerRef.current;
      const count = milestonesLenRef.current;
      if (!el || count === 0) return;
      const clamped = ((index % count) + count) % count;
      const slot = cardSlotRefs.current[clamped];
      if (!slot) return;

      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      const centers = slotCentersRef.current;
      const center = Number.isFinite(centers[clamped]) ? centers[clamped] : slot.offsetLeft + slot.offsetWidth / 2;
      const target = Math.max(0, Math.min(maxScroll, center - el.clientWidth / 2));
      activeCardRef.current = clamped;
      cancelGlide();

      if (reduceAmbient || Math.abs(target - el.scrollLeft) < 1) {
        el.scrollLeft = target;
        updateCardFocus();
        return;
      }

      const start = el.scrollLeft;
      const delta = target - start;
      const duration = durationMs ?? (clamped === 0 ? 950 : 1150);
      const startedAt = performance.now();
      isGlidingRef.current = true;
      el.style.scrollSnapType = 'none';

      const step = (now: number) => {
        const t = Math.min(1, (now - startedAt) / duration);
        const eased = clamped === 0 ? Curves.easeInOut(t) : Curves.easeInOutCubic(t);
        el.scrollLeft = start + delta * eased;
        updateCardFocus();
        if (t < 1) {
          glideRafRef.current = requestAnimationFrame(step);
        } else {
          glideRafRef.current = null;
          isGlidingRef.current = false;
          el.style.scrollSnapType = 'x mandatory';
          // Sync React state once the glide lands (per-frame updates during
          // the glide are DOM-only, above).
          setActiveCardIdx((prev) => (prev === clamped ? prev : clamped));
          updateCardFocus();
        }
      };

      glideRafRef.current = requestAnimationFrame(step);
    },
    [cancelGlide, reduceAmbient, updateCardFocus],
  );

  // Key on length + edge ids, not array identity: every Firestore emission
  // is a fresh array, and re-measuring on each one churns slot centers.
  const milestonesLen = milestones?.length ?? 0;
  const milestonesEdgeIds = `${milestones?.[0]?.id ?? ''}|${milestones?.[milestonesLen - 1]?.id ?? ''}`;
  useEffect(() => {
    cardSlotRefs.current.length = milestones?.length ?? 0;
    slotCentersRef.current = [];
    activeCardRef.current = 0;
    const id = requestAnimationFrame(() => {
      measureSlotCenters();
      updateCardFocus();
    });
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measureSlotCenters, milestonesLen, milestonesEdgeIds, updateCardFocus]);

  useEffect(() => {
    let resizeRaf: number | null = null;
    const onResize = () => {
      // Coalesce resize storms (mobile URL-bar show/hide) into one frame of
      // measure+write instead of synchronous layout thrash per event.
      if (resizeRaf != null) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        measureSlotCenters();
        updateCardFocus();
      });
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (resizeRaf != null) cancelAnimationFrame(resizeRaf);
      cancelGlide();
      if (focusRafRef.current != null) cancelAnimationFrame(focusRafRef.current);
    };
  }, [cancelGlide, measureSlotCenters, updateCardFocus]);

  const carouselInViewRef = useRef(true);
  const [carouselInView, setCarouselInView] = useState(true);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !scrollerRef.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries[0]?.isIntersecting ?? true;
        carouselInViewRef.current = visible;
        setCarouselInView(visible);
      },
      { threshold: 0 },
    );
    observer.observe(scrollerRef.current);
    return () => observer.disconnect();
  }, [milestones]);

  // Threshold boolean: flips once when milestones first become non-empty
  // (cold load has no instant cache, so the scroller/count do not exist on
  // mount — the effect must fire then), then stays stable across same-length
  // emissions, so the interval only restarts on real empty/single transitions.
  const autoplayReady = (milestones?.length ?? 0) > 1;
  useVisibleInterval(
    () => {
      if (!carouselInViewRef.current) return;
      const count = milestonesLenRef.current;
      if (count <= 1) return;
      glideToCard((activeCardRef.current + 1) % count);
    },
    5500,
    { enabled: autoplayReady && !reduceAmbient && !carouselHovered && !carouselTouched && selected == null && carouselInView },
  );

  // A drag cancels any running glide and pauses autoplay until release, so
  // the next 5.5s tick can't start a new glide while Clair is holding a card.
  // Length>0 tracks the scroller branch exactly: [] and null both render no
  // scroller, so this flips precisely when the node mounts/unmounts.
  const scrollerReady = (milestones?.length ?? 0) > 0;
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const onDown = () => {
      cancelGlide();
      setCarouselTouched(true);
    };
    const onUp = () => setCarouselTouched(false);
    el.addEventListener('touchstart', onDown, { passive: true });
    el.addEventListener('pointerdown', onDown);
    // No wheel here: a wheel tick has no release event to clear it (mouse
    // hover already pauses autoplay), so it would stick touched forever.
    // Clear on window pointer/touch end — a drag released outside the
    // scroller must still end the pause.
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('touchend', onUp, { passive: true });
    window.addEventListener('touchcancel', onUp, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onDown);
      el.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('touchend', onUp);
      window.removeEventListener('touchcancel', onUp);
    };
    // `scrollerReady` flips once when the scroller first mounts (cold load),
    // then stays true — emissions no longer churn the listeners.
  }, [cancelGlide, scrollerReady]);

  const handleScroll = () => {
    if (isGlidingRef.current) return;
    if (focusRafRef.current != null) return;
    focusRafRef.current = requestAnimationFrame(() => {
      focusRafRef.current = null;
      updateCardFocus();
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <div style={{ padding: `4px 4px ${AppSpacing.sm}px`, width: '100%', boxSizing: 'border-box' }}>
        <EverglowSectionHeader
          label="Living Archive"
          icon="photo_library"
          hue={AppColors.auroraRose}
          trailing={
            milestones && milestones.length > 0 ? (
              <span style={{ ...AppTypography.handwrittenBody, fontSize: 17, lineHeight: 1, color: withAlpha(AppColors.blushGold, 0.9) }}>
                {milestones.length} kept
              </span>
            ) : undefined
          }
        />
        <div style={{ ...AppTypography.handwrittenBody, fontSize: 16, lineHeight: 1.15, color: withAlpha(AppColors.roseQuartz, 0.8), margin: '2px 0 0 36px' }}>
          little moments, kept for Clair
        </div>
      </div>

      <div
        style={{ width: '100%', height: 452, display: 'flex', alignItems: 'center', justifyContent: 'center', position: 'relative' }}
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') setCarouselHovered(true);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setCarouselHovered(false);
        }}
      >
        {milestones == null && phase === 'error' ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
            <span style={{ ...AppTypography.outfitWhite, fontSize: 12.5, color: withAlpha(AppColors.petalWhite, 0.7) }}>
              Could not load memories.
            </span>
            <button
              type="button"
              className="bare-button"
              onClick={retry}
              style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '6px 12px' }}
            >
              <Icon name="refresh" size={16} color={AppColors.auroraRose} />
              <span style={{ ...AppTypography.outfitBold, fontSize: 12.5, color: AppColors.auroraRose }}>Tap to retry</span>
            </button>
          </div>
        ) : milestones == null ? (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
            <CircularProgress size={24} strokeWidth={2} color={withAlpha(AppColors.deepRose, 0.5)} />
            <span style={{ ...AppTypography.outfitWhite, fontSize: 12, color: withAlpha(AppColors.roseQuartz, 0.5) }}>
              Loading memories...
            </span>
          </div>
        ) : milestones.length === 0 ? (
          <span style={{ ...AppTypography.handwrittenBody, fontSize: 17, color: withAlpha(AppColors.roseQuartz, 0.8) }}>
            little moments will live here soon
          </span>
        ) : (
          <>
            {phase === 'error' && (
              <button
                type="button"
                className="bare-button"
                onClick={retry}
                style={{
                  position: 'absolute',
                  top: 8,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  zIndex: 2,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  borderRadius: 999,
                  background: withAlpha(AppColors.inkDeep, 0.82),
                  border: `1px solid ${withAlpha(AppColors.auroraRose, 0.35)}`,
                }}
              >
                <Icon name="refresh" size={14} color={AppColors.auroraRose} />
                <span style={{ ...AppTypography.outfitWhite, fontSize: 11.5, color: AppColors.auroraRose }}>
                  Could not refresh — tap to retry
                </span>
              </button>
            )}
            <div
              ref={scrollerRef}
              className="no-scrollbar"
              onScroll={handleScroll}
              onPointerDown={cancelGlide}
              onWheel={cancelGlide}
              onTouchStart={cancelGlide}
              style={{
                width: '100%',
                overflowX: 'auto',
                paddingBlock: 8,
                paddingInline: `max(16px, calc(50% - ${cardWidth / 2}px))`,
                boxSizing: 'border-box',
                scrollSnapType: 'x mandatory',
              }}
            >
              <div style={{ display: 'flex', gap: CARD_GAP, width: 'max-content', alignItems: 'center' }}>
                {milestones.map((m, idx) => (
                  <div
                    key={m.id}
                    ref={(el) => {
                      cardSlotRefs.current[idx] = el;
                    }}
                    style={{
                      scrollSnapAlign: 'center',
                      flexShrink: 0,
                      transformOrigin: 'center center',
                    }}
                  >
                    <MilestoneCarouselCard
                      milestone={m}
                      cardWidth={cardWidth}
                      reduceAmbient={reduceAmbient}
                      inView={carouselInView}
                      isActive={idx === activeCardIdx}
                      onTap={openMilestone}
                    />
                  </div>
                ))}
              </div>
            </div>
            {milestones.length > 1 && carouselHovered && (
              <>
                <NavChevronButton
                  side="left"
                  label="Previous memory"
                  onClick={() => glideToCard(activeCardRef.current - 1, 650)}
                  size={38}
                  iconSize={20}
                  inset={8}
                  background={withAlpha(AppColors.inkDeep, 0.78)}
                  border={`1px solid ${withAlpha(AppColors.blushGold, 0.4)}`}
                  zIndex={4}
                />
                <NavChevronButton
                  side="right"
                  label="Next memory"
                  onClick={() => glideToCard(activeCardRef.current + 1, 650)}
                  size={38}
                  iconSize={20}
                  inset={8}
                  background={withAlpha(AppColors.inkDeep, 0.78)}
                  border={`1px solid ${withAlpha(AppColors.blushGold, 0.4)}`}
                  zIndex={4}
                />
              </>
            )}
          </>
        )}
      </div>
      <div style={{ height: 20 }} />

      {selected &&
        createPortal(
          <div
            onClick={() => setSelected(null)}
            style={{
              position: 'fixed',
              inset: 0,
              background: withAlpha(AppColors.inkDeep, 0.76),
              zIndex: 1100,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              paddingTop: 'max(20px, calc(var(--safe-top, env(safe-area-inset-top, 0px)) + 16px))',
              paddingBottom: 'max(20px, calc(var(--safe-bottom, env(safe-area-inset-bottom, 0px)) + 16px))',
              paddingLeft: 'max(16px, var(--safe-left, env(safe-area-inset-left, 0px)))',
              paddingRight: 'max(16px, var(--safe-right, env(safe-area-inset-right, 0px)))',
            }}
          >
            <div
              ref={dialogRef}
              role="dialog"
              aria-modal="true"
              aria-label={selected.title}
              tabIndex={-1}
              onClick={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: 480,
                maxHeight: '100%',
                borderRadius: 28,
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
                background: linear([AppColors.silk, AppColors.velvet, AppColors.inkDeep]),
                border: `1px solid ${withAlpha(AppColors.blushGold, 0.35)}`,
              }}
            >
              <div
                style={{
                  flexShrink: 0,
                  display: 'flex',
                  alignItems: 'flex-start',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '20px 20px 14px',
                  borderBottom: `1px solid ${withAlpha(AppColors.moonlight, 0.1)}`,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      ...AppTypography.cormorantBold,
                      fontSize: 24,
                      lineHeight: 1.2,
                      color: AppColors.petalWhite,
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {selected.title}
                  </div>
                  <div style={{ ...AppTypography.outfitMuted, fontSize: 12, marginTop: 4 }}>
                    {selected.date.toLocaleDateString()} · {selected.author}
                  </div>
                </div>
                <button
                  type="button"
                  className="bare-button"
                  aria-label="Close memory"
                  onClick={() => setSelected(null)}
                  style={{
                    flexShrink: 0,
                    width: 44,
                    height: 44,
                    borderRadius: '50%',
                    background: withAlpha(AppColors.inkDeep, 0.65),
                    border: `1px solid ${withAlpha(AppColors.moonlight, 0.18)}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Icon name="close" size={18} color={AppColors.petalWhite} />
                </button>
              </div>

              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  overflowY: 'auto',
                  WebkitOverflowScrolling: 'touch',
                  overscrollBehavior: 'contain',
                  padding: '16px 20px 22px',
                }}
              >
                {selected.imageUrls.length > 0 && (
                  <div
                    style={{
                      position: 'relative',
                      width: '100%',
                      height: 'min(260px, 34dvh)',
                      borderRadius: 16,
                      overflow: 'hidden',
                      marginBottom: 16,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        width: '100%',
                        height: '100%',
                        transform: `translate3d(-${(modalPhotoIdx % selected.imageUrls.length) * 100}%, 0, 0)`,
                        transition: reduceAmbient ? 'none' : 'transform 520ms cubic-bezier(0.42, 0, 0.58, 1)',
                      }}
                    >
                      {selected.imageUrls.map((url, idx) => (
                        <div key={`${selected.id}-modal-${idx}`} style={{ flex: '0 0 100%', width: '100%', height: '100%' }}>
                          <MilestonePhoto path={url} alt={selected.title} />
                        </div>
                      ))}
                    </div>
                    {selected.imageUrls.length > 1 && (
                      <>
                        <NavChevronButton
                          side="left"
                          label="Previous photo"
                          onClick={() => setModalPhotoIdx((i) => (i - 1 + selected.imageUrls.length) % selected.imageUrls.length)}
                          size={44}
                          iconSize={18}
                          inset={10}
                          background={withAlpha(AppColors.inkDeep, 0.72)}
                        />
                        <NavChevronButton
                          side="right"
                          label="Next photo"
                          onClick={() => setModalPhotoIdx((i) => (i + 1) % selected.imageUrls.length)}
                          size={44}
                          iconSize={18}
                          inset={10}
                          background={withAlpha(AppColors.inkDeep, 0.72)}
                        />
                        <div
                          style={{
                            position: 'absolute',
                            bottom: 10,
                            right: 10,
                            padding: '3px 9px',
                            borderRadius: 999,
                            background: withAlpha(AppColors.inkDeep, 0.75),
                            ...AppTypography.outfitBold,
                            fontSize: 10,
                            color: AppColors.petalWhite,
                          }}
                        >
                          {(modalPhotoIdx % selected.imageUrls.length) + 1} / {selected.imageUrls.length}
                        </div>
                      </>
                    )}
                  </div>
                )}
                <div
                  style={{
                    ...AppTypography.bodyMedium,
                    color: Derived.textHigh,
                    lineHeight: 1.6,
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                  }}
                >
                  {selected.description}
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

const MilestoneCarouselCard = memo(function MilestoneCarouselCard({
  milestone,
  cardWidth,
  reduceAmbient,
  inView,
  isActive,
  onTap,
}: {
  milestone: Milestone;
  cardWidth: number;
  reduceAmbient: boolean;
  inView: boolean;
  isActive: boolean;
  onTap: (milestone: Milestone) => void;
}) {
  const meta = MILESTONE_META[milestone.category];
  const count = milestone.imageUrls.length;
  const [imgIndex, setImgIndex] = useState(0);
  const [hovered, setHovered] = useState(false);

  useEffect(() => {
    setImgIndex(0);
  }, [milestone.id]);

  useVisibleInterval(() => setImgIndex((i) => (i + 1) % count), 4200, {
    enabled: !reduceAmbient && !hovered && inView && isActive && count > 1,
  });

  const activePhotoIdx = count > 0 ? imgIndex % count : 0;

  return (
    <div
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') setHovered(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType === 'mouse') setHovered(false);
      }}
      style={{
        position: 'relative',
        width: cardWidth,
        height: 432,
        borderRadius: AppRadius.x2,
        overflow: 'hidden',
        background: linear([AppColors.silk, AppColors.velvet, AppColors.inkDeep], {
          begin: Align.topLeft,
          end: Align.bottomRight,
          stops: [0, 0.55, 1],
        }),
        border: `1px solid ${withAlpha(AppColors.blushGold, hovered ? 0.52 : 0.32)}`,
        transform: hovered && !reduceAmbient ? 'translateY(-4px)' : undefined,
        transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), border-color 220ms ease',
      }}
    >
      <button
        type="button"
        className="bare-button"
        aria-label={`Open memory ${milestone.title}`}
        onClick={() => onTap(milestone)}
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          textAlign: 'left',
        }}
      >
        <div
          style={{
            height: 1,
            margin: '0 28px',
            background: linear([AppColors.transparent, withAlpha(AppColors.blushGold, 0.6), AppColors.transparent]),
          }}
        />
        <div style={{ flex: 3, position: 'relative', width: '100%', overflow: 'hidden' }}>
          {count > 0 ? (
            <div
              data-archive-photo-track=""
              style={{
                display: 'flex',
                width: '100%',
                height: '100%',
                transform: `translate3d(-${activePhotoIdx * 100}%, 0, 0)`,
                transition: reduceAmbient ? 'none' : 'transform 850ms cubic-bezier(0.42, 0, 0.58, 1)',
              }}
            >
              {milestone.imageUrls.map((url, idx) => {
                const slideDist = Math.min(Math.abs(idx - activePhotoIdx), count - Math.abs(idx - activePhotoIdx));
                const nearActive = slideDist <= 1;
                return (
                  <div key={`${milestone.id}-photo-${idx}`} style={{ flex: '0 0 100%', width: '100%', height: '100%' }}>
                    {nearActive ? (
                      <MilestonePhoto path={url} alt={milestone.title} />
                    ) : (
                      <div style={{ width: '100%', height: '100%', background: withAlpha(AppColors.deepRose, 0.08) }} />
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ width: '100%', height: '100%', background: withAlpha(AppColors.deepRose, 0.08), display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="image" size={32} color={withAlpha(AppColors.roseQuartz, 0.3)} />
            </div>
          )}
          <div
            aria-hidden
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              height: 64,
              pointerEvents: 'none',
              background: linear([withAlpha(AppColors.inkDeep, 0.48), AppColors.transparent], {
                begin: Align.topCenter,
                end: Align.bottomCenter,
              }),
            }}
          />
          <div
            aria-hidden
            style={{
              position: 'absolute',
              bottom: 0,
              left: 0,
              right: 0,
              height: 84,
              pointerEvents: 'none',
              background: linear([AppColors.transparent, withAlpha(AppColors.inkDeep, 0.72)], {
                begin: Align.topCenter,
                end: Align.bottomCenter,
              }),
            }}
          />
          <div
            style={{
              position: 'absolute',
              top: 12,
              left: 12,
              padding: '6px 10px',
              borderRadius: 999,
              background: Derived.panelGlass,
              border: `1px solid ${withAlpha(AppColors.moonlight, 0.18)}`,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
            }}
          >
            <span style={{ fontSize: 11 }}>{meta.emoji}</span>
            <span style={{ ...AppTypography.outfitBold, fontSize: 11, color: Derived.textHigh }}>
              {meta.label}
            </span>
          </div>
          {count > 1 && (
            <div
              style={{
                position: 'absolute',
                top: 12,
                right: 12,
                padding: '4px 9px',
                borderRadius: 999,
                background: Derived.panelGlass,
                border: `1px solid ${withAlpha(AppColors.moonlight, 0.18)}`,
                ...AppTypography.outfitBold,
                fontSize: 10,
                color: AppColors.petalWhite,
              }}
            >
              {activePhotoIdx + 1} / {count}
            </div>
          )}
        </div>

        <div style={{ flex: 2, padding: 18, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', textAlign: 'left', width: '100%', boxSizing: 'border-box' }}>
          <div>
            <div style={{ ...AppTypography.cormorantBold, fontSize: 22, color: AppColors.petalWhite }}>{milestone.title}</div>
            <div className="clamp-3" style={{ ...AppTypography.bodySmall, marginTop: 6, color: withAlpha(AppColors.petalWhite, 0.72) }}>
              {milestone.description}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ ...AppTypography.outfitBold, fontSize: 11, color: AppColors.blushGold }}>
              {milestone.date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
            </span>
            <span style={{ ...AppTypography.outfitMuted, fontSize: 11 }}>by {milestone.author}</span>
          </div>
        </div>
      </button>

      {count > 1 && hovered && (
        <>
          <NavChevronButton
            side="left"
            label={`Previous photo for ${milestone.title}`}
            onClick={(e) => {
              e.stopPropagation();
              setImgIndex((i) => (i - 1 + count) % count);
            }}
            size={28}
            iconSize={16}
            inset={8}
            top={146}
            background={withAlpha(AppColors.inkDeep, 0.68)}
            border={`1px solid ${withAlpha(AppColors.moonlight, 0.24)}`}
            zIndex={3}
          />
          <NavChevronButton
            side="right"
            label={`Next photo for ${milestone.title}`}
            onClick={(e) => {
              e.stopPropagation();
              setImgIndex((i) => (i + 1) % count);
            }}
            size={28}
            iconSize={16}
            inset={8}
            top={146}
            background={withAlpha(AppColors.inkDeep, 0.68)}
            border={`1px solid ${withAlpha(AppColors.moonlight, 0.24)}`}
            zIndex={3}
          />
        </>
      )}

      {count > 1 && count <= 6 && (
        <div
          style={{
            position: 'absolute',
            right: 12,
            top: 270,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            padding: '4px 7px',
            borderRadius: 999,
            background: withAlpha(AppColors.inkDeep, 0.65),
            zIndex: 3,
          }}
        >
          {milestone.imageUrls.map((_, i) => {
            const active = i === activePhotoIdx;
            return (
              <button
                key={i}
                type="button"
                className="bare-button"
                aria-label={`Show photo ${i + 1} of ${count} for ${milestone.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setImgIndex(i);
                }}
                style={{
                  width: active ? 14 : 6,
                  height: 6,
                  borderRadius: 99,
                  background: active ? AppColors.blushGold : withAlpha(AppColors.petalWhite, 0.45),
                  transition: 'width 240ms ease, background 240ms ease',
                }}
              />
            );
          })}
        </div>
      )}
    </div>
  );
});
