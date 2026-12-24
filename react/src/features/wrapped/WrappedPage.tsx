// Everglow 2026 Wrapped — couple-only tap-through story experience.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { Logger } from '../../core/system/logger';
import { useViewport } from '../../core/system/viewport';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { motionReduced } from '../../core/theme/motion';
import { Align, insetBorder, linear } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { CircularProgress } from '../../shared/widgets/CircularProgress';
import { EverglowBackground } from '../../shared/widgets/EverglowBackground';
import { Icon } from '../../shared/widgets/Icon';
import { WRAPPED_KEYFRAMES_CSS, WrappedAuroraOrbs, WrappedStarfield } from './WrappedAtmosphere';
import { selectWrappedSlides, type Wrapped2026Data } from './wrappedMetrics';
import { getCachedWrapped2026, loadWrapped2026 } from './wrappedService';
import { SLIDE_THEMES, WrappedSlideContent } from './WrappedSlideCards';

const SLIDE_DURATION_MS = 7500;

type TapRipple = { id: number; x: number; y: number };
type FloatingHeart = { id: number; dx: number; dx2: number; rot: number; rot2: number; size: number; color: string; symbol: string };

export function WrappedPage() {
  const auth = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { width } = useViewport();

  const initialSlideParam = useMemo(() => {
    const raw = searchParams.get('slide');
    if (raw == null) return 0;
    const n = Number.parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  }, [searchParams]);

  const [data, setData] = useState<Wrapped2026Data | null>(() => getCachedWrapped2026(auth.uid));
  const [error, setError] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);
  const [index, setIndex] = useState(initialSlideParam);
  const [direction, setDirection] = useState<'next' | 'prev'>('next');
  const [paused, setPaused] = useState(() => searchParams.has('slide'));
  const [holding, setHolding] = useState(false);
  const [ripples, setRipples] = useState<TapRipple[]>([]);
  const [hearts, setHearts] = useState<FloatingHeart[]>([]);

  const activeFillRef = useRef<HTMLDivElement>(null);
  const touchStartRef = useRef<{ x: number; y: number; at: number } | null>(null);
  const rippleSeqRef = useRef(0);
  const heartSeqRef = useRef(0);

  const slides = useMemo(() => (data ? selectWrappedSlides(data) : []), [data]);
  const safeIndex = slides.length > 0 ? Math.min(Math.max(0, index), slides.length - 1) : 0;
  const currentSlideId = slides[safeIndex] ?? 'cover';
  const theme = SLIDE_THEMES[currentSlideId];
  const isLast = slides.length > 0 && safeIndex === slides.length - 1;

  // Redirect cinema-only accounts away from couple Wrapped even in local agent mode.
  useEffect(() => {
    if (auth.isReady && !auth.isCoupleUser) {
      void navigate('/cinema', { replace: true });
    }
  }, [auth.isReady, auth.isCoupleUser, navigate]);

  useEffect(() => {
    if (!auth.isReady || !auth.isCoupleUser) return;
    let alive = true;
    setError(null);
    void loadWrapped2026(
      { uid: auth.uid, partnerUid: auth.partnerUid, isCoupleUser: auth.isCoupleUser },
      { force: retryTick > 0 },
    )
      .then((res) => {
        if (!alive) return;
        setData(res);
      })
      .catch((e) => {
        if (!alive) return;
        Logger.e('[WrappedPage] failed to load 2026 Wrapped', e);
        setError('Could not gather your 2026 memories right now. Check your connection and try again.');
      });
    return () => {
      alive = false;
    };
  }, [auth.isReady, auth.isCoupleUser, auth.uid, auth.partnerUid, retryTick]);

  const goPrev = useCallback(() => {
    setDirection('prev');
    setIndex((i) => Math.max(0, i - 1));
  }, []);

  const goNext = useCallback(() => {
    setDirection('next');
    setIndex((i) => (slides.length > 0 ? Math.min(slides.length - 1, i + 1) : i));
  }, [slides.length]);

  const jumpToSlide = useCallback((target: number) => {
    setIndex((prev) => {
      setDirection(target < prev ? 'prev' : 'next');
      return target;
    });
  }, []);

  const goReplay = useCallback(() => {
    setDirection('prev');
    setIndex(0);
    setPaused(false);
  }, []);

  const goHome = useCallback(() => {
    void navigate('/dashboard');
  }, [navigate]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
      } else if (e.key === ' ') {
        e.preventDefault();
        setPaused((p) => !p);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        goHome();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goNext, goPrev, goHome]);

  // Progress bar auto-advance: writes directly to DOM ref (no per-frame React state)
  // and pauses automatically while document.hidden, paused, holding, or reduced-motion.
  useEffect(() => {
    const bar = activeFillRef.current;
    if (!bar) return;
    if (slides.length === 0 || isLast || motionReduced()) {
      bar.style.transform = 'scaleX(1)';
      return;
    }
    let elapsed = 0;
    let lastTs = performance.now();
    let raf = 0;
    let hidden = document.hidden;
    bar.style.transform = 'scaleX(0)';

    const onVis = () => {
      hidden = document.hidden;
      if (!hidden) lastTs = performance.now();
    };
    document.addEventListener('visibilitychange', onVis);

    const tick = (now: number) => {
      const dt = Math.min(250, Math.max(0, now - lastTs));
      lastTs = now;
      if (!hidden && !paused && !holding) {
        elapsed += dt;
        const pct = Math.min(1, elapsed / SLIDE_DURATION_MS);
        bar.style.transform = `scaleX(${pct.toFixed(4)})`;
        if (pct >= 1) {
          setDirection('next');
          setIndex((i) => Math.min(slides.length - 1, i + 1));
          return;
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [safeIndex, slides.length, isLast, paused, holding]);

  const spawnRipple = (x: number, y: number) => {
    if (motionReduced()) return;
    const id = ++rippleSeqRef.current;
    setRipples((prev) => [...prev.slice(-3), { id, x, y }]);
    window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 520);
  };

  const spawnHeartBurst = useCallback(() => {
    if (motionReduced()) return;
    const palette = [AppColors.auroraRose, AppColors.blushGold, AppColors.roseQuartz, AppColors.auroraGold];
    const symbols = ['♥', '✦', '♥', '♥'];
    const batch: FloatingHeart[] = Array.from({ length: 5 }, (_, idx) => ({
      id: ++heartSeqRef.current,
      dx: (Math.random() - 0.5) * 34,
      dx2: (Math.random() - 0.5) * 64,
      rot: (Math.random() - 0.5) * 28,
      rot2: (Math.random() - 0.5) * 40,
      size: 15 + Math.round(Math.random() * 10),
      color: palette[idx % palette.length],
      symbol: symbols[idx % symbols.length],
    }));
    const ids = new Set(batch.map((h) => h.id));
    setHearts((prev) => [...prev.slice(-15), ...batch]);
    window.setTimeout(() => {
      setHearts((prev) => prev.filter((h) => !ids.has(h.id)));
    }, 1150);
  }, []);

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, a')) return;
    const rect = e.currentTarget.getBoundingClientRect();
    spawnRipple(e.clientX - rect.left, e.clientY - rect.top);
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
    if (relX < 0.3) goPrev();
    else goNext();
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    const t = e.touches[0];
    if (!t) return;
    touchStartRef.current = { x: t.clientX, y: t.clientY, at: Date.now() };
    setHolding(true);
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    setHolding(false);
    const start = touchStartRef.current;
    touchStartRef.current = null;
    const t = e.changedTouches[0];
    if (!start || !t) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      if (dx < 0) goNext();
      else goPrev();
    }
  };

  const isFramed = width >= 640;

  if (auth.isReady && !auth.isCoupleUser) return null;

  if (!auth.isReady || (!data && !error)) {
    return (
      <div style={{ position: 'fixed', inset: 0, overflow: 'hidden' }}>
        <EverglowBackground baseColor={AppColors.inkDeep} glows={SLIDE_THEMES.cover.glows} />
        <div
          style={{
            position: 'relative',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 16,
            padding: 24,
            textAlign: 'center',
          }}
        >
          <img
            src="/images/motchi_avatar.webp"
            alt="Motchi"
            decoding="async"
            style={{
              width: 64,
              height: 64,
              borderRadius: '50%',
              objectFit: 'cover',
              border: `2px solid ${withAlpha(AppColors.roseQuartz, 0.55)}`,
            }}
          />
          <CircularProgress size={26} strokeWidth={2.2} color={AppColors.auroraRose} />
          <div style={{ fontFamily: Fonts.display, fontSize: 26, fontWeight: 700, color: AppColors.petalWhite }}>
            Gathering your 2026…
          </div>
          <div style={{ fontFamily: Fonts.body, fontSize: 13.5, color: Derived.textMuted, maxWidth: 280 }}>
            Motchi is flipping through your messages, photos, movies, songs, and notes.
          </div>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div style={{ position: 'fixed', inset: 0, overflow: 'hidden' }}>
        <EverglowBackground baseColor={AppColors.inkDeep} glows={SLIDE_THEMES.cover.glows} />
        <div
          style={{
            position: 'relative',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 14,
            padding: 24,
            textAlign: 'center',
          }}
        >
          <Icon name="cloud_off" size={34} color={AppColors.roseQuartz} />
          <div style={{ fontFamily: Fonts.display, fontSize: 26, fontWeight: 700, color: AppColors.petalWhite }}>
            Could not open 2026 Wrapped
          </div>
          <div style={{ fontFamily: Fonts.body, fontSize: 13.5, color: Derived.textMuted, maxWidth: 310 }}>
            {error ?? 'Please try again in a moment.'}
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
            <button
              type="button"
              className="bare-button"
              onClick={() => setRetryTick((t) => t + 1)}
              style={{
                padding: '10px 18px',
                borderRadius: AppRadius.md,
                background: AppColors.deepRose,
                color: AppColors.petalWhite,
                fontFamily: Fonts.body,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Try again
            </button>
            <button
              type="button"
              className="bare-button"
              onClick={goHome}
              style={{
                padding: '10px 18px',
                borderRadius: AppRadius.md,
                ...insetBorder(withAlpha(AppColors.roseQuartz, 0.45), 1),
                color: AppColors.petalWhite,
                fontFamily: Fonts.body,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              Back home
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        overflow: 'hidden',
        background: AppColors.inkDeep,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: isFramed ? 20 : 0,
      }}
    >
      <style>{WRAPPED_KEYFRAMES_CSS}</style>

      <EverglowBackground baseColor={AppColors.inkDeep} glows={theme.glows} />

      <div
        role="region"
        aria-label={`Everglow 2026 Wrapped — ${theme.label}`}
        onClick={handleStageClick}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={() => setHolding(false)}
        style={{
          position: 'relative',
          width: '100%',
          maxWidth: isFramed ? 460 : '100%',
          height: isFramed ? 'min(860px, 100%)' : '100%',
          borderRadius: isFramed ? AppRadius.x2 : 0,
          overflow: 'hidden',
          background: linear([withAlpha(AppColors.twilight, 0.78), withAlpha(AppColors.inkDeep, 0.94)], {
            begin: Align.topCenter,
            end: Align.bottomCenter,
          }),
          ...(isFramed ? insetBorder(withAlpha(theme.accent, 0.34), 1) : {}),
          boxShadow: isFramed ? `0 24px 64px ${withAlpha(AppColors.deepBlack, 0.65)}` : undefined,
          display: 'flex',
          flexDirection: 'column',
          paddingTop: isFramed ? 14 : 'calc(var(--safe-top, env(safe-area-inset-top, 0px)) + 12px)',
          paddingBottom: isFramed ? 14 : 'calc(var(--safe-bottom, env(safe-area-inset-bottom, 0px)) + 14px)',
          paddingLeft: 18,
          paddingRight: 18,
          userSelect: 'none',
        }}
      >
        {/* Living atmospheric background inside the story card */}
        <WrappedAuroraOrbs primary={theme.orbPrimary} secondary={theme.orbSecondary} accent={theme.accent} />
        <WrappedStarfield accent={theme.accent} />

        {/* Touch tap-ripple sparkle */}
        {ripples.map((r) => (
          <span
            key={r.id}
            aria-hidden
            style={{
              position: 'absolute',
              left: r.x,
              top: r.y,
              width: 44,
              height: 44,
              borderRadius: '50%',
              background: `radial-gradient(circle, ${withAlpha(theme.accent, 0.5)} 0%, ${withAlpha(theme.accent, 0)} 70%)`,
              pointerEvents: 'none',
              zIndex: 4,
              animation: 'wrapped-tap-ripple 500ms ease-out forwards',
            }}
          />
        ))}

        {/* Top segmented progress bars */}
        <div style={{ position: 'relative', zIndex: 2, display: 'flex', gap: 5, marginBottom: 12 }} role="tablist" aria-label="Story chapters">
          {slides.map((id, i) => {
            const done = i < safeIndex;
            const active = i === safeIndex;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={`Slide ${i + 1}: ${SLIDE_THEMES[id].label}`}
                className="bare-button"
                onClick={(e) => {
                  e.stopPropagation();
                  jumpToSlide(i);
                }}
                style={{
                  flex: 1,
                  height: 14,
                  display: 'flex',
                  alignItems: 'center',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                <span
                  style={{
                    width: '100%',
                    height: 3.5,
                    borderRadius: AppRadius.full,
                    background: withAlpha(AppColors.moonlight, 0.2),
                    overflow: 'hidden',
                    display: 'block',
                  }}
                >
                  <span
                    ref={active ? activeFillRef : undefined}
                    style={{
                      display: 'block',
                      width: '100%',
                      height: '100%',
                      background: active ? theme.accent : AppColors.petalWhite,
                      boxShadow: active ? `0 0 8px ${theme.accent}` : undefined,
                      transformOrigin: 'left center',
                      transform: done ? 'scaleX(1)' : 'scaleX(0)',
                    }}
                  />
                </span>
              </button>
            );
          })}
        </div>

        {/* Header bar */}
        <div style={{ position: 'relative', zIndex: 2, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <span style={{ fontFamily: Fonts.body, fontSize: 11.5, fontWeight: 700, color: theme.accent, letterSpacing: 0.6 }}>
              {String(safeIndex + 1).padStart(2, '0')} / {String(slides.length).padStart(2, '0')}
            </span>
            <span
              style={{
                fontFamily: Fonts.body,
                fontSize: 12.5,
                fontWeight: 600,
                color: Derived.textMedium,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {theme.label}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {!isLast && (
              <button
                type="button"
                className="bare-button"
                aria-label={paused ? 'Resume story' : 'Pause story'}
                onClick={(e) => {
                  e.stopPropagation();
                  setPaused((p) => !p);
                }}
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  background: withAlpha(AppColors.moonlight, 0.1),
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <Icon name={paused ? 'play_arrow' : 'pause'} size={18} color={AppColors.petalWhite} />
              </button>
            )}
            <button
              type="button"
              className="bare-button"
              aria-label="Close 2026 Wrapped"
              onClick={(e) => {
                e.stopPropagation();
                goHome();
              }}
              style={{
                width: 34,
                height: 34,
                borderRadius: '50%',
                background: withAlpha(AppColors.moonlight, 0.1),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <Icon name="close" size={18} color={AppColors.petalWhite} />
            </button>
          </div>
        </div>

        {/* Floating heart-reaction fountain */}
        <div
          aria-hidden
          style={{
            position: 'absolute',
            right: 26,
            bottom: 66,
            width: 48,
            height: 220,
            pointerEvents: 'none',
            zIndex: 5,
            overflow: 'visible',
          }}
        >
          {hearts.map((h) => (
            <span
              key={h.id}
              style={{
                position: 'absolute',
                bottom: 0,
                left: '50%',
                fontSize: h.size,
                color: h.color,
                textShadow: `0 0 12px ${withAlpha(h.color, 0.7)}`,
                animation: 'wrapped-float-heart 1100ms cubic-bezier(0.22, 1, 0.36, 1) forwards',
                ['--hx' as string]: `${h.dx}px`,
                ['--hx2' as string]: `${h.dx2}px`,
                ['--hr' as string]: `${h.rot}deg`,
                ['--hr2' as string]: `${h.rot2}deg`,
              }}
            >
              {h.symbol}
            </span>
          ))}
        </div>

        {/* Slide body with directional entrance choreography */}
        <div
          key={`${currentSlideId}-${safeIndex}`}
          className={`${direction === 'prev' ? 'wrapped-stage-prev' : 'wrapped-stage-next'} no-scrollbar`}
          style={{
            position: 'relative',
            zIndex: 2,
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            padding: '6px 2px 10px',
          }}
        >
          <WrappedSlideContent slideId={currentSlideId} data={data} onStart={goNext} onReplay={goReplay} onDone={goHome} />
        </div>

        {/* Subtle bottom navigation controls */}
        <div
          style={{
            position: 'relative',
            zIndex: 2,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            paddingTop: 10,
            borderTop: `1px solid ${withAlpha(AppColors.moonlight, 0.1)}`,
          }}
        >
          <button
            type="button"
            className="bare-button"
            disabled={safeIndex === 0}
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '7px 12px',
              borderRadius: AppRadius.full,
              background: withAlpha(AppColors.moonlight, safeIndex === 0 ? 0.04 : 0.1),
              fontFamily: Fonts.body,
              fontSize: 12.5,
              fontWeight: 600,
              color: safeIndex === 0 ? Derived.textDisabled : AppColors.petalWhite,
              cursor: safeIndex === 0 ? 'default' : 'pointer',
            }}
          >
            <Icon name="chevron_left" size={17} color={safeIndex === 0 ? Derived.textDisabled : AppColors.petalWhite} />
            Back
          </button>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontFamily: Fonts.body, fontSize: 11.5, color: Derived.textMuted }}>
              {holding || paused ? 'Paused' : isLast ? 'End of 2026' : 'Tap to continue'}
            </span>
            <button
              type="button"
              className="bare-button"
              aria-label="Send love reaction"
              onClick={(e) => {
                e.stopPropagation();
                spawnHeartBurst();
              }}
              style={{
                width: 32,
                height: 32,
                borderRadius: '50%',
                background: withAlpha(AppColors.deepRose, 0.28),
                ...insetBorder(withAlpha(AppColors.auroraRose, 0.5), 1),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <Icon name="favorite" size={16} color={AppColors.auroraRose} />
            </button>
          </div>

          <button
            type="button"
            className="bare-button"
            disabled={isLast}
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '7px 12px',
              borderRadius: AppRadius.full,
              background: isLast ? withAlpha(AppColors.moonlight, 0.04) : withAlpha(theme.accent, 0.22),
              ...insetBorder(withAlpha(theme.accent, isLast ? 0.08 : 0.48), 1),
              fontFamily: Fonts.body,
              fontSize: 12.5,
              fontWeight: 600,
              color: isLast ? Derived.textDisabled : AppColors.petalWhite,
              cursor: isLast ? 'default' : 'pointer',
            }}
          >
            Next
            <Icon name="chevron_right" size={17} color={isLast ? Derived.textDisabled : AppColors.petalWhite} />
          </button>
        </div>
      </div>
    </div>
  );
}
