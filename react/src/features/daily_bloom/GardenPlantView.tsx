// Port of lib/features/daily_bloom/presentation/widgets/garden_plant_view.dart.
import { useEffect, useRef } from 'react';
import { useViewport } from '../../core/system/viewport';
import { Curves, reduceAmbientMotion } from '../../core/theme/motion';
import { drawGardenPlant } from './gardenArt';
import type { PlantType } from './gardenService';

export function GardenPlantView({ plantType, stage }: { plantType: PlantType; stage: number }) {
  const { width, height } = useViewport();
  const reduceAmbient = reduceAmbientMotion(width, height);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let raf = 0;
    let budgetTimer = 0;
    let inView = true;
    let lastDraw = 0;
    // Cache canvas size via ResizeObserver instead of reading clientWidth
    // every animation frame (layout thrash on the dashboard).
    let cachedW = 0;
    let cachedH = 0;
    const hasRO = typeof ResizeObserver !== 'undefined';
    const sizeObserver =
      hasRO && canvasRef.current
        ? new ResizeObserver((entries) => {
            const rect = entries[0]?.contentRect;
            if (!rect) return;
            cachedW = Math.round(rect.width);
            cachedH = Math.round(rect.height);
            if (!raf && !budgetTimer && (reduceAmbient || (inView && !document.hidden))) {
              raf = requestAnimationFrame(render);
            }
          })
        : null;
    if (sizeObserver && canvasRef.current) sizeObserver.observe(canvasRef.current);
    const start = performance.now();
    const render = (now: number) => {
      if (!reduceAmbient && (document.hidden || !inView)) {
        raf = 0;
        return;
      }
      // ~24fps cap: plenty for a 3s ease-in-out sway. Phones draw one
      // static frame — reduceAmbientMotion is always true below 600px
      // min dimension, so no compact budget is reachable here. Wait out
      // the budget with a tracked timer so wakeups match the paint rate;
      // syncLoop treats a pending timer as "running" so no second loop
      // starts while it waits.
      if (!reduceAmbient && lastDraw && now - lastDraw < 42) {
        const wait = 42 - (now - lastDraw);
        budgetTimer = window.setTimeout(() => {
          budgetTimer = 0;
          if (inView && !document.hidden) raf = requestAnimationFrame(render);
          else raf = 0;
        }, wait);
        return;
      }
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (hasRO && (cachedW <= 0 || cachedH <= 0)) {
        // Wait for ResizeObserver to deliver the laid-out size instead of
        // reading canvas.clientWidth inside rAF (165ms forced layout on boot).
        raf = 0;
        return;
      }
      lastDraw = now;
      const w = cachedW || canvas.clientWidth || 190;
      const h = cachedH || canvas.clientHeight || 190;
      if (cachedW !== w) cachedW = w;
      if (cachedH !== h) cachedH = h;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const cycle = ((now - start) % 6000) / 3000;
        const t = reduceAmbient ? 0 : Curves.easeInOut(cycle <= 1 ? cycle : 2 - cycle);
        drawGardenPlant(ctx, w, h, plantType.id, stage, t);
      }
      if (!reduceAmbient) raf = requestAnimationFrame(render);
      else raf = 0;
    };
    const syncLoop = () => {
      if (reduceAmbient) return;
      if (document.hidden || !inView) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
        if (budgetTimer) {
          window.clearTimeout(budgetTimer);
          budgetTimer = 0;
        }
      } else if (!raf && !budgetTimer) {
        raf = requestAnimationFrame(render);
      }
    };
    let observer: IntersectionObserver | null = null;
    if (!reduceAmbient && typeof IntersectionObserver !== 'undefined' && canvasRef.current) {
      observer = new IntersectionObserver(
        (entries) => {
          inView = entries[0]?.isIntersecting ?? true;
          syncLoop();
        },
        { threshold: 0 },
      );
      observer.observe(canvasRef.current);
    }
    if (reduceAmbient || !document.hidden) raf = requestAnimationFrame(render);
    document.addEventListener('visibilitychange', syncLoop);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(budgetTimer);
      sizeObserver?.disconnect();
      document.removeEventListener('visibilitychange', syncLoop);
      observer?.disconnect();
    };
  }, [plantType.id, stage, reduceAmbient]);

  return <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} aria-hidden />;
}
