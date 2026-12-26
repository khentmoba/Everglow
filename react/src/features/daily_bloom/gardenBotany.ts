// Shared botany primitives and pot/leaf/bud painting for the garden.
import { AppArt, AppColors, withAlpha } from '../../core/theme/colors';

export const DESIGN = 190;
export const CX = DESIGN / 2;
export const POT_TOP = 140;
const POT_BOTTOM = 182;
export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export type PotPalette = { light: string; body: string; rim: string };

export const POTS: Record<string, PotPalette> = {
  lily: { light: AppArt.lilyPotLight, body: AppArt.lilyPot, rim: AppArt.lilyPotRim },
  rose: { light: AppArt.rosePotLight, body: AppArt.rosePot, rim: AppArt.roseRim },
  tulip: { light: AppArt.tulipPotLight, body: AppArt.tulipPot, rim: AppArt.tulipRim },
  sunflower: { light: AppArt.sunflowerPotLight, body: AppArt.sunflowerPot, rim: AppArt.sunflowerPotRim },
  sakura: { light: AppArt.sakuraPotLight, body: AppArt.sakuraPot, rim: AppArt.barkDeep },
};

export function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

export function quadPoint(p0: [number, number], p1: [number, number], p2: [number, number], t: number): [number, number] {
  const u = 1 - t;
  return [u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]];
}

export function drawPot(ctx: CanvasRenderingContext2D, palette: PotPalette) {
  const topW = 64;
  const bottomW = 50;

  ctx.fillStyle = withAlpha(AppColors.inkDeep, 0.45);
  ctx.beginPath();
  ctx.ellipse(CX, POT_BOTTOM + 1, 36, 6, 0, 0, TAU);
  ctx.fill();

  const bodyGrad = ctx.createLinearGradient(CX - topW / 2, POT_TOP, CX + topW / 2, POT_BOTTOM);
  bodyGrad.addColorStop(0, palette.light);
  bodyGrad.addColorStop(0.58, palette.body);
  bodyGrad.addColorStop(1, palette.rim);
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(CX - topW / 2, POT_TOP);
  ctx.lineTo(CX + topW / 2, POT_TOP);
  ctx.quadraticCurveTo(CX + bottomW / 2 + 2, POT_BOTTOM - 14, CX + bottomW / 2, POT_BOTTOM - 7);
  ctx.quadraticCurveTo(CX + bottomW / 2, POT_BOTTOM, CX + bottomW / 2 - 7, POT_BOTTOM);
  ctx.lineTo(CX - bottomW / 2 + 7, POT_BOTTOM);
  ctx.quadraticCurveTo(CX - bottomW / 2, POT_BOTTOM, CX - bottomW / 2, POT_BOTTOM - 7);
  ctx.quadraticCurveTo(CX - bottomW / 2 - 2, POT_BOTTOM - 14, CX - topW / 2, POT_TOP);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = withAlpha(AppColors.petalWhite, 0.22);
  ctx.beginPath();
  ctx.moveTo(CX - topW / 2 + 6, POT_TOP + 5);
  ctx.quadraticCurveTo(CX - topW / 2 + 10, POT_BOTTOM - 20, CX - bottomW / 2 + 10, POT_BOTTOM - 9);
  ctx.lineTo(CX - bottomW / 2 + 16, POT_BOTTOM - 9);
  ctx.quadraticCurveTo(CX - topW / 2 + 17, POT_BOTTOM - 20, CX - topW / 2 + 13, POT_TOP + 5);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = withAlpha(palette.rim, 0.35);
  ctx.beginPath();
  ctx.moveTo(CX + topW / 2 - 10, POT_TOP + 5);
  ctx.quadraticCurveTo(CX + topW / 2 - 8, POT_BOTTOM - 20, CX + bottomW / 2 - 6, POT_BOTTOM - 9);
  ctx.lineTo(CX + bottomW / 2, POT_BOTTOM - 9);
  ctx.quadraticCurveTo(CX + bottomW / 2 + 1, POT_BOTTOM - 20, CX + topW / 2, POT_TOP);
  ctx.closePath();
  ctx.fill();

  const rimW = topW + 10;
  const rimGrad = ctx.createLinearGradient(0, POT_TOP - 6, 0, POT_TOP + 5);
  rimGrad.addColorStop(0, palette.light);
  rimGrad.addColorStop(0.55, palette.body);
  rimGrad.addColorStop(1, palette.rim);
  ctx.fillStyle = rimGrad;
  roundRect(ctx, CX - rimW / 2, POT_TOP - 5, rimW, 10, 5);
  ctx.fill();

  ctx.fillStyle = withAlpha(AppColors.petalWhite, 0.5);
  roundRect(ctx, CX - rimW / 2 + 5, POT_TOP - 3.6, rimW - 10, 1.7, 1);
  ctx.fill();

  ctx.fillStyle = AppArt.gardenSoil;
  ctx.beginPath();
  ctx.ellipse(CX, POT_TOP - 4, topW / 2 - 4, 3.4, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = withAlpha(AppArt.gardenSoilLight, 0.8);
  ctx.beginPath();
  ctx.ellipse(CX - 8, POT_TOP - 4.6, 9, 1.5, 0, 0, TAU);
  ctx.fill();
}

export function drawStem(
  ctx: CanvasRenderingContext2D,
  start: [number, number],
  ctrl: [number, number],
  end: [number, number],
  width: number,
  woody = false,
) {
  const grad = ctx.createLinearGradient(start[0], start[1], end[0], end[1]);
  grad.addColorStop(0, woody ? AppArt.bark : AppArt.gardenStemDark);
  grad.addColorStop(1, woody ? AppArt.barkDeep : AppArt.gardenLeafMid);
  ctx.strokeStyle = grad;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(start[0], start[1]);
  ctx.quadraticCurveTo(ctrl[0], ctrl[1], end[0], end[1]);
  ctx.stroke();

  if (!woody) {
    ctx.strokeStyle = withAlpha(AppArt.gardenLeafLight, 0.55);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(start[0] - 1, start[1] - 2);
    ctx.quadraticCurveTo(ctrl[0] - 1, ctrl[1], end[0] - 1, end[1]);
    ctx.stroke();
  }
}

export function drawSideLeaf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  side: 1 | -1,
  rise: number,
  len: number,
  wid: number,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(side === 1 ? -rise : Math.PI + rise);
  ctx.scale(1, side === 1 ? 1 : -1);
  const grad = ctx.createLinearGradient(0, -wid, len, wid);
  grad.addColorStop(0, AppArt.gardenLeafDeep);
  grad.addColorStop(0.55, AppArt.gardenLeafMid);
  grad.addColorStop(1, AppArt.gardenLeafLight);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(len * 0.24, -wid, len * 0.72, -wid * 0.85, len, -wid * 0.06);
  ctx.bezierCurveTo(len * 0.7, wid * 0.75, len * 0.26, wid * 0.7, 0, 0);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = withAlpha(AppArt.gardenLeafDeep, 0.55);
  ctx.lineWidth = 0.7;
  ctx.stroke();
  ctx.strokeStyle = withAlpha(AppArt.gardenLeafLight, 0.6);
  ctx.lineWidth = 0.7;
  ctx.beginPath();
  ctx.moveTo(2, 0);
  ctx.quadraticCurveTo(len * 0.5, -wid * 0.12, len * 0.9, -wid * 0.05);
  ctx.stroke();
  ctx.restore();
}

