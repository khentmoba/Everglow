// 2D directional spatial navigation for TV remote D-pads.
// Uses live getBoundingClientRect() geometry with edge-based direction filters,
// perpendicular-overlap priority, modal layer scoping, and rail/sidebar helpers.
import { useEffect, useRef, type RefObject } from 'react';
import { motionReduced } from '../theme/motion';
import { TvMode, type TvDirection } from './tvMode';

const FOCUSABLE_SELECTOR = [
  'button:not([disabled]):not([tabindex="-1"]):not([data-tv-skip="true"])',
  'a[href]:not([tabindex="-1"]):not([data-tv-skip="true"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"]):not([data-tv-skip="true"])',
  'textarea:not([disabled]):not([tabindex="-1"]):not([data-tv-skip="true"])',
  'select:not([disabled]):not([tabindex="-1"]):not([data-tv-skip="true"])',
  '[role="button"]:not([aria-disabled="true"]):not([tabindex="-1"]):not([data-tv-skip="true"])',
  '[role="tab"]:not([aria-disabled="true"]):not([tabindex="-1"]):not([data-tv-skip="true"])',
  '[tabindex]:not([tabindex="-1"]):not([data-tv-skip="true"])',
].join(', ');

const EDGE_TOLERANCE = 4;
const FALLBACK_PERP_WEIGHT = 2.5;

function isElementVisible(el: HTMLElement): boolean {
  if (el.closest('[inert], [aria-hidden="true"], [hidden]')) return false;
  if (typeof el.checkVisibility === 'function') {
    if (!el.checkVisibility({ checkVisibilityCSS: true })) return false;
  }
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') return false;
  if (el.style.opacity === '0') return false;
  const rect = el.getBoundingClientRect();
  return rect.width >= 2 && rect.height >= 2;
}

export function getFocusableElements(container: ParentNode): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter(isElementVisible);
}

/** Returns the topmost open modal/dialog element when one is visible, else the base container. */
export function resolveActiveTvScope(baseContainer: HTMLElement): HTMLElement {
  const modals = Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"], [role="dialog"]')).filter(
    isElementVisible,
  );
  if (modals.length > 0) return modals[modals.length - 1];
  return baseContainer;
}

