// Canvas painter for the garden plants. Coordinates live in a 190x190 design
// space and are scaled to the host canvas, so the same art fits the dashboard
// slots and the full garden cards.
import { AppArt, AppColors, withAlpha } from '../../core/theme/colors';
import {
  CX, DEG, DESIGN, POTS, POT_TOP, TAU, drawBud, drawPot, drawRoseLeafCluster, drawSideLeaf,
  drawStem, drawThorn, quadPoint,
} from './gardenBotany';

type RosePetalColors = { deep: string; mid: string; light: string; highlight: string; shade: string };

const ROSE_OUTER: RosePetalColors = {
  deep: AppArt.roseDeep,
  mid: AppArt.roseMid,
  light: AppArt.roseLight,
  highlight: AppArt.roseHighlight,
  shade: AppArt.roseShadow,
};
const ROSE_BACK: RosePetalColors = {
  deep: AppArt.roseShadow,
  mid: AppArt.roseDeep,
  light: AppArt.roseMid,
  highlight: AppArt.roseLight,
  shade: AppArt.roseShadow,
};
const ROSE_INNER: RosePetalColors = {
  deep: AppArt.roseMid,
  mid: AppArt.roseLight,
  light: AppArt.roseHighlight,
  highlight: AppColors.petalWhite,
  shade: AppArt.roseDeep,
};

