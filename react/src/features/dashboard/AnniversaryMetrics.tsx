// Compact horological Keepsake Timepiece for time together since Feb 14, 2026.
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { motionReduced, reduceAmbientMotion } from '../../core/theme/motion';
import { useViewport } from '../../core/system/viewport';
import { Align, insetBorder, letterSpacing, linear, radial, shadowLayer } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { useVisibleInterval } from '../../core/utils/liveSource';
import { Icon } from '../../shared/widgets/Icon';
import {
  ANNIVERSARY_DATE,
  calculateAnniversary,
  totalDaysSinceAnniversary,
  totalDaysSinceOfficial,
  type AnniversaryCounter,
} from './anniversaryCounter';

export function AnniversaryMetrics() {
  const [minuteKey, setMinuteKey] = useState(() => Math.floor(Date.now() / 60_000));

  useVisibleInterval(() => setMinuteKey(Math.floor(Date.now() / 60_000)), 15_000, { onResume: true });

  const now = new Date(minuteKey * 60_000);
  const counter = calculateAnniversary(ANNIVERSARY_DATE, now);
  const totalDays = totalDaysSinceAnniversary(now);
  const officialDays = totalDaysSinceOfficial(now);

  return <KeepsakeClock counter={counter} totalDays={totalDays} officialDays={officialDays} />;
}

function LiveSecondsUnit() {
  const [seconds] = useState(() => calculateAnniversary(ANNIVERSARY_DATE, new Date()).seconds);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const valueRef = useRef<HTMLSpanElement | null>(null);
  const inViewRef = useRef(true);

  useEffect(() => {
    let id = 0;
    const sync = () => {
      if (valueRef.current) {
        valueRef.current.textContent = String(calculateAnniversary(ANNIVERSARY_DATE, new Date()).seconds).padStart(2, '0');
      }
    };
    const updateTimer = () => {
      const shouldRun = !document.hidden && inViewRef.current;
      if (shouldRun && !id) {
        sync();
        id = window.setInterval(sync, 1000);
      } else if (!shouldRun && id) {
        clearInterval(id);
        id = 0;
      }
    };
    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined' && hostRef.current) {
      observer = new IntersectionObserver(
        (entries) => {
          inViewRef.current = entries[0]?.isIntersecting ?? true;
          updateTimer();
        },
        { threshold: 0 },
      );
      observer.observe(hostRef.current);
    }
    updateTimer();
    document.addEventListener('visibilitychange', updateTimer);
    return () => {
      if (id) clearInterval(id);
      document.removeEventListener('visibilitychange', updateTimer);
      observer?.disconnect();
    };
  }, []);

  return (
    <div ref={hostRef} style={{ minWidth: 0 }}>
      <TimeUnit label="Sec" value={seconds} isLive valueRef={valueRef} />
    </div>
  );
}

const AMBIENT_SPARKLES = [
  { top: -4, left: -10, size: 11, delay: '0s', color: AppColors.auroraGold },
  { top: 2, right: -12, size: 9, delay: '1.1s', color: AppColors.auroraRose },
  { bottom: 2, right: -4, size: 8, delay: '2.1s', color: AppColors.petalWhite },
] as const;

const BURST_VECTORS: Array<{ bx: string; by: string; color: string; size: number }> = [
  { bx: '-34px', by: '-24px', color: AppColors.auroraGold, size: 10 },
  { bx: '0px', by: '-34px', color: AppColors.petalWhite, size: 8 },
  { bx: '36px', by: '-22px', color: AppColors.auroraRose, size: 10 },
  { bx: '-38px', by: '16px', color: AppColors.blushGold, size: 8 },
  { bx: '38px', by: '18px', color: AppColors.auroraGold, size: 9 },
  { bx: '4px', by: '30px', color: AppColors.roseQuartz, size: 8 },
];

function FourPointStar({ size, color }: { size: number; color: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden style={{ display: 'block' }}>
      <path
        d="M8 0.5L9.7 6.3L15.5 8L9.7 9.7L8 15.5L6.3 9.7L0.5 8L6.3 6.3L8 0.5Z"
        fill={color}
      />
    </svg>
  );
}