function rectCenter(r: DOMRect): { x: number; y: number } {
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

/** Edge-based spatial candidate selector matching Modern Web Guidance. */
export function findBestSpatialCandidate(
  current: HTMLElement,
  candidates: HTMLElement[],
  dir: TvDirection,
  preferredX?: number | null,
): HTMLElement | null {
  const cur = current.getBoundingClientRect();
  const curCenter = rectCenter(cur);
  const targetX = dir === 'up' || dir === 'down' ? (preferredX ?? curCenter.x) : curCenter.x;

  let bestAligned: { el: HTMLElement; gap: number; perp: number } | null = null;
  let bestFallback: { el: HTMLElement; score: number } | null = null;

  for (const el of candidates) {
    if (el === current) continue;
    const r = el.getBoundingClientRect();
    const c = rectCenter(r);

    let gap: number;
    let overlapsPerp: boolean;
    let perpOffset: number;

    if (dir === 'right') {
      if (r.left < cur.right - EDGE_TOLERANCE) continue;
      gap = Math.max(0, r.left - cur.right);
      overlapsPerp = r.bottom > cur.top + EDGE_TOLERANCE && r.top < cur.bottom - EDGE_TOLERANCE;
      perpOffset = Math.abs(c.y - curCenter.y);
    } else if (dir === 'left') {
      if (r.right > cur.left + EDGE_TOLERANCE) continue;
      gap = Math.max(0, cur.left - r.right);
      overlapsPerp = r.bottom > cur.top + EDGE_TOLERANCE && r.top < cur.bottom - EDGE_TOLERANCE;
      perpOffset = Math.abs(c.y - curCenter.y);
    } else if (dir === 'down') {
      if (r.top < cur.bottom - EDGE_TOLERANCE) continue;
      gap = Math.max(0, r.top - cur.bottom);
      overlapsPerp = r.right > cur.left + EDGE_TOLERANCE && r.left < cur.right - EDGE_TOLERANCE;
      perpOffset = Math.abs(c.x - targetX);
    } else {
      if (r.bottom > cur.top + EDGE_TOLERANCE) continue;
      gap = Math.max(0, cur.top - r.bottom);
      overlapsPerp = r.right > cur.left + EDGE_TOLERANCE && r.left < cur.right - EDGE_TOLERANCE;
      perpOffset = Math.abs(c.x - targetX);
    }

    if (overlapsPerp) {
      if (
        !bestAligned ||
        gap < bestAligned.gap - 2 ||
        (Math.abs(gap - bestAligned.gap) <= 2 && perpOffset < bestAligned.perp)
      ) {
        bestAligned = { el, gap, perp: perpOffset };
      }
    } else {
      const score = gap + FALLBACK_PERP_WEIGHT * perpOffset;
      if (!bestFallback || score < bestFallback.score) {
        bestFallback = { el, score };
      }
    }
  }

  return bestAligned?.el ?? bestFallback?.el ?? null;
}

export function focusTvElement(el: HTMLElement, opts?: { centerBlock?: boolean }): void {
  el.focus({ preventScroll: true });
  const behavior: ScrollBehavior = motionReduced() ? 'auto' : 'smooth';
  const insideRail = el.closest('[data-tv-rail="true"]') != null;
  if (typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({
      block: opts?.centerBlock || insideRail ? 'center' : 'nearest',
      inline: insideRail ? 'center' : 'nearest',
      behavior,
    });
  }
}

export function focusInitialTvElement(scope: HTMLElement): HTMLElement | null {
  const preferred = Array.from(scope.querySelectorAll<HTMLElement>('[data-tv-autofocus="true"]')).find(isElementVisible);
  if (preferred) {
    focusTvElement(preferred, { centerBlock: false });
    return preferred;
  }
  const all = getFocusableElements(scope);
  const target = all.find((el) => !el.closest('[data-tv-sidebar="true"]')) ?? all[0] ?? null;
  if (target) focusTvElement(target, { centerBlock: false });
  return target;
}

function isBlockingControlTarget(target: EventTarget | null, dir: TvDirection): boolean {
  if (!(target instanceof Element)) return false;
  if (target.matches('select, input[type="range"], [role="slider"]')) return true;
  if (target.matches('textarea, [contenteditable=""], [contenteditable="true"]')) return true;
  // Single-line text inputs keep Left/Right for caret movement, while Up/Down
  // let the TV remote move cleanly to neighboring controls without getting trapped.
  if (target.matches('input')) {
    const input = target as HTMLInputElement;
    if (dir === 'left' || dir === 'right') {
      if (input.value.length > 0) return true;
    }
  }
  return false;
}

export interface TvSpatialNavOptions {
  enabled: boolean;
  scopeRef: RefObject<HTMLElement | null>;
  /** Called when the TV remote Back key is pressed at the base scope (no modal open). */
  onBack?: () => void;
  /** Re-focuses the initial element whenever this key changes (e.g. Cinema tab switch). */
  resetKey?: string | number;
}

/**
 * Installs D-pad spatial navigation over `scopeRef` while TV mode is active.
 * Automatically scopes into the topmost open modal/drawer when present.
 */
export function useTvSpatialNav({ enabled, scopeRef, onBack, resetKey }: TvSpatialNavOptions): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const lastContentElRef = useRef<HTMLElement | null>(null);
  const preferredXRef = useRef<number | null>(null);

  // Track last focused element inside main content so moving Right from the
  // Netflix TV left sidebar returns smoothly where the user left off.
  useEffect(() => {
    if (!enabled) return;
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.closest('[data-tv-sidebar="true"]')) return;
      if (target.closest('[aria-modal="true"], [role="dialog"]')) return;
      const base = scopeRef.current;
      if (base && base.contains(target)) {
        lastContentElRef.current = target;
      }
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [enabled, scopeRef]);

  // Initial focus when entering a TV screen, switching lazy tabs, or finishing hero load.
  useEffect(() => {
    if (!enabled) return;
    let observer: MutationObserver | null = null;
    let stopTimer: number | null = null;
    const stopObserving = () => {
      observer?.disconnect();
      observer = null;
      if (stopTimer != null) {
        window.clearTimeout(stopTimer);
        stopTimer = null;
      }
      window.removeEventListener('keydown', stopObserving, true);
    };
    const tryAutofocus = (): boolean => {
      const base = scopeRef.current;
      if (!base) return false;
      const scope = resolveActiveTvScope(base);
      const preferred = Array.from(scope.querySelectorAll<HTMLElement>('[data-tv-autofocus="true"]')).find(isElementVisible);
      if (preferred) {
        if (document.activeElement !== preferred) {
          focusTvElement(preferred, { centerBlock: false });
        }
        stopObserving();
        return true;
      }
      return false;
    };
    const raf = window.requestAnimationFrame(() => {
      const base = scopeRef.current;
      if (!base) return;
      if (tryAutofocus()) return;
      const scope = resolveActiveTvScope(base);
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || active === document.body || !scope.contains(active) || !isElementVisible(active)) {
        focusInitialTvElement(scope);
      }
      // Lazy tabs (Search, Browse, My List) mount asynchronously after Suspense resolves:
      // claim focus once their [data-tv-autofocus] target arrives unless the user moved first.
      observer = new MutationObserver(() => {
        tryAutofocus();
      });
      observer.observe(base, { childList: true, subtree: true });
      window.addEventListener('keydown', stopObserving, true);
      stopTimer = window.setTimeout(stopObserving, 4000);
    });
    return () => {
      window.cancelAnimationFrame(raf);
      stopObserving();
    };
  }, [enabled, scopeRef, resetKey]);

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const base = scopeRef.current;
      if (!base) return;
      const scope = resolveActiveTvScope(base);
      const inModal = scope !== base;

      if (TvMode.isBackEvent(e)) {
        if (inModal) return; // Modal's own focus trap / DialogRoute handles Back.
        if (onBackRef.current) {
          e.preventDefault();
          onBackRef.current();
        }
        return;
      }

      const dir = TvMode.arrowDirection(e);
      if (!dir) return;

      const composedTarget = typeof e.composedPath === 'function' ? e.composedPath()[0] : e.target;
      if (isBlockingControlTarget(composedTarget, dir)) return;

      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!active || active === document.body || !scope.contains(active) || !isElementVisible(active)) {
        const first = focusInitialTvElement(scope);
        if (first) e.preventDefault();
        return;
      }

      // 1. Inside the Netflix TV left sidebar rail:
      const sidebar = !inModal ? active.closest<HTMLElement>('[data-tv-sidebar="true"]') : null;
      if (sidebar) {
        if (dir === 'up' || dir === 'down') {
          const next = findBestSpatialCandidate(active, getFocusableElements(sidebar), dir, null);
          if (next) {
            e.preventDefault();
            focusTvElement(next, { centerBlock: false });
          } else {
            e.preventDefault();
          }
          return;
        }
        if (dir === 'right') {
          const remembered = lastContentElRef.current;
          if (remembered && base.contains(remembered) && isElementVisible(remembered)) {
            e.preventDefault();
            focusTvElement(remembered, { centerBlock: true });
            return;
          }
          const contentCandidates = getFocusableElements(base).filter((el) => !sidebar.contains(el));
          const preferred = contentCandidates.find((el) => el.dataset.tvAutofocus === 'true') ?? contentCandidates[0];
          if (preferred) {
            e.preventDefault();
            focusTvElement(preferred, { centerBlock: true });
          }
          return;
        }
        if (dir === 'left') {
          e.preventDefault();
          return;
        }
      }

      // 2. Inside a horizontal poster/chip rail:
      const rail = active.closest<HTMLElement>('[data-tv-rail="true"]');
      if (rail && (dir === 'left' || dir === 'right')) {
        preferredXRef.current = null;
        const railCandidates = getFocusableElements(rail);
        const nextInRail = findBestSpatialCandidate(active, railCandidates, dir, null);
        if (nextInRail) {
          e.preventDefault();
          focusTvElement(nextInRail, { centerBlock: true });
          return;
        }
        // Pressing Left from the first item in a rail enters the left sidebar cleanly.
        if (dir === 'left' && !inModal) {
          const sidebarEl = base.querySelector<HTMLElement>('[data-tv-sidebar="true"]');
          if (sidebarEl && isElementVisible(sidebarEl)) {
            const target =
              sidebarEl.querySelector<HTMLElement>('[aria-current="page"]') ?? getFocusableElements(sidebarEl)[0];
            if (target) {
              e.preventDefault();
              focusTvElement(target, { centerBlock: false });
              return;
            }
          }
        }
        e.preventDefault();
        return;
      }

      // 3. Pressing Left from non-rail content when nothing is to the left enters the sidebar.
      const candidates = getFocusableElements(scope);
      if (dir === 'left' || dir === 'right') {
        preferredXRef.current = null;
      } else if (preferredXRef.current == null) {
        const r = active.getBoundingClientRect();
        preferredXRef.current = r.left + r.width / 2;
      }

      // When moving vertically from a rail, exclude sibling items in the same rail so
      // staggered/ranked posters never bounce sideways instead of jumping rows.
      const pool =
        rail && (dir === 'up' || dir === 'down')
          ? candidates.filter((el) => !rail.contains(el) && !el.closest('[data-tv-sidebar="true"]'))
          : !inModal && !sidebar && (dir === 'up' || dir === 'down')
            ? candidates.filter((el) => !el.closest('[data-tv-sidebar="true"]'))
            : candidates;

      const next = findBestSpatialCandidate(active, pool, dir, preferredXRef.current);
      if (next) {
        e.preventDefault();
        focusTvElement(next, { centerBlock: next.closest('[data-tv-rail="true"]') != null });
        return;
      }

      if (dir === 'left' && !inModal) {
        const sidebarEl = base.querySelector<HTMLElement>('[data-tv-sidebar="true"]');
        if (sidebarEl && isElementVisible(sidebarEl)) {
          const target =
            sidebarEl.querySelector<HTMLElement>('[aria-current="page"]') ?? getFocusableElements(sidebarEl)[0];
          if (target) {
            e.preventDefault();
            focusTvElement(target, { centerBlock: false });
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled, scopeRef]);
}
