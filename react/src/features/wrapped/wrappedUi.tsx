// Shared visual primitives, animated counters, and chapter themes for Everglow 2026 Wrapped.
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { AppArt, AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { motionReduced } from '../../core/theme/motion';
import { Align, insetBorder, linear } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import type { RadialGlow } from '../../shared/widgets/EverglowBackground';
import { Icon } from '../../shared/widgets/Icon';
import type { WrappedSlideId } from './wrappedMetrics';

export type SlideTheme = {
  label: string;
  accent: string;
  orbPrimary: string;
  orbSecondary: string;
  glows: RadialGlow[];
};

export const SLIDE_THEMES: Record<WrappedSlideId, SlideTheme> = {
  cover: {
    label: '2026 Wrapped',
    accent: AppColors.auroraRose,
    orbPrimary: AppColors.deepRose,
    orbSecondary: AppColors.auroraGold,
    glows: [
      { color: AppColors.deepRose, alignment: [-0.65, -0.75], size: 0.9, opacity: 0.26 },
      { color: AppColors.auroraGold, alignment: [0.75, 0.7], size: 0.78, opacity: 0.16 },
    ],
  },
  time: {
    label: 'Our First Year',
    accent: AppColors.blushGold,
    orbPrimary: AppColors.auroraGold,
    orbSecondary: AppColors.deepRose,
    glows: [
      { color: AppColors.auroraGold, alignment: [0.65, -0.7], size: 0.85, opacity: 0.2 },
      { color: AppColors.deepRose, alignment: [-0.7, 0.75], size: 0.8, opacity: 0.2 },
    ],
  },
  chat: {
    label: 'Our Chats',
    accent: AppColors.roseQuartz,
    orbPrimary: AppColors.auroraRose,
    orbSecondary: AppColors.auroraLilac,
    glows: [
      { color: AppColors.auroraRose, alignment: [-0.6, -0.6], size: 0.82, opacity: 0.2 },
      { color: AppColors.auroraLilac, alignment: [0.7, 0.75], size: 0.75, opacity: 0.18 },
    ],
  },
  cinema: {
    label: 'Movies, Shows & Anime',
    accent: AppColors.auroraGold,
    orbPrimary: AppColors.deepRose,
    orbSecondary: AppColors.warmAmber,
    glows: [
      { color: AppColors.deepRose, alignment: [0.7, -0.75], size: 0.85, opacity: 0.24 },
      { color: AppColors.warmAmber, alignment: [-0.75, 0.8], size: 0.72, opacity: 0.16 },
    ],
  },
  music: {
    label: 'Our Soundtrack',
    accent: AppColors.auroraTeal,
    orbPrimary: AppColors.auroraTeal,
    orbSecondary: AppColors.auroraLilac,
    glows: [
      { color: AppColors.auroraTeal, alignment: [-0.7, -0.7], size: 0.8, opacity: 0.18 },
      { color: AppColors.auroraLilac, alignment: [0.7, 0.7], size: 0.82, opacity: 0.2 },
    ],
  },
  gallery: {
    label: 'Frames We Kept',
    accent: AppColors.roseQuartz,
    orbPrimary: AppColors.auroraRose,
    orbSecondary: AppColors.blushGold,
    glows: [
      { color: AppColors.auroraRose, alignment: [0.6, -0.75], size: 0.8, opacity: 0.2 },
      { color: AppColors.blushGold, alignment: [-0.7, 0.7], size: 0.75, opacity: 0.16 },
    ],
  },
  words: {
    label: 'Letters & Starlight',
    accent: AppColors.auroraGold,
    orbPrimary: AppColors.auroraGold,
    orbSecondary: AppColors.softLavender,
    glows: [
      { color: AppColors.auroraGold, alignment: [-0.6, -0.8], size: 0.82, opacity: 0.19 },
      { color: AppColors.softLavender, alignment: [0.75, 0.75], size: 0.78, opacity: 0.17 },
    ],
  },
  reading: {
    label: 'Pages & Panels',
    accent: AppColors.auroraLilac,
    orbPrimary: AppColors.auroraLilac,
    orbSecondary: AppColors.blushGold,
    glows: [
      { color: AppColors.auroraLilac, alignment: [-0.65, -0.7], size: 0.8, opacity: 0.2 },
      { color: AppColors.blushGold, alignment: [0.7, 0.75], size: 0.75, opacity: 0.16 },
    ],
  },
  heartbeats: {
    label: 'Heartbeats & Bloom',
    accent: AppColors.auroraRose,
    orbPrimary: AppColors.deepRose,
    orbSecondary: AppColors.auroraTeal,
    glows: [
      { color: AppColors.deepRose, alignment: [-0.65, -0.65], size: 0.82, opacity: 0.22 },
      { color: AppColors.auroraTeal, alignment: [0.75, 0.75], size: 0.72, opacity: 0.16 },
    ],
  },
  adventures: {
    label: 'Places & Dreams',
    accent: AppColors.auroraTeal,
    orbPrimary: AppColors.auroraTeal,
    orbSecondary: AppColors.auroraGold,
    glows: [
      { color: AppColors.auroraTeal, alignment: [0.65, -0.7], size: 0.8, opacity: 0.18 },
      { color: AppColors.auroraGold, alignment: [-0.7, 0.75], size: 0.75, opacity: 0.16 },
    ],
  },
  together: {
    label: 'Dates, Games & Doodles',
    accent: AppColors.warmAmber,
    orbPrimary: AppColors.warmAmber,
    orbSecondary: AppColors.auroraRose,
    glows: [
      { color: AppColors.warmAmber, alignment: [-0.65, -0.7], size: 0.82, opacity: 0.2 },
      { color: AppColors.auroraRose, alignment: [0.7, 0.75], size: 0.76, opacity: 0.17 },
    ],
  },
  capsule: {
    label: 'Capsule Highlights',
    accent: AppColors.blushGold,
    orbPrimary: AppColors.auroraGold,
    orbSecondary: AppColors.auroraLilac,
    glows: [
      { color: AppColors.auroraGold, alignment: [-0.6, -0.72], size: 0.82, opacity: 0.2 },
      { color: AppColors.auroraLilac, alignment: [0.7, 0.74], size: 0.78, opacity: 0.18 },
    ],
  },
  motchi: {
    label: "Motchi's Notebook",
    accent: AppColors.softLavender,
    orbPrimary: AppColors.auroraLilac,
    orbSecondary: AppColors.auroraRose,
    glows: [
      { color: AppColors.auroraLilac, alignment: [0.6, -0.7], size: 0.85, opacity: 0.22 },
      { color: AppColors.auroraRose, alignment: [-0.7, 0.75], size: 0.75, opacity: 0.17 },
    ],
  },
  persona: {
    label: 'Our 2026 Archetype',
    accent: AppColors.auroraRose,
    orbPrimary: AppColors.deepRose,
    orbSecondary: AppColors.auroraLilac,
    glows: [
      { color: AppColors.deepRose, alignment: [-0.6, -0.7], size: 0.88, opacity: 0.26 },
      { color: AppColors.auroraGold, alignment: [0.7, 0.72], size: 0.82, opacity: 0.18 },
    ],
  },
  finale: {
    label: "Here's to 2027",
    accent: AppColors.auroraGold,
    orbPrimary: AppColors.deepRose,
    orbSecondary: AppColors.auroraGold,
    glows: [
      { color: AppColors.deepRose, alignment: [-0.65, -0.75], size: 0.9, opacity: 0.26 },
      { color: AppColors.auroraGold, alignment: [0.7, 0.7], size: 0.85, opacity: 0.2 },
    ],
  },
};

export function fmtNum(n: number): string {
  return n.toLocaleString('en-US');
}

/** Choreographed entrance wrapper with staggered animation delay. */
export function Beat({
  delay = 0,
  variant = 'up',
  children,
  style,
}: {
  delay?: number;
  variant?: 'up' | 'pop' | 'tilt-l' | 'tilt-r';
  children: ReactNode;
  style?: CSSProperties;
}) {
  const cls =
    variant === 'pop'
      ? 'wrapped-beat-pop'
      : variant === 'tilt-l'
        ? 'wrapped-beat-tilt-l'
        : variant === 'tilt-r'
          ? 'wrapped-beat-tilt-r'
          : 'wrapped-beat-up';
  return (
    <div className={cls} style={{ animationDelay: `${delay}ms`, ...style }}>
      {children}
    </div>
  );
}

/**
 * Rolling number count-up writing straight to DOM textContent (no per-frame
 * React state), pausing while hidden, and snapping immediately on reduced motion.
 */
export function CountUp({
  value,
  suffix = '',
  duration = 950,
  delay = 140,
}: {
  value: number;
  suffix?: string;
  duration?: number;
  delay?: number;
}) {
  const spanRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = spanRef.current;
    if (!el) return;
    if (value <= 0 || motionReduced()) {
      el.textContent = `${fmtNum(value)}${suffix}`;
      return;
    }
    el.textContent = `0${suffix}`;
    let raf = 0;
    let startAt = 0;
    let hidden = document.hidden;
    const onVis = () => {
      hidden = document.hidden;
    };
    document.addEventListener('visibilitychange', onVis);

    const timer = window.setTimeout(() => {
      const step = (now: number) => {
        if (hidden) {
          raf = window.requestAnimationFrame(step);
          return;
        }
        if (startAt === 0) startAt = now;
        const t = Math.min(1, (now - startAt) / duration);
        const eased = 1 - Math.pow(1 - t, 3);
        const current = Math.round(value * eased);
        el.textContent = `${fmtNum(current)}${suffix}`;
        if (t < 1) raf = window.requestAnimationFrame(step);
      };
      raf = window.requestAnimationFrame(step);
    }, delay);

    return () => {
      window.clearTimeout(timer);
      window.cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [value, suffix, duration, delay]);

  return <span ref={spanRef}>{`${fmtNum(value)}${suffix}`}</span>;
}

export function Eyebrow({ children, accent }: { children: ReactNode; accent: string }) {
  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 7,
        padding: '5px 12px',
        borderRadius: AppRadius.full,
        background: withAlpha(accent, 0.16),
        ...insetBorder(withAlpha(accent, 0.4), 1),
        fontFamily: Fonts.body,
        fontSize: 11,
        fontWeight: 700,
        letterSpacing: 1.1,
        textTransform: 'uppercase',
        color: accent,
        alignSelf: 'flex-start',
        boxShadow: `0 0 18px ${withAlpha(accent, 0.18)}`,
      }}
    >
      {children}
    </div>
  );
}

