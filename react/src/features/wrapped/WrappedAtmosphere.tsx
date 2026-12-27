// Living atmospheric stage for Everglow 2026 Wrapped:
// 1) Animated GPU-composited Aurora Orbs that shift mood per chapter
// 2) Lightweight canvas twinkling starlight + floating bokeh motes (pauses when hidden)
// 3) Scoped keyframes CSS for kinetic slide choreography (respects prefers-reduced-motion)
import { useEffect, useRef } from 'react';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { motionReduced } from '../../core/theme/motion';

export const WRAPPED_KEYFRAMES_CSS = `
@keyframes wrapped-enter-next {
  from { opacity: 0; transform: translate3d(28px, 0, 0) scale(0.975); }
  to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
}
@keyframes wrapped-enter-prev {
  from { opacity: 0; transform: translate3d(-28px, 0, 0) scale(0.975); }
  to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
}
@keyframes wrapped-beat-up {
  from { opacity: 0; transform: translate3d(0, 22px, 0) scale(0.97); }
  to { opacity: 1; transform: translate3d(0, 0, 0) scale(1); }
}
@keyframes wrapped-beat-pop {
  0% { opacity: 0; transform: scale(0.82) translate3d(0, 12px, 0); }
  70% { opacity: 1; transform: scale(1.03) translate3d(0, -1px, 0); }
  100% { opacity: 1; transform: scale(1) translate3d(0, 0, 0); }
}
@keyframes wrapped-beat-tilt-l {
  from { opacity: 0; transform: translate3d(-16px, 24px, 0) rotate(-7deg) scale(0.9); }
  to { opacity: 1; transform: translate3d(0, 0, 0) rotate(-2.5deg) scale(1); }
}
@keyframes wrapped-beat-tilt-r {
  from { opacity: 0; transform: translate3d(16px, 24px, 0) rotate(7deg) scale(0.9); }
  to { opacity: 1; transform: translate3d(0, 0, 0) rotate(2.2deg) scale(1); }
}
@keyframes wrapped-orb-a {
  0%, 100% { transform: translate3d(-8%, -6%, 0) scale(1); }
  50% { transform: translate3d(10%, 9%, 0) scale(1.16); }
}
@keyframes wrapped-orb-b {
  0%, 100% { transform: translate3d(8%, 6%, 0) scale(1.08); }
  50% { transform: translate3d(-10%, -8%, 0) scale(0.94); }
}
@keyframes wrapped-orb-c {
  0%, 100% { transform: translate3d(0%, 4%, 0) scale(0.96); }
  50% { transform: translate3d(-6%, -10%, 0) scale(1.12); }
}
@keyframes wrapped-spin-slow {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
@keyframes wrapped-vinyl-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
@keyframes wrapped-eq-1 {
  0%, 100% { transform: scaleY(0.28); }
  45% { transform: scaleY(0.96); }
  75% { transform: scaleY(0.5); }
}
@keyframes wrapped-eq-2 {
  0%, 100% { transform: scaleY(0.65); }
  35% { transform: scaleY(0.25); }
  70% { transform: scaleY(1); }
}
@keyframes wrapped-eq-3 {
  0%, 100% { transform: scaleY(0.4); }
  50% { transform: scaleY(0.88); }
  80% { transform: scaleY(0.32); }
}
@keyframes wrapped-shimmer {
  0% { transform: translate3d(-140%, 0, 0) skewX(-22deg); }
  55%, 100% { transform: translate3d(240%, 0, 0) skewX(-22deg); }
}
@keyframes wrapped-heart-pulse {
  0%, 100% { transform: scale(1); opacity: 0.65; }
  40% { transform: scale(1.22); opacity: 0.2; }
  70% { transform: scale(1.06); opacity: 0.45; }
}
@keyframes wrapped-motchi-bob {
  0%, 100% { transform: translate3d(0, 0, 0) rotate(-1.5deg); }
  50% { transform: translate3d(0, -5px, 0) rotate(1.5deg); }
}
@keyframes wrapped-bar-grow {
  from { transform: scaleX(0); }
  to { transform: scaleX(1); }
}
@keyframes wrapped-text-shimmer {
  0%, 100% { opacity: 0; }
  50% { opacity: 1; }
}
@keyframes wrapped-sparkle-twinkle {
  0%, 100% { opacity: 0.35; transform: scale(0.82) rotate(0deg); }
  50% { opacity: 1; transform: scale(1.18) rotate(18deg); }
}
@keyframes wrapped-tap-ripple {
  from { opacity: 0.55; transform: translate(-50%, -50%) scale(0.2); }
  to { opacity: 0; transform: translate(-50%, -50%) scale(2.6); }
}
@keyframes wrapped-col-grow {
  from { transform: scaleY(0.05); opacity: 0.25; }
  to { transform: scaleY(1); opacity: 1; }
}
@keyframes wrapped-float-heart {
  0% { opacity: 0; transform: translate3d(0, 0, 0) scale(0.45) rotate(0deg); }
  18% { opacity: 0.95; transform: translate3d(var(--hx, 6px), -34px, 0) scale(1.1) rotate(var(--hr, 8deg)); }
  100% { opacity: 0; transform: translate3d(var(--hx2, -12px), -190px, 0) scale(0.75) rotate(var(--hr2, -12deg)); }
}
.wrapped-col-grow {
  transform-origin: bottom center;
  animation: wrapped-col-grow 720ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.wrapped-stage-next {
  animation: wrapped-enter-next 420ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.wrapped-stage-prev {
  animation: wrapped-enter-prev 420ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.wrapped-beat-up {
  animation: wrapped-beat-up 520ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.wrapped-beat-pop {
  animation: wrapped-beat-pop 520ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.wrapped-beat-tilt-l {
  animation: wrapped-beat-tilt-l 580ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.wrapped-beat-tilt-r {
  animation: wrapped-beat-tilt-r 580ms cubic-bezier(0.22, 1, 0.36, 1) both;
}
.wrapped-orb-a { animation: wrapped-orb-a 11s ease-in-out infinite; will-change: transform; }
.wrapped-orb-b { animation: wrapped-orb-b 14s ease-in-out infinite; will-change: transform; }
.wrapped-orb-c { animation: wrapped-orb-c 9.5s ease-in-out infinite; will-change: transform; }
.wrapped-spin-slow { animation: wrapped-spin-slow 18s linear infinite; will-change: transform; }
.wrapped-vinyl-spin { animation: wrapped-vinyl-spin 5.4s linear infinite; will-change: transform; }
.wrapped-motchi-bob { animation: wrapped-motchi-bob 3.2s ease-in-out infinite; will-change: transform; }
.wrapped-heart-ring { animation: wrapped-heart-pulse 2.2s ease-out infinite; will-change: transform, opacity; }
.wrapped-bar-grow { transform-origin: left center; animation: wrapped-bar-grow 900ms cubic-bezier(0.22, 1, 0.36, 1) 260ms both; }
.wrapped-sparkle { animation: wrapped-sparkle-twinkle 2.6s ease-in-out infinite; will-change: transform, opacity; }
.wrapped-shimmer-sheen {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  border-radius: inherit;
}
.wrapped-shimmer-sheen::after {
  content: '';
  position: absolute;
  top: -20%;
  bottom: -20%;
  width: 44%;
  background: linear-gradient(90deg, ${withAlpha(AppColors.petalWhite, 0)}, ${withAlpha(AppColors.petalWhite, 0.14)}, ${withAlpha(AppColors.auroraGold, 0.18)}, ${withAlpha(AppColors.petalWhite, 0)});
  animation: wrapped-shimmer 4.6s ease-in-out infinite;
  will-change: transform;
}
.wrapped-text-glow {
  position: relative;
  display: inline-block;
  background-size: 100% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.wrapped-text-glow[data-text]::after {
  content: attr(data-text);
  content: attr(data-text) / "";
  position: absolute;
  inset: 0;
  background-image: linear-gradient(108deg, ${AppColors.petalWhite} 15%, ${AppColors.auroraGold} 45%, ${AppColors.petalWhite} 65%, ${AppColors.auroraRose} 90%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  pointer-events: none;
  opacity: 0;
  will-change: opacity;
  animation: wrapped-text-shimmer 5s ease-in-out infinite;
}
@media (prefers-reduced-motion: reduce) {
  .wrapped-stage-next,
  .wrapped-stage-prev,
  .wrapped-beat-up,
  .wrapped-beat-pop,
  .wrapped-beat-tilt-l,
  .wrapped-beat-tilt-r,
  .wrapped-orb-a,
  .wrapped-orb-b,
  .wrapped-orb-c,
  .wrapped-spin-slow,
  .wrapped-vinyl-spin,
  .wrapped-motchi-bob,
  .wrapped-heart-ring,
  .wrapped-bar-grow,
  .wrapped-sparkle,
  .wrapped-shimmer-sheen::after,
  .wrapped-text-glow[data-text]::after,
  .wrapped-col-grow {
    animation: none !important;
  }
  .wrapped-shimmer-sheen::after { opacity: 0; }
  .wrapped-heart-ring { opacity: 0.45; }
}
`;