function drawLilyTepal(ctx: CanvasRenderingContext2D, angleDeg: number, len: number, wid: number, isBack: boolean) {
  ctx.save();
  ctx.rotate(angleDeg * DEG);
  const curl = wid * 0.08;
  const grad = ctx.createLinearGradient(0, 2, 0, -len);
  grad.addColorStop(0, AppArt.lilyThroat);
  grad.addColorStop(0.3, AppArt.lilyMid);
  grad.addColorStop(0.78, AppArt.lilyTip);
  grad.addColorStop(1, AppColors.petalWhite);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, 3);
  ctx.bezierCurveTo(wid * 0.66, -len * 0.18, wid * 1.1, -len * 0.64, curl, -len);
  ctx.bezierCurveTo(-wid * 1.02, -len * 0.64, -wid * 0.66, -len * 0.18, 0, 3);
  ctx.closePath();
  ctx.fill();
  if (isBack) {
    ctx.fillStyle = withAlpha(AppColors.roseDepths, 0.11);
    ctx.fill();
  }
  ctx.strokeStyle = withAlpha(AppArt.lilyVein, 0.3);
  ctx.lineWidth = 0.8;
  ctx.stroke();

  ctx.strokeStyle = withAlpha(AppArt.lilyVein, 0.36);
  ctx.lineWidth = 0.85;
  ctx.beginPath();
  ctx.moveTo(0, -2);
  ctx.quadraticCurveTo(wid * 0.04, -len * 0.5, curl * 0.8, -len * 0.92);
  ctx.stroke();
  ctx.lineWidth = 0.5;
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(s * wid * 0.12, -len * 0.18);
    ctx.quadraticCurveTo(s * wid * 0.54, -len * 0.42, s * wid * 0.66, -len * 0.68);
    ctx.stroke();
  }
  ctx.fillStyle = withAlpha(AppArt.lilyThroat, 0.55);
  for (const [fx, fy, fr] of [[-2.2, -7, 0.9], [2.6, -9, 0.8], [-3.4, -13, 0.75], [3.2, -15, 0.7], [0, -11, 0.7]]) {
    ctx.beginPath();
    ctx.arc(fx, fy, fr, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawLilyStamens(ctx: CanvasRenderingContext2D, openness: number) {
  const spread = 19 * openness;
  const height = 19 * (0.7 + 0.3 * openness);
  for (let i = 0; i < 6; i++) {
    const a = (-58 + i * 23.2) * DEG;
    const tipX = Math.sin(a) * spread;
    const tipY = -Math.cos(a) * height;
    ctx.strokeStyle = AppColors.blushGold;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(tipX * 0.35, tipY * 0.62, tipX, tipY);
    ctx.stroke();
    ctx.save();
    ctx.translate(tipX, tipY);
    ctx.rotate(a + 0.35);
    ctx.fillStyle = AppArt.lilyAnther;
    ctx.beginPath();
    ctx.ellipse(0, 0, 1.8, 4.4, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = withAlpha(AppColors.blushGold, 0.75);
    ctx.beginPath();
    ctx.ellipse(-0.4, -1.2, 0.6, 1.6, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
  ctx.strokeStyle = AppArt.gardenLeafLight;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(0, 1);
  ctx.quadraticCurveTo(-1, -height * 0.4, 0, -height * 1.08);
  ctx.stroke();
  ctx.fillStyle = AppArt.gardenLeafLight;
  for (const dx of [-1.5, 0, 1.5]) {
    ctx.beginPath();
    ctx.arc(dx, -height * 1.08, 1.4, 0, TAU);
    ctx.fill();
  }
}

function drawLilyBloom(ctx: CanvasRenderingContext2D, openness: number, breath: number) {
  const scale = breath * (0.72 + 0.28 * openness);
  const len = 37 * scale;
  const wid = 10.5 * (0.85 + 0.15 * openness);
  const spread = 58 * openness;
  ctx.save();
  ctx.rotate(-0.09);
  ctx.scale(1, 0.95);

  ctx.fillStyle = withAlpha(AppArt.lilyMid, 0.1);
  ctx.beginPath();
  ctx.arc(0, -len * 0.2, len * 0.96, 0, TAU);
  ctx.fill();

  for (const a of [-spread, 0, spread]) drawLilyTepal(ctx, a, len * 0.95, wid, true);

  const throat = ctx.createRadialGradient(0, -2, 1, 0, -2, 13);
  throat.addColorStop(0, withAlpha(AppArt.lilyThroat, 0.9));
  throat.addColorStop(1, withAlpha(AppArt.lilyThroat, 0));
  ctx.fillStyle = throat;
  ctx.beginPath();
  ctx.arc(0, -2, 13, 0, TAU);
  ctx.fill();
  drawLilyStamens(ctx, openness);

  for (const a of [180 - spread, 180, 180 + spread]) drawLilyTepal(ctx, a, len, wid, false);
  ctx.restore();
}

function drawRosePetal(ctx: CanvasRenderingContext2D, radius: number, width: number, colors: RosePetalColors) {
  const grad = ctx.createLinearGradient(0, 3, 0, -radius);
  grad.addColorStop(0, colors.deep);
  grad.addColorStop(0.48, colors.mid);
  grad.addColorStop(1, colors.light);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(-width * 0.22, 3);
  ctx.bezierCurveTo(-width * 0.92, -radius * 0.28, -width * 0.95, -radius * 0.78, -width * 0.42, -radius * 0.94);
  ctx.quadraticCurveTo(-width * 0.14, -radius * 1.05, 0, -radius * 0.96);
  ctx.quadraticCurveTo(width * 0.16, -radius * 1.06, width * 0.44, -radius * 0.92);
  ctx.bezierCurveTo(width * 0.96, -radius * 0.76, width * 0.92, -radius * 0.26, width * 0.22, 3);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = withAlpha(colors.shade, 0.35);
  ctx.lineWidth = 0.8;
  ctx.stroke();

  ctx.strokeStyle = withAlpha(colors.highlight, 0.72);
  ctx.lineWidth = 1.25;
  ctx.beginPath();
  ctx.moveTo(-width * 0.42, -radius * 0.9);
  ctx.quadraticCurveTo(-width * 0.14, -radius * 1.01, 0, -radius * 0.93);
  ctx.quadraticCurveTo(width * 0.16, -radius * 1.02, width * 0.44, -radius * 0.88);
  ctx.stroke();

  ctx.fillStyle = withAlpha(colors.shade, 0.2);
  ctx.beginPath();
  ctx.moveTo(width * 0.22, 3);
  ctx.bezierCurveTo(width * 0.8, -radius * 0.3, width * 0.76, -radius * 0.7, width * 0.42, -radius * 0.88);
  ctx.quadraticCurveTo(width * 0.42, -radius * 0.5, width * 0.22, 3);
  ctx.fill();
}

function drawRoseBloom(ctx: CanvasRenderingContext2D, openness: number, breath: number) {
  const scale = breath * (0.76 + 0.24 * openness);
  ctx.save();
  ctx.scale(0.88 + 0.12 * openness, 1);

  for (let i = 0; i < 5; i++) {
    ctx.save();
    ctx.rotate((36 + i * 72) * DEG);
    ctx.fillStyle = AppArt.gardenLeafDeep;
    ctx.beginPath();
    ctx.moveTo(0, 2);
    ctx.quadraticCurveTo(4.5, -11, 1, -22 * scale);
    ctx.quadraticCurveTo(-4.5, -11, 0, 2);
    ctx.fill();
    ctx.restore();
  }

  const whorls: Array<{ count: number; offset: number; radius: number; width: number; colors: RosePetalColors; shadeR: number }> = [
    { count: 5, offset: 0, radius: 30 * scale, width: 18, colors: ROSE_BACK, shadeR: 21 },
    { count: 5, offset: 36, radius: 21.5 * scale, width: 14, colors: ROSE_OUTER, shadeR: 14 },
    { count: 4, offset: 18, radius: 13 * scale, width: 10, colors: ROSE_INNER, shadeR: 0 },
  ];
  for (const w of whorls) {
    if (w.shadeR > 0) {
      ctx.fillStyle = withAlpha(AppArt.roseShadow, 0.36);
      ctx.beginPath();
      ctx.arc(0, 0, w.shadeR * scale, 0, TAU);
      ctx.fill();
    }
    for (let i = 0; i < w.count; i++) {
      ctx.save();
      ctx.rotate((w.offset + (360 / w.count) * i) * DEG);
      drawRosePetal(ctx, w.radius, w.width * scale, w.colors);
      ctx.restore();
    }
  }

  ctx.fillStyle = AppArt.roseShadow;
  ctx.beginPath();
  ctx.arc(0, 0, 6 * scale, 0, TAU);
  ctx.fill();
  ctx.strokeStyle = AppArt.roseHighlight;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(-0.4, -0.4, 5 * scale, 0.35, Math.PI * 1.42);
  ctx.stroke();
  ctx.strokeStyle = AppArt.roseMid;
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.arc(0.4, 0.3, 2.8 * scale, 0.8, Math.PI * 1.95);
  ctx.stroke();
  ctx.restore();
}

function drawTulipBloom(ctx: CanvasRenderingContext2D, openness: number, breath: number) {
  const scale = breath * (0.75 + 0.25 * openness);
  const h = 32 * scale;
  const w = (11 + 6 * openness) * scale;
  ctx.save();
  ctx.translate(0, 6);
  for (const [angle, blush] of [[-24, false], [0, false], [24, false], [-12, true], [12, true]] as Array<[number, boolean]>) {
    ctx.save();
    ctx.rotate(angle * DEG * (0.6 + 0.4 * openness));
    const grad = ctx.createLinearGradient(0, 2, 0, -h);
    grad.addColorStop(0, AppColors.deepRose);
    grad.addColorStop(0.55, blush ? AppColors.auroraRose : AppColors.roseQuartz);
    grad.addColorStop(1, blush ? AppColors.petalWhite : AppArt.sakuraPetal);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, 2);
    ctx.bezierCurveTo(-w * 0.92, -h * 0.2, -w * 0.88, -h * 0.84, 0, -h);
    ctx.bezierCurveTo(w * 0.88, -h * 0.84, w * 0.92, -h * 0.2, 0, 2);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = withAlpha(AppColors.deepRose, 0.22);
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

function drawSunflowerBloom(ctx: CanvasRenderingContext2D, openness: number, breath: number) {
  const scale = breath * (0.72 + 0.28 * openness);
  const petalLen = 24 * scale;
  ctx.save();
  for (let row = 0; row < 2; row++) {
    const count = 11;
    for (let i = 0; i < count; i++) {
      ctx.save();
      ctx.rotate(((360 / count) * i + row * (180 / count)) * DEG);
      const len = petalLen * (row === 0 ? 1 : 0.84);
      const grad = ctx.createLinearGradient(0, -5, 0, -len - 6);
      grad.addColorStop(0, AppColors.orange700);
      grad.addColorStop(0.5, AppArt.sunflowerPetal);
      grad.addColorStop(1, AppArt.sunflowerPetalLight);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(0, -5);
      ctx.quadraticCurveTo(4.2, -len * 0.55, 0, -len - 6);
      ctx.quadraticCurveTo(-4.2, -len * 0.55, 0, -5);
      ctx.fill();
      ctx.strokeStyle = withAlpha(AppColors.orange700, 0.3);
      ctx.lineWidth = 0.6;
      ctx.stroke();
      ctx.restore();
    }
  }
  const disc = ctx.createRadialGradient(-3, -3, 1, 0, 0, 13 * scale);
  disc.addColorStop(0, AppArt.bark);
  disc.addColorStop(1, AppArt.barkDeep);
  ctx.fillStyle = disc;
  ctx.beginPath();
  ctx.arc(0, 0, 12.5 * scale, 0, TAU);
  ctx.fill();
  ctx.fillStyle = withAlpha(AppArt.sunflowerCenter, 0.8);
  for (let i = 0; i < 16; i++) {
    const a = i * 2.399;
    const r = Math.sqrt(i / 16) * 9.5 * scale;
    ctx.beginPath();
    ctx.arc(Math.cos(a) * r, Math.sin(a) * r, 1.05, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function drawSakuraBlossom(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number) {
  ctx.save();
  ctx.translate(x, y);
  for (let i = 0; i < 5; i++) {
    ctx.save();
    ctx.rotate((i * 72 - 90) * DEG);
    const grad = ctx.createLinearGradient(0, 0, 0, -radius);
    grad.addColorStop(0, AppColors.auroraRose);
    grad.addColorStop(0.6, AppArt.sakuraPetal);
    grad.addColorStop(1, AppColors.petalWhite);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, -1);
    ctx.bezierCurveTo(radius * 0.52, -radius * 0.28, radius * 0.52, -radius * 0.85, radius * 0.18, -radius);
    ctx.lineTo(0, -radius * 0.82);
    ctx.lineTo(-radius * 0.18, -radius);
    ctx.bezierCurveTo(-radius * 0.52, -radius * 0.85, -radius * 0.52, -radius * 0.28, 0, -1);
    ctx.fill();
    ctx.restore();
  }
  ctx.fillStyle = AppColors.warmAmber;
  ctx.beginPath();
  ctx.arc(0, 0, 2.2, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawSakuraBloom(ctx: CanvasRenderingContext2D, openness: number, breath: number) {
  const scale = breath * (0.78 + 0.22 * openness);
  const r = 10 * scale;
  drawSakuraBlossom(ctx, 0, -6, r);
  drawSakuraBlossom(ctx, -19 * scale, 4, r * 0.86);
  drawSakuraBlossom(ctx, 18 * scale, 7, r * 0.9);
  drawSakuraBlossom(ctx, 2, 18 * scale, r * 0.78);
  if (openness > 0.9) drawSakuraBlossom(ctx, -16 * scale, -20 * scale, r * 0.72);
}

export function drawGardenPlant(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  plantId: string,
  stage: number,
  anim: number,
) {
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.translate(w / 2, h / 2);
  const s = Math.min(w / DESIGN, h / DESIGN);
  ctx.scale(s, s);
  ctx.translate(-CX, -DESIGN / 2);

  drawPot(ctx, POTS[plantId] ?? POTS.lily);
  if (stage < 1) {
    ctx.restore();
    return;
  }

  const sway = (anim - 0.5) * 5;
  const stemH = 22 + stage * 12 + anim * 2;
  const start: [number, number] = [CX, POT_TOP - 3];
  const end: [number, number] = [CX + sway, POT_TOP - 3 - stemH];
  const ctrl: [number, number] = [CX + 5 + sway * 0.5, POT_TOP - 3 - stemH * 0.55];
  const woody = plantId === 'sakura';
  drawStem(ctx, start, ctrl, end, woody ? 5 : plantId === 'rose' ? 4.2 : 3.4, woody);

  if (plantId === 'rose') {
    const leafStages = [0, 0, 1, 1, 2, 3];
    const fracs = [0.28, 0.44, 0.6];
    const sides: Array<1 | -1> = [-1, 1, -1];
    const leafCount = leafStages[Math.min(stage, 5)];
    for (let i = 0; i < leafCount; i++) {
      const [lx, ly] = quadPoint(start, ctrl, end, fracs[i]);
      drawRoseLeafCluster(ctx, lx, ly, sides[i], 0.85 + i * 0.06);
    }
    for (let i = 0; i < leafCount + 2; i++) {
      const [lx, ly] = quadPoint(start, ctrl, end, 0.16 + i * 0.11);
      drawThorn(ctx, lx, ly, i % 2 === 0 ? 1 : -1);
    }
  } else if (plantId === 'sakura') {
    const [bx, by] = quadPoint(start, ctrl, end, 0.55);
    ctx.strokeStyle = AppArt.bark;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    ctx.quadraticCurveTo(bx - 10, by - 6, bx - 18, by - 15);
    ctx.moveTo(bx, by);
    ctx.quadraticCurveTo(bx + 11, by - 8, bx + 19, by - 18);
    ctx.stroke();
  } else if (plantId === 'tulip') {
    for (let i = 0; i < Math.min(stage, 3); i++) {
      const [lx, ly] = quadPoint(start, ctrl, end, 0.05 + i * 0.06);
      drawSideLeaf(ctx, lx, ly, i % 2 === 0 ? -1 : 1, 1.05, 34 - i * 5, 6.5);
    }
  } else {
    const leafCount = Math.max(1, Math.min(4, stage));
    const fracs = [0.22, 0.42, 0.56, 0.7];
    for (let i = 0; i < leafCount; i++) {
      const [lx, ly] = quadPoint(start, ctrl, end, fracs[i]);
      const side: 1 | -1 = i % 2 === 0 ? 1 : -1;
      const len = (plantId === 'sunflower' ? 29 : 26) - i * 3;
      drawSideLeaf(ctx, lx, ly, side, 0.42, len, plantId === 'sunflower' ? 8.5 : 6.5);
    }
  }

  if (stage === 1) {
    drawSideLeaf(ctx, end[0], end[1] + 2, -1, 0.52, 12, 4.5);
    drawSideLeaf(ctx, end[0], end[1] + 2, 1, 0.52, 12, 4.5);
    ctx.fillStyle = AppArt.gardenLeafMid;
    ctx.beginPath();
    ctx.arc(end[0], end[1] - 2, 3, 0, TAU);
    ctx.fill();
  } else if (stage <= 3) {
    drawBud(ctx, plantId, end[0], end[1], stage);
  } else {
    const openness = stage >= 5 ? 1 : 0.72;
    const breath = 1 + anim * 0.035;
    ctx.save();
    ctx.translate(end[0], end[1]);
    ctx.rotate(sway * 0.01);
    switch (plantId) {
      case 'rose':
        drawRoseBloom(ctx, openness, breath);
        break;
      case 'tulip':
        drawTulipBloom(ctx, openness, breath);
        break;
      case 'sunflower':
        drawSunflowerBloom(ctx, openness, breath);
        break;
      case 'sakura':
        drawSakuraBloom(ctx, openness, breath);
        break;
      default:
        drawLilyBloom(ctx, openness, breath);
    }
    ctx.restore();
  }

  ctx.restore();
}
