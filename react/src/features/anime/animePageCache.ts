import { Prefs } from '../../core/system/prefs';
import { isAfterLogout, setBoundedCache } from '../../core/utils/boundedCache';
import type { AnimexMediaPage } from './animeService';

const ANIME_PAGE_CACHE_KEY = 'anime_page_cache_v1';
const ANIME_PAGE_PERSIST_MAX = 24;
let persistTimer: number | null = null;
let pageCacheHydrated = false;

export function hydrateAnimePageCache(
  pageCache: Map<string, { at: number; data: AnimexMediaPage }>,
  ttlMs: number,
  maxEntries: number,
): void {
  if (pageCacheHydrated) return;
  pageCacheHydrated = true;
  try {
    const raw = Prefs.get(ANIME_PAGE_CACHE_KEY);
    if (!raw) return;
    const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Array<[string, { at: number; data: AnimexMediaPage }]>;
    if (!Array.isArray(parsed)) return;
    const now = Date.now();
    for (const entry of parsed) {
      if (!Array.isArray(entry) || entry.length !== 2) continue;
      const [key, val] = entry;
      if (typeof key !== 'string' || !val || typeof val.at !== 'number' || !val.data || now - val.at >= ttlMs) continue;
      if (!Array.isArray(val.data.items)) continue;
      const items = val.data.items.map((item) => ({
        ...item,
        addedAt: item.addedAt instanceof Date ? item.addedAt : new Date(item.addedAt || now),
      }));
      setBoundedCache(pageCache, key, { at: val.at, data: { ...val.data, items } }, maxEntries);
    }
  } catch {
    // Ignore malformed cache entries.
  }
}

export function schedulePersistAnimePageCache(
  pageCache: Map<string, { at: number; data: AnimexMediaPage }>,
  ttlMs: number,
): void {
  if (persistTimer != null || isAfterLogout()) return;
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    if (isAfterLogout()) return;
    try {
      const now = Date.now();
      const fresh = [...pageCache.entries()]
        .filter(([, val]) => now - val.at < ttlMs)
        .slice(-ANIME_PAGE_PERSIST_MAX);
      Prefs.set(ANIME_PAGE_CACHE_KEY, fresh);
    } catch {
      // Storage full or unavailable.
    }
  }, 400);
}

if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    if (persistTimer != null) {
      window.clearTimeout(persistTimer);
      persistTimer = null;
    }
    pageCacheHydrated = false;
    Prefs.remove(ANIME_PAGE_CACHE_KEY);
  });
}
