// Port of lib/features/dashboard/presentation/widgets/dashboard_load_veil.dart.
import { useEffect, useRef, useState } from 'react';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { Curves, motionReduced, orZero } from '../../core/theme/motion';
import { letterSpacing, linear } from '../../core/theme/paint';
import { Icon } from '../../shared/widgets/Icon';

let requestedAfterPasscode = false;

export const DashboardLoadVeilControl = {
  requestPasscodeLoader() {
    requestedAfterPasscode = true;
  },
  consumePasscodeLoaderRequest(): boolean {
    const requested = requestedAfterPasscode;
    requestedAfterPasscode = false;
    return requested;
  },
};

export function labelForPercent(percent: number): string {
  if (percent < 18) return 'opening the door…';
  if (percent < 36) return 'gathering memories…';
  if (percent < 54) return 'checking your dates…';
  if (percent < 72) return 'unsealing letters…';
  if (percent < 88) return 'waking the garden…';
  if (percent < 100) return 'counting your stars…';
  return 'opening your story…';
}

export function DashboardLoadVeil({
  visible,
  onSkip,
  onComplete,
}: {
  visible: boolean;
  onSkip?: () => void;
  onComplete?: () => void;
}) {
  const [rendered, setRendered] = useState(visible);
  const pctRef = useRef<HTMLSpanElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const labelRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const lastPct = useRef(1);

  useEffect(() => {
    if (visible) setRendered(true);
    else {
      const t = window.setTimeout(() => setRendered(false), orZero(500));
      return () => window.clearTimeout(t);
    }
  }, [visible]);

  const writePct = (pct: number) => {
    if (pct === lastPct.current) return;
    lastPct.current = pct;
    if (pctRef.current) pctRef.current.textContent = `${pct}%`;
    if (barRef.current) barRef.current.style.width = `${pct}%`;
    if (labelRef.current) labelRef.current.textContent = labelForPercent(pct);
    const root = rootRef.current;
    if (root) {
      root.dataset.pct = String(pct);
      root.setAttribute('aria-label', `Loading your story, ${pct}%`);
    }
  };

  useEffect(() => {
    if (!visible) return;
    if (motionReduced()) {
      writePct(100);
      const t = window.setTimeout(() => {
        onComplete?.();
        onSkip?.();
      }, 250);
      return () => window.clearTimeout(t);
    }
    const dur = Math.max(1, orZero(2200));
    const start = performance.now();
    let raf = 0;
    let completeTimer = 0;
    const tick = (now: number) => {
      const raw = Math.min(1, (now - start) / dur);
      const eased = Curves.easeInOutCubic(raw);
      writePct(Math.min(100, Math.max(1, Math.round(Math.max(0.01, eased) * 100))));
      if (raw < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        completeTimer = window.setTimeout(() => {
          onComplete?.();
          onSkip?.();
        }, orZero(250));
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(completeTimer);
    };
  }, [visible, onComplete, onSkip]);

  if (!rendered) return null;

  const pct = Math.min(100, Math.max(1, Math.round((visible ? lastPct.current / 100 : 1) * 100)));
  const label = labelForPercent(pct);

  return (
    <div
      ref={rootRef}
      data-pct={pct}
      aria-label={`Loading your story, ${pct}%`}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 900,
        pointerEvents: visible ? 'auto' : 'none',
        opacity: visible ? 1 : 0,
        transition: `opacity ${orZero(500)}ms ease-out`,
        background: linear([AppColors.inkDeep, AppColors.twilight, AppColors.velvet], { stops: [0, 0.55, 1] }),
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <div className="eg-veil-heart" style={{ display: 'flex' }}>
          <Icon name="favorite" size={26} color={AppColors.auroraRose} />
        </div>
        <div style={{ height: 10 }} />
        <div
          style={{
            color: withAlpha(AppColors.petalWhite, 0.85),
            fontSize: 11,
            fontWeight: 600,
            ...letterSpacing(4),
          }}
        >
          EVERGLOW
        </div>
        <div style={{ height: 14 }} />
        <div
          style={{
            color: withAlpha(AppColors.petalWhite, 0.9),
            fontSize: 28,
            fontWeight: 600,
            ...letterSpacing(1),
            fontVariantNumeric: 'tabular-nums',
          }}
        >
        <span ref={pctRef}>{pct}%</span>
        </div>
        <div style={{ height: 10 }} />
        <div
          style={{
            width: 140,
            height: 2,
            borderRadius: 2,
            overflow: 'hidden',
            background: 'rgba(245, 239, 230, 0.15)',
          }}
        >
          <div
            ref={barRef}
            style={{
              width: `${pct}%`,
              height: '100%',
              background: AppColors.blushGold,
            }}
          />
        </div>
        <div style={{ height: 8 }} />
        <div
          ref={labelRef}
          style={{
            color: withAlpha(AppColors.petalWhite, 0.45),
            fontSize: 10,
            ...letterSpacing(0.3),
          }}
        >
          {label}
        </div>
        {onSkip && (
          <>
            <div style={{ height: 22 }} />
            <button
              type="button"
              className="bare-button"
              onClick={onSkip}
              style={{
                color: withAlpha(AppColors.petalWhite, 0.7),
                fontSize: 12,
                fontWeight: 600,
                padding: '10px 22px',
                borderRadius: 999,
                border: `1px solid ${withAlpha(AppColors.blushGold, 0.3)}`,
              }}
            >
              Skip
            </button>
          </>
        )}
      </div>
    </div>
  );
}