export function GlassPanel({
  children,
  accent = AppColors.moonlight,
  shimmer = false,
  style,
}: {
  children: ReactNode;
  accent?: string;
  shimmer?: boolean;
  style?: CSSProperties;
}) {
  return (
    <div
      style={{
        position: 'relative',
        overflow: 'hidden',
        borderRadius: AppRadius.xl,
        background: linear([withAlpha(AppColors.velvet, 0.74), withAlpha(AppColors.inkDeep, 0.86)], {
          begin: Align.topLeft,
          end: Align.bottomRight,
        }),
        ...insetBorder(withAlpha(accent, 0.28), 1),
        boxShadow: `0 12px 32px ${withAlpha(AppColors.deepBlack, 0.35)}`,
        padding: '14px 16px',
        ...style,
      }}
    >
      {shimmer && <div className="wrapped-shimmer-sheen" aria-hidden />}
      <div style={{ position: 'relative', zIndex: 1 }}>{children}</div>
    </div>
  );
}

export function MotchiCameo({ line, accent = AppColors.roseQuartz }: { line: string; accent?: string }) {
  return (
    <div
      style={{
        position: 'relative',
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        padding: '11px 14px',
        borderRadius: AppRadius.lg,
        background: linear([withAlpha(AppColors.silk, 0.82), withAlpha(AppColors.velvet, 0.7)], {
          begin: Align.topLeft,
          end: Align.bottomRight,
        }),
        ...insetBorder(withAlpha(accent, 0.34), 1),
        boxShadow: `0 8px 24px ${withAlpha(accent, 0.14)}`,
      }}
    >
      <img
        src="/images/motchi_avatar.webp"
        alt="Motchi"
        decoding="async"
        className="wrapped-motchi-bob"
        style={{
          width: 40,
          height: 40,
          borderRadius: '50%',
          objectFit: 'cover',
          flexShrink: 0,
          border: `1.5px solid ${withAlpha(accent, 0.65)}`,
          boxShadow: `0 0 14px ${withAlpha(accent, 0.35)}`,
        }}
      />
      <div style={{ minWidth: 0 }}>
        <div
          style={{
            fontFamily: Fonts.body,
            fontSize: 10.5,
            fontWeight: 700,
            letterSpacing: 0.9,
            textTransform: 'uppercase',
            color: accent,
            marginBottom: 2,
          }}
        >
          Motchi says
        </div>
        <div style={{ fontFamily: Fonts.body, fontSize: 13, lineHeight: 1.4, color: Derived.textHigh }}>{line}</div>
      </div>
    </div>
  );
}

