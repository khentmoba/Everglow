// Same storage the Flutter app uses (shared_preferences on web keeps
// JSON-encoded values in localStorage under "flutter."), so Clair stays
// signed in when she moves from the Flutter app to this one.
import { Logger } from './logger';

const PREFIX = 'flutter.';

export const Prefs = {
  getString(key: string): string | null {
    const value = Prefs.get(key);
    return typeof value === 'string' ? value : null;
  },
  getBool(key: string): boolean | null {
    const value = Prefs.get(key);
    return typeof value === 'boolean' ? value : null;
  },
  get(key: string): unknown {
    try {
      const raw = localStorage.getItem(PREFIX + key);
      return raw == null ? null : JSON.parse(raw);
    } catch (e) {
      Logger.w(`[Prefs] unreadable ${key}: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  },
  set(key: string, value: unknown): void {
    const storageKey = PREFIX + key;
    let raw: string | undefined;
    try {
      // Stringify inside the try: a circular/BigInt value throws here and is
      // swallowed like a storage failure, as before.
      raw = JSON.stringify(value);
      localStorage.setItem(storageKey, raw);
    } catch {
      // Origin quota full (snapshots + prefs): evict the oldest persisted
      // snapshots and retry once, so session prefs don't silently vanish.
      try {
        const victims: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k?.startsWith('everglow:snap:v2:')) victims.push(k);
          if (victims.length >= 8) break;
        }
        for (const k of victims) localStorage.removeItem(k);
        if (victims.length > 0 && raw != null) localStorage.setItem(storageKey, raw);
        else Logger.w(`[Prefs] could not persist ${key}; storage likely full or blocked`);
      } catch {
        // Storage blocked (private mode); nothing to keep.
        Logger.w(`[Prefs] could not persist ${key} and eviction retry failed; storage likely full or blocked`);
      }
    }
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(PREFIX + key);
    } catch {
      // Storage blocked.
    }
  },
  /** Stored keys (without the flutter. prefix) that start with `prefix`. */
  keysWithPrefix(prefix: string): string[] {
    const out: string[] = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(PREFIX + prefix)) out.push(key.slice(PREFIX.length));
      }
    } catch {
      // Storage blocked.
    }
    return out;
  },
};