export function drawLeaflet(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  len: number,
  wid: number,
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const grad = ctx.createLinearGradient(0, -wid, 0, wid);
  grad.addColorStop(0, AppArt.gardenLeafLight);
  grad.addColorStop(0.45, AppArt.gardenLeafMid);
  grad.addColorStop(1, AppArt.gardenLeafDeep);
  ctx.fillStyle = grad;
  const teeth = 5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  for (let i = 1; i <= teeth; i++) {
    const t = i / (teeth + 1);
    const env = Math.sin(Math.PI * t);
    ctx.lineTo(len * t - 1.3, -wid * env * 0.8);
    ctx.lineTo(len * t + 0.4, -wid * env * 1.12);
  }
  ctx.lineTo(len, 0);
  for (let i = teeth; i >= 1; i--) {
    const t = i / (teeth + 1);
    const env = Math.sin(Math.PI * t);
    ctx.lineTo(len * t + 0.4, wid * env * 1.12);
    ctx.lineTo(len * t - 1.3, wid * env * 0.8);
  }
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = withAlpha(AppArt.gardenLeafDeep, 0.7);
  ctx.lineWidth = 0.65;
  ctx.stroke();
  ctx.strokeStyle = withAlpha(AppArt.gardenLeafLight, 0.55);
  ctx.lineWidth = 0.65;
  ctx.beginPath();
  ctx.moveTo(1, 0);
  ctx.lineTo(len * 0.92, 0);
  ctx.stroke();
  ctx.restore();
}

export function drawRoseLeafCluster(ctx: CanvasRenderingContext2D, x: number, y: number, side: 1 | -1, scale: number) {
  const angle = side === 1 ? -0.48 : Math.PI + 0.48;
  const petiole = 13 * scale;
  const tipX = x + Math.cos(angle) * petiole;
  const tipY = y + Math.sin(angle) * petiole;
  ctx.strokeStyle = AppArt.gardenStemDark;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(tipX, tipY);
  ctx.stroke();
  drawLeaflet(ctx, tipX, tipY, angle, 16 * scale, 6.5 * scale);
  const midX = x + Math.cos(angle) * petiole * 0.48;
  const midY = y + Math.sin(angle) * petiole * 0.48;
  drawLeaflet(ctx, midX, midY, angle + side * 0.85, 12 * scale, 5 * scale);
  drawLeaflet(ctx, midX, midY, angle - side * 0.85, 12 * scale, 5 * scale);
}