export function StatPill({
  label,
  value,
  numericValue,
  suffix = '',
  accent = AppColors.roseQuartz,
  delay = 220,
}: {
  label: string;
  value?: string;
  numericValue?: number;
  suffix?: string;
  accent?: string;
  delay?: number;
}) {
  return (
    <div
      style={{
        flex: '1 1 0',
        minWidth: 0,
        padding: '11px 10px',
        borderRadius: AppRadius.lg,
        background: linear([withAlpha(accent, 0.1), withAlpha(AppColors.velvet, 0.62)], {
          begin: Align.topCenter,
          end: Align.bottomCenter,
        }),
        ...insetBorder(withAlpha(accent, 0.26), 1),
        textAlign: 'center',
      }}
    >
      <div
        style={{
          fontFamily: Fonts.display,
          fontSize: 27,
          fontWeight: 700,
          lineHeight: 1.05,
          color: AppColors.petalWhite,
        }}
      >
        {numericValue != null ? <CountUp value={numericValue} suffix={suffix} delay={delay} /> : value}
      </div>
      <div
        style={{
          fontFamily: Fonts.body,
          fontSize: 11.5,
          fontWeight: 500,
          color: Derived.textMuted,
          marginTop: 4,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {label}
      </div>
    </div>
  );
}

export function TagChips({ items, accent }: { items: string[]; accent: string }) {
  if (items.length === 0) return null;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
      {items.map((item, idx) => (
        <span
          key={item}
          className="wrapped-beat-pop"
          style={{
            animationDelay: `${300 + idx * 70}ms`,
            padding: '5px 12px',
            borderRadius: AppRadius.full,
            background: withAlpha(accent, 0.16),
            ...insetBorder(withAlpha(accent, 0.34), 1),
            fontFamily: Fonts.body,
            fontSize: 12,
            fontWeight: 600,
            color: AppColors.petalWhite,
          }}
        >
          {item}
        </span>
      ))}
    </div>
  );
}

export function SpinningVinyl({ accent = AppColors.auroraTeal }: { accent?: string }) {
  return (
    <div style={{ position: 'relative', width: 72, height: 72, flexShrink: 0 }} aria-hidden>
      <div
        className="wrapped-vinyl-spin"
        style={{
          width: '100%',
          height: '100%',
          borderRadius: '50%',
          background: `radial-gradient(circle, ${AppArt.vinylCore} 0%, ${AppArt.vinylCore} 18%, ${accent} 19%, ${AppColors.deepRose} 36%, ${AppArt.vinylEdge} 38%, ${AppArt.vinylCore} 54%, ${AppArt.vinylEdge} 70%, ${AppArt.vinylCore} 100%)`,
          ...insetBorder(withAlpha(accent, 0.5), 1.5),
          boxShadow: `0 0 24px ${withAlpha(accent, 0.28)}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <div
          style={{
            width: 14,
            height: 14,
            borderRadius: '50%',
            background: AppColors.inkDeep,
            border: `2px solid ${AppColors.blushGold}`,
          }}
        />
      </div>
    </div>
  );
}

export function MusicEqualizer({ accent = AppColors.auroraTeal }: { accent?: string }) {
  const bars = [
    { anim: 'wrapped-eq-1 1.05s ease-in-out infinite', delay: '0ms', color: accent },
    { anim: 'wrapped-eq-2 0.92s ease-in-out infinite', delay: '120ms', color: AppColors.auroraRose },
    { anim: 'wrapped-eq-3 1.18s ease-in-out infinite', delay: '60ms', color: AppColors.blushGold },
    { anim: 'wrapped-eq-1 0.88s ease-in-out infinite', delay: '220ms', color: accent },
    { anim: 'wrapped-eq-2 1.12s ease-in-out infinite', delay: '90ms', color: AppColors.auroraLilac },
  ];
  return (
    <div style={{ display: 'inline-flex', alignItems: 'flex-end', gap: 3, height: 18 }} aria-hidden>
      {bars.map((b, i) => (
        <span
          key={i}
          className="eg-gate-eq"
          style={{
            width: 3,
            height: '100%',
            borderRadius: 2,
            background: b.color,
            transformOrigin: 'bottom center',
            animation: b.anim,
            animationDelay: b.delay,
          }}
        />
      ))}
    </div>
  );
}

const MONTH_LETTERS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'] as const;

export function MonthlyWaveChart({ counts, accent = AppColors.auroraRose }: { counts: number[]; accent?: string }) {
  const max = Math.max(1, ...counts);
  let peakIdx = 0;
  for (let i = 0; i < counts.length; i++) {
    if (counts[i] > counts[peakIdx]) peakIdx = i;
  }
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 5, height: 68, paddingTop: 6 }} aria-label="Monthly message rhythm">
      {MONTH_LETTERS.map((letter, idx) => {
        const val = counts[idx] ?? 0;
        const pct = Math.max(10, Math.round((val / max) * 100));
        const isPeak = idx === peakIdx && val > 0;
        return (
          <div key={`${letter}-${idx}`} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 5, height: '100%', justifyContent: 'flex-end' }}>
            <div style={{ width: '100%', flex: 1, display: 'flex', alignItems: 'flex-end' }}>
              <div
                className="wrapped-col-grow"
                style={{
                  width: '100%',
                  height: `${pct}%`,
                  animationDelay: `${220 + idx * 45}ms`,
                  borderRadius: AppRadius.xs,
                  background: isPeak
                    ? linear([AppColors.auroraGold, accent], { begin: Align.topCenter, end: Align.bottomCenter })
                    : withAlpha(val > 0 ? accent : AppColors.moonlight, val > 0 ? 0.36 : 0.1),
                  boxShadow: isPeak ? `0 0 12px ${withAlpha(AppColors.auroraGold, 0.55)}` : undefined,
                }}
              />
            </div>
            <span
              style={{
                fontFamily: Fonts.body,
                fontSize: 9.5,
                fontWeight: isPeak ? 700 : 500,
                color: isPeak ? AppColors.blushGold : Derived.textMuted,
                lineHeight: 1,
              }}
            >
              {letter}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function PosterImg({
  src,
  alt,
  aspect = '2 / 3',
  fallbackIcon = 'movie',
}: {
  src: string;
  alt: string;
  aspect?: string;
  fallbackIcon?: string;
}) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    return (
      <div
        style={{
          width: '100%',
          aspectRatio: aspect,
          borderRadius: AppRadius.md,
          background: linear([withAlpha(AppColors.plum, 0.75), withAlpha(AppColors.inkDeep, 0.9)], {
            begin: Align.topLeft,
            end: Align.bottomRight,
          }),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          ...insetBorder(withAlpha(AppColors.moonlight, 0.14), 1),
        }}
      >
        <Icon name={fallbackIcon} size={24} color={withAlpha(AppColors.roseQuartz, 0.65)} />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={alt}
      loading="eager"
      decoding="async"
      onError={() => setFailed(true)}
      style={{
        width: '100%',
        aspectRatio: aspect,
        objectFit: 'cover',
        borderRadius: AppRadius.md,
        display: 'block',
        background: AppColors.shimmerBase,
      }}
    />
  );
}
