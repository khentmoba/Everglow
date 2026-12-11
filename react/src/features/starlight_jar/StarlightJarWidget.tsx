// Port of lib/features/starlight_jar/presentation/screens/starlight_jar_widget.dart
// and widgets/glass_jar.dart.
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { Logger } from '../../core/system/logger';
import { useViewport } from '../../core/system/viewport';
import { AppColors, M3Scheme, withAlpha } from '../../core/theme/colors';
import { Curves, isLowEndDevice, motionReduced } from '../../core/theme/motion';
import { boxShadow, letterSpacing, lineHeight, mixedLineHeight } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';
import { readInstantSnapshot, useInstantSource, writeInstantSnapshot } from '../../core/utils/liveSource';
import { DartRandom, dartStringHash } from '../../shared/utils/dart';
import { isoDay } from '../../shared/utils/text';
import { Confetti } from '../../shared/widgets/Confetti';
import { showDialog } from '../../shared/widgets/Dialogs';
import { EverglowFeatureHeader } from '../../shared/widgets/EverglowFeatureHeader';
import { FilledField } from '../../shared/widgets/FilledField';
import { Icon } from '../../shared/widgets/Icon';
import { showSnackBar } from '../../shared/widgets/SnackBar';
import { awardDaily } from '../xp/xpService';
import { drawOrigamiStar } from './origamiStar';
import { DropStarDialog, NoteDisplayDialog, type StarDropResult } from './StarlightDialogs';
import { STAR_CATEGORIES, STAR_CATEGORY_INFO, starlightService, type StarNote } from './starlightService';

const JAR_W = 280;
const JAR_H = 350;
const CONFETTI_COLORS = [
  AppColors.blushGold,
  AppColors.roseQuartz,
  AppColors.softLavender,
  AppColors.petalWhite,
  AppColors.auroraGold,
  AppColors.auroraTeal,
];
const STAR_COLORS = [
  AppColors.auroraGold,
  AppColors.blushGold,
  AppColors.auroraRose,
  AppColors.roseQuartz,
  AppColors.auroraLilac,
  AppColors.softLavender,
  AppColors.auroraTeal,
];

type Motion = {
  baseX: number;
  baseY: number;
  baseSize: number;
  ampX: number;
  ampY: number;
  speedX: number;
  speedY: number;
  phaseX: number;
  phaseY: number;
  rotSpeed: number;
  twinklePhase: number;
  baseRotation: number;
  color: string;
};

