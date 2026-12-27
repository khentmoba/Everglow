// Flutter's `MediaQuery.sizeOf(context)`.
import { useSyncExternalStore } from 'react';
import { reduceAmbientMotion } from '../theme/motion';

const hasWindow = typeof window !== 'undefined';
let size = hasWindow ? { width: window.innerWidth, height: window.innerHeight } : { width: 0, height: 0 };
let notifiedHeight = size.height;
const HEIGHT_NOTIFY_THRESHOLD_PX = 120;
const listeners = new Set<() => void>();
let resizeRaf = 0;
let resizeForced = false;

/** Lets CSS-only ambient loops honor the same phone/low-end gate as JS effects. */
function syncAmbientMotionClass(): void {
  if (!hasWindow) return;
  document.documentElement.classList.toggle('eg-reduce-ambient', reduceAmbientMotion(size.width, size.height));
}

function isIosStandalone(): boolean {
  if (!hasWindow) return false;
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (!standalone) return false;
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('-webkit-touch-callout', 'none');
}

function syncIosStandaloneHeight(): void {
  if (!isIosStandalone()) return;
  const vv = window.visualViewport;
  if (vv && window.innerHeight - vv.height >= 120) {
    document.documentElement.style.setProperty('--app-height', `${Math.round(vv.height)}px`);
  } else {
    document.documentElement.style.removeProperty('--app-height');
  }
}

function scheduleResize(force = false): void {
  resizeForced = resizeForced || force;
  if (resizeRaf) return;
  resizeRaf = window.requestAnimationFrame(() => {
    resizeRaf = 0;
    const forced = resizeForced;
    resizeForced = false;
    syncIosStandaloneHeight();
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (width === size.width && height === size.height) return;
    const prevGate = reduceAmbientMotion(size.width, size.height);
    if (width !== size.width || forced || Math.abs(height - notifiedHeight) >= HEIGHT_NOTIFY_THRESHOLD_PX) {
      size = { width, height };
      notifiedHeight = height;
      syncAmbientMotionClass();
      for (const l of listeners) l();
      return;
    }
    size = { width, height };
    syncAmbientMotionClass();
    if (reduceAmbientMotion(width, height) !== prevGate) {
      for (const l of listeners) l();
    }
  });
}

if (hasWindow) {
  window.addEventListener('resize', () => scheduleResize());
  window.addEventListener('orientationchange', () => scheduleResize(true));
  window.visualViewport?.addEventListener('resize', () => scheduleResize());
  syncIosStandaloneHeight();
  syncAmbientMotionClass();
}

function subscribeViewport(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

function getViewportSnapshot(): { width: number; height: number } {
  return size;
}

export function useViewport(): { width: number; height: number } {
  return useSyncExternalStore(subscribeViewport, getViewportSnapshot);
}

const online = new Set<() => void>();
if (hasWindow) {
  window.addEventListener('online', () => online.forEach((l) => l()));
  window.addEventListener('offline', () => online.forEach((l) => l()));
}

function subscribeOnline(l: () => void): () => void {
  online.add(l);
  return () => online.delete(l);
}

function getOnlineSnapshot(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}

/** `ConnectivityService.instance.isOnline`. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeOnline, getOnlineSnapshot);
}
