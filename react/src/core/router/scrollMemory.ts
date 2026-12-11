import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { Prefs } from '../system/prefs';
import { clearOnLogout, isAfterLogout, setBoundedCache } from '../utils/boundedCache';

const PREFIX = 'scroll:';
const MAX_OFFSETS = 64;
const memoryOffsets = new Map<string, number>();

// Logout keeps the page (agent mode) so the in-memory map would otherwise
// hand the next profile this profile's offsets; persisted keys are cleared
// in auth.logout().
clearOnLogout(memoryOffsets);

function readOffset(key: string, persist = true): number {
  const cached = memoryOffsets.get(key);
  if (cached != null) return cached;
  if (!persist) return 0;
  const raw = Prefs.getString(`${PREFIX}${key}`);
  if (!raw) return 0;
  const parsed = Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  setBoundedCache(memoryOffsets, key, parsed, MAX_OFFSETS);
  return parsed;
}

function writeOffset(key: string, offset: number, persist = true): void {
  if (isAfterLogout()) return;
  const clamped = Math.max(0, Math.round(offset));
  if (clamped <= 0) {
    memoryOffsets.delete(key);
    Prefs.remove(`${PREFIX}${key}`);
    return;
  }
  setBoundedCache(memoryOffsets, key, clamped, MAX_OFFSETS);
  if (persist) Prefs.set(`${PREFIX}${key}`, String(clamped));
  else Prefs.remove(`${PREFIX}${key}`);
}

/**
 * Saves and restores `scrollTop` for an overflow-y scroll container across
 * route navigation. Keeps retrying as async sections expand the container
 * until the target offset is reached or the user interacts.
 */
export function useRememberedScroll(
  key: string,
  ref: RefObject<HTMLDivElement | null>,
  ready = true,
  options?: { persist?: boolean },
): void {
  const persist = options?.persist ?? true;
  const restoringRef = useRef(false);
  const lastKnownScrollRef = useRef(0);

  useLayoutEffect(() => {
    // Copy the node at effect time: the cleanup must not read ref.current,
    // which React may already have detached by the time it runs.
    const elAtMount = ref.current;
    return () => {
      const el = elAtMount;
      if (!ready || restoringRef.current) return;
      const offset = el && el.isConnected && el.scrollHeight > el.clientHeight
        ? el.scrollTop
        : lastKnownScrollRef.current;
      writeOffset(key, offset, persist);
    };
  }, [key, ref, ready, persist]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !ready) return;
    if (!persist) Prefs.remove(`${PREFIX}${key}`);

    const target = readOffset(key, persist);
    let restoring = target > 0;
    restoringRef.current = restoring;
    let userTouched = false;
    lastKnownScrollRef.current = el.scrollTop;

    const tryRestore = () => {
      if (!restoring || userTouched) return;
      const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
      if (maxScroll <= 0) return;
      const next = Math.min(target, maxScroll);
      if (Math.abs(el.scrollTop - next) > 1) {
        el.scrollTop = next;
        lastKnownScrollRef.current = el.scrollTop;
      }
      if (el.scrollTop >= target - 2) {
        restoring = false;
        restoringRef.current = false;
      }
    };

    tryRestore();
    const raf = window.requestAnimationFrame(tryRestore);
    const stopRestoreTimer = window.setTimeout(() => {
      restoring = false;
      restoringRef.current = false;
    }, 2500);

    const observer =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => tryRestore())
        : null;
    if (observer) {
      observer.observe(el);
      if (el.firstElementChild) observer.observe(el.firstElementChild);
    }

    const cancelRestore = () => {
      userTouched = true;
      restoring = false;
      restoringRef.current = false;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'ArrowUp' ||
        e.key === 'ArrowDown' ||
        e.key === 'PageUp' ||
        e.key === 'PageDown' ||
        e.key === 'Home' ||
        e.key === 'End' ||
        e.key === ' '
      ) {
        cancelRestore();
      }
    };

    let saveTimer: number | undefined;
    const onScroll = () => {
      if (restoring || isAfterLogout()) return;
      lastKnownScrollRef.current = el.scrollTop;
      const clamped = Math.max(0, Math.round(el.scrollTop));
      if (clamped <= 0) memoryOffsets.delete(key);
      else setBoundedCache(memoryOffsets, key, clamped, MAX_OFFSETS);
      window.clearTimeout(saveTimer);
      if (persist) {
        saveTimer = window.setTimeout(() => writeOffset(key, el.scrollTop, true), 180);
      }
    };

    el.addEventListener('scroll', onScroll, { passive: true });
    el.addEventListener('wheel', cancelRestore, { passive: true });
    el.addEventListener('touchstart', cancelRestore, { passive: true });
    el.addEventListener('pointerdown', cancelRestore, { passive: true });
    window.addEventListener('keydown', onKeyDown, { passive: true });

    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(stopRestoreTimer);
      window.clearTimeout(saveTimer);
      observer?.disconnect();
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('wheel', cancelRestore);
      el.removeEventListener('touchstart', cancelRestore);
      el.removeEventListener('pointerdown', cancelRestore);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [key, ref, ready, persist]);
}