function HeroDaysNumber({ value, label }: { value: number; label: string }) {
  const [burstKey, setBurstKey] = useState(0);
  const { width, height } = useViewport();
  const reduced = reduceAmbientMotion(width, height);
  const burstReduced = motionReduced();

  return (
    <button
      type="button"
      className="bare-button"
      aria-label={`${value} ${label} — tap for sparkle`}
      onClick={() => !burstReduced && setBurstKey((k) => k + 1)}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '2px 4px',
        flexShrink: 0,
      }}
    >
      {/* Breathing warm gold-and-rose lantern aura behind the numerals */}
      <span
        aria-hidden
        className={reduced ? undefined : 'days-hero-aura'}
        style={{
          position: 'absolute',
          inset: '-14px -18px',
          borderRadius: '50%',
          background: radial(
            [withAlpha(AppColors.auroraGold, 0.3), withAlpha(AppColors.auroraRose, 0.14), AppColors.transparent],
            { size: [120, 84] },
          ),
          pointerEvents: 'none',
        }}
      />

      {/* Twinkling starlight glints around the number */}
      {!reduced &&
        AMBIENT_SPARKLES.map((s, idx) => (
          <span
            key={idx}
            aria-hidden
            className="days-hero-sparkle"
            style={{
              position: 'absolute',
              top: 'top' in s ? s.top : undefined,
              bottom: 'bottom' in s ? s.bottom : undefined,
              left: 'left' in s ? s.left : undefined,
              right: 'right' in s ? s.right : undefined,
              animationDelay: s.delay,
              pointerEvents: 'none',
            }}
          >
            <FourPointStar size={s.size} color={s.color} />
          </span>
        ))}

      {/* Tap celebration sparkle burst */}
      {burstKey > 0 && !burstReduced && (
        <span
          key={burstKey}
          aria-hidden
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
          }}
        >
          {BURST_VECTORS.map((v, idx) => (
            <span
              key={idx}
              className="days-burst-spark"
              style={
                {
                  position: 'absolute',
                  '--bx': v.bx,
                  '--by': v.by,
                } as CSSProperties
              }
            >
              <FourPointStar size={v.size} color={v.color} />
            </span>
          ))}
        </span>
      )}

      {/* Metallic liquid-gold sweeping numeral */}
      <span
        style={{
          display: 'inline-block',
          filter: reduced
            ? undefined
            : `drop-shadow(0 2px 12px ${withAlpha(AppColors.auroraGold, 0.42)}) drop-shadow(0 0 20px ${withAlpha(AppColors.auroraRose, 0.22)})`,
        }}
      >
        <span
          key={`shimmer-${burstKey}`}
          data-text={value}
          className={reduced ? 'tabular-nums' : 'tabular-nums days-hero-shimmer'}
          style={{
            position: 'relative',
            ...AppTypography.cormorantExtraBold,
            fontSize: 52,
            lineHeight: 0.92,
            letterSpacing: -1.2,
            ...(reduced
              ? {
                  color: AppColors.auroraGold,
                  textShadow: `0 2px 14px ${withAlpha(AppColors.auroraGold, 0.4)}`,
                }
              : {
                  backgroundImage: `linear-gradient(108deg, ${AppColors.auroraGold} 18%, ${AppColors.blushGold} 38%, ${AppColors.petalWhite} 50%, ${AppColors.auroraRose} 60%, ${AppColors.auroraGold} 80%)`,
                }),
          }}
        >
          {value}
        </span>
      </span>
    </button>
  );
}

