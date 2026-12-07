// Port of lib/features/gallery/data/services/offline_photos_web.dart: small grid
// photos kept in a Cache Storage bucket the service worker serves offline.
import { Logger } from '../../core/system/logger';
import { stripMediaToken } from '../../core/utils/mediaToken';

const cacheName = 'everglow-offline-photos-v1';

function safeUrlPath(raw: string): string {
  try {
    const u = new URL(raw);
    return u.origin + u.pathname;
  } catch {
    return '<invalid-url>';
  }
}

export const OfflinePhotos = {
  get supported(): boolean {
    return typeof caches !== 'undefined';
  },

  async savedCount(): Promise<number> {
    try {
      const cache = await caches.open(cacheName);
      return (await cache.keys()).length;
    } catch (e) {
      Logger.e('Offline photos: could not count saved photos', e);
      return 0;
    }
  },

  async save(urls: string[], onProgress?: (done: number) => void): Promise<number> {
    const cache = await caches.open(cacheName);
    let saved = 0;
    let done = 0;
    for (const url of urls) {
      if (!url.startsWith('http')) {
        saved++;
        onProgress?.(++done);
        continue;
      }
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        if (!res || !res.ok) throw new Error(`Offline photo fetch failed (${res?.status ?? 'no response'})`);
        await cache.put(stripMediaToken(url), res);
        saved++;
      } catch (e) {
        Logger.e(`Offline photos: could not keep ${safeUrlPath(url)}`, e);
      }
      onProgress?.(++done);
    }
    return saved;
  },

  async clear(): Promise<void> {
    try {
      await caches.delete(cacheName);
    } catch (e) {
      Logger.e('Offline photos: could not clear saved photos', e);
    }
  },
};