export function WrappedAuroraOrbs({
  primary,
  secondary,
  accent,
}: {
  primary: string;
  secondary: string;
  accent: string;
}) {
  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: 'none' }} aria-hidden>
      <div
        className="wrapped-orb-a"
        style={{
          position: 'absolute',
          top: '-18%',
          left: '-22%',
          width: '82%',
          aspectRatio: '1 / 1',
          borderRadius: '50%',
          background: `radial-gradient(circle, ${withAlpha(primary, 0.34)} 0%, ${withAlpha(primary, 0.1)} 42%, ${withAlpha(primary, 0)} 72%)`,
          transition: 'background 700ms ease',
        }}
      />
      <div
        className="wrapped-orb-b"
        style={{
          position: 'absolute',
          bottom: '-22%',
          right: '-24%',
          width: '88%',
          aspectRatio: '1 / 1',
          borderRadius: '50%',
          background: `radial-gradient(circle, ${withAlpha(secondary, 0.28)} 0%, ${withAlpha(secondary, 0.08)} 46%, ${withAlpha(secondary, 0)} 74%)`,
          transition: 'background 700ms ease',
        }}
      />
      <div
        className="wrapped-orb-c"
        style={{
          position: 'absolute',
          top: '32%',
          right: '-18%',
          width: '58%',
          aspectRatio: '1 / 1',
          borderRadius: '50%',
          background: `radial-gradient(circle, ${withAlpha(accent, 0.2)} 0%, ${withAlpha(accent, 0)} 70%)`,
          transition: 'background 700ms ease',
        }}
      />
    </div>
  );
}