function KeepsakeClock({
  counter,
  totalDays,
  officialDays,
}: {
  counter: AnniversaryCounter;
  totalDays: number;
  officialDays: number;
}) {
  const inYears = counter.years > 0;
  const heroValue = inYears ? counter.years : totalDays;
  const heroLabel = inYears ? (counter.years === 1 ? 'year together' : 'years together') : 'days together';
  const milestoneTag =
    counter.years === 0
      ? counter.months === 1
        ? '1 month'
        : `${counter.months} months`
      : counter.years === 1
        ? `${totalDays} days`
        : `${totalDays} days`;

  return (
    <div style={{ position: 'relative', width: '100%' }}>
      <div
        style={shadowLayer({ color: withAlpha(AppColors.inkDeep, 0.45), blur: 24, offset: [0, 10] }, { radius: AppRadius.x2 })}
        aria-hidden
      />
      <div
        style={{
          position: 'relative',
          overflow: 'hidden',
          borderRadius: AppRadius.x2,
          border: `1px solid ${withAlpha(AppColors.blushGold, 0.28)}`,
          background: linear(
            [
              withAlpha(AppColors.plum, 0.56),
              withAlpha(AppColors.velvet, 0.72),
              withAlpha(AppColors.inkDeep, 0.86),
            ],
            { begin: Align.topLeft, end: Align.bottomRight, stops: [0, 0.48, 1] },
          ),
          padding: '16px 18px 14px',
        }}
      >
        <div
          aria-hidden
          style={{
            position: 'absolute',
            top: 0,
            left: 28,
            right: 28,
            height: 1.2,
            background: linear(
              [
                AppColors.transparent,
                withAlpha(AppColors.blushGold, 0.45),
                withAlpha(AppColors.petalWhite, 0.7),
                withAlpha(AppColors.blushGold, 0.45),
                AppColors.transparent,
              ],
              { stops: [0, 0.25, 0.5, 0.75, 1] },
            ),
            pointerEvents: 'none',
          }}
        />

        {/* Hero readout row */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <HeroDaysNumber value={heroValue} label={heroLabel} />
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <span
                style={{
                  ...AppTypography.handwrittenBody,
                  fontSize: 20,
                  lineHeight: 1,
                  color: withAlpha(AppColors.blushGold, 0.95),
                }}
              >
                {heroLabel}
              </span>
              <span
                style={{
                  ...AppTypography.outfitWhite,
                  fontSize: 11,
                  color: withAlpha(AppColors.petalWhite, 0.62),
                  marginTop: 2,
                }}
              >
                {officialDays > 0
                  ? `${milestoneTag} · Official Sep 26 (${officialDays}d)`
                  : `Time together · ${milestoneTag}`}
              </span>
            </div>
          </div>

          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: '50%',
              background: linear([withAlpha(AppColors.auroraRose, 0.28), withAlpha(AppColors.deepRose, 0.12)]),
              ...insetBorder(withAlpha(AppColors.auroraRose, 0.48), 1),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
            aria-hidden
          >
            <Icon name="favorite" size={15} color={AppColors.auroraRose} />
          </div>
        </div>

        {/* Hairline divider */}
        <div
          aria-hidden
          style={{
            height: 1,
            margin: '12px 0 10px',
            background: linear([AppColors.transparent, withAlpha(AppColors.moonlight, 0.18), AppColors.transparent]),
          }}
        />

        {/* 5-column horological breakdown */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
            gap: 4,
            alignItems: 'center',
          }}
        >
          <TimeUnit label="Mos" value={counter.months} />
          <TimeUnit label="Days" value={counter.days} />
          <TimeUnit label="Hrs" value={counter.hours} />
          <TimeUnit label="Min" value={counter.minutes} />
          <LiveSecondsUnit />
        </div>
      </div>
    </div>
  );
}

function TimeUnit({
  label,
  value,
  isLive = false,
  valueRef,
}: {
  label: string;
  value: number;
  isLive?: boolean;
  valueRef?: React.RefObject<HTMLSpanElement | null>;
}) {
  const padded = String(value).padStart(2, '0');
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        padding: '5px 2px',
        borderRadius: AppRadius.sm,
        background: isLive ? withAlpha(AppColors.auroraRose, 0.08) : withAlpha(AppColors.moonlight, 0.04),
        border: `1px solid ${isLive ? withAlpha(AppColors.auroraRose, 0.22) : withAlpha(AppColors.moonlight, 0.07)}`,
      }}
    >
      <span
        ref={valueRef}
        className="tabular-nums"
        style={{
          ...AppTypography.cormorantBold,
          color: isLive ? AppColors.auroraRose : AppColors.auroraGold,
          fontSize: 22,
          lineHeight: 1.05,
        }}
      >
        {padded}
      </span>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 3, marginTop: 2 }}>
        {isLive && (
          <span
            aria-hidden
            style={{
              width: 4,
              height: 4,
              borderRadius: '50%',
              background: AppColors.auroraRose,
            }}
          />
        )}
        <span
          style={{
            ...AppTypography.outfitBold,
            fontSize: 8.5,
            ...letterSpacing(1.1),
            color: withAlpha(AppColors.roseQuartz, 0.8),
          }}
        >
          {label.toUpperCase()}
        </span>
      </div>
    </div>
  );
}
