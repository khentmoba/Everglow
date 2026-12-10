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
    let nextIndex = 0;
    const saveOne = async (url: string): Promise<void> => {
      if (!url.startsWith('http')) {
        // Non-HTTP (legacy/assets) URLs are not fetched into the cache bucket
        // the service worker serves, so they are not kept: count progress
        // but never `saved`, or the dialog claims success for photos that
        // still fail offline.
        onProgress?.(++done);
        return;
      }
      try {
        // The 15s budget guards the header phase only. cache.put streams
        // the body, so reusing that signal aborted legitimate slow
        // downloads mid-put and counted them as failed saves.
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        let res: Response;
        try {
          res = await fetch(url, { signal: controller.signal });
        } finally {
          clearTimeout(timer);
        }
        if (!res || !res.ok) throw new Error(`Offline photo fetch failed (${res?.status ?? 'no response'})`);
        await cache.put(stripMediaToken(url), res);
        saved++;
      } catch (e) {
        Logger.e(`Offline photos: could not keep ${safeUrlPath(url)}`, e);
      }
      onProgress?.(++done);
    };
    const runWorker = async (): Promise<void> => {
      while (nextIndex < urls.length) {
        const i = nextIndex++;
        await saveOne(urls[i]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, urls.length) }, () => runWorker()));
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
