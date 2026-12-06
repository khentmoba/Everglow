// Port of drawOrigamiStar (star_widget.dart), web branch: flat glow and core
// circles, ten lit facets, five creases and an optional four-point sparkle.
import { AppColors } from '../../core/theme/colors';
import { setBoundedCache } from '../../core/utils/boundedCache';

type Rgb = [number, number, number];

// ci:logout-safe-cache — static hex color to RGB lookup table, no user data.
const rgbCache = new Map<string, Rgb>();
const rgb = (hex: string): Rgb => {
  const cached = rgbCache.get(hex);
  if (cached) return cached;
  const n = parseInt(hex.slice(1, 7), 16);
  const parsed: Rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  setBoundedCache(rgbCache, hex, parsed, 32);
  return parsed;
};
const css = ([r, g, b]: Rgb, a: number) => `rgba(${r},${g},${b},${Math.min(1, Math.max(0, a))})`;
const lerp = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const WHITE = rgb(AppColors.petalWhite);
const INK = rgb(AppColors.inkDeep);
const POINTS = 5;
const UNIT_TIPS: Array<[number, number]> = Array.from({ length: POINTS }, (_, i) => {
  const a = -Math.PI / 2 + (i * 2 * Math.PI) / POINTS;
  return [Math.cos(a), Math.sin(a)];
});
const UNIT_VALLEYS: Array<[number, number]> = Array.from({ length: POINTS }, (_, i) => {
  const a = -Math.PI / 2 + (i * 2 * Math.PI) / POINTS + Math.PI / POINTS;
  return [Math.cos(a), Math.sin(a)];
});
const FACET_FACTORS: Array<[number, number]> = Array.from({ length: POINTS }, (_, i) => {
  const angle = -Math.PI / 2 + (i * 2 * Math.PI) / POINTS;
  const light = -0.5 * Math.cos(angle) - 0.7 * Math.sin(angle);
  return [
    clamp(0.15 + light * 0.18 - 0.1, -0.2, 0.35),
    clamp(0.28 + light * 0.2 + 0.12, -0.12, 0.45),
  ];
});

/** Draws a star centred on the context's origin. */
export function drawOrigamiStar(
  ctx: CanvasRenderingContext2D,
  {
    color,
    size,
    opacity = 1,
    glowIntensity = 1,
    sparkle = 0,
  }: { color: string; size: number; opacity?: number; glowIntensity?: number; sparkle?: number },
) {
  const o = clamp(opacity, 0, 1);
  if (o <= 0.001) return;
  const c = rgb(color);
  const outer = size * 0.5;
  const inner = size * 0.26;
  const glow = size * 1.25;

  if (glowIntensity > 0.05) {
    const halo = ctx.createRadialGradient(0, 0, size * 0.08, 0, 0, glow);
    halo.addColorStop(0, css(c, 0.36 * glowIntensity * o));
    halo.addColorStop(0.45, css(c, 0.14 * glowIntensity * o));
    halo.addColorStop(1, css(c, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, 0, glow, 0, Math.PI * 2);
    ctx.fill();
  }

  const facet = (factor: number, ax: number, ay: number, bx: number, by: number) => {
    const shade = factor >= 0 ? lerp(c, WHITE, factor) : lerp(c, INK, -factor * 0.45);
    ctx.fillStyle = css(shade, o);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.closePath();
    ctx.fill();
  };
  for (let i = 0; i < POINTS; i++) {
    const tip = UNIT_TIPS[i];
    const valley = UNIT_VALLEYS[i];
    const prevValley = UNIT_VALLEYS[(i - 1 + POINTS) % POINTS];
    const [f1, f2] = FACET_FACTORS[i];
    facet(f1, tip[0] * outer, tip[1] * outer, valley[0] * inner, valley[1] * inner);
    facet(f2, prevValley[0] * inner, prevValley[1] * inner, tip[0] * outer, tip[1] * outer);
  }

  ctx.strokeStyle = css(WHITE, 0.35 * o);
  ctx.lineWidth = 0.7;
  ctx.beginPath();
  for (const [ux, uy] of UNIT_TIPS) {
    ctx.moveTo(0, 0);
    ctx.lineTo(ux * outer, uy * outer);
  }
  ctx.stroke();

  const core = size * 0.19;
  const centerGlow = ctx.createRadialGradient(0, 0, 0, 0, 0, core);
  centerGlow.addColorStop(0, css(WHITE, 0.92 * o));
  centerGlow.addColorStop(0.45, css(WHITE, 0.48 * o));
  centerGlow.addColorStop(1, css(c, 0));
  ctx.fillStyle = centerGlow;
  ctx.beginPath();
  ctx.arc(0, 0, core, 0, Math.PI * 2);
  ctx.fill();

  if (sparkle > 0.05) {
    const len = size * 0.55 * sparkle;
    const width = size * 0.11 * sparkle;
    ctx.fillStyle = css(WHITE, 0.85 * sparkle * o);
    ctx.beginPath();
    ctx.moveTo(0, -len);
    ctx.quadraticCurveTo(0, 0, width, 0);
    ctx.quadraticCurveTo(0, 0, 0, len);
    ctx.quadraticCurveTo(0, 0, -width, 0);
    ctx.quadraticCurveTo(0, 0, 0, -len);
    ctx.closePath();
    ctx.fill();
  }
}
