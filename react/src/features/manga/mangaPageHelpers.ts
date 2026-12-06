import type { KatanaLibraryStatus } from './katanaService';
import { KatanaColors } from './katanaTokens';

export type UnknownNetworkWifiPolicy = 'ask' | 'allow' | 'block';
const UNKNOWN_NETWORK_WIFI_POLICY_KEY = 'katana_unknown_network_wifi_policy_v1';

export function loadUnknownNetworkWifiPolicy(): UnknownNetworkWifiPolicy {
  try {
    const raw = localStorage.getItem(UNKNOWN_NETWORK_WIFI_POLICY_KEY);
    if (raw === 'allow' || raw === 'block' || raw === 'ask') return raw;
  } catch {
    // ignore storage errors
  }
  return 'ask';
}

export function saveUnknownNetworkWifiPolicy(policy: UnknownNetworkWifiPolicy): void {
  try {
    localStorage.setItem(UNKNOWN_NETWORK_WIFI_POLICY_KEY, policy);
  } catch {
    // ignore storage errors
  }
}

export function supportsNetworkConnectionApi(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { connection?: { type?: string; saveData?: boolean } };
  return Boolean(nav.connection);
}

export function isOnMeteredCellular(): boolean {
  const nav = navigator as Navigator & { connection?: { type?: string; saveData?: boolean } };
  if (nav.connection) {
    return nav.connection.type === 'cellular' || nav.connection.saveData === true;
  }
  return loadUnknownNetworkWifiPolicy() === 'block';
}

const FILTER_PRESETS_KEY = 'katana_filter_presets_v1';

export interface SavedFilterPreset {
  id: string;
  name: string;
  order: string;
  status: string;
  demo: string;
  minCh: string;
  gm: string;
  lang: string;
  author: string;
  inc: string[];
  exc: string[];
}

export function loadSavedFilterPresets(): SavedFilterPreset[] {
  try {
    const raw = localStorage.getItem(FILTER_PRESETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is SavedFilterPreset =>
        Boolean(p && typeof p.id === 'string' && typeof p.name === 'string' && Array.isArray(p.inc) && Array.isArray(p.exc)),
    );
  } catch {
    return [];
  }
}

export function saveFilterPresets(presets: SavedFilterPreset[]): void {
  try {
    if (presets.length === 0) localStorage.removeItem(FILTER_PRESETS_KEY);
    else localStorage.setItem(FILTER_PRESETS_KEY, JSON.stringify(presets.slice(0, 12)));
  } catch {
    // ignore storage quota errors
  }
}

export const STATUS_LABELS: Record<KatanaLibraryStatus, { label: string; icon: string; color: string }> = {
  reading: { label: 'Reading', icon: 'auto_stories', color: KatanaColors.accent },
  on_hold: { label: 'On Hold', icon: 'pause_circle_outline', color: KatanaColors.orange },
  completed: { label: 'Completed', icon: 'check_circle', color: KatanaColors.green },
  planned: { label: 'Plan to Read', icon: 'schedule', color: KatanaColors.link },
  dropped: { label: 'Dropped', icon: 'cancel', color: KatanaColors.textLight },
};