type StarParticle = {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  phase: number;
  speed: number;
  kind: 'star' | 'bokeh';
  tint: number;
};

/** Subtle floating starlight + bokeh embers tinted to each chapter's palette. */
function makeGlowSprite(color: string, peakAlpha: number, size: number, innerStop: number): HTMLCanvasElement {
  const sprite = document.createElement('canvas');
  sprite.width = size;
  sprite.height = size;
  const sctx = sprite.getContext('2d');
  if (sctx) {
    const half = size / 2;
    const grad = sctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0, withAlpha(color, peakAlpha));
    grad.addColorStop(innerStop, withAlpha(color, peakAlpha * 0.6));
    grad.addColorStop(1, withAlpha(color, 0));
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, size, size);
  }
  return sprite;
}

export function WrappedStarfield({ accent }: { accent: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const accentRef = useRef(accent);
  accentRef.current = accent;

  useEffect(() => {
    if (motionReduced()) return;
    const el = canvasRef.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;

    let width = 0;
    let height = 0;
    const applySize = (w: number, h: number) => {
      const nextW = Math.max(0, Math.round(w));
      const nextH = Math.max(0, Math.round(h));
      if (nextW === width && nextH === height) return;
      width = nextW;
      height = nextH;
      el.width = Math.max(1, width);
      el.height = Math.max(1, height);
    };
    const resizeFallback = () => applySize(el.clientWidth, el.clientHeight);
    resizeFallback();

    const sizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const rect = entries[0]?.contentRect;
            if (rect) applySize(rect.width, rect.height);
          })
        : null;
    sizeObserver?.observe(el);
    if (!sizeObserver) window.addEventListener('resize', resizeFallback);

    const particles: StarParticle[] = Array.from({ length: 34 }, (_, i) => ({
      x: Math.random() * Math.max(320, width),
      y: Math.random() * Math.max(600, height),
      r: i < 24 ? 0.9 + Math.random() * 1.5 : 3.2 + Math.random() * 5.2,
      vy: -(6 + Math.random() * 14),
      vx: (Math.random() - 0.5) * 6,
      phase: Math.random() * Math.PI * 2,
      speed: 1.2 + Math.random() * 2.2,
      kind: i < 24 ? 'star' : 'bokeh',
      tint: i % 3,
    }));

    let spriteAccent = '';
    let bokehSprites: HTMLCanvasElement[] = [];
    let starSprites: HTMLCanvasElement[] = [];
    const ensureSprites = (nextAccent: string) => {
      if (nextAccent === spriteAccent && bokehSprites.length === 3) return;
      spriteAccent = nextAccent;
      const palette = [AppColors.petalWhite, AppColors.blushGold, nextAccent];
      bokehSprites = palette.map((c) => makeGlowSprite(c, 0.26, 48, 0.2));
      starSprites = palette.map((c) => makeGlowSprite(c, 0.62, 16, 0.45));
    };

    type ShootingStar = { x: number; y: number; vx: number; vy: number; life: number; maxLife: number };
    let shooter: ShootingStar | null = null;
    let nextShootAt = performance.now() + 2600;

    let raf = 0;
    let budgetTimer = 0;
    let lastDraw = 0;
    let last = performance.now();
    const FRAME_BUDGET_MS = 42;

    const frame = (now: number) => {
      raf = 0;
      if (document.hidden) return;
      if (lastDraw && now - lastDraw < FRAME_BUDGET_MS) {
        const wait = FRAME_BUDGET_MS - (now - lastDraw);
        budgetTimer = window.setTimeout(() => {
          budgetTimer = 0;
          if (!document.hidden) raf = window.requestAnimationFrame(frame);
        }, wait);
        return;
      }
      lastDraw = now;
      const dt = Math.min(0.06, Math.max(0.004, (now - last) / 1000));
      last = now;
      if (width <= 0 || height <= 0) {
        raf = window.requestAnimationFrame(frame);
        return;
      }

      ensureSprites(accentRef.current);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);

      const t = now / 1000;

      for (const p of particles) {
        p.y += p.vy * dt;
        p.x += (p.vx + Math.sin(t * 0.7 + p.phase) * 4) * dt;
        if (p.y < -16) {
          p.y = height + 16;
          p.x = Math.random() * width;
        }
        if (p.x < -16) p.x = width + 16;
        if (p.x > width + 16) p.x = -16;

        const twinkle = 0.32 + 0.68 * (0.5 + 0.5 * Math.sin(t * p.speed + p.phase));
        const isBokeh = p.kind === 'bokeh';
        const sprite = (isBokeh ? bokehSprites : starSprites)[p.tint] ?? bokehSprites[0];
        const drawR = isBokeh ? p.r * 2.4 : p.r * 2;
        ctx.globalAlpha = twinkle;
        ctx.drawImage(sprite, p.x - drawR, p.y - drawR, drawR * 2, drawR * 2);
      }
      ctx.globalAlpha = 1;

      if (!shooter && now >= nextShootAt) {
        shooter = {
          x: width * (0.15 + Math.random() * 0.5),
          y: height * (0.08 + Math.random() * 0.22),
          vx: 310 + Math.random() * 110,
          vy: 145 + Math.random() * 65,
          life: 0,
          maxLife: 0.72,
        };
        nextShootAt = now + 5200 + Math.random() * 4000;
      }
      if (shooter) {
        shooter.life += dt;
        shooter.x += shooter.vx * dt;
        shooter.y += shooter.vy * dt;
        const progress = shooter.life / shooter.maxLife;
        if (progress >= 1) {
          shooter = null;
        } else {
          const alpha = Math.sin(progress * Math.PI) * 0.85;
          const tailX = shooter.x - shooter.vx * 0.12;
          const tailY = shooter.y - shooter.vy * 0.12;
          const grad = ctx.createLinearGradient(tailX, tailY, shooter.x, shooter.y);
          grad.addColorStop(0, withAlpha(AppColors.blushGold, 0));
          grad.addColorStop(1, withAlpha(AppColors.petalWhite, alpha));
          ctx.strokeStyle = grad;
          ctx.lineWidth = 1.8;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(tailX, tailY);
          ctx.lineTo(shooter.x, shooter.y);
          ctx.stroke();
        }
      }

      raf = window.requestAnimationFrame(frame);
    };

    const onVis = () => {
      if (document.hidden) {
        if (raf) {
          window.cancelAnimationFrame(raf);
          raf = 0;
        }
        if (budgetTimer) {
          window.clearTimeout(budgetTimer);
          budgetTimer = 0;
        }
      } else if (!raf && !budgetTimer) {
        last = performance.now();
        raf = window.requestAnimationFrame(frame);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    if (!document.hidden) raf = window.requestAnimationFrame(frame);

    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(budgetTimer);
      document.removeEventListener('visibilitychange', onVis);
      sizeObserver?.disconnect();
      if (!sizeObserver) window.removeEventListener('resize', resizeFallback);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
      }}
    />
  );
}
