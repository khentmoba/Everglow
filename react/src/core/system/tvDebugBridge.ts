// Opt-in TV "self-vision" telemetry bridge for inspecting Everglow TV inside
// locked Smart TV browsers (such as Toshiba VIDAA Odin) that lack CDP/ADB/screen capture.
// Loaded lazily from main.tsx only when `?tv=1&debug=1` or `?tv_debug=<id>` is set.
import { onAuthStateChanged } from 'firebase/auth';
import { auth, loadFirestore } from '../services/firebaseApp';

const TELEMETRY_DOC = 'tv_debug_telemetry';
const COMMAND_DOC = 'tv_debug_command';
const MAX_KEYS = 15;
const MAX_ERRORS = 15;
const MAX_INTERACTIVE = 36;
const MAX_HEADINGS = 16;
const FLUSH_DEBOUNCE_MS = 180;
const HEARTBEAT_MS = 5000;

export interface TvDebugRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TvDebugElementInfo {
  tag: string;
  id: string;
  className: string;
  role: string;
  ariaLabel: string;
  testId: string;
  text: string;
  tabIndex: number | null;
  disabled: boolean;
  rect: TvDebugRect;
  styles: {
    display: string;
    visibility: string;
    opacity: string;
    outline: string;
    border: string;
    boxShadow: string;
    backgroundColor: string;
    color: string;
    zIndex: string;
  };
  ancestors: string[];
}

export interface TvDebugKeyEvent {
  at: number;
  key: string;
  code: string;
  keyCode: number;
  defaultPrevented: boolean;
  targetTag: string;
  targetLabel: string;
}

export interface TvDebugErrorEvent {
  at: number;
  source: 'error' | 'rejection' | 'csp' | 'console';
  message: string;
}

export interface TvDebugPlayerEvent {
  at: number;
  type: string;
  pos?: number;
  dur?: number;
  detail?: string;
}

export interface TvDebugSnapshot {
  sessionId: string;
  seq: number;
  trigger: string;
  timestampMs: number;
  url: string;
  route: string;
  title: string;
  tvMode: string;
  userAgent: string;
  viewport: {
    width: number;
    height: number;
    dpr: number;
    scrollX: number;
    scrollY: number;
    docHeight: number;
  };
  activeElement: TvDebugElementInfo | null;
  player: {
    hasTvOverlay: boolean;
    tvMenuVisible: string | null;
    tvMenuRect: TvDebugRect | null;
    tvFeedback: string | null;
    hasAnimeFullscreen: boolean;
    iframes: Array<{
      src: string;
      rect: TvDebugRect;
      sandbox: string;
      pointerEvents: string;
      tabIndex: number | null;
    }>;
    videos: Array<{
      paused: boolean;
      currentTime: number;
      duration: number;
      readyState: number;
      rect: TvDebugRect;
    }>;
  };
  visibleInteractive: Array<{
    tag: string;
    ariaLabel: string;
    text: string;
    testId: string;
    focused: boolean;
    rect: TvDebugRect;
  }>;
  visibleHeadings: Array<{
    tag: string;
    role: string;
    text: string;
    rect: TvDebugRect;
  }>;
  recentKeys: TvDebugKeyEvent[];
  errors: TvDebugErrorEvent[];
  playerEvents?: TvDebugPlayerEvent[];
}

interface TvDebugHandle {
  sessionId: string;
  capture: (trigger?: string) => TvDebugSnapshot;
  getLastSnapshot: () => TvDebugSnapshot | null;
}

declare global {
  interface Window {
    __everglowTvDebug?: TvDebugHandle;
  }
}

function roundRect(r: DOMRect): TvDebugRect {
  return {
    x: Math.round(r.x),
    y: Math.round(r.y),
    w: Math.round(r.width),
    h: Math.round(r.height),
  };
}

function cleanText(raw: string | null | undefined, max = 100): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function safeUrl(raw: string): string {
  try {
    const u = new URL(raw, window.location.origin);
    for (const key of ['token', 't', 'auth', 'key', 'password', 'passcode']) {
      if (u.searchParams.has(key)) u.searchParams.set(key, '[redacted]');
    }
    return u.toString().slice(0, 240);
  } catch {
    return raw.slice(0, 120);
  }
}

