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

const params = new URLSearchParams(window.location.search);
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