/** _StarMotion.fromSeed(note.id.hashCode): the same Random(seed) draws, so every star sits where Flutter puts it. */
const motionCache = new Map<number, Motion>();
clearOnLogout(motionCache);
function motionFor(id: string): Motion {
  const seed = dartStringHash(id);
  let m = motionCache.get(seed);
  if (!m) {
    const r = new DartRandom(seed);
    const d = () => r.nextDouble();
    m = {
      baseX: 46 + d() * 188,
      baseY: 96 + d() * 212,
      baseSize: 20 + d() * 8,
      ampX: 5 + d() * 9,
      ampY: 4 + d() * 7,
      speedX: 0.45 + d() * 0.4,
      speedY: 0.35 + d() * 0.35,
      phaseX: d() * 2 * Math.PI,
      phaseY: d() * 2 * Math.PI,
      rotSpeed: 0.15 + d() * 0.35,
      twinklePhase: d() * 2 * Math.PI,
      baseRotation: d() * 2 * Math.PI,
      color: STAR_COLORS[0],
    };
    m.color = STAR_COLORS[r.nextInt(STAR_COLORS.length)];
    setBoundedCache(motionCache, seed, m, 256);
  }
  return m;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const STARDUST = Array.from({ length: 14 }, (_, i) => {
  const r = new DartRandom(7919 + i * 313);
  return {
    x: 42 + r.nextDouble() * 196,
    y: 84 + r.nextDouble() * 234,
    r: 1.1 + r.nextDouble() * 1.4,
    ampX: 4 + r.nextDouble() * 8,
    ampY: 5 + r.nextDouble() * 9,
    phase: r.nextDouble() * Math.PI * 2,
    speed: 0.5 + r.nextDouble() * 0.8,
    color: i % 3 === 0 ? AppColors.blushGold : i % 3 === 1 ? AppColors.petalWhite : AppColors.auroraLilac,
  };
});

/** Clips the canvas to the curved interior of the apothecary glass jar. */
function clipJarInterior(ctx: CanvasRenderingContext2D) {
  ctx.beginPath();
  ctx.moveTo(86, 56);
  ctx.lineTo(194, 56);
  ctx.bezierCurveTo(212, 58, 258, 76, 258, 122);
  ctx.lineTo(258, 272);
  ctx.bezierCurveTo(258, 316, 224, 336, 174, 338);
  ctx.lineTo(106, 338);
  ctx.bezierCurveTo(56, 336, 22, 316, 22, 272);
  ctx.lineTo(22, 122);
  ctx.bezierCurveTo(22, 76, 68, 58, 86, 56);
  ctx.closePath();
  ctx.clip();
}

const SPRITE_SUPER = 2;
const SPRITE_CACHE_MAX = 256;
// ci:logout-safe-cache — pre-rendered star sprites from the static palette; no user data.
const spriteCache = new Map<string, HTMLCanvasElement>();

function starSprite(color: string, size: number, opacity: number, glowIntensity: number, sparkle: number) {
  const sizeB = Math.round(size * 2) / 2;
  const opacityB = Math.round(opacity * 10) / 10;
  const glowB = Math.round(glowIntensity * 10) / 10;
  const sparkleB = Math.round(sparkle * 10) / 10;
  const key = `${color}|${sizeB}|${opacityB}|${glowB}|${sparkleB}`;
  const hit = spriteCache.get(key);
  if (hit) return { sprite: hit, half: sizeB * 1.25 };
  const side = Math.max(2, Math.ceil(sizeB * 2.5 * SPRITE_SUPER));
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  const sctx = canvas.getContext('2d');
  if (!sctx) return { sprite: canvas, half: sizeB * 1.25 };
  sctx.translate(side / 2, side / 2);
  sctx.scale(SPRITE_SUPER, SPRITE_SUPER);
  drawOrigamiStar(sctx, { color, size: sizeB, opacity: opacityB, glowIntensity: glowB, sparkle: sparkleB });
  setBoundedCache(spriteCache, key, canvas, SPRITE_CACHE_MAX);
  return { sprite: canvas, half: sizeB * 1.25 };
}

/** _JarStarFieldPainter.paint at idle time `t` (0..1 over 14s). */
function paintField(ctx: CanvasRenderingContext2D, notes: StarNote[], t: number) {
  const top = 84;
  const bottom = JAR_H - 32;
  const tau = 2 * Math.PI;
  ctx.save();
  clipJarInterior(ctx);

  for (const d of STARDUST) {
    const dx = d.x + Math.sin(t * tau * d.speed + d.phase) * d.ampX;
    const dy = d.y + Math.cos(t * tau * d.speed * 0.8 + d.phase) * d.ampY;
    const alpha = 0.16 + 0.34 * (0.5 + 0.5 * Math.sin(t * tau * 1.4 + d.phase));
    ctx.fillStyle = withAlpha(d.color, alpha);
    ctx.beginPath();
    ctx.arc(dx, dy, d.r, 0, tau);
    ctx.fill();
  }

  for (const note of notes) {
    const m = motionFor(note.id);
    const tX = t * m.speedX;
    const tY = t * m.speedY;
    const rawDx = m.baseX + Math.sin(tX * tau + m.phaseX) * m.ampX + Math.sin(tX * tau * 0.37 + m.phaseX * 1.7) * m.ampX * 0.3;
    const rawDy = m.baseY + Math.cos(tY * tau + m.phaseY) * m.ampY + Math.cos(tY * tau * 0.43 + m.phaseY * 1.3) * m.ampY * 0.25;
    const y = clamp(rawDy, top, bottom);
    const shoulderInset = y < 120 ? ((120 - y) / 36) * 24 : y > 286 ? ((y - 286) / 36) * 20 : 0;
    const left = 40 + shoulderInset;
    const right = JAR_W - 40 - shoulderInset;
    const wave = Math.sin(t * tau * 1.8 + m.twinklePhase);
    ctx.save();
    ctx.translate(clamp(rawDx, left, Math.max(left, right)), y);
    ctx.rotate(m.baseRotation + Math.sin(t * tau * m.rotSpeed) * 0.35);
    const starSize = m.baseSize * (0.94 + Math.sin(t * tau * 1.1 + m.phaseX) * 0.08);
    const { sprite, half } = starSprite(
      m.color,
      starSize,
      clamp(0.86 + wave * 0.14, 0.7, 1),
      clamp(0.68 + wave * 0.32, 0.35, 1),
      clamp(wave - 0.6, 0, 0.4) / 0.4,
    );
    ctx.drawImage(sprite, -half, -half, half * 2, half * 2);
    ctx.restore();
  }
  ctx.restore();
}

/** A StarWidget: a `size` box at `left/top` with the star painted in its centre. */
function paintStar(ctx: CanvasRenderingContext2D, color: string, left: number, top: number, size: number, rotation: number) {
  ctx.save();
  ctx.translate(left + size / 2, top + size / 2);
  ctx.rotate(rotation);
  drawOrigamiStar(ctx, { color, size });
  ctx.restore();
}

/** An AnimationController run from `from` to `to` over `ms`, calling `frame` with the raw value. */
type CancellableRun = Promise<void> & { cancel: () => void };
function run(ms: number, frame: (v: number) => void, from = 0, to = 1): CancellableRun {
  let cancelled = false;
  let settled = false;
  let rafId = 0;
  let timeoutId = 0;
  let settle!: () => void;
  const finish = () => {
    if (settled) return;
    settled = true;
    window.clearTimeout(timeoutId);
    settle();
  };
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
    const start = performance.now();
    const tick = (now: number) => {
      if (cancelled || settled) return;
      const p = Math.min(1, (now - start) / ms);
      frame(from + (to - from) * p);
      if (p < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        finish();
      }
    };
    rafId = requestAnimationFrame(tick);
    // RAF is throttled while the tab is hidden/backgrounded: without a
    // wall-clock fallback, an awaited run() (showNote's float-out) could
    // hang indefinitely if the user backgrounds the app mid-animation.
    // Settle at ms regardless; the visual frames simply don't arrive.
    timeoutId = window.setTimeout(finish, ms + 50);
  }) as CancellableRun;
  // Fire-and-forget callers (shake/drop/float) can be unmounted mid-run:
  // without a cancel handle the loop kept driving setState/draw() for up
  // to a second on a dead component. cancel() stops the loop and settles
  // the promise so awaiters (showNote) don't hang on an unmounted widget.
  promise.cancel = () => {
    cancelled = true;
    cancelAnimationFrame(rafId);
    finish();
  };
  return promise;
}