function describeNode(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const aria = el.getAttribute('aria-label');
  if (aria) return `${tag}[aria-label="${cleanText(aria, 40)}"]`;
  const tid = el.getAttribute('data-testid');
  if (tid) return `${tag}[data-testid="${cleanText(tid, 40)}"]`;
  if (el.getAttribute('data-tv-sidebar') === 'true') return `${tag}[data-tv-sidebar]`;
  if (el.id) return `${tag}#${el.id}`;
  return tag;
}

function describeActiveElement(el: Element | null): TvDebugElementInfo | null {
  if (!el || !(el instanceof HTMLElement)) return null;
  const cs = window.getComputedStyle(el);
  const ancestors: string[] = [];
  let cur: Element | null = el.parentElement;
  while (cur && ancestors.length < 4 && cur !== document.documentElement) {
    if (
      cur.getAttribute('aria-label') ||
      cur.getAttribute('data-testid') ||
      cur.getAttribute('data-tv-sidebar') ||
      cur.getAttribute('role') ||
      cur.tagName === 'NAV' ||
      cur.tagName === 'MAIN'
    ) {
      ancestors.push(describeNode(cur));
    }
    cur = cur.parentElement;
  }
  const tabAttr = el.getAttribute('tabindex');
  return {
    tag: el.tagName.toLowerCase(),
    id: el.id || '',
    className: cleanText(typeof el.className === 'string' ? el.className : '', 80),
    role: el.getAttribute('role') || '',
    ariaLabel: cleanText(el.getAttribute('aria-label'), 80),
    testId: el.getAttribute('data-testid') || '',
    text: cleanText(el.textContent, 100),
    tabIndex: tabAttr !== null ? Number(tabAttr) : null,
    disabled: Boolean((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true'),
    rect: roundRect(el.getBoundingClientRect()),
    styles: {
      display: cs.display,
      visibility: cs.visibility,
      opacity: cs.opacity,
      outline: cleanText(cs.outline, 60),
      border: cleanText(cs.border, 60),
      boxShadow: cleanText(cs.boxShadow, 80),
      backgroundColor: cs.backgroundColor,
      color: cs.color,
      zIndex: cs.zIndex,
    },
    ancestors,
  };
}

function isInViewport(r: DOMRect, vw: number, vh: number): boolean {
  return r.width > 1 && r.height > 1 && r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
}

function mountBadge(sessionId: string) {
  if (document.getElementById('eg-tv-debug-badge')) return;
  const badge = document.createElement('div');
  badge.id = 'eg-tv-debug-badge';
  badge.textContent = `TV DEBUG · ${sessionId}`;
  Object.assign(badge.style, {
    position: 'fixed',
    right: '12px',
    bottom: '10px',
    zIndex: '2147483640',
    pointerEvents: 'none',
    padding: '4px 10px',
    borderRadius: '999px',
    background: 'rgba(10, 12, 18, 0.78)',
    border: '1px solid rgba(167, 139, 250, 0.55)',
    color: '#E9D5FF',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: '11px',
    fontWeight: '600',
    letterSpacing: '0.04em',
  });
  document.body?.appendChild(badge);
}

let started = false;

export function initTvDebugBridge(sessionId: string): void {
  if (started) return;
  started = true;

  let seq = 0;
  let lastSnapshot: TvDebugSnapshot | null = null;
  let lastDigest = '';
  let flushTimer: number | null = null;
  let lastHandledCmdId = '';
  let unsubCmd: (() => void) | null = null;
  const recentKeys: TvDebugKeyEvent[] = [];
  const errors: TvDebugErrorEvent[] = [];
  const playerEvents: TvDebugPlayerEvent[] = [];
  let lastProgressPos = -1;

  const pushPlayerEvent = (ev: TvDebugPlayerEvent) => {
    playerEvents.push(ev);
    if (playerEvents.length > 30) playerEvents.shift();
    scheduleFlush('player');
  };

  const pushError = (source: TvDebugErrorEvent['source'], message: string) => {
    errors.push({ at: Date.now(), source, message: cleanText(message, 220) });
    if (errors.length > MAX_ERRORS) errors.shift();
    scheduleFlush('error', true);
  };

  const capture = (trigger = 'manual'): TvDebugSnapshot => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const active = document.activeElement;
    const overlay = document.querySelector('[data-testid="tv-player-overlay"]');
    const menu = document.querySelector<HTMLElement>('[data-testid="tv-player-menu"]');
    const feedback = document.querySelector<HTMLElement>('[data-testid="tv-player-feedback"]');

    const iframes = Array.from(document.querySelectorAll('iframe')).map((f) => {
      const cs = window.getComputedStyle(f);
      const tabAttr = f.getAttribute('tabindex');
      return {
        src: safeUrl(f.src || ''),
        rect: roundRect(f.getBoundingClientRect()),
        sandbox: f.getAttribute('sandbox') || '',
        pointerEvents: cs.pointerEvents,
        tabIndex: tabAttr !== null ? Number(tabAttr) : null,
      };
    });

    const videos = Array.from(document.querySelectorAll('video')).map((v) => ({
      paused: v.paused,
      currentTime: Number.isFinite(v.currentTime) ? Math.round(v.currentTime * 10) / 10 : 0,
      duration: Number.isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : 0,
      readyState: v.readyState,
      rect: roundRect(v.getBoundingClientRect()),
    }));

    const interactiveNodes = document.querySelectorAll<HTMLElement>(
      'button, a[href], input, [role="button"], [role="slider"], [tabindex="0"], [data-animex-card]',
    );
    const visibleInteractive: TvDebugSnapshot['visibleInteractive'] = [];
    for (const node of interactiveNodes) {
      if (visibleInteractive.length >= MAX_INTERACTIVE) break;
      if (node.id === 'eg-tv-debug-badge') continue;
      const r = node.getBoundingClientRect();
      if (!isInViewport(r, vw, vh)) continue;
      const cs = window.getComputedStyle(node);
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
      visibleInteractive.push({
        tag: node.tagName.toLowerCase(),
        ariaLabel: cleanText(node.getAttribute('aria-label'), 60),
        text: cleanText(node.textContent, 60),
        testId: node.getAttribute('data-testid') || '',
        focused: node === active,
        rect: roundRect(r),
      });
    }

    const headingNodes = document.querySelectorAll<HTMLElement>('h1, h2, h3, [role="status"], [role="alert"], [role="dialog"]');
    const visibleHeadings: TvDebugSnapshot['visibleHeadings'] = [];
    for (const node of headingNodes) {
      if (visibleHeadings.length >= MAX_HEADINGS) break;
      const r = node.getBoundingClientRect();
      if (!isInViewport(r, vw, vh)) continue;
      const text = cleanText(node.textContent, 90);
      if (!text) continue;
      visibleHeadings.push({
        tag: node.tagName.toLowerCase(),
        role: node.getAttribute('role') || '',
        text,
        rect: roundRect(r),
      });
    }

    const snap: TvDebugSnapshot = {
      sessionId,
      seq: ++seq,
      trigger,
      timestampMs: Date.now(),
      url: safeUrl(window.location.href),
      route: window.location.pathname,
      title: document.title,
      tvMode: document.documentElement.getAttribute('data-tv-mode') || '0',
      userAgent: navigator.userAgent,
      viewport: {
        width: vw,
        height: vh,
        dpr: window.devicePixelRatio || 1,
        scrollX: Math.round(window.scrollX),
        scrollY: Math.round(window.scrollY),
        docHeight: Math.round(document.documentElement.scrollHeight),
      },
      activeElement: describeActiveElement(active),
      player: {
        hasTvOverlay: Boolean(overlay),
        tvMenuVisible: menu ? menu.getAttribute('data-visible') : null,
        tvMenuRect: menu ? roundRect(menu.getBoundingClientRect()) : null,
        tvFeedback: feedback ? cleanText(feedback.textContent, 80) : null,
        hasAnimeFullscreen: Boolean(document.querySelector('[data-testid="anime-tv-fullscreen-player"]')),
        iframes,
        videos,
      },
      visibleInteractive,
      visibleHeadings,
      recentKeys: [...recentKeys],
      errors: [...errors],
      playerEvents: [...playerEvents],
    };
    lastSnapshot = snap;
    return snap;
  };

  const publish = async (trigger: string, force = false) => {
    const snap = capture(trigger);
    const digest = JSON.stringify({
      route: snap.route,
      active: snap.activeElement?.ariaLabel || snap.activeElement?.text || snap.activeElement?.tag,
      activeRect: snap.activeElement?.rect,
      menu: snap.player.tvMenuVisible,
      feedback: snap.player.tvFeedback,
      keys: snap.recentKeys.length ? snap.recentKeys[snap.recentKeys.length - 1].at : 0,
      errs: snap.errors.length,
      pevs: snap.playerEvents?.length ? snap.playerEvents[snap.playerEvents.length - 1].at : 0,
      scrollY: snap.viewport.scrollY,
      interactiveCount: snap.visibleInteractive.length,
    });
    if (!force && digest === lastDigest) return;
    lastDigest = digest;

    const uid = auth.currentUser?.uid;
    if (!uid) return;
    try {
      const { db, fs } = await loadFirestore();
      await fs.setDoc(fs.doc(db, 'users', uid, 'progress', TELEMETRY_DOC), {
        sessionId: snap.sessionId,
        seq: snap.seq,
        trigger: snap.trigger,
        route: snap.route,
        updatedAtMs: snap.timestampMs,
        payloadJson: JSON.stringify(snap),
      });
    } catch {
      // Never break app flow if telemetry write fails offline or pre-registration.
    }
  };

  function scheduleFlush(trigger: string, force = false) {
    if (flushTimer !== null) window.clearTimeout(flushTimer);
    flushTimer = window.setTimeout(() => {
      flushTimer = null;
      void publish(trigger, force);
    }, force ? 40 : FLUSH_DEBOUNCE_MS);
  }

  const subscribeCommands = async (uid: string) => {
    unsubCmd?.();
    unsubCmd = null;
    try {
      const { db, fs } = await loadFirestore();
      unsubCmd = fs.onSnapshot(
        fs.doc(db, 'users', uid, 'progress', COMMAND_DOC),
        (docSnap) => {
          if (!docSnap.exists()) return;
          const data = docSnap.data() as { id?: string; type?: string; path?: string };
          const id = typeof data.id === 'string' ? data.id : '';
          if (!id || id === lastHandledCmdId) return;
          lastHandledCmdId = id;
          if (data.type === 'navigate' && typeof data.path === 'string' && data.path.startsWith('/')) {
            window.history.pushState({}, '', data.path);
            window.dispatchEvent(new PopStateEvent('popstate'));
            scheduleFlush('command', true);
            return;
          }
          if (data.type === 'snapshot' || data.type === 'ping') {
            scheduleFlush('command', true);
          }
        },
        () => undefined,
      );
    } catch {
      // Ignore command channel setup failure.
    }
  };

  window.__everglowTvDebug = {
    sessionId,
    capture,
    getLastSnapshot: () => lastSnapshot,
  };

  if (document.body) mountBadge(sessionId);
  else window.addEventListener('DOMContentLoaded', () => mountBadge(sessionId), { once: true });

  document.addEventListener('focusin', () => scheduleFlush('focus'), true);
  window.addEventListener('keydown', (e: KeyboardEvent) => {
    const target = e.target instanceof HTMLElement ? e.target : null;
    const isEditable =
      target !== null &&
      (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
    const isNavKey = e.key.length > 1;
    recentKeys.push({
      at: Date.now(),
      key: isEditable && !isNavKey ? '[redacted]' : e.key,
      code: isEditable && !isNavKey ? '[redacted]' : e.code,
      keyCode: isEditable && !isNavKey ? 0 : e.keyCode || e.which || 0,
      defaultPrevented: e.defaultPrevented,
      targetTag: target ? target.tagName.toLowerCase() : '',
      targetLabel: target ? cleanText(target.getAttribute('aria-label') || (isEditable ? '' : target.textContent), 50) : '',
    });
    if (recentKeys.length > MAX_KEYS) recentKeys.shift();
    scheduleFlush('key', true);
  });

  window.addEventListener('popstate', () => scheduleFlush('route', true));
  window.addEventListener('hashchange', () => scheduleFlush('route', true));
  const origPush = window.history.pushState.bind(window.history);
  window.history.pushState = (...args) => {
    origPush(...args);
    scheduleFlush('route', true);
  };
  const origReplace = window.history.replaceState.bind(window.history);
  window.history.replaceState = (...args) => {
    origReplace(...args);
    scheduleFlush('route');
  };

  window.addEventListener('error', (e) => {
    pushError('error', e.message || String(e.error || 'Unknown error'));
  });
  window.addEventListener('unhandledrejection', (e) => {
    pushError('rejection', String(e.reason || 'Unhandled rejection'));
  });
  document.addEventListener('securitypolicyviolation', (e) => {
    pushError('csp', `${e.effectiveDirective} blocked ${e.blockedURI}`);
  });
  const origConsoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    origConsoleError(...args);
    pushError('console', args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
  };

  window.addEventListener('message', (e: MessageEvent) => {
    const d = e.data;
    if (!d || typeof d !== 'object') return;
    const t = typeof (d as Record<string, unknown>).type === 'string' ? ((d as Record<string, unknown>).type as string) : '';
    if (!t) return;
    if (t === 'everglow-debug') {
      const rec = d as Record<string, unknown>;
      pushPlayerEvent({
        at: Date.now(),
        type: cleanText(String(rec.ev ?? 'dbg'), 32),
        pos: typeof rec.ct === 'number' && Number.isFinite(rec.ct) ? Math.round(rec.ct * 100) / 100 : undefined,
        dur: typeof rec.dur === 'number' && Number.isFinite(rec.dur) ? Math.round(rec.dur * 100) / 100 : undefined,
        detail: rec.detail ? cleanText(String(rec.detail), 120) : undefined,
      });
      return;
    }
    if (t === 'animex-progress' || t === 'cinesrc:timeupdate') {
      const rec = d as Record<string, unknown>;
      const rawPos = typeof rec.position === 'number' ? rec.position : typeof rec.currentTime === 'number' ? rec.currentTime : -1;
      const rawDur = typeof rec.duration === 'number' ? rec.duration : undefined;
      if (rawPos >= 0 && (lastProgressPos < 0 || Math.abs(rawPos - lastProgressPos) > 2.5 || rawPos < lastProgressPos)) {
        pushPlayerEvent({
          at: Date.now(),
          type: t,
          pos: Math.round(rawPos * 100) / 100,
          dur: rawDur != null && Number.isFinite(rawDur) ? Math.round(rawDur) : undefined,
          detail: lastProgressPos >= 0 ? `from=${Math.round(lastProgressPos * 100) / 100}` : 'first',
        });
      }
      if (rawPos >= 0) lastProgressPos = rawPos;
      return;
    }
    if (t === 'cinesrc:seeking' || t === 'cinesrc:seeked' || t === 'cinesrc:play' || t === 'cinesrc:pause' || t === 'animex-content-error') {
      const rec = d as Record<string, unknown>;
      pushPlayerEvent({
        at: Date.now(),
        type: t,
        pos: typeof rec.currentTime === 'number' && Number.isFinite(rec.currentTime) ? Math.round(rec.currentTime * 100) / 100 : undefined,
        dur: typeof rec.duration === 'number' && Number.isFinite(rec.duration) ? Math.round(rec.duration) : undefined,
      });
    }
  });

  onAuthStateChanged(auth, (user) => {
    if (user?.uid) {
      void subscribeCommands(user.uid);
      scheduleFlush('boot', true);
    } else {
      unsubCmd?.();
      unsubCmd = null;
    }
  });

  window.setInterval(() => {
    if (!document.hidden) void publish('poll', false);
  }, HEARTBEAT_MS);

  scheduleFlush('boot', true);
}
