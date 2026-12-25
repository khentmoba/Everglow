import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './core/utils/abortTimeout';
import { App } from './App';
import { AgentMode } from './core/agent/agentMode';
import { ConnectivityService } from './core/network/connectivity';
import { NetworkQualityService } from './core/network/networkQuality';
import { prefetchRoute } from './core/router/routeChunks';
import { installErrorReporting } from './core/system/errorReporting';
import { Logger } from './core/system/logger';
import './styles.css';

installErrorReporting();
AgentMode.init();
ConnectivityService.init();
NetworkQualityService.init();

const BOOT_WATCHDOG_MS = 8000;
const BOOT_WATCHDOG_KEY = 'everglow:boot-failed';
// A shell that never mounts (stale index.html after a deploy, broken entry
// chunk) strands the boot screen forever — the route-chunk reload guard
// only covers dynamic imports. If #root is still empty after 8s, unregister
// the service worker once (sessionStorage-guarded) and reload into a fresh
// network shell.
try {
  setTimeout(() => {
    const root = document.getElementById('root');
    const mounted = root && root.childElementCount > 0 && !root.querySelector('.eg-boot');
    if (mounted) return;
    let alreadyTried = false;
    try {
      alreadyTried = window.sessionStorage.getItem(BOOT_WATCHDOG_KEY) === '1';
      if (!alreadyTried) window.sessionStorage.setItem(BOOT_WATCHDOG_KEY, '1');
    } catch {
      // storage unavailable: still try the unregister below
    }
    if (alreadyTried) return;
    const recover = () => {
      try {
        window.location.reload();
      } catch {
        // navigation already in flight
      }
    };
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister().catch(() => false))))
        .then(recover, recover);
    } else {
      recover();
    }
  }, BOOT_WATCHDOG_MS);
} catch {
  // watchdog is best-effort recovery, never a boot blocker
}

const params = new URLSearchParams(window.location.search);
const tvDebugExplicit = params.get('tv_debug');
const tvDebugFlag = params.get('debug');
if (tvDebugExplicit === '0' || tvDebugFlag === '0') {
  try {
    window.sessionStorage.removeItem('everglow:tv-debug');
  } catch {
    // ignore storage errors
  }
} else {
  let tvDebugSession: string | null = null;
  try {
    if (tvDebugExplicit && tvDebugExplicit.trim()) {
      tvDebugSession = tvDebugExplicit.trim().slice(0, 48);
      window.sessionStorage.setItem('everglow:tv-debug', tvDebugSession);
    } else if (tvDebugFlag === '1' && params.get('tv') === '1') {
      tvDebugSession = 'default';
      window.sessionStorage.setItem('everglow:tv-debug', tvDebugSession);
    } else {
      tvDebugSession = window.sessionStorage.getItem('everglow:tv-debug');
    }
  } catch {
    tvDebugSession = tvDebugExplicit || (tvDebugFlag === '1' && params.get('tv') === '1' ? 'default' : null);
  }
  if (tvDebugSession) {
    const sid = tvDebugSession;
    void import('./core/system/tvDebugBridge').then((m) => m.initTvDebugBridge(sid));
  }
}
if (params.get('screencheck') === '1') {
  const manifestLink = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (manifestLink) manifestLink.href = '/manifest_screen.json';
  const appleTitle = document.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
  if (appleTitle) appleTitle.content = 'Everglow screen test';
}
const agentTarget = params.get('agent') ?? params.get('demo');
const initialRoute =
  agentTarget && agentTarget.toLowerCase().trim() in AgentMode.routeAliases
    ? AgentMode.routeAliases[agentTarget.toLowerCase().trim()]
    : window.location.pathname;
if (!NetworkQualityService.shouldSkipPrefetch()) {
  prefetchRoute(initialRoute);
}

// Flutter disables the browser's right-click menu on web — except in
// text fields, where paste/spellcheck menus are essential (chat inputs).
window.addEventListener('contextmenu', (e) => {
  const t = e.target as HTMLElement | null;
  if (t?.closest('input, textarea, [contenteditable]')) return;
  e.preventDefault();
});

if (!import.meta.env.DEV && 'serviceWorker' in navigator) {
  // Register at module init (not only on window load) so serviceWorker.ready
  // resolves promptly for push, and log failures instead of swallowing them
  // (a stuck install would otherwise hang FCM token registration forever).
  void navigator.serviceWorker
    .register('/sw.js')
    .catch((e) => Logger.e('Service worker registration failed', e));
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
// The watchdog timer is deliberately NOT cleared here: render() only
// schedules the mount. The timer no-ops once #root shows app content, and
// fires the unregister+reload recovery if the shell never mounts.