/** The jar's shake: TweenSequence 0 → .12 → -.12 → .08 → -.05 → 0 with weights 1,2,2,2,1. */
function shakeAt(v: number): number {
  const keys: Array<[number, number]> = [
    [0, 0],
    [1 / 8, 0.12],
    [3 / 8, -0.12],
    [5 / 8, 0.08],
    [7 / 8, -0.05],
    [1, 0],
  ];
  for (let i = 1; i < keys.length; i++) {
    const [t1, a1] = keys[i];
    const [t0, a0] = keys[i - 1];
    if (v <= t1) return a0 + ((a1 - a0) * (v - t0)) / (t1 - t0);
  }
  return 0;
}

export function StarlightJarWidget({ embedded = false }: { embedded?: boolean } = {}) {
  const navigate = useNavigate();
  const auth = useAuth();
  const viewport = useViewport();
  const serverNotes = useInstantSource('dash:starlight', () => starlightService.getStarNotes(), [], [] as StarNote[]);
  const [optimistic, setOptimistic] = useState<StarNote[]>([]);
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const otdKey = `dash:starlight:otd:${isoDay(new Date())}`;
  const [onThisDay, setOnThisDay] = useState<StarNote[]>(() => readInstantSnapshot<StarNote[]>(otdKey, []));
  const [tapScale, setTapScale] = useState(1);
  const [shake, setShake] = useState(0);
  const [confetti, setConfetti] = useState(0);

  // Identity-first dedupe: an optimistic entry is dropped only when a server
  // note carries its clientId (the just-landed copy of THIS drop). Count-
  // based matching against all server notes ate a just-dropped star identical
  // to an existing one — the animation ended and the star vanished until its
  // server copy landed. Legacy drops (no clientId on either side) still need
  // content counts, but only within a small window after the drop so old
  // identical stars can't consume new ones.
  const SKEW_MS = 120_000;
  const pending = (() => {
    const landedClientIds = new Set<string>();
    for (const s of serverNotes) {
      if (s.clientId) landedClientIds.add(s.clientId);
    }
    const remaining = new Map<string, number>();
    for (const s of serverNotes) {
      const key = `${s.content}\u0000${s.author.toLowerCase()}`;
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
    }
    return optimistic.filter((o) => {
      if (o.clientId) {
        return !landedClientIds.has(o.clientId);
      }
      const key = `${o.content}\u0000${o.author.toLowerCase()}`;
      const left = remaining.get(key) ?? 0;
      if (left > 0 && Date.now() - o.timestamp.getTime() <= SKEW_MS) {
        remaining.set(key, left - 1);
        return false;
      }
      return true;
    });
  })();
  const notes = useMemo(() => [...pending, ...serverNotes], [pending, serverNotes]);
  const query = search.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      notes.filter(
        (n) =>
          (query === '' || n.content.toLowerCase().includes(query) || n.tags.some((t) => t.toLowerCase().includes(query))) &&
          (selectedCategory == null || n.category === selectedCategory),
      ),
    [notes, query, selectedCategory],
  );

  useEffect(() => {
    let alive = true;
    void starlightService
      .getStarsFromThisDay()
      .then((n) => {
        if (!alive) return;
        // Only a successful read may pin today's snapshot; failures keep the
        // previously displayed snapshot (the service now rethrows).
        writeInstantSnapshot(otdKey, n);
        if (n.length > 0) setOnThisDay(n);
      })
      .catch((e) => {
        // Keep the snapshot already on screen; retry next mount / day roll.
        Logger.e('StarlightJar: on-this-day load failed, keeping snapshot', e);
      });
    return () => {
      alive = false;
    };
  }, [otdKey]);

  // The star field canvas, repainted from refs by the idle loop and the drop/float animations.
  const jarContainerRef = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const fieldNotes = useRef<StarNote[]>([]);
  const idleT = useRef(0);
  const drop = useRef<{ start: [number, number]; end: [number, number]; v: number } | null>(null);
  const float = useRef<number | null>(null);
  const floatGen = useRef(0);
  const [jarInView, setJarInView] = useState(true);
  const draw = useCallback(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (el.width !== Math.round(JAR_W * dpr)) {
      el.width = Math.round(JAR_W * dpr);
      el.height = Math.round(JAR_H * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, JAR_W, JAR_H);
    paintField(ctx, fieldNotes.current, idleT.current);
    const d = drop.current;
    if (d) {
      const p = Curves.bounceOut(d.v);
      paintStar(
        ctx,
        AppColors.blushGold,
        d.start[0] + (d.end[0] - d.start[0]) * p,
        d.start[1] + (d.end[1] - d.start[1]) * p,
        24,
        d.v * Math.PI * 2,
      );
    }
    const f = float.current;
    if (f != null) {
      const v = Curves.easeOutExpo(f);
      paintStar(ctx, AppColors.deepRose, 128, 250 + (60 - 250) * v, 24 + 16 * v, f * Math.PI);
    }
  }, []);

  fieldNotes.current = filtered;
  useEffect(() => {
    draw();
  }, [draw, filtered]);

  useEffect(() => {
    const el = jarContainerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      ([entry]) => setJarInView(entry.isIntersecting),
      { rootMargin: '80px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const compact = Math.min(viewport.width, viewport.height) < 600;
  // Same low-end gate as the rest of the dashboard: a ≤4-core/≤4GB phone
  // gets the still jar instead of a continuous canvas repaint loop. Phones
  // keep animating (the jar is the Together zone's ambient piece); only
  // slow hardware and reduced-motion users get the still frame.
  const idle = !motionReduced() && !isLowEndDevice() && jarInView;
  useEffect(() => {
    if (!idle) return;
    const minFrameMs = compact ? 67 : 50;
    const start = performance.now() - idleT.current * 14000;
    let lastPaint = 0;
    let raf = 0;
    const tick = (now: number) => {
      if (document.hidden) {
        raf = 0;
        return;
      }
      if (now - lastPaint >= minFrameMs) {
        lastPaint = now;
        idleT.current = ((now - start) / 14000) % 1;
        draw();
      }
      raf = requestAnimationFrame(tick);
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
      } else if (!raf) {
        raf = requestAnimationFrame(tick);
      }
    };
    if (!document.hidden) raf = requestAnimationFrame(tick);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [idle, compact, draw]);

  const busy = useRef(false);
  const pendingStarId = useRef<string | null>(null);
  // Active run() handles, cancelled on unmount so shake/drop/float loops
  // stop driving setState/draw() on a dead widget.
  const activeRuns = useRef(new Set<CancellableRun>());
  useEffect(
    () => () => {
      for (const r of activeRuns.current) r.cancel();
      activeRuns.current.clear();
    },
    [],
  );
  const trackRun = (r: CancellableRun) => {
    activeRuns.current.add(r);
    void r.finally(() => activeRuns.current.delete(r));
    return r;
  };

  const showNote = async (note: StarNote) => {
    await showDialog<null>((close) => <NoteDisplayDialog note={note} close={() => close(null)} />, {
      barrierDismissible: false,
      insetPadding: '0',
    });
    floatGen.current++;
    if (float.current != null) {
      const gen = floatGen.current;
      await trackRun(
        run(
          220,
          (v) => {
            if (floatGen.current !== gen) return;
            float.current = v;
            draw();
          },
          float.current,
          0,
        ),
      );
    }
    float.current = null;
    draw();
  };

  const startFloatIn = () => {
    const gen = ++floatGen.current;
    void trackRun(
      run(280, (v) => {
        if (floatGen.current !== gen) return;
        float.current = v;
        draw();
      }),
    );
  };

  const emptyJar = () =>
    showSnackBar('No stars in the jar yet — drop one first!', { background: AppColors.velvet, duration: 2000 });

  const onJarTap = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const note = await starlightService.getRandomStarNote(filtered.length > 0 ? filtered : notes);
      if (!note) {
        emptyJar();
        return;
      }
      setTapScale(0.95);
      void trackRun(run(600, (v) => setShake(shakeAt(v)))).finally(() => setTapScale(1));
      startFloatIn();
      await showNote(note);
    } finally {
      busy.current = false;
    }
  };

  const surprise = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const note = await starlightService.getRandomStarNote(filtered.length > 0 ? filtered : notes);
      if (!note) {
        emptyJar();
        return;
      }
      setConfetti((c) => c + 1);
      startFloatIn();
      await showNote(note);
    } finally {
      busy.current = false;
    }
  };

  const startDrop = (content: string, author: string, category: string, tags: string[], clientId?: string) => {
    const optimisticId = `optimistic_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    let cancelled = false;
    const end: [number, number] = [60 + Math.random() * 160, 220 + Math.random() * 60];
    drop.current = { start: [128, -40], end, v: 0 };
    void trackRun(
      run(1000, (v) => {
        if (drop.current) drop.current.v = v;
        draw();
      }),
    ).then(() => {
      drop.current = null;
      if (cancelled) return;
      setOptimistic((list) => [
        ...list,
        {
          id: optimisticId,
          clientId,
          content,
          author: author.toLowerCase(),
          timestamp: new Date(),
          category,
          tags,
        },
      ]);
    });
    return () => {
      cancelled = true;
      setOptimistic((list) => list.filter((n) => n.id !== optimisticId));
    };
  };

  const openDrop = async () => {
    const result = await showDialog<StarDropResult>((close) => <DropStarDialog close={close} />, {
      barrierColor: 'transparent',
      insetPadding: '0',
    });
    const trimmed = result?.content.trim() ?? '';
    if (!result || trimmed === '') return;
    const author = auth.currentUser ?? 'unknown';
    const uid = auth.uid;
    // Mint the clientId up front (held in a ref until success; cleared on
    // failure so the next drop mints a fresh one — a kept id would make
    // addStar treat the new text as an already-landed retry and swallow it).
    // Within one attempt the id dedupes the optimistic entry by identity.
    pendingStarId.current ??= `star_${author}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const rollbackDrop = startDrop(trimmed, author, result.category, result.tags, pendingStarId.current);
    try {
      await starlightService.addStar(trimmed, author, result.category, result.tags, pendingStarId.current);
      pendingStarId.current = null;
      if (uid) {
        try {
          await awardDaily(uid, 'star', { amount: 15, dailyCap: 3 });
        } catch (e) {
          Logger.e('Starlight: XP award failed', e);
        }
      }
    } catch (e) {
      Logger.e('Optimistic action failed and rolled back', e);
      rollbackDrop();
      // The write failed (or timed out after landing): drop the pending id so
      // the next drop mints a fresh one. Keeping it would make addStar see the
      // old doc as "already landed" and silently swallow the new star's text.
      pendingStarId.current = null;
      showSnackBar('Failed to save star. Please try again.', { duration: 2000 });
    }
  };

  return (
    <div
      style={{
        position: 'relative',
        overflow: 'hidden',
        ...(embedded
          ? {
              borderRadius: 20,
              border: `1px solid ${withAlpha(AppColors.moonlight, 0.1)}`,
              background: `linear-gradient(155deg, ${withAlpha(AppColors.velvet, 0.56)}, ${withAlpha(AppColors.inkDeep, 0.72)})`,
            }
          : {}),
      }}
    >
      <Confetti colors={CONFETTI_COLORS} frequency={0.06} particles={20} duration={2000} play={confetti} />
      <EverglowFeatureHeader
        title="Starlight Jar"
        subtitle="gratitude under the stars"
        icon="auto_awesome"
        hue={AppColors.blushGold}
        showBack={!embedded}
        actions={
          embedded
            ? [
                <button
                  key="open"
                  type="button"
                  className="bare-button"
                  aria-label="Open Starlight Jar"
                  onClick={() => navigate('/starlight')}
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: '50%',
                    background: withAlpha(AppColors.moonlight, 0.07),
                    boxShadow: `inset 0 0 0 1px ${withAlpha(AppColors.moonlight, 0.12)}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Icon name="arrow_forward" size={18} color={AppColors.roseQuartz} />
                </button>,
              ]
            : []
        }
      />

      {onThisDay.length > 0 && <OnThisDayCard note={onThisDay[0]} onTap={() => void showNote(onThisDay[0])} />}

      {!embedded && (
      <div style={{ padding: '6px 20px' }}>
        <FilledField
          value={search}
          onChange={setSearch}
          hint="Search stars…"
          hintAlpha={0.55}
          radius={14}
          padding={[12, 10]}
          fontSize={13}
          borderColor={M3Scheme.onSurfaceVariant}
          focusColor={AppColors.blushGold}
          prefixIcon={<Icon name="search" variant="filled" size={18} color={AppColors.blushGold} />}
          suffix={
            search.trim() !== '' && (
              <button
                type="button"
                className="bare-button"
                aria-label="Clear search"
                onClick={() => setSearch('')}
                style={{
                  width: 48,
                  height: 48,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <Icon name="clear" variant="filled" size={16} color={withAlpha(AppColors.petalWhite, 0.4)} />
              </button>
            )
          }
        />
        <div style={{ height: 8 }} />
        <div className="no-scrollbar" style={{ overflowX: 'auto', display: 'flex' }}>
          <CategoryChip label="All" selected={selectedCategory == null} onTap={() => setSelectedCategory(null)} />
          {STAR_CATEGORIES.map((cat) => (
            <CategoryChip
              key={cat}
              label={STAR_CATEGORY_INFO[cat]?.[1] ?? cat}
              selected={selectedCategory === cat}
              onTap={() => setSelectedCategory(cat)}
            />
          ))}
        </div>
      </div>
      )}

      <div style={{ height: 4 }} />

      <div ref={jarContainerRef} style={{ height: 378, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ position: 'relative', width: JAR_W, height: 364, flexShrink: 0 }}>
          <button
            type="button"
            className="bare-button"
            aria-label="Glass jar containing gratitude notes"
            onClick={() => void onJarTap()}
            style={{
              position: 'absolute',
              top: 10,
              left: 0,
              width: JAR_W,
              height: JAR_H,
              borderRadius: '44px 44px 84px 84px',
              transform: `scale(${tapScale}) rotate(${shake}rad)`,
              transition: 'transform 150ms cubic-bezier(0.19, 1, 0.22, 1)',
              cursor: 'pointer',
            }}
          >
            <GlassJar starCount={notes.length} />
          </button>

          <div
            style={{
              position: 'absolute',
              top: 10,
              left: 0,
              width: JAR_W,
              height: JAR_H,
              pointerEvents: 'none',
              transform: `scale(${tapScale}) rotate(${shake}rad)`,
              transition: 'transform 150ms cubic-bezier(0.19, 1, 0.22, 1)',
            }}
          >
            <canvas ref={canvas} aria-hidden style={{ width: JAR_W, height: JAR_H, display: 'block' }} />
          </div>
        </div>
      </div>

      {notes.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, paddingBottom: 14 }}>
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '4px 12px',
              borderRadius: 999,
              background: withAlpha(AppColors.velvet, 0.78),
              border: `1px solid ${withAlpha(AppColors.blushGold, 0.28)}`,
              boxShadow: boxShadow([{ color: withAlpha(AppColors.inkDeep, 0.45), blur: 10, offset: [0, 3] }]),
            }}
          >
            <Icon name="auto_awesome" size={12} color={AppColors.auroraGold} />
            <span
              style={{
                ...AppTypography.outfitWhite,
                fontSize: 11,
                lineHeight: lineHeight(11),
                fontWeight: 700,
                color: AppColors.blushGold,
                ...letterSpacing(0.6),
              }}
            >
              {notes.length} {notes.length === 1 ? 'star' : 'stars'}
            </span>
          </div>
          <div style={{ textAlign: 'center', ...AppTypography.handwrittenBody, fontSize: 17, color: withAlpha(AppColors.blushGold, 0.82) }}>
            tap the jar to read a star
          </div>
        </div>
      )}

      <div
        style={{
          position: 'absolute',
          right: 20,
          bottom: 24,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
        }}
      >
        <Fab mini background={AppColors.blushGold} label="Surprise me" onPressed={() => void surprise()}>
          <Icon name="casino" size={20} color={AppColors.velvet} />
        </Fab>
        <div style={{ height: 10 }} />
        <Fab background={AppColors.deepRose} label="Drop a star" onPressed={() => void openDrop()}>
          <Icon name="star" variant="filled" size={24} color={AppColors.petalWhite} />
        </Fab>
      </div>
    </div>
  );
}

function OnThisDayCard({ note, onTap }: { note: StarNote; onTap: () => void }) {
  return (
    <button
      type="button"
      className="bare-button"
      aria-label="On This Day memory from the past. Tap to view."
      onClick={onTap}
      style={{
        display: 'flex',
        alignItems: 'center',
        width: 'calc(100% - 40px)',
        margin: '6px 20px',
        padding: '10px 16px',
        boxSizing: 'border-box',
        background: `linear-gradient(to right, ${withAlpha(AppColors.blushGold, 0.15)}, ${withAlpha(AppColors.deepRose, 0.15)})`,
        borderRadius: 16,
        border: `1px solid ${withAlpha(AppColors.blushGold, 0.65)}`,
        textAlign: 'left',
        cursor: 'pointer',
      }}
    >
      <span style={{ fontSize: 18, lineHeight: mixedLineHeight(18) }}>📅</span>
      <div style={{ width: 10 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            ...AppTypography.outfitWhite,
            fontSize: 13,
            lineHeight: lineHeight(13),
            fontWeight: 700,
            color: AppColors.blushGold,
          }}
        >
          On This Day
        </div>
        <div
          style={{
            ...AppTypography.outfitWhite,
            fontSize: 11,
            lineHeight: lineHeight(11),
            color: withAlpha(AppColors.petalWhite, 0.6),
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {note.content}
        </div>
      </div>
      <Icon name="chevron_right" variant="filled" size={20} color={withAlpha(AppColors.blushGold, 0.65)} />
    </button>
  );
}

function CategoryChip({ label, selected, onTap }: { label: string; selected: boolean; onTap: () => void }) {
  return (
    <div style={{ paddingRight: 6, flexShrink: 0 }}>
      <button
        type="button"
        className="bare-button"
        onClick={onTap}
        style={{
          padding: '4px 10px',
          borderRadius: 10,
          background: selected ? withAlpha(AppColors.deepRose, 0.6) : 'transparent',
          border: `1px solid ${selected ? AppColors.blushGold : withAlpha(AppColors.blushGold, 0.15)}`,
          transition: 'background 200ms, border-color 200ms',
          ...AppTypography.outfitWhite,
          fontSize: 11,
          lineHeight: lineHeight(11),
          fontWeight: selected ? 700 : 500,
          color: selected ? AppColors.petalWhite : withAlpha(AppColors.petalWhite, 0.7),
          whiteSpace: 'nowrap',
          cursor: 'pointer',
        }}
      >
        {label}
      </button>
    </div>
  );
}

/** GlassJar: sculpted apothecary glass jar with rim refraction, starlight base glow, beveled rose lid, and gold ribbon bow. */
function GlassJar({ starCount }: { starCount: number }) {
  const uid = useId().replace(/:/g, '');
  const warmGlow = Math.min(1, 0.45 + starCount * 0.025);
  const bodyPath =
    'M 82 52 L 198 52 C 218 54 264 72 264 120 L 264 272 C 264 318 228 342 174 344 L 106 344 C 52 342 16 318 16 272 L 16 120 C 16 72 62 54 82 52 Z';

  return (
    <div style={{ position: 'relative', width: JAR_W, height: JAR_H }}>
      <div
        aria-hidden
        style={{
          position: 'absolute',
          inset: '-14% -18%',
          background: [
            `radial-gradient(65% 58% at 50% 62%, ${withAlpha(AppColors.blushGold, 0.16 * warmGlow)}, transparent 72%)`,
            `radial-gradient(50% 42% at 50% 24%, ${withAlpha(AppColors.auroraRose, 0.12)}, transparent 70%)`,
          ].join(', '),
          pointerEvents: 'none',
        }}
      />
      <svg
        viewBox="0 0 280 350"
        width={JAR_W}
        height={JAR_H}
        aria-hidden
        style={{ display: 'block', overflow: 'visible' }}
      >
        <defs>
          <linearGradient id={`${uid}-glass`} x1="0" y1="0" x2="1" y2="0.18">
            <stop offset="0%" stopColor={AppColors.petalWhite} stopOpacity="0.18" />
            <stop offset="20%" stopColor={AppColors.petalWhite} stopOpacity="0.06" />
            <stop offset="52%" stopColor={AppColors.twilight} stopOpacity="0.16" />
            <stop offset="84%" stopColor={AppColors.petalWhite} stopOpacity="0.05" />
            <stop offset="100%" stopColor={AppColors.petalWhite} stopOpacity="0.15" />
          </linearGradient>

          <radialGradient id={`${uid}-pool`} cx="50%" cy="86%" r="58%">
            <stop offset="0%" stopColor={AppColors.auroraGold} stopOpacity={0.22 * warmGlow} />
            <stop offset="52%" stopColor={AppColors.roseQuartz} stopOpacity={0.08 * warmGlow} />
            <stop offset="100%" stopColor={AppColors.inkDeep} stopOpacity="0" />
          </radialGradient>

          <linearGradient id={`${uid}-rim`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={AppColors.petalWhite} stopOpacity="0.46" />
            <stop offset="45%" stopColor={AppColors.blushGold} stopOpacity="0.22" />
            <stop offset="100%" stopColor={AppColors.petalWhite} stopOpacity="0.34" />
          </linearGradient>

          <linearGradient id={`${uid}-glare`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={AppColors.petalWhite} stopOpacity="0.44" />
            <stop offset="65%" stopColor={AppColors.petalWhite} stopOpacity="0.14" />
            <stop offset="100%" stopColor={AppColors.petalWhite} stopOpacity="0" />
          </linearGradient>

          <linearGradient id={`${uid}-lid`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={AppColors.roseQuartz} />
            <stop offset="48%" stopColor={AppColors.deepRose} />
            <stop offset="100%" stopColor={AppColors.velvet} />
          </linearGradient>

          <linearGradient id={`${uid}-ribbon`} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor={AppColors.auroraGold} />
            <stop offset="50%" stopColor={AppColors.blushGold} />
            <stop offset="100%" stopColor={AppColors.auroraGold} />
          </linearGradient>

          <radialGradient id={`${uid}-shadow`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={AppColors.inkDeep} stopOpacity="0.58" />
            <stop offset="100%" stopColor={AppColors.inkDeep} stopOpacity="0" />
          </radialGradient>
        </defs>

        <ellipse cx="140" cy="346" rx="94" ry="11" fill={`url(#${uid}-shadow)`} />

        <path d={bodyPath} fill={`url(#${uid}-glass)`} />
        <path d={bodyPath} fill={`url(#${uid}-pool)`} />

        <path
          d="M 46 310 C 66 330 98 336 140 336 C 182 336 214 330 234 310"
          fill="none"
          stroke={withAlpha(AppColors.blushGold, 0.24)}
          strokeWidth="4.5"
          strokeLinecap="round"
        />
        <path
          d="M 68 326 C 92 336 116 339 140 339 C 164 339 188 336 212 326"
          fill="none"
          stroke={withAlpha(AppColors.petalWhite, 0.28)}
          strokeWidth="1.5"
          strokeLinecap="round"
        />

        <path
          d="M 74 68 C 46 80 30 98 30 128 L 30 232"
          fill="none"
          stroke={`url(#${uid}-glare)`}
          strokeWidth="5"
          strokeLinecap="round"
        />
        <path
          d="M 52 104 C 46 112 44 122 44 134 L 44 168"
          fill="none"
          stroke={withAlpha(AppColors.petalWhite, 0.2)}
          strokeWidth="2.2"
          strokeLinecap="round"
        />
        <path
          d="M 248 124 L 248 254 C 248 274 240 292 226 304"
          fill="none"
          stroke={withAlpha(AppColors.petalWhite, 0.14)}
          strokeWidth="2.5"
          strokeLinecap="round"
        />

        <path d={bodyPath} fill="none" stroke={`url(#${uid}-rim)`} strokeWidth="1.6" />

        <rect
          x="80"
          y="28"
          width="120"
          height="24"
          rx="6"
          fill={withAlpha(AppColors.petalWhite, 0.08)}
          stroke={withAlpha(AppColors.petalWhite, 0.28)}
          strokeWidth="1.4"
        />
        <line x1="84" y1="36" x2="196" y2="36" stroke={withAlpha(AppColors.petalWhite, 0.22)} strokeWidth="1.2" strokeLinecap="round" />
        <line x1="84" y1="45" x2="196" y2="45" stroke={withAlpha(AppColors.petalWhite, 0.16)} strokeWidth="1.2" strokeLinecap="round" />

        <rect
          x="68"
          y="6"
          width="144"
          height="24"
          rx="11"
          fill={`url(#${uid}-lid)`}
          stroke={withAlpha(AppColors.roseQuartz, 0.55)}
          strokeWidth="1.1"
        />
        <path
          d="M 82 11.5 L 198 11.5"
          stroke={withAlpha(AppColors.petalWhite, 0.42)}
          strokeWidth="2"
          strokeLinecap="round"
        />

        <rect
          x="76"
          y="29"
          width="128"
          height="6"
          rx="3"
          fill={`url(#${uid}-ribbon)`}
        />
        <g transform="translate(194, 32)">
          <path
            d="M 0 0 C -10 -10 -20 -6 -16 2 C -13 8 -4 5 0 0 Z"
            fill={withAlpha(AppColors.blushGold, 0.22)}
            stroke={AppColors.blushGold}
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path
            d="M 0 0 C 10 -10 20 -4 15 3 C 11 9 4 5 0 0 Z"
            fill={withAlpha(AppColors.blushGold, 0.22)}
            stroke={AppColors.blushGold}
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path
            d="M -1 2 C -5 10 -8 18 -11 23"
            fill="none"
            stroke={AppColors.blushGold}
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M 2 2 C 6 10 10 17 13 21"
            fill="none"
            stroke={AppColors.auroraGold}
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx="0" cy="0.5" r="3" fill={AppColors.blushGold} stroke={AppColors.inkDeep} strokeWidth="0.8" />
        </g>
      </svg>
    </div>
  );
}

/** Material 3 FloatingActionButton (theme elevation 0): 56px radius 18, or mini 40px radius 14 in a 48px tap slot. */
function Fab({
  mini = false,
  background,
  label,
  onPressed,
  children,
}: {
  mini?: boolean;
  background: string;
  label: string;
  onPressed: () => void;
  children: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const size = mini ? 40 : 56;
  return (
    <div
      style={{
        width: mini ? 48 : size,
        height: mini ? 48 : size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <button
        type="button"
        className="bare-button"
        aria-label={label}
        onClick={onPressed}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          width: size,
          height: size,
          borderRadius: mini ? 14 : 18,
          background: hovered
            ? `linear-gradient(${withAlpha(mini ? AppColors.velvet : AppColors.petalWhite, 0.1)}, ${withAlpha(mini ? AppColors.velvet : AppColors.petalWhite, 0.1)}), ${background}`
            : background,
          boxShadow: [
            `inset 0 1px 0 ${withAlpha(AppColors.petalWhite, mini ? 0.35 : 0.28)}`,
            `0 8px 20px ${withAlpha(background, mini ? 0.24 : 0.36)}`,
          ].join(', '),
          transform: hovered ? 'translateY(-2px)' : undefined,
          transition: 'transform 160ms ease, box-shadow 160ms ease',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
        }}
      >
        {children}
      </button>
    </div>
  );
}