export function drawThorn(ctx: CanvasRenderingContext2D, x: number, y: number, side: 1 | -1) {
  ctx.fillStyle = AppArt.gardenStemDark;
  ctx.beginPath();
  ctx.moveTo(x, y - 2);
  ctx.quadraticCurveTo(x + side * 4.5, y - 2.5, x + side * 4, y - 6);
  ctx.quadraticCurveTo(x + side * 2.5, y - 3.5, x, y + 1.5);
  ctx.closePath();
  ctx.fill();
}

export function drawBud(ctx: CanvasRenderingContext2D, plantId: string, tx: number, ty: number, stage: number) {
  const h = (stage === 2 ? 17 : 24) * (plantId === 'rose' ? 0.95 : 1.1);
  const w = plantId === 'rose' ? (stage === 2 ? 7 : 9) : 7.5;
  ctx.save();
  ctx.translate(tx, ty);

  if (plantId === 'rose') {
    const grad = ctx.createLinearGradient(0, 2, 0, -h);
    grad.addColorStop(0, AppArt.roseDeep);
    grad.addColorStop(0.6, AppArt.roseMid);
    grad.addColorStop(1, AppArt.roseLight);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, 3);
    ctx.bezierCurveTo(-w * 1.3, -h * 0.25, -w * 1.1, -h * 0.8, 0, -h);
    ctx.bezierCurveTo(w * 1.1, -h * 0.8, w * 1.3, -h * 0.25, 0, 3);
    ctx.fill();
    ctx.strokeStyle = withAlpha(AppArt.roseShadow, 0.5);
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(-1, 1);
    ctx.quadraticCurveTo(-w * 0.3, -h * 0.5, 0, -h * 0.92);
    ctx.stroke();
    for (const a of [-26, 0, 26]) {
      ctx.save();
      ctx.rotate(a * DEG);
      ctx.fillStyle = AppArt.gardenLeafDeep;
      ctx.beginPath();
      ctx.moveTo(0, 4);
      ctx.quadraticCurveTo(w * 0.9, -h * 0.35, 0, -h * 0.68);
      ctx.quadraticCurveTo(-w * 0.9, -h * 0.35, 0, 4);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
    return;
  }

  if (plantId === 'tulip') {
    const grad = ctx.createLinearGradient(0, 2, 0, -h * 1.2);
    grad.addColorStop(0, AppColors.deepRose);
    grad.addColorStop(0.7, AppColors.auroraRose);
    grad.addColorStop(1, AppColors.roseQuartz);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, 3);
    ctx.bezierCurveTo(-w * 1.3, -h * 0.25, -w * 0.9, -h * 1.05, 0, -h * 1.2);
    ctx.bezierCurveTo(w * 0.9, -h * 1.05, w * 1.3, -h * 0.25, 0, 3);
    ctx.fill();
    ctx.strokeStyle = withAlpha(AppColors.deepRose, 0.35);
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(-w * 0.3, -h * 0.6, 0, -h * 1.1);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (plantId === 'sunflower' || plantId === 'sakura') {
    ctx.fillStyle = AppArt.gardenLeafDeep;
    ctx.beginPath();
    ctx.ellipse(0, -h * 0.42, w * 1.1, h * 0.52, 0, 0, TAU);
    ctx.fill();
    if (plantId === 'sunflower') {
      ctx.fillStyle = AppArt.sunflowerPetal;
      ctx.beginPath();
      ctx.arc(0, -h * 0.85, w * 0.55, 0, TAU);
      ctx.fill();
    } else {
      ctx.fillStyle = AppArt.sakuraPetal;
      for (const [bx, by] of [[-w * 0.6, -h * 0.72], [w * 0.5, -h * 0.9]]) {
        ctx.beginPath();
        ctx.arc(bx, by, w * 0.48, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();
    return;
  }

  const grad = ctx.createLinearGradient(0, 2, 0, -h);
  grad.addColorStop(0, AppArt.lilyThroat);
  grad.addColorStop(0.65, AppArt.lilyMid);
  grad.addColorStop(1, AppArt.lilyTip);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, 3);
  ctx.bezierCurveTo(-w * 1.15, -h * 0.25, -w * 0.85, -h * 0.78, 0, -h);
  ctx.bezierCurveTo(w * 0.85, -h * 0.78, w * 1.15, -h * 0.25, 0, 3);
  ctx.fill();
  ctx.strokeStyle = withAlpha(AppArt.lilyVein, 0.4);
  ctx.lineWidth = 0.8;
  ctx.stroke();
  ctx.fillStyle = AppArt.gardenLeafMid;
  ctx.beginPath();
  ctx.moveTo(-w * 0.8, 4);
  ctx.quadraticCurveTo(0, -h * 0.32, w * 0.8, 4);
  ctx.quadraticCurveTo(0, 0, -w * 0.8, 4);
  ctx.fill();
  ctx.restore();
}

