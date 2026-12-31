// Renders a crisp 1080x1920 vertical Keepsake Poster PNG for Everglow 2026 Wrapped
// using pure Canvas 2D and Everglow's theme tokens — zero external libraries.
import { AppColors, withAlpha } from '../../core/theme/colors';
import type { Wrapped2026Data } from './wrappedTypes';

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

export async function renderWrappedPosterBlob(data: Wrapped2026Data): Promise<Blob | null> {
  if (typeof document === 'undefined') return null;
  const W = 1080;
  const H = 1920;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, AppColors.twilight);
  bg.addColorStop(0.45, AppColors.inkDeep);
  bg.addColorStop(1, AppColors.deepBlack);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const glowA = ctx.createRadialGradient(180, 260, 0, 180, 260, 680);
  glowA.addColorStop(0, withAlpha(AppColors.deepRose, 0.42));
  glowA.addColorStop(1, withAlpha(AppColors.deepRose, 0));
  ctx.fillStyle = glowA;
  ctx.fillRect(0, 0, W, H);

  const glowB = ctx.createRadialGradient(920, 1520, 0, 920, 1520, 720);
  glowB.addColorStop(0, withAlpha(AppColors.auroraGold, 0.28));
  glowB.addColorStop(1, withAlpha(AppColors.auroraGold, 0));
  ctx.fillStyle = glowB;
  ctx.fillRect(0, 0, W, H);

  const glowC = ctx.createRadialGradient(840, 560, 0, 840, 560, 480);
  glowC.addColorStop(0, withAlpha(AppColors.auroraLilac, 0.22));
  glowC.addColorStop(1, withAlpha(AppColors.auroraLilac, 0));
  ctx.fillStyle = glowC;
  ctx.fillRect(0, 0, W, H);

  const starSeeds = [
    [130, 140, 2.5], [910, 190, 3], [240, 410, 2], [860, 390, 2.5], [120, 860, 2],
    [960, 820, 3], [190, 1340, 2.5], [900, 1290, 2], [260, 1740, 3], [810, 1760, 2.5],
    [540, 110, 2.5], [680, 240, 1.8], [390, 210, 1.8], [970, 580, 2.2], [90, 610, 2],
  ];
  for (const [x, y, r] of starSeeds) {
    ctx.fillStyle = withAlpha(AppColors.blushGold, 0.65);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  roundRect(ctx, 56, 56, W - 112, H - 112, 46);
  ctx.strokeStyle = withAlpha(AppColors.blushGold, 0.34);
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = AppColors.blushGold;
  ctx.font = '700 28px Outfit, sans-serif';
  ctx.fillText('✦  EVERGLOW 2026 WRAPPED  ✦', W / 2, 170);

  ctx.fillStyle = AppColors.petalWhite;
  ctx.font = '700 94px "Cormorant Garamond", Georgia, serif';
  ctx.fillText('Khent & Clair', W / 2, 290);

  ctx.fillStyle = AppColors.roseQuartz;
  ctx.font = '600 34px Outfit, sans-serif';
  ctx.fillText(`Started ${data.time.anniversaryLabel}  ·  Official ${data.time.officialLabel}`, W / 2, 355);

  roundRect(ctx, 106, 420, W - 212, 230, 34);
  const badgeGrad = ctx.createLinearGradient(106, 420, W - 106, 650);
  badgeGrad.addColorStop(0, withAlpha(AppColors.deepRose, 0.32));
  badgeGrad.addColorStop(0.55, withAlpha(AppColors.plum, 0.72));
  badgeGrad.addColorStop(1, withAlpha(AppColors.auroraGold, 0.2));
  ctx.fillStyle = badgeGrad;
  ctx.fill();
  ctx.strokeStyle = withAlpha(AppColors.blushGold, 0.48);
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.fillStyle = AppColors.auroraGold;
  ctx.font = '700 24px Outfit, sans-serif';
  ctx.fillText('OUR 2026 ARCHETYPE', W / 2, 484);

  ctx.fillStyle = AppColors.petalWhite;
  ctx.font = '700 58px "Cormorant Garamond", Georgia, serif';
  ctx.fillText(truncate(data.persona.title, 30), W / 2, 558);

  ctx.fillStyle = AppColors.roseQuartz;
  ctx.font = '500 25px Outfit, sans-serif';
  ctx.fillText(truncate(data.persona.traits.join('  ·  '), 56), W / 2, 612);

  const totalPlays = data.music.khentTotalPlays + data.music.clairTotalPlays;
  const stats = [
    { label: 'DAYS SINCE FEB 14', value: fmt(data.time.daysTogether), color: AppColors.blushGold },
    { label: 'DAYS OFFICIAL (SEP 26)', value: fmt(data.time.daysOfficial), color: AppColors.auroraRose },
    { label: data.chat.sourcesLabel === 'Sanctuary' ? 'SANCTUARY MESSAGES' : 'TOTAL MESSAGES', value: `${fmt(data.chat.totalMessages)}${data.chat.capped ? '+' : ''}`, color: AppColors.roseQuartz },
    { label: 'MOVIES, SHOWS & ANIME', value: fmt(data.cinema.totalTitles), color: AppColors.auroraGold },
    { label: totalPlays > 0 ? 'SONGS PLAYED' : 'MILESTONES', value: fmt(totalPlays > 0 ? totalPlays : data.time.milestoneCount), color: AppColors.auroraTeal },
    { label: 'PHOTOS & NOTES KEPT', value: fmt(data.gallery.totalPhotos + data.words.journalCount + data.words.letterCount + data.words.starCount), color: AppColors.auroraLilac },
  ];

  const cardW = 416;
  const cardH = 196;
  const gapX = 36;
  const gapY = 30;
  const startX = (W - (cardW * 2 + gapX)) / 2;
  const startY = 706;

  stats.forEach((s, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = startX + col * (cardW + gapX);
    const y = startY + row * (cardH + gapY);

    roundRect(ctx, x, y, cardW, cardH, 28);
    ctx.fillStyle = withAlpha(AppColors.velvet, 0.78);
    ctx.fill();
    ctx.strokeStyle = withAlpha(s.color, 0.42);
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = AppColors.petalWhite;
    ctx.font = '700 74px "Cormorant Garamond", Georgia, serif';
    ctx.fillText(s.value, x + cardW / 2, y + 106);

    ctx.fillStyle = s.color;
    ctx.font = '700 21px Outfit, sans-serif';
    ctx.fillText(s.label, x + cardW / 2, y + 158);
  });

  const highlights: Array<{ k: string; v: string }> = [];
  if (data.cinema.featured[0]) highlights.push({ k: 'TOP SCREEN PICK', v: data.cinema.featured[0].title });
  const topSong = data.music.sharedTracks[0]?.trackName ?? data.music.clairTopTracks[0]?.trackName ?? data.music.khentTopTracks[0]?.trackName;
  if (topSong) highlights.push({ k: '2026 ANTHEM', v: topSong });
  if (data.chat.vibeTitle) highlights.push({ k: 'CHAT VIBE', v: `${data.chat.vibeTitle} (${data.chat.peakHourLabel})` });

  if (highlights.length > 0) {
    roundRect(ctx, 106, 1390, W - 212, 260, 30);
    ctx.fillStyle = withAlpha(AppColors.silk, 0.74);
    ctx.fill();
    ctx.strokeStyle = withAlpha(AppColors.moonlight, 0.22);
    ctx.lineWidth = 1.5;
    ctx.stroke();

    highlights.slice(0, 3).forEach((row, i) => {
      const ry = 1456 + i * 74;
      ctx.textAlign = 'left';
      ctx.fillStyle = AppColors.blushGold;
      ctx.font = '700 20px Outfit, sans-serif';
      ctx.fillText(row.k, 146, ry);
      ctx.textAlign = 'right';
      ctx.fillStyle = AppColors.petalWhite;
      ctx.font = '600 26px Outfit, sans-serif';
      ctx.fillText(truncate(row.v, 30), W - 146, ry + 2);
    });
  }

  ctx.textAlign = 'center';
  ctx.fillStyle = AppColors.blushGold;
  ctx.font = '600 42px "Dancing Script", Georgia, serif';
  ctx.fillText("Here's to 2027 & forever", W / 2, 1742);

  ctx.fillStyle = withAlpha(AppColors.petalWhite, 0.55);
  ctx.font = '500 22px Outfit, sans-serif';
  ctx.fillText('everglow · made for Khent & Clair', W / 2, 1806);

  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png', 0.95));
}

export async function saveWrappedKeepsake(data: Wrapped2026Data): Promise<'shared' | 'downloaded' | 'failed'> {
  const blob = await renderWrappedPosterBlob(data);
  if (!blob) return 'failed';
  const fileName = `everglow-${data.year}-wrapped.png`;

  try {
    const nav = navigator as Navigator & {
      canShare?: (d: ShareData) => boolean;
      share?: (d: ShareData) => Promise<void>;
    };
    const file = new File([blob], fileName, { type: 'image/png' });
    if (typeof nav.share === 'function' && typeof nav.canShare === 'function' && nav.canShare({ files: [file] })) {
      await nav.share({ files: [file], title: `Everglow ${data.year} Wrapped` });
      return 'shared';
    }
  } catch (e) {
    // User cancelled native share or share unsupported — fall back to clean download unless aborted.
    if (e instanceof DOMException && e.name === 'AbortError') return 'shared';
  }

  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return 'downloaded';
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
}
