// Port of lib/core/system/tv_mode.dart (toggle + key helpers), extended for
// Smart TV browsers (including Toshiba VIDAA / Vewd / Opera TV) and D-pad remotes.
import { Prefs } from './prefs';
import { ValueNotifier } from './store';

const PREF_KEY = 'tv_mode_enabled';

const TV_KEYWORDS = [
  'tv', 'smarttv', 'googletv', 'android tv', 'leanback', 'shield', 'mibox', 'mi box',
  'chromecast', 'nexus player', 'adt-', 'tvbro', 'tv bro', 'odin', 'jiopages', 'tizen',
  'webos', 'web0s', 'viera', 'bravia', 'hbbtv', 'netcast', 'apple tv', 'appletv', 'roku',
  'crkey', 'aft', 'pov_tv', 'vidaa', 'hisense', 'toshiba', 'vewd', 'seraphic', 'sraf',
  'cobalt', 'whale', 'nettv', 'vizio', 'firetv', 'silk', 'opera tv', 'playstation', 'xbox',
];

export type TvDirection = 'up' | 'down' | 'left' | 'right';

function urlOverride(): boolean | null {
  if (typeof window === 'undefined') return null;
  const href = window.location.href.toLowerCase();
  if (href.includes('tv=1') || href.includes('tv=true') || href.includes('mode=tv')) return true;
  if (href.includes('tv=0') || href.includes('tv=false')) return false;
  return null;
}

function detectTvBrowser(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const ua = navigator.userAgent.toLowerCase();
  if (TV_KEYWORDS.some((kw) => ua.includes(kw))) return true;
  const isLandscape = window.innerWidth >= window.innerHeight;
  return ua.includes('android') && !ua.includes('mobile') && navigator.maxTouchPoints === 0 && isLandscape;
}

function syncDomAttribute(active: boolean): void {
  if (typeof document === 'undefined') return;
  if (active) document.documentElement.dataset.tvMode = '1';
  else delete document.documentElement.dataset.tvMode;
}

function initial(): boolean {
  const override = urlOverride();
  if (override != null) {
    Prefs.set(PREF_KEY, override);
    return override;
  }
  return Prefs.getBool(PREF_KEY) ?? detectTvBrowser();
}

const isTvMode = new ValueNotifier<boolean>(initial());
syncDomAttribute(isTvMode.value);
isTvMode.subscribe(() => syncDomAttribute(isTvMode.value));

// Smart TV hardware remote Back keyCodes:
// 461 = LG webOS / VIDAA / CE-HTML VK_BACK, 10009 = Samsung Tizen Return,
// 166 = BrowserBack, 27 = Escape.
const TV_BACK_KEY_CODES = new Set([27, 166, 461, 10009]);

function isEditableNode(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  return target.matches('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
}

export const TvMode = {
  isTvMode,
  setEnabled(next: boolean) {
    if (isTvMode.value === next) return;
    isTvMode.value = next;
    Prefs.set(PREF_KEY, next);
  },
  toggle() {
    TvMode.setEnabled(!isTvMode.value);
  },
  isSelectKey: (key: string) => key === 'Enter' || key === ' ' || key === 'Select',
  isSelectEvent(e: KeyboardEvent): boolean {
    return TvMode.isSelectKey(e.key) || e.keyCode === 13;
  },
  isBackKey: (key: string) =>
    key === 'Escape' ||
    key === 'Backspace' ||
    key === 'Delete' ||
    key === 'GoBack' ||
    key === 'BrowserBack' ||
    key === 'XF86Back',
  isBackEvent(e: KeyboardEvent): boolean {
    if (e.key === 'Backspace' && isEditableNode(e.target)) return false;
    if (e.key === 'Delete' && isEditableNode(e.target)) return false;
    return TvMode.isBackKey(e.key) || TV_BACK_KEY_CODES.has(e.keyCode);
  },
  arrowDirection(e: KeyboardEvent): TvDirection | null {
    switch (e.key) {
      case 'ArrowUp':
      case 'Up':
        return 'up';
      case 'ArrowDown':
      case 'Down':
        return 'down';
      case 'ArrowLeft':
      case 'Left':
        return 'left';
      case 'ArrowRight':
      case 'Right':
        return 'right';
      default:
        break;
    }
    switch (e.keyCode) {
      case 38:
        return 'up';
      case 40:
        return 'down';
      case 37:
        return 'left';
      case 39:
        return 'right';
      default:
        return null;
    }
  },
  digitFromKey: (key: string) => (/^[0-9]$/.test(key) ? key : null),
};
