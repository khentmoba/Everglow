// Port of lib/core/services/offline_media/ (item + service + web storage).
// The list lives in the same shared_preferences key and the files in the same
// Cache Storage buckets, so downloads made in the Flutter app still show here.
import { useEffect } from 'react';
import { AgentMode } from '../agent/agentMode';
import { fetchBounded } from '../utils/abortTimeout';
import { logoutEpochNow } from '../utils/boundedCache';
import { withMediaToken } from '../utils/mediaToken';
import { Logger } from '../system/logger';
import { Prefs } from '../system/prefs';
import { useValue, ValueNotifier } from '../system/store';

export type OfflineMediaType = 'movie' | 'tv' | 'anime' | 'manga';
export type OfflineDownloadStatus = 'queued' | 'downloading' | 'completed' | 'paused' | 'failed';

export interface OfflineMediaItem {
  id: string;
  type: OfflineMediaType;
  mediaId: string;
  title: string;
  subtitle: string;
  season?: number;
  episode?: number;
  chapterId?: string;
  coverUrl: string;
  sourceUrl?: string;
  status: OfflineDownloadStatus;
  progress: number;
  totalBytes: number;
  downloadedBytes: number;
  downloadedAt: string;
  durationSeconds?: number;
  lastPositionSeconds?: number;
  pageUrls: string[];
  downloadedPages?: number;
  verifiedCachedPages?: number;
  cacheMissingPages?: number;
  cacheVerifiedAt?: string;
  blobKey?: string;
  /** Contiguous bytes already stored for a resumable movie/anime download.
   *  Absent on completed/legacy items. */
  resumeBytes?: number;
}

const TYPES: OfflineMediaType[] = ['movie', 'tv', 'anime', 'manga'];
const STATUSES: OfflineDownloadStatus[] = ['queued', 'downloading', 'completed', 'paused', 'failed'];
const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('everglow:logout', () => {
    offlineMedia.clearAll().catch((e) => Logger.e('OfflineMediaService: logout cleanup failed', e));
  });
}

export const isCinemaItem = (i: OfflineMediaItem) => i.type === 'movie' || i.type === 'tv';
const isCompleted = (i: OfflineMediaItem | undefined) => !!i && i.status === 'completed';
const isDownloading = (i: OfflineMediaItem) => i.status === 'downloading';

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  if (bytes < GB) return `${(bytes / MB).toFixed(1)} MB`;
  return `${(bytes / GB).toFixed(2)} GB`;
}

export function formattedSize(i: OfflineMediaItem): string {
  if (!isCompleted(i) && !isDownloading(i)) return '0 MB';
  const bytes = i.downloadedBytes > 0 ? i.downloadedBytes : isCompleted(i) ? i.totalBytes : 0;
  if (bytes <= 0) return '0 MB';
  if (bytes < MB) return `${(bytes / 1024).toFixed(1)} KB`;
  return formatBytes(bytes);
}

export function formattedDuration(i: OfflineMediaItem): string {
  const sec = i.durationSeconds ?? 0;
  if (sec <= 0) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function fromJson(json: Record<string, unknown>): OfflineMediaItem {
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const int = (v: unknown) => (typeof v === 'number' ? Math.trunc(v) : undefined);
  const type = str(json.type)?.toLowerCase() as OfflineMediaType;
  const status = str(json.status)?.toLowerCase() as OfflineDownloadStatus;
  const at = str(json.downloadedAt);
  return {
    id: str(json.id) ?? '',
    type: TYPES.includes(type) ? type : 'movie',
    mediaId: str(json.mediaId) ?? '',
    title: str(json.title) ?? '',
    subtitle: str(json.subtitle) ?? '',
    season: int(json.season),
    episode: int(json.episode),
    chapterId: str(json.chapterId),
    coverUrl: str(json.coverUrl) ?? '',
    sourceUrl: str(json.sourceUrl),
    // Unknown/missing status = corrupt or foreign registry entry. Defaulting
    // it to 'completed' made a phantom item look like a finished download
    // (and playback then failed in Cache Storage); 'failed' hides it from
    // the download lists instead (allItems shows completed/downloading only)
    // and playback falls back to online / a fresh re-download.
    status: STATUSES.includes(status) ? status : 'failed',
    progress: typeof json.progress === 'number' ? json.progress : 1,
    totalBytes: int(json.totalBytes) ?? 0,
    downloadedBytes: int(json.downloadedBytes) ?? 0,
    downloadedAt: at && !Number.isNaN(Date.parse(at)) ? at : new Date().toISOString(),
    durationSeconds: int(json.durationSeconds),
    lastPositionSeconds: int(json.lastPositionSeconds),
    pageUrls: Array.isArray(json.pageUrls) ? json.pageUrls.filter((u): u is string => typeof u === 'string') : [],
    downloadedPages: int(json.downloadedPages),
    verifiedCachedPages: int(json.verifiedCachedPages),
    cacheMissingPages: int(json.cacheMissingPages),
    cacheVerifiedAt: str(json.cacheVerifiedAt),
    blobKey: str(json.blobKey),
    resumeBytes: int(json.resumeBytes),
  };
}

const toJson = (i: OfflineMediaItem) => ({
  id: i.id,
  type: i.type,
  mediaId: i.mediaId,
  title: i.title,
  subtitle: i.subtitle,
  season: i.season ?? null,
  episode: i.episode ?? null,
  chapterId: i.chapterId ?? null,
  coverUrl: i.coverUrl,
  sourceUrl: i.sourceUrl ?? null,
  status: i.status,
  progress: i.progress,
  totalBytes: i.totalBytes,
  downloadedBytes: i.downloadedBytes,
  downloadedAt: i.downloadedAt,
  durationSeconds: i.durationSeconds ?? null,
  lastPositionSeconds: i.lastPositionSeconds ?? null,
  pageUrls: i.pageUrls,
  downloadedPages: i.downloadedPages ?? null,
  verifiedCachedPages: i.verifiedCachedPages ?? null,
  cacheMissingPages: i.cacheMissingPages ?? null,
  cacheVerifiedAt: i.cacheVerifiedAt ?? null,
  blobKey: i.blobKey ?? null,
  resumeBytes: i.resumeBytes ?? null,
});

// --- Cache Storage (offline_media_storage_web.dart) ---------------------------

const MEDIA_CACHE = 'everglow-offline-media-v1';
const MANGA_CACHE = 'everglow-offline-manga-v1';
// Partial movie/anime downloads persist as ~16 MB part blobs under
// `${key}_part_<n>` so a retry resumes with Range instead of restarting at
// byte 0. resumeBytes is the byte count the server has actually delivered
// contiguously (parts are only counted once fully stored).
const PART_SIZE = 16 * MB;
const partKey = (key: string, index: number) => `${key}_part_${index}`;
const objectUrls = new Set<string>();
// URLs handed out for non-manga media (video/audio) are pinned: the cap must
// never revoke a URL a <video> is actively playing. Pinned URLs stay live
// until revokeObjectUrl/clearStorage reclaims them.
const pinnedObjectUrls = new Set<string>();
// One URL per cache key: re-requesting the same item (replay, episode
// switch-back) returns the existing URL instead of materializing a fresh
// full-size Blob copy and pinning another URL. Because the URL is now
// shared across callers, each handout increments a holder count and a
// revoke only releases the URL at zero holders — one surface unmounting
// must never blank another surface still playing/displaying the same item.
// Concurrent resolutions for one key share a single in-flight promise.
const objectUrlByKey = new Map<string, string>();
const objectUrlKeyByUrl = new Map<string, string>();
const objectUrlHolders = new Map<string, number>();
const objectUrlInFlight = new Map<string, Promise<string | null>>();
// Bound the registry: each live URL pins its Blob in memory. When a new
// unpinned URL would exceed the cap, revoke the oldest unpinned ones first
// (insertion order) — callers re-request on demand, and a revoked in-use URL
// only blanks that one surface until the player re-resolves it.
const MAX_OBJECT_URLS = 24;
const cacheKey = (key: string, isManga: boolean) =>
  `${window.location.origin}/${isManga ? 'offline-manga' : 'offline-media'}/${encodeURIComponent(key)}`;

async function saveBlob(key: string, bytes: Blob, isManga: boolean, mimeType: string): Promise<boolean> {
  try {
    const cache = await caches.open(isManga ? MANGA_CACHE : MEDIA_CACHE);
    const body = bytes.type === mimeType ? bytes : new Blob([bytes], { type: mimeType });
    await cache.put(
      cacheKey(key, isManga),
      new Response(body, {
        status: 200,
        statusText: 'OK',
        headers: { 'Content-Type': mimeType, 'Content-Length': String(body.size) },
      }),
    );
    return true;
  } catch (e) {
    Logger.e(`OfflineMediaStorage: could not save ${isManga ? 'manga page' : 'media blob'} ${key}`, e);
    return false;
  }
}

async function assemblePartsIntoCache(
  key: string,
  partCount: number,
  mimeType: string,
  expectedBytes?: number,
): Promise<boolean> {
  try {
    const cache = await caches.open(MEDIA_CACHE);
    // Sum part sizes from their Content-Length headers first: a missing or
    // empty part would make the assembly silently short, so fail retryably
    // (parts kept for resume) instead of marking a short file completed.
    // This also yields the total without materializing any Blob.
    let totalBytes = 0;
    let anyPart = false;
    let missingAny = false;
    for (let i = 0; i < partCount; i += CACHE_DELETE_CONCURRENCY) {
      const end = Math.min(partCount, i + CACHE_DELETE_CONCURRENCY);
      const batch: Promise<Response | undefined>[] = [];
      for (let j = i; j < end; j++) batch.push(cache.match(cacheKey(partKey(key, j), false)));
      for (const res of await Promise.all(batch)) {
        if (!res) {
          missingAny = true;
          continue;
        }
        const size = Number(res.headers.get('content-length')) || 0;
        if (size <= 0) {
          missingAny = true;
          continue;
        }
        totalBytes += size;
        anyPart = true;
      }
    }
    if (!anyPart) {
      // No parts stored: the no-reader fallback already wrote the main
      // blob directly. Treat an existing main entry as assembled, but only
      // when it matches the expected size (or no total is known).
      const main = await cache.match(cacheKey(key, false));
      if (!main) return false;
      if (expectedBytes != null && expectedBytes > 0) {
        const mainBlob = await main.blob();
        return !!mainBlob && mainBlob.size === expectedBytes;
      }
      return true;
    }
    if (missingAny) return false;
    // Never mark a short/corrupt assembly completed: the caller falls
    // through to failed-with-parts-kept so a retry resumes instead.
    if (expectedBytes != null && expectedBytes > 0 && totalBytes !== expectedBytes) {
      Logger.e(
        `OfflineMediaStorage: assembled size ${totalBytes} != expected ${expectedBytes} for ${key}; keeping parts for retry`,
      );
      return false;
    }
    // Stream the parts into the main entry one at a time instead of holding
    // every part Blob plus a whole-file Blob in memory at once (the old
    // assembly peaked at ~2x the file size and could OOM the tab on Clair's
    // phone even though the download itself succeeded). Peak memory is now
    // one part at a time; peak storage stays ~2x only until parts delete.
    let partIndex = 0;
    let streamFailed = false;
    const stream = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        if (streamFailed) return;
        while (partIndex < partCount) {
          const idx = partIndex;
          partIndex++;
          try {
            const res = await cache.match(cacheKey(partKey(key, idx), false));
            // A part vanishing after the size pre-pass must fail the put
            // (parts kept for retry), never enqueue a silently short file.
            if (!res) throw new Error(`OfflineMediaStorage: part ${idx} of ${key} missing during assembly`);
            const reader = res.body?.getReader();
            if (!reader) {
              const blob = await res.blob();
              if (!blob || blob.size <= 0) throw new Error(`OfflineMediaStorage: part ${idx} of ${key} unreadable during assembly`);
              controller.enqueue(new Uint8Array(await blob.arrayBuffer()));
              continue;
            }
            try {
              for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (value && value.byteLength) controller.enqueue(value);
              }
            } finally {
              try { reader.releaseLock(); } catch { /* lock already released */ }
            }
          } catch (e) {
            streamFailed = true;
            controller.error(e);
            return;
          }
          return;
        }
        controller.close();
      },
    });
    await cache.put(
      cacheKey(key, false),
      new Response(stream, {
        status: 200,
        statusText: 'OK',
        headers: { 'Content-Type': mimeType, 'Content-Length': String(totalBytes) },
      }),
    );
    // Parts are redundant once the main blob exists: delete them so a
    // completed download does not permanently store ~2x its size. Failures
    // here only leak quota until the item is deleted, never break playback.
    for (let i = 0; i < partCount; i++) {
      await cache.delete(cacheKey(partKey(key, i), false)).catch(() => {});
    }
    return true;
  } catch (e) {
    Logger.e(`OfflineMediaStorage: could not assemble parts for ${key}`, e);
    return false;
  }
}

async function saveStreamToCacheParts(
  key: string,
  res: Response,
  mimeType: string,
  baseBytes: number,
  onProgress?: (loadedBytes: number, totalBytes: number) => void,
): Promise<{ ok: boolean; bytes: number; parts: number }> {
  // Flushed (stored) byte count, hoisted so the catch can report durable
  // bytes instead of regressing the resume point to baseBytes.
  let storedBytes = baseBytes;
  let partIndex = Math.floor(baseBytes / PART_SIZE);
  // Set once the reader path starts: every exit (success, flush failure,
  // throw) must cancel/release it, or a failed download keeps streaming a
  // large file in the background while the UI already shows "failed".
  let releaseReader: (() => Promise<void>) | null = null;
  try {
    if (!res.body || typeof res.body.getReader !== 'function') {
      const blob = await res.blob();
      if (blob.size <= 0) return { ok: false, bytes: baseBytes, parts: 0 };
      // Resumed downloads: the blob is only the tail. Store it as the next
      // part (not the main key) so assembly stitches prior parts + tail;
      // fresh downloads keep the single-blob main-key completion.
      if (baseBytes > 0) {
        const partIndex = Math.floor(baseBytes / PART_SIZE);
        const ok = await saveBlob(partKey(key, partIndex), blob, false, mimeType);
        return ok
          ? { ok: true, bytes: baseBytes + blob.size, parts: partIndex + 1 }
          : { ok: false, bytes: baseBytes, parts: partIndex };
      }
      const ok = await saveBlob(key, blob, false, mimeType);
      return { ok, bytes: ok ? blob.size : baseBytes, parts: ok ? 1 : 0 };
    }
    const cache = await caches.open(MEDIA_CACHE);
    const contentLength = Number(res.headers.get('content-length')) || 0;
    const total = baseBytes + contentLength;
    const reader = res.body.getReader();
    releaseReader = async () => {
      try { await reader.cancel(); } catch { /* already done/cancelled */ }
      try { reader.releaseLock(); } catch { /* lock already released */ }
    };
    let loaded = baseBytes;
    let lastReportAt = 0;
    const report = () => {
      const now = Date.now();
      if (onProgress && now - lastReportAt >= 400) {
        lastReportAt = now;
        // Report stored bytes only: loaded includes the unflushed buffer,
        // and callers persist this as the resume offset.
        onProgress(storedBytes, total);
      }
    };
    let buffer: Uint8Array[] = [];
    let buffered = 0;
    const storePart = async (blob: Blob): Promise<boolean> => {
      try {
        await cache.put(
          cacheKey(partKey(key, partIndex), false),
          new Response(blob, {
            status: 200,
            statusText: 'OK',
            headers: { 'Content-Type': mimeType, 'Content-Length': String(blob.size) },
          }),
        );
      } catch (e) {
        Logger.e(`OfflineMediaStorage: could not store part ${partIndex} of ${key}`, e);
        return false;
      }
      storedBytes += blob.size;
      partIndex++;
      report();
      return true;
    };
    // Flush exactly PART_SIZE per part (splitting chunks at the boundary)
    // so the resume index floor(bytes / PART_SIZE) always names the next
    // unwritten part; whole-buffer flushes overshoot and skew it.
    const flushExactPart = async (): Promise<boolean> => {
      if (buffered < PART_SIZE) return true;
      const slices: Uint8Array[] = [];
      let need = PART_SIZE;
      while (need > 0) {
        const head = buffer[0]!;
        if (head.byteLength <= need) {
          slices.push(head);
          buffer.shift();
          buffered -= head.byteLength;
          need -= head.byteLength;
        } else {
          slices.push(head.subarray(0, need));
          buffer[0] = head.subarray(need);
          buffered -= need;
          need = 0;
        }
      }
      const blob = new Blob(slices as BlobPart[], { type: mimeType });
      if (blob.size !== PART_SIZE) return false;
      return storePart(blob);
    };
    const flushPart = async (): Promise<boolean> => {
      if (buffered <= 0) return true;
      const blob = new Blob(buffer as BlobPart[], { type: mimeType });
      buffer = [];
      buffered = 0;
      return storePart(blob);
    };
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      buffer.push(value);
      buffered += value.byteLength;
      loaded += value.byteLength;
      while (buffered >= PART_SIZE) {
        if (!(await flushExactPart())) {
          return { ok: false, bytes: storedBytes, parts: partIndex };
        }
      }
      report();
    }
    if (buffered > 0 && !(await flushPart())) {
      return { ok: false, bytes: storedBytes, parts: partIndex };
    }
    return { ok: loaded > 0, bytes: loaded, parts: partIndex };
  } catch (e) {
    Logger.e(`OfflineMediaStorage: could not stream media ${key}`, e);
    return { ok: false, bytes: storedBytes, parts: partIndex };
  } finally {
    if (releaseReader) await releaseReader();
  }
}

async function getBlobUrl(key: string, isManga: boolean): Promise<string | null> {
  const dedupeKey = `${isManga ? 'manga' : 'media'}:${key}`;
  const existing = objectUrlByKey.get(dedupeKey);
  if (existing && objectUrls.has(existing)) {
    objectUrlHolders.set(existing, (objectUrlHolders.get(existing) ?? 0) + 1);
    return existing;
  }
  if (existing) objectUrlByKey.delete(dedupeKey);
  // Concurrent callers for one key share one resolution (one Blob, one URL).
  const inFlight = objectUrlInFlight.get(dedupeKey);
  if (inFlight) {
    const shared = await inFlight;
    if (shared && objectUrls.has(shared)) objectUrlHolders.set(shared, (objectUrlHolders.get(shared) ?? 0) + 1);
    return shared;
  }
  const task = resolveBlobUrl(key, isManga, dedupeKey);
  objectUrlInFlight.set(dedupeKey, task);
  try {
    return await task;
  } finally {
    if (objectUrlInFlight.get(dedupeKey) === task) objectUrlInFlight.delete(dedupeKey);
  }
}

async function resolveBlobUrl(key: string, isManga: boolean, dedupeKey: string): Promise<string | null> {
  try {
    const cache = await caches.open(isManga ? MANGA_CACHE : MEDIA_CACHE);
    const reqKey = cacheKey(key, isManga);
    let res = await cache.match(reqKey);
    if (!res) return null;
    let blob = await res.blob();
    if (!blob || blob.size <= 0) {
      await new Promise((r) => setTimeout(r, 120));
      res = await cache.match(reqKey);
      if (!res) return null;
      blob = await res.blob();
      if (!blob || blob.size <= 0) {
        await cache.delete(reqKey).catch(() => {});
        return null;
      }
    }
    const raced = objectUrlByKey.get(dedupeKey);
    if (raced && objectUrls.has(raced)) {
      objectUrlHolders.set(raced, (objectUrlHolders.get(raced) ?? 0) + 1);
      return raced;
    }
    const url = URL.createObjectURL(blob);
    objectUrls.add(url);
    objectUrlByKey.set(dedupeKey, url);
    objectUrlKeyByUrl.set(url, dedupeKey);
    objectUrlHolders.set(url, 1);
    if (!isManga) pinnedObjectUrls.add(url);
    // The cap bounds the whole registry, pinned video URLs included: any
    // missed revoke otherwise keeps a full film's bytes alive for the whole
    // session. Oldest unpinned first, then the oldest pinned URLs held by a
    // single surface (the player re-resolves them on error). The URL just
    // created is never evicted by its own insertion.
    while (objectUrls.size > MAX_OBJECT_URLS) {
      let victim: string | undefined;
      for (const u of objectUrls) {
        if (u === url) continue;
        if (!pinnedObjectUrls.has(u)) { victim = u; break; }
      }
      if (victim === undefined) {
        for (const u of objectUrls) {
          if (u === url) continue;
          if ((objectUrlHolders.get(u) ?? 1) <= 1) { victim = u; break; }
        }
      }
      if (victim === undefined) break;
      URL.revokeObjectURL(victim);
      objectUrls.delete(victim);
      pinnedObjectUrls.delete(victim);
      objectUrlHolders.delete(victim);
      const evictedKey = objectUrlKeyByUrl.get(victim);
      objectUrlKeyByUrl.delete(victim);
      if (evictedKey != null && objectUrlByKey.get(evictedKey) === victim) objectUrlByKey.delete(evictedKey);
    }
    return url;
  } catch (e) {
    Logger.e(`OfflineMediaStorage: could not create blob URL for ${key}`, e);
    return null;
  }
}

async function getCachedBlobSize(key: string, isManga: boolean): Promise<number> {
  try {
    const cache = await caches.open(isManga ? MANGA_CACHE : MEDIA_CACHE);
    const res = await cache.match(cacheKey(key, isManga));
    if (!res) return 0;
    const headerLen = Number(res.headers.get('content-length')) || 0;
    if (headerLen > 0) return headerLen;
    const blob = await res.blob();
    return blob?.size ?? 0;
  } catch {
    return 0;
  }
}

async function deleteBlob(key: string, isManga: boolean): Promise<void> {
  try {
    const dedupeKey = `${isManga ? 'manga' : 'media'}:${key}`;
    const url = objectUrlByKey.get(dedupeKey);
    if (url) forceReleaseObjectUrl(url);
    objectUrlByKey.delete(dedupeKey);
    const cache = await caches.open(isManga ? MANGA_CACHE : MEDIA_CACHE);
    await cache.delete(cacheKey(key, isManga));
  } catch (e) {
    Logger.e(`OfflineMediaStorage: could not delete blob ${key}`, e);
  }
}

async function clearStorage(): Promise<void> {
  for (const url of objectUrls) URL.revokeObjectURL(url);
  objectUrls.clear();
  pinnedObjectUrls.clear();
  objectUrlByKey.clear();
  objectUrlKeyByUrl.clear();
  objectUrlHolders.clear();
  objectUrlInFlight.clear();
  try {
    await caches.delete(MEDIA_CACHE);
    await caches.delete(MANGA_CACHE);
  } catch (e) {
    Logger.e('OfflineMediaStorage: could not clear caches', e);
  }
}

/** Release one holder's claim; the URL is revoked only at zero holders. */
function revokeObjectUrl(url: string | null | undefined): void {
  if (!url || !objectUrls.has(url)) return;
  const holders = (objectUrlHolders.get(url) ?? 1) - 1;
  if (holders > 0) {
    objectUrlHolders.set(url, holders);
    return;
  }
  forceReleaseObjectUrl(url);
}

/** Revoke regardless of holder count (download deletion / logout wipe). */
function forceReleaseObjectUrl(url: string): void {
  if (!objectUrls.has(url)) return;
  URL.revokeObjectURL(url);
  objectUrls.delete(url);
  pinnedObjectUrls.delete(url);
  objectUrlHolders.delete(url);
  const dedupeKey = objectUrlKeyByUrl.get(url);
  objectUrlKeyByUrl.delete(url);
  if (dedupeKey != null && objectUrlByKey.get(dedupeKey) === url) objectUrlByKey.delete(dedupeKey);
}

const CACHE_DELETE_CONCURRENCY = 16;

function matchesAnyItemKey(url: string, targetIds: Set<string>): boolean {
  const slash = url.lastIndexOf('/');
  const rawTail = slash >= 0 ? url.slice(slash + 1) : url;
  if (targetIds.has(rawTail)) return true;
  let decoded = rawTail;
  try {
    decoded = decodeURIComponent(rawTail);
  } catch {
    /* malformed escapes: fall back to the raw key */
  }
  if (targetIds.has(decoded)) return true;
  for (const sep of ['_tmp_p_', '_part_', '_p_']) {
    const idx = decoded.lastIndexOf(sep);
    if (idx > 0 && targetIds.has(decoded.slice(0, idx))) return true;
  }
  return false;
}

/** Delete every Cache Storage entry whose key belongs to any of the given download items in one scan. */
async function deleteItemsCacheKeys(cacheName: string, targetIds: Set<string>): Promise<void> {
  if (targetIds.size === 0) return;
  const cache = await caches.open(cacheName).catch((e) => {
    Logger.e(`OfflineMediaStorage: could not open ${cacheName} to delete cached parts`, e);
    return null;
  });
  if (!cache) return;
  const keys = await cache.keys().catch((e) => {
    Logger.e(`OfflineMediaStorage: could not list ${cacheName} keys to delete cached parts`, e);
    return [] as Request[];
  });
  const toRemove: Request[] = [];
  for (const req of keys) {
    if (matchesAnyItemKey(req.url, targetIds)) toRemove.push(req);
  }
  for (let i = 0; i < toRemove.length; i += CACHE_DELETE_CONCURRENCY) {
    await Promise.all(
      toRemove.slice(i, i + CACHE_DELETE_CONCURRENCY).map((req) =>
        cache.delete(req).catch((e) => {
          Logger.e(`OfflineMediaStorage: could not delete cache entry from ${cacheName}`, e);
        }),
      ),
    );
  }
}

async function deleteItemsBlobs(items: OfflineMediaItem[], opts?: { dropEntireMangaCache?: boolean }) {
  if (items.length === 0) return;
  const mediaIds = new Set<string>();
  const mangaIds = new Set<string>();
  for (const item of items) {
    mediaIds.add(item.id);
    if (item.blobKey) mediaIds.add(item.blobKey);
    if (item.type === 'manga') {
      mangaIds.add(item.id);
      if (item.blobKey) mangaIds.add(item.blobKey);
    }
  }
  if (opts?.dropEntireMangaCache && typeof caches !== 'undefined') {
    await Promise.all([
      caches.delete(MANGA_CACHE).catch((e) => {
        Logger.e('OfflineMediaStorage: could not delete manga cache', e);
      }),
      deleteItemsCacheKeys(MEDIA_CACHE, mediaIds),
    ]);
    return;
  }
  await Promise.all([
    deleteItemsCacheKeys(MEDIA_CACHE, mediaIds),
    mangaIds.size > 0 ? deleteItemsCacheKeys(MANGA_CACHE, mangaIds) : Promise.resolve(),
  ]);
}

async function deleteItemBlobs(item: OfflineMediaItem) {
  await deleteItemsBlobs([item]);
}

// --- Service ------------------------------------------------------------------

const FUNCTIONS_BASE = 'https://us-central1-everglow-1c6db.cloudfunctions.net';

export function defaultMangaPageProxy(raw: string): string {
  if (!raw) return '';
  let u = raw;
  if (u.toLowerCase().includes('mangakatana')) u = u.replace(/\.avif(?=$|[?&#])/gi, '.webp');
  if (
    u.includes('proxyMangaKatana') ||
    u.includes('proxyMangaImage') ||
    u.includes('proxyScanlation')
  ) {
    return u;
  }
  try {
    const host = new URL(u).host.toLowerCase();
    if (
      host === 'mangakatana.com' ||
      host.endsWith('.mangakatana.com') ||
      host.endsWith('.mangakakalot.com') ||
      host.endsWith('.mkklcdnv6temp.com') ||
      host.endsWith('.catmanga.org')
    ) {
      return withMediaToken(`${FUNCTIONS_BASE}/proxyMangaKatana?url=${encodeURIComponent(u)}`);
    }
    if (
      host === 'uploads.mangadex.org' ||
      host.endsWith('.mangadex.org') ||
      host.endsWith('.mangadex.network')
    ) {
      return withMediaToken(`${FUNCTIONS_BASE}/proxyMangaImage?url=${encodeURIComponent(u)}`);
    }
    if (
      host.endsWith('.comick.io') ||
      host.endsWith('.comick.pictures') ||
      host.endsWith('.comick.dev') ||
      host.endsWith('.bato.to') ||
      host.endsWith('.bato.si') ||
      host.endsWith('.img.bato.to') ||
      host.endsWith('.mbimg.org')
    ) {
      return withMediaToken(`${FUNCTIONS_BASE}/proxyScanlation?url=${encodeURIComponent(u)}`);
    }
    return u;
  } catch {
    return u;
  }
}

const PREFS_KEY = 'everglow_offline_media_items_v1';
const PROGRESS_PREFS_KEY = 'everglow_offline_media_progress_v1';
const DEMO_SOURCE = 'https://raw.githubusercontent.com/mediaelement/mediaelement-files/master/big_buck_bunny.mp4';

class OfflineMediaService extends ValueNotifier<Record<string, OfflineMediaItem>> {
  private initialized = false;
  private lastPositionSave = 0;
  private lastProgressSave = 0;
  private positionDirty = false;

  constructor() {
    super({});
  }

  init() {
    if (this.initialized) return;
    this.initialized = true;
    const items: Record<string, OfflineMediaItem> = {};
    const autoResumeIds: string[] = [];
    try {
      const raw = Prefs.get(PREFS_KEY);
      if (raw) {
        const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as unknown[];
        for (const entry of Array.isArray(parsed) ? parsed : []) {
          if (entry && typeof entry === 'object') {
            const item = fromJson(entry as Record<string, unknown>);
            if (item.status === 'downloading' || item.status === 'queued') {
              items[item.id] = { ...item, status: 'paused' };
              if (item.type === 'manga' && item.pageUrls.length > 0) {
                autoResumeIds.push(item.id);
              } else if (item.type !== 'manga' && item.sourceUrl && (item.resumeBytes ?? 0) > 0) {
                // Resumable movie/anime partials continue automatically too.
                autoResumeIds.push(item.id);
              }
            } else {
              items[item.id] = item;
            }
          }
        }
      }
    } catch (e) {
      Logger.e('OfflineMediaService: could not load stored registry', e);
    }
    if (Object.keys(items).length === 0 && AgentMode.demo) {
      for (const item of demoItems()) items[item.id] = item;
    }
    // Restore incremental playback positions saved without the full registry.
    try {
      const rawPositions = Prefs.get('everglow_offline_media_positions_v1');
      if (rawPositions) {
        const positions = (typeof rawPositions === 'string' ? JSON.parse(rawPositions) : rawPositions) as Record<string, number | null>;
        for (const [id, pos] of Object.entries(positions)) {
          if (typeof pos === 'number' && items[id]) {
            items[id] = { ...items[id], lastPositionSeconds: pos };
          }
        }
      }
    } catch (e) {
      Logger.e('OfflineMediaService: could not load stored playback positions', e);
    }
    // Restore incremental download progress saved without the full registry.
    try {
      const rawProgress = Prefs.get(PROGRESS_PREFS_KEY);
      if (rawProgress) {
        const progress = (typeof rawProgress === 'string' ? JSON.parse(rawProgress) : rawProgress) as Record<string, { progress?: unknown; downloadedBytes?: unknown; totalBytes?: unknown; resumeBytes?: unknown }>;
        for (const [id, p] of Object.entries(progress)) {
          // Skip terminal items: completion wrote the registry (progress 1)
          // but never refreshed this map, so a stale ≤0.99 entry must not
          // regress a completed/failed download on the next init.
          if (!items[id] || !p || items[id].status === 'completed' || items[id].status === 'failed') continue;
          items[id] = {
            ...items[id],
            ...(typeof p.progress === 'number' ? { progress: p.progress } : {}),
            ...(typeof p.downloadedBytes === 'number' ? { downloadedBytes: p.downloadedBytes } : {}),
            ...(typeof p.totalBytes === 'number' ? { totalBytes: p.totalBytes } : {}),
            ...(p.resumeBytes === null ? { resumeBytes: undefined } : typeof p.resumeBytes === 'number' ? { resumeBytes: p.resumeBytes } : {}),
          };
        }
      }
    } catch (e) {
      Logger.e('OfflineMediaService: could not load stored download progress', e);
    }
    this.value = items;
    // Startup work (manga verification, download auto-resume) must not
    // compete with first paint — especially if init() fires while a video is
    // about to stream. Defer both to idle: requestIdleCallback when present,
    // else a short timer. Explicit user actions (Verify/Repair tap, opening
    // Downloads) still verify immediately via verifyAllMangaChaptersCache.
    const deferStartup = (fn: () => void) => {
      const w = window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number };
      if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(fn, { timeout: 4000 });
      else setTimeout(fn, 2000);
    };
    if (typeof caches !== 'undefined') {
      deferStartup(() => void this.verifyAllMangaChaptersCache());
    }
    if (autoResumeIds.length > 0 && !AgentMode.demo && typeof navigator !== 'undefined' && navigator.onLine !== false) {
      deferStartup(() => {
        // Resume one chapter at a time: each chapter download fans out page
        // workers, and resuming every paused chapter at once saturates the
        // connection and battery on load.
        void (async () => {
          for (const id of autoResumeIds) {
            await this.resumeDownload(id);
          }
        })();
      });
    }
  }

  // Memoized list views, rebuilt only when the registry object identity
  // changes (every put/save assigns a fresh `value` object). Previously each
  // getter re-sorted with Date.parse inside the comparator (O(n log n)
  // parses) and returned a fresh array, defeating downstream useMemo deps.
  // `value` is always replaced (never mutated) on writes, so the reference
  // check is a reliable version key; updatePlaybackPosition mutates then
  // reassigns `{ ...this.value }` on its save path to invalidate.
  private listCache: { src: Record<string, OfflineMediaItem>; all: OfflineMediaItem[]; byType: Map<string, OfflineMediaItem[]> } | null = null;

  private lists() {
    const src = this.value;
    if (this.listCache && this.listCache.src === src) return this.listCache;
    const all = Object.values(src)
      .filter((i) => isCompleted(i) || isDownloading(i))
      .map((i) => ({ i, at: Date.parse(i.downloadedAt) || 0 }))
      .sort((a, b) => b.at - a.at)
      .map(({ i }) => i);
    const byType = new Map<string, OfflineMediaItem[]>();
    this.listCache = { src, all, byType };
    return this.listCache;
  }

  /** Completed or in-progress downloads, newest first. */
  get allItems(): OfflineMediaItem[] {
    return this.lists().all;
  }

  private itemsOfType(pred: (i: OfflineMediaItem) => boolean, key: string) {
    const { all, byType } = this.lists();
    let hit = byType.get(key);
    if (!hit) {
      hit = all.filter(pred);
      byType.set(key, hit);
    }
    return hit;
  }

  get cinemaItems() {
    return this.itemsOfType(isCinemaItem, 'cinema');
  }
  get animeItems() {
    return this.itemsOfType((i) => i.type === 'anime', 'anime');
  }
  get mangaItems() {
    return this.itemsOfType((i) => i.type === 'manga', 'manga');
  }

  private storage(filter: (i: OfflineMediaItem) => boolean) {
    return formatBytes(this.allItems.filter(filter).reduce((sum, i) => sum + i.downloadedBytes, 0));
  }
  get formattedCinemaStorage() {
    return this.storage(isCinemaItem);
  }
  get formattedAnimeStorage() {
    return this.storage((i) => i.type === 'anime');
  }
  get formattedMangaStorage() {
    return this.storage((i) => i.type === 'manga');
  }

  getItem(id: string): OfflineMediaItem | undefined {
    return this.value[id];
  }
  isDownloaded(id: string) {
    const item = this.value[id];
    return !!item && isCompleted(item) && item.downloadedBytes > 0 && (item.cacheMissingPages ?? 0) === 0;
  }
  needsCacheRepair(id: string) {
    const item = this.value[id];
    return !!item && item.type === 'manga' && isCompleted(item) && (item.cacheMissingPages ?? 0) > 0;
  }
  isDownloading(id: string) {
    const item = this.value[id];
    return !!item && isDownloading(item);
  }

  private activeControllers = new Map<string, AbortController>();
  private mangaProxyMap = new Map<string, (url: string) => string>();
  // One shared Cache handle for verification batches: caches.open per page
  // (the old getCachedBlobSize path) dominated the startup scan. The handle
  // is captured per batch and dropped when empty, so a restore of `caches`
  // (logout/tests) never leaves a stale promise behind.
  private mangaCacheHandle: Promise<Cache | null> | null = null;
  private openMangaCache(): Promise<Cache | null> {
    if (!this.mangaCacheHandle) {
      // Never throw: a deferred startup verify can run after Cache Storage
      // is gone (logout wipe, storage blocked). A failed open drops the
      // handle so the next batch retries instead of caching the failure.
      this.mangaCacheHandle = (async () => {
        try {
          return await caches.open(MANGA_CACHE);
        } catch {
          this.mangaCacheHandle = null;
          return null;
        }
      })();
    }
    return this.mangaCacheHandle;
  }
  private verifyInFlight = new Map<
    string,
    Promise<{ totalPages: number; cachedPages: number; missingPages: number; isComplete: boolean }>
  >();

  private put(item: OfflineMediaItem) {
    if (!item.id) return;
    this.value = { ...this.value, [item.id]: item };
  }

  private putIfPresent(id: string, patch: Partial<OfflineMediaItem>): boolean {
    const cur = this.value[id];
    if (!cur) return false;
    this.value = { ...this.value, [id]: { ...cur, ...patch } };
    return true;
  }

  private save() {
    if (AgentMode.demo) return;
    try {
      Prefs.set(PREFS_KEY, Object.values(this.value).map(toJson));
    } catch (e) {
      Logger.e('OfflineMediaService: could not persist registry', e);
    }
  }

  /** Persist download progress at most every ~5s so a tab kill mid-download
   *  leaves a near-current resume state instead of the 5% placeholder.
   *  Writes only the small progress map (the full registry stringify here
   *  re-serialized every item's pageUrls every 5s). */
  private persistProgressThrottled() {
    const now = Date.now();
    if (now - this.lastProgressSave < 5000) return;
    this.lastProgressSave = now;
    if (AgentMode.demo) return;
    try {
      const progress: Record<string, { progress: number; downloadedBytes: number; totalBytes: number; resumeBytes: number | null }> = {};
      for (const item of Object.values(this.value)) {
        if (item.status === 'downloading' || item.status === 'paused') {
          progress[item.id] = {
            progress: item.progress,
            downloadedBytes: item.downloadedBytes,
            totalBytes: item.totalBytes,
            resumeBytes: item.resumeBytes ?? null,
          };
        }
      }
      Prefs.set(PROGRESS_PREFS_KEY, progress);
    } catch (e) {
      Logger.e('OfflineMediaService: could not persist download progress', e);
    }
  }

  async startDownloadMedia(args: {
    id: string;
    type: OfflineMediaType;
    mediaId: string;
    title: string;
    subtitle?: string;
    season?: number;
    episode?: number;
    coverUrl?: string;
    sourceUrl?: string;
    durationSeconds?: number;
    estimatedBytes?: number;
  }): Promise<void> {
    this.init();
    const existing = this.value[args.id];
    if (existing && isCompleted(existing)) return;
    const estimated =
      args.estimatedBytes && args.estimatedBytes > 0 ? args.estimatedBytes : args.type === 'movie' ? 1400 * MB : 350 * MB;
    // Never substitute the demo file outside demo mode: cinema/anime play
    // through embed providers, so there is no direct file URL to fetch, and
    // downloading Big Buck Bunny under the title's name is wrong content plus
    // wasted storage. Demo fixtures keep DEMO_SOURCE via demoItems(). A
    // legacy registry item persisted with DEMO_SOURCE before this guard must
    // not be fetched on resume either, so treat that stored URL as absent.
    const rawUrl = !AgentMode.demo && args.sourceUrl === DEMO_SOURCE ? '' : args.sourceUrl;
    const url = rawUrl || (AgentMode.demo ? DEMO_SOURCE : '');
    const baseItem: OfflineMediaItem = {
      id: args.id,
      type: args.type,
      mediaId: args.mediaId,
      title: args.title,
      subtitle: args.subtitle ?? '',
      season: args.season,
      episode: args.episode,
      coverUrl: args.coverUrl ?? '',
      status: 'failed',
      progress: 0,
      totalBytes: estimated,
      downloadedBytes: 0,
      downloadedAt: new Date().toISOString(),
      durationSeconds: args.durationSeconds,
      pageUrls: [],
      blobKey: args.id,
    };
    if (!url) {
      this.put(baseItem);
      this.save();
      Logger.e(`Offline download unavailable for ${args.id}: no direct source URL`);
      return;
    }
    const priorResume = !isCompleted(existing) ? (existing?.resumeBytes ?? 0) : 0;
    this.put({
      ...baseItem,
      sourceUrl: url,
      status: 'downloading',
      progress: priorResume > 0 ? Math.min(0.99, Math.max(0.05, priorResume / estimated)) : 0.05,
      downloadedBytes: priorResume > 0 ? priorResume : Math.round(estimated * 0.05),
      // Carry the resume point across restarts; dropping it here would null
      // it in the positions key on the next incremental save.
      lastPositionSeconds: existing?.lastPositionSeconds,
      resumeBytes: priorResume > 0 ? priorResume : undefined,
    });
    this.save();

    const controller = new AbortController();
    this.activeControllers.get(args.id)?.abort();
    this.activeControllers.set(args.id, controller);
    let downloadResult: { ok: boolean; bytes: number; parts: number } | null = null;
    let partsDeletedForRestart = false;
    // Each fetch below goes through fetchBounded with its own 25s header
    // budget and a 60s body-idle budget, so a slow but progressing ~1.4GB
    // download is never aborted at an absolute cap, and the Range-restart
    // fetch gets a full budget instead of inheriting the first fetch's timer.

    try {
      if (url.startsWith('http')) {
        try {
          let resumeFrom = priorResume;
          let res = await fetchBounded(
            url,
            {
              signal: controller.signal,
              ...(resumeFrom > 0 ? { headers: { Range: `bytes=${resumeFrom}-` } } : {}),
            },
            25_000,
            60_000,
          );
          const acceptsRange = (r: Response, from: number) => {
            if (r.status !== 206) return false;
            const range = r.headers.get('content-range') || '';
            const start = Number(range.match(/^bytes (\d+)-/i)?.[1]);
            return Number.isFinite(start) && start === from;
          };
          if (resumeFrom > 0 && !acceptsRange(res, resumeFrom)) {
            // Server ignored/refused the range: restart cleanly from byte 0
            // rather than stitching misaligned bytes into a broken file.
            await res.body?.cancel().catch(() => {});
            for (let i = 0; i < Math.ceil(resumeFrom / PART_SIZE); i++) {
              await deleteBlob(partKey(args.id, i), false);
            }
            partsDeletedForRestart = true;
            // Clear the stale offset immediately: until the restarted
            // stream's first progress report, pauseDownload could otherwise
            // re-persist the seeded resumeBytes whose parts no longer exist.
            this.putIfPresent(args.id, {
              progress: 0.05,
              downloadedBytes: Math.round(estimated * 0.05),
              resumeBytes: undefined,
            });
            this.save();
            resumeFrom = 0;
            res = await fetchBounded(url, { signal: controller.signal }, 25_000, 60_000);
          }
          const onLoadedProgress = (loaded: number, total: number) => {
            if (controller.signal.aborted || !this.value[args.id]) return;
            const denom = total > 0 ? total : Math.max(estimated, loaded);
            // resumeBytes must only count bytes flushPart has stored, or a
            // retry would Range past an unstored gap and assemble a corrupt
            // file. The pump passes flushed bytes as the loaded argument;
            // progress display uses the same stored count (parts flush
            // every PART_SIZE, so display lags at most one part).
            this.putIfPresent(args.id, {
              progress: Math.min(0.99, Math.max(0.05, loaded / denom)),
              downloadedBytes: loaded,
              totalBytes: denom,
              resumeBytes: loaded,
            });
            this.persistProgressThrottled();
          };
          if (controller.signal.aborted) return;
          let result: { ok: boolean; bytes: number; parts: number } | null = null;
          if (resumeFrom === 0 && res.ok) {
            result = await saveStreamToCacheParts(args.id, res, 'video/mp4', 0, onLoadedProgress);
          } else if (resumeFrom > 0 && acceptsRange(res, resumeFrom)) {
            result = await saveStreamToCacheParts(args.id, res, 'video/mp4', resumeFrom, onLoadedProgress);
          }
          downloadResult = result;
          if (controller.signal.aborted) return;
          if (result && result.ok && result.bytes > 0) {
            // Reader-path downloads only ever write part keys, so assembly
            // must run for every part count (a single ≤16 MB part included)
            // or completion marks an item playable with no main blob.
            // assemblePartsIntoCache falls back to an existing main blob
            // when no parts exist (the no-reader fallback path).
            const assembled =
              result.parts >= 1
                ? await assemblePartsIntoCache(args.id, result.parts, 'video/mp4', result.bytes)
                : true;
            if (assembled) {
              if (
                this.putIfPresent(args.id, {
                  status: 'completed',
                  progress: 1,
                  downloadedBytes: result.bytes,
                  totalBytes: result.bytes,
                  resumeBytes: undefined,
                })
              ) {
                this.save();
              }
              return;
            }
          }
        } catch (e) {
          if (controller.signal.aborted) return;
          // fetchBounded surfaces header/body stalls as TimeoutError.
          const isTimeout = e instanceof DOMException && e.name === 'TimeoutError';
          Logger.e(isTimeout ? `Offline download timed out for ${args.id}` : `Offline download failed for ${args.id}`, e);
        }
      }
      if (controller.signal.aborted || this.activeControllers.get(args.id) !== controller) return;
      // Keep the partial parts so a retry resumes instead of re-downloading
      // the whole film; progress/downloadedBytes reflect stored bytes only.
      // result.bytes is the durable stored count (parts fully flushed, or
      // the fallback's prior base), never read-but-unstored bytes.
      const cur = this.value[args.id];
      const kept = partsDeletedForRestart
        ? downloadResult && downloadResult.bytes > 0
          ? downloadResult.bytes
          : 0
        : downloadResult && downloadResult.bytes > 0
          ? downloadResult.bytes
          : cur && cur.resumeBytes && cur.resumeBytes > 0
            ? cur.resumeBytes
            : priorResume;
      if (
        this.putIfPresent(args.id, {
          status: 'failed',
          progress: kept > 0 ? Math.min(0.99, kept / Math.max(estimated, kept)) : 0,
          downloadedBytes: kept,
          resumeBytes: kept > 0 ? kept : undefined,
        })
      ) {
        this.save();
      }
    } finally {
      if (this.activeControllers.get(args.id) === controller) {
        this.activeControllers.delete(args.id);
      }
    }
  }

  async startDownloadMangaChapter(args: {
    slug: string;
    mangaTitle: string;
    coverUrl: string;
    chapterId: string;
    chapterTitle: string;
    pageUrls: string[];
    /** Rewrites a remote page URL through our image proxy (KatanaService.proxyImageUrl). */
    proxy?: (url: string) => string;
    /** Force delta re-download of evicted/missing Cache Storage pages even if status was 'completed'. */
    forceRepair?: boolean;
  }): Promise<void> {
    this.init();
    const id = OfflineIds.mangaChapterId(args.slug, args.chapterId);
    const existing = this.value[id];
    if (existing && isCompleted(existing) && !args.forceRepair && (existing.cacheMissingPages ?? 0) === 0) return;
    const proxy = args.proxy ?? this.mangaProxyMap.get(id) ?? defaultMangaPageProxy;
    this.mangaProxyMap.set(id, proxy);
    const estimated = args.pageUrls.length * 750 * 1024;
    const priorPages = existing && existing.pageUrls.length === args.pageUrls.length ? (existing.downloadedPages ?? 0) : 0;
    const priorProgress =
      args.pageUrls.length > 0 && priorPages > 0
        ? Math.min(0.98, Math.max(0.1, priorPages / args.pageUrls.length))
        : existing && existing.progress > 0.1 && existing.progress < 1
          ? existing.progress
          : 0.1;
    const initial: OfflineMediaItem = {
      id,
      type: 'manga',
      mediaId: args.slug,
      title: args.mangaTitle,
      subtitle: args.chapterTitle,
      chapterId: args.chapterId,
      coverUrl: args.coverUrl,
      status: 'downloading',
      progress: priorProgress,
      totalBytes: existing && existing.totalBytes > 0 ? existing.totalBytes : estimated,
      downloadedBytes:
        existing && existing.downloadedBytes > 0 ? existing.downloadedBytes : Math.round(estimated * priorProgress),
      downloadedAt: existing?.downloadedAt || new Date().toISOString(),
      lastPositionSeconds: existing?.lastPositionSeconds,
      pageUrls: args.pageUrls,
      downloadedPages: priorPages,
      blobKey: id,
    };
    this.put(initial);
    this.save();

    const controller = new AbortController();
    this.activeControllers.get(id)?.abort();
    this.activeControllers.set(id, controller);

    const waitBackoff = (ms: number) =>
      new Promise<void>((resolve) => {
        if (controller.signal.aborted) {
          resolve();
          return;
        }
        const t = setTimeout(() => {
          controller.signal.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        const onAbort = () => {
          clearTimeout(t);
          resolve();
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });
      });

    try {
      if (args.pageUrls.length > 0) {
        let saved = 0;
        let total = 0;
        let storageFull = false;
        const downloadPage = async (i: number): Promise<boolean> => {
          if (controller.signal.aborted || !this.value[id] || storageFull) return false;
          const raw = args.pageUrls[i];
          const pageKey = `${id}_p_${i + 1}`;
          const cachedSize = await getCachedBlobSize(pageKey, true);
          if (controller.signal.aborted || !this.value[id] || storageFull) return false;
          if (cachedSize > 0) {
            saved++;
            total += cachedSize;
          } else {
            const src = raw.startsWith('http')
              ? proxy(raw)
              : raw.startsWith('assets/')
                ? `/${raw}`
                : raw.startsWith('/') || raw.startsWith('data:')
                  ? raw
                  : null;
            if (src) {
              let blob: Blob | null = null;
              let lastStatus = 0;
              const backoffDelays = [0, 500, 1400];
              for (let attempt = 0; attempt < backoffDelays.length; attempt++) {
                if (backoffDelays[attempt] > 0) {
                  await waitBackoff(backoffDelays[attempt]);
                }
                if (controller.signal.aborted || !this.value[id] || storageFull) return false;
                const pageController = new AbortController();
                const onParentAbort = () => pageController.abort();
                controller.signal.addEventListener('abort', onParentAbort, { once: true });
                // fetchBounded splits the budgets: 15s to headers, then a
                // 15s idle deadline — a slow-but-progressing page body is
                // not thrown away mid-read by one absolute timer.
                try {
                  const res = await fetchBounded(src, { signal: pageController.signal }, 15000);
                  lastStatus = res.status;
                  if (res.ok) {
                    blob = await res.blob();
                  } else {
                    await res.body?.cancel().catch(() => {});
                    blob = null;
                  }
                } catch {
                  blob = null;
                } finally {
                  controller.signal.removeEventListener('abort', onParentAbort);
                }
                if (blob && blob.size > 0) break;
              }
              if (controller.signal.aborted || !this.value[id] || storageFull) return false;
              if (blob && blob.size > 0) {
                const mime = blob.type && blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
                const stored = await saveBlob(pageKey, blob, true, mime);
                if (stored) {
                  saved++;
                  total += blob.size;
                } else {
                  Logger.e(`Failed to cache manga page ${i} (${pageKey}) — storage quota may be full`);
                  storageFull = true;
                  return false;
                }
              } else {
                Logger.e(`Failed to fetch manga page ${i} (${pageKey}) after retries: status ${lastStatus}`);
              }
            }
          }
          const progress = Math.min(1, saved / args.pageUrls.length);
          const updated = this.putIfPresent(id, {
            progress,
            downloadedPages: saved,
            downloadedBytes: total > 0 ? total : Math.round(estimated * progress),
          });
          if (updated) this.persistProgressThrottled();
          return updated;
        };
        try {
          const firstOk = await downloadPage(0);
          if (firstOk && !storageFull && !controller.signal.aborted && this.value[id] && args.pageUrls.length > 1) {
            let nextIndex = 1;
            const workerCount = Math.min(3, args.pageUrls.length - 1);
            const runWorker = async () => {
              while (!storageFull && !controller.signal.aborted && this.value[id]) {
                const i = nextIndex++;
                if (i >= args.pageUrls.length) break;
                if (!(await downloadPage(i))) return;
              }
            };
            await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
          }
          if (controller.signal.aborted || !this.value[id]) return;
          if (saved === args.pageUrls.length && saved > 0) {
            const bytes = total > 0 ? total : estimated;
            if (
              this.putIfPresent(id, {
                status: 'completed',
                progress: 1,
                downloadedPages: saved,
                verifiedCachedPages: saved,
                cacheMissingPages: 0,
                cacheVerifiedAt: new Date().toISOString(),
                downloadedBytes: bytes,
                totalBytes: bytes,
              })
            ) {
              this.save();
            }
            return;
          }
        } catch (e) {
          if (controller.signal.aborted) return;
          Logger.e(`Manga chapter download failed for ${id}`, e);
        }
        if (controller.signal.aborted) return;
        // Keep already-cached page blobs intact so resume/retry continues from the remaining pages!
        const partialProgress = args.pageUrls.length > 0 ? Math.min(0.99, saved / args.pageUrls.length) : 0;
        if (
          this.putIfPresent(id, {
            status: 'failed',
            progress: partialProgress,
            downloadedPages: saved,
            verifiedCachedPages: saved,
            cacheMissingPages: Math.max(0, args.pageUrls.length - saved),
            cacheVerifiedAt: new Date().toISOString(),
            downloadedBytes: total,
          })
        ) {
          this.save();
        }
        return;
      }
      if (controller.signal.aborted) return;
      if (this.putIfPresent(id, { status: 'failed', progress: 0, downloadedPages: 0, downloadedBytes: 0 })) {
        this.save();
      }
    } finally {
      if (this.activeControllers.get(id) === controller) {
        this.activeControllers.delete(id);
      }
    }
  }

  async resumeDownload(id: string) {
    const item = this.value[id];
    if (!item) return;
    if (item.sourceUrl) {
      await this.startDownloadMedia({ ...item, sourceUrl: item.sourceUrl });
    } else if (item.type === 'manga' && item.pageUrls.length > 0) {
      await this.startDownloadMangaChapter({
        slug: item.mediaId,
        mangaTitle: item.title,
        coverUrl: item.coverUrl,
        chapterId: item.chapterId ?? '1',
        chapterTitle: item.subtitle,
        pageUrls: item.pageUrls,
        proxy: this.mangaProxyMap.get(id),
      });
    }
  }

  async deleteDownload(id: string) {
    this.activeControllers.get(id)?.abort();
    this.activeControllers.delete(id);
    this.mangaProxyMap.delete(id);
    const item = this.value[id];
    if (!item) return;
    const next = { ...this.value };
    delete next[id];
    this.value = next;
    this.save();
    await deleteItemBlobs(item);
  }

  async deleteDownloads(ids: string[]) {
    if (ids.length === 0) return;
    const uniqueIds = new Set(ids);
    const items: OfflineMediaItem[] = [];
    const next = { ...this.value };
    for (const id of uniqueIds) {
      this.activeControllers.get(id)?.abort();
      this.activeControllers.delete(id);
      this.mangaProxyMap.delete(id);
      const item = next[id];
      if (!item) continue;
      items.push(item);
      delete next[id];
    }
    if (items.length === 0) return;
    this.value = next;
    this.save();
    await deleteItemsBlobs(items);
  }

  async clearAll(type?: OfflineMediaType) {
    if (type == null) {
      for (const ctrl of this.activeControllers.values()) ctrl.abort();
      this.activeControllers.clear();
      this.mangaProxyMap.clear();
      this.mangaCacheHandle = null;
      this.value = {};
      this.positionDirty = false;
      Prefs.remove('everglow_offline_media_positions_v1');
      this.save();
      await clearStorage();
    } else {
      const toDelete = Object.values(this.value).filter((item) => item.type === type);
      const next = { ...this.value };
      for (const item of toDelete) {
        this.activeControllers.get(item.id)?.abort();
        this.activeControllers.delete(item.id);
        this.mangaProxyMap.delete(item.id);
        delete next[item.id];
      }
      if (type === 'manga') this.mangaCacheHandle = null;
      this.value = next;
      this.save();
      await deleteItemsBlobs(toDelete, { dropEntireMangaCache: type === 'manga' });
    }
  }

  updatePlaybackPosition(id: string, positionSeconds: number, immediate = false) {
    const item = this.value[id];
    if (!item) return;
    if (item.lastPositionSeconds === positionSeconds) {
      if (immediate && this.positionDirty) {
        this.positionDirty = false;
        this.lastPositionSave = Date.now();
        this.savePlaybackPositions();
      }
      return;
    }
    item.lastPositionSeconds = positionSeconds;
    const now = Date.now();
    if (immediate || now - this.lastPositionSave >= 10000) {
      this.positionDirty = false;
      this.lastPositionSave = now;
      this.value = { ...this.value };
      this.savePlaybackPositions();
    } else {
      this.positionDirty = true;
    }
  }

  /** Positions-only save: the full registry save stringifies every item's pageUrls every 10s. */
  private savePlaybackPositions() {
    if (AgentMode.demo) return;
    try {
      const positions: Record<string, number | null> = {};
      for (const item of Object.values(this.value)) {
        positions[item.id] = item.lastPositionSeconds ?? null;
      }
      Prefs.set('everglow_offline_media_positions_v1', positions);
    } catch (e) {
      Logger.e('OfflineMediaService: could not persist playback positions', e);
    }
  }

  flushPlaybackPosition() {
    if (this.positionDirty) {
      this.positionDirty = false;
      this.value = { ...this.value };
    }
    // Positions + progress maps are cheap; the full registry write is only
    // needed for registry mutations, not on every player dispose.
    this.savePlaybackPositions();
    this.persistProgressThrottled();
  }

  async getPlayableUrl(item: OfflineMediaItem): Promise<string | null> {
    if (!item.blobKey) return null;
    return (await getBlobUrl(item.blobKey, item.type === 'manga')) || null;
  }

  private isBundledOrInlinePageUrl(raw: string): boolean {
    if (!raw) return false;
    if (raw.startsWith('data:')) return true;
    if (AgentMode.demo && (raw.startsWith('/images/demo/') || raw.startsWith('images/demo/'))) {
      return true;
    }
    return false;
  }

  /**
   * Verifies every page of a downloaded manga chapter in Cache Storage (`everglow-offline-manga-v1`),
   * updating `verifiedCachedPages` and `cacheMissingPages` so browser cache eviction is surfaced
   * instead of silently treated as offline-ready.
   */
  async verifyMangaChapterCache(
    itemId: string,
  ): Promise<{ totalPages: number; cachedPages: number; missingPages: number; isComplete: boolean }> {
    // Dedupe concurrent whole-chapter scans: getMangaPageUrl fires this per
    // missing page, so a partially-evicted chapter would otherwise launch N
    // concurrent full-chapter verifies (each with sequential cache reads).
    const inFlight = this.verifyInFlight.get(itemId);
    if (inFlight) return inFlight;
    const run = this.verifyMangaChapterCacheUncached(itemId);
    this.verifyInFlight.set(itemId, run);
    try {
      return await run;
    } finally {
      if (this.verifyInFlight.get(itemId) === run) this.verifyInFlight.delete(itemId);
    }
  }

  private async verifyMangaChapterCacheUncached(
    itemId: string,
    opts?: {
      cache?: Cache | null;
      keySet?: Set<string> | null;
      persist?: boolean;
      pendingPatches?: Map<string, Partial<OfflineMediaItem>>;
    },
  ): Promise<{ totalPages: number; cachedPages: number; missingPages: number; isComplete: boolean }> {
    this.init();
    const item = this.value[itemId];
    if (!item || item.type !== 'manga') {
      return { totalPages: 0, cachedPages: 0, missingPages: 0, isComplete: false };
    }
    const totalPages = item.pageUrls.length;
    if (totalPages === 0) {
      return { totalPages: 0, cachedPages: 0, missingPages: 0, isComplete: false };
    }
    let cachedPages = 0;
    if (opts?.keySet) {
      const keySet = opts.keySet;
      for (let i = 1; i <= totalPages; i++) {
        const raw = item.pageUrls[i - 1] ?? '';
        if (this.isBundledOrInlinePageUrl(raw) || keySet.has(cacheKey(`${itemId}_p_${i}`, true))) {
          cachedPages += 1;
        }
      }
    } else {
      const cache = opts?.cache ?? (await this.openMangaCache());
      const probePage = async (i: number): Promise<boolean> => {
        const raw = item.pageUrls[i - 1] ?? '';
        if (this.isBundledOrInlinePageUrl(raw)) return true;
        if (!cache) return false;
        try {
          const res = await cache.match(cacheKey(`${itemId}_p_${i}`, true));
          if (!res) return false;
          const len = Number(res.headers.get('content-length')) || 0;
          return len > 0 || (await res.clone().blob()).size > 0;
        } catch {
          return false;
        }
      };
      let nextPage = 1;
      const runProbe = async () => {
        while (nextPage <= totalPages) {
          const i = nextPage++;
          if (await probePage(i)) cachedPages += 1;
        }
      };
      await Promise.all(Array.from({ length: Math.min(8, totalPages) }, () => runProbe()));
    }
    const missingPages = Math.max(0, totalPages - cachedPages);
    const prevMissing = item.cacheMissingPages ?? 0;
    const prevVerified = item.verifiedCachedPages;
    if (prevMissing !== missingPages || prevVerified !== cachedPages) {
      const patch: Partial<OfflineMediaItem> = {
        verifiedCachedPages: cachedPages,
        cacheMissingPages: missingPages,
        cacheVerifiedAt: new Date().toISOString(),
      };
      if (opts?.pendingPatches) {
        opts.pendingPatches.set(itemId, patch);
      } else if (this.putIfPresent(itemId, patch) && opts?.persist !== false) {
        this.save();
      }
    }
    return {
      totalPages,
      cachedPages,
      missingPages,
      isComplete: missingPages === 0,
    };
  }

  async verifyAllMangaChaptersCache(opts?: { force?: boolean }): Promise<{
    checked: number;
    evictedChapters: number;
    missingPages: number;
  }> {
    this.init();
    const DAY_MS = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const chapters = Object.values(this.value).filter((i) => {
      if (i.type !== 'manga' || !isCompleted(i)) return false;
      if (opts?.force) return true;
      const at = i.cacheVerifiedAt ? Date.parse(i.cacheVerifiedAt) : NaN;
      return !(Number.isFinite(at) && now - at < DAY_MS);
    });
    if (chapters.length === 0) return { checked: 0, evictedChapters: 0, missingPages: 0 };
    const cache = await this.openMangaCache();
    let keySet: Set<string> | null = null;
    if (cache) {
      try {
        const keys = await cache.keys();
        keySet = new Set(keys.map((req) => req.url));
      } catch {
        keySet = null;
      }
    }
    let evictedChapters = 0;
    let missingPages = 0;
    const pendingPatches = new Map<string, Partial<OfflineMediaItem>>();
    if (keySet) {
      for (const ch of chapters) {
        const totalPages = ch.pageUrls.length;
        if (totalPages === 0) continue;
        let cachedPages = 0;
        for (let i = 1; i <= totalPages; i++) {
          const raw = ch.pageUrls[i - 1] ?? '';
          if (this.isBundledOrInlinePageUrl(raw) || keySet.has(cacheKey(`${ch.id}_p_${i}`, true))) {
            cachedPages += 1;
          }
        }
        const missing = Math.max(0, totalPages - cachedPages);
        if (missing > 0) {
          evictedChapters += 1;
          missingPages += missing;
        }
        const prevMissing = ch.cacheMissingPages ?? 0;
        if (prevMissing !== missing || ch.verifiedCachedPages !== cachedPages) {
          pendingPatches.set(ch.id, {
            verifiedCachedPages: cachedPages,
            cacheMissingPages: missing,
            cacheVerifiedAt: new Date().toISOString(),
          });
        }
      }
    } else {
      let next = 0;
      const worker = async () => {
        while (next < chapters.length) {
          const ch = chapters[next++]!;
          const res = await this.verifyMangaChapterCacheUncached(ch.id, {
            cache,
            persist: false,
            pendingPatches,
          });
          if (res.missingPages > 0) {
            evictedChapters += 1;
            missingPages += res.missingPages;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, chapters.length) }, () => worker()));
    }
    if (pendingPatches.size > 0) {
      const nextValue = { ...this.value };
      let applied = false;
      for (const [id, patch] of pendingPatches) {
        const cur = nextValue[id];
        if (!cur) continue;
        nextValue[id] = { ...cur, ...patch };
        applied = true;
      }
      if (applied) {
        this.value = nextValue;
        this.save();
      }
    }
    return {
      checked: chapters.length,
      evictedChapters,
      missingPages,
    };
  }

  async repairMangaChapter(itemId: string, proxy?: (url: string) => string): Promise<void> {
    this.init();
    const item = this.value[itemId];
    if (!item || item.type !== 'manga' || item.pageUrls.length === 0) return;
    await this.startDownloadMangaChapter({
      slug: item.mediaId,
      mangaTitle: item.title,
      coverUrl: item.coverUrl,
      chapterId: item.chapterId ?? '1',
      chapterTitle: item.subtitle,
      pageUrls: item.pageUrls,
      proxy: proxy ?? this.mangaProxyMap.get(itemId),
      forceRepair: true,
    });
  }

  async repairAllEvictedMangaChapters(proxy?: (url: string) => string): Promise<number> {
    this.init();
    const evicted = Object.values(this.value).filter(
      (i) => i.type === 'manga' && isCompleted(i) && (i.cacheMissingPages ?? 0) > 0,
    );
    for (const item of evicted) {
      await this.repairMangaChapter(item.id, proxy);
    }
    return evicted.length;
  }

  /**
   * Returns a verified offline page URL from Cache Storage (`blob:` URL) or bundled data/demo asset.
   * Never silently substitutes a remote network URL when a cached page was evicted—records the
   * cache miss on the item so the UI surfaces a repair/re-download state.
   */
  async getMangaPageUrl(
    itemId: string,
    pageNumber: number,
    opts?: { allowRemoteFallback?: boolean },
  ): Promise<string | null> {
    const url = await getBlobUrl(`${itemId}_p_${pageNumber}`, true);
    if (url) return url;
    const item = this.value[itemId];
    if (!item || pageNumber <= 0 || pageNumber > item.pageUrls.length) return null;
    const raw = item.pageUrls[pageNumber - 1];
    if (this.isBundledOrInlinePageUrl(raw) && (item.cacheMissingPages ?? 0) === 0) {
      return raw;
    }
    // Cache Storage miss for an offline chapter: flag missing pages immediately and verify full chapter cache
    if ((item.cacheMissingPages ?? 0) === 0) {
      this.putIfPresent(itemId, {
        cacheMissingPages: Math.max(1, item.cacheMissingPages ?? 1),
        verifiedCachedPages: Math.max(0, item.pageUrls.length - 1),
        cacheVerifiedAt: new Date().toISOString(),
      });
      this.save();
    }
    void this.verifyMangaChapterCache(itemId);
    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    if (isOffline || opts?.allowRemoteFallback !== true) {
      return null;
    }
    return raw;
  }

  revokeBlobUrl(url: string | null | undefined) {
    revokeObjectUrl(url);
  }

  /**
   * Exports a downloaded manga chapter as a portable, standards-compliant `.cbz` (ZIP archive)
   * containing `001.jpg..NNN.jpg` plus a `comicinfo.json` manifest so pages are never trapped
   * inside browser Cache Storage.
   */
  async exportMangaChapterCbz(
    itemId: string,
  ): Promise<{ blob: Blob; filename: string; exportedPages: number; totalPages: number } | 'too-large' | null> {
    this.init();
    const item = this.value[itemId];
    if (!item || item.type !== 'manga') return null;
    const files: Array<{ name: string; data: Blob }> = [];
    const totalPages = Math.max(item.pageUrls.length, item.downloadedPages ?? 0);
    let mangaCache: Cache | null = null;
    try {
      mangaCache = await caches.open(MANGA_CACHE);
    } catch {
      mangaCache = null;
    }
    // Bound the held set as it grows: every page blob is retained until the
    // ZIP is built, so check the running total per page and bail before the
    // oversized set is fully materialized.
    let heldBytes = 0;
    for (let i = 1; i <= totalPages; i++) {
      let blob: Blob | null = null;
      if (mangaCache) {
        try {
          const res = await mangaCache.match(cacheKey(`${itemId}_p_${i}`, true));
          if (res) {
            const cached = await res.blob();
            if (cached.size > 0) blob = cached;
          }
        } catch {
          blob = null;
        }
      }
      if (!blob && item.pageUrls[i - 1]) {
        try {
          const rawUrl = item.pageUrls[i - 1];
          // fetchBounded: a slow-but-progressing page body must not be
          // discarded at a flat 15s deadline (same day as a header timeout).
          const res = await fetchBounded(rawUrl.startsWith('assets/') ? `/${rawUrl}` : rawUrl, undefined, 15_000);
          if (res.ok) {
            const fetched = await res.blob();
            if (fetched.size > 0) blob = fetched;
          }
        } catch (e) {
          Logger.e(`OfflineMediaService: CBZ page ${i} fetch failed (${itemId})`, e);
          blob = null;
        }
      }
      if (blob && blob.size > 0) {
        heldBytes += blob.size;
        if (heldBytes > MAX_CBZ_EXPORT_BYTES) {
          Logger.e(
            `OfflineMediaService: CBZ export rejected, chapter too large (${itemId}, over ${MAX_CBZ_EXPORT_BYTES} bytes of pages)`,
          );
          return 'too-large';
        }
        files.push({ name: `${String(i).padStart(3, '0')}.jpg`, data: blob });
      }
    }
    if (files.length === 0) return null;
    const pageCount = files.length;
    const chapterNumber = (item.chapterId ?? '1').replace(/^c/i, '');
    const manifest = JSON.stringify(
      {
        format: 'mangacelestia-cbz-v1',
        id: item.id,
        slug: item.mediaId,
        title: item.title,
        subtitle: item.subtitle,
        chapterId: item.chapterId ?? '1',
        coverUrl: item.coverUrl,
        pageCount,
        exportedAt: new Date().toISOString(),
      },
      null,
      2,
    );
    const comicInfoXml = [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<ComicInfo xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema">',
      `  <Series>${escapeXmlText(item.title || item.mediaId)}</Series>`,
      `  <Title>${escapeXmlText(item.subtitle || `Chapter ${chapterNumber}`)}</Title>`,
      `  <Number>${escapeXmlText(chapterNumber)}</Number>`,
      `  <PageCount>${pageCount}</PageCount>`,
      '  <Manga>Yes</Manga>',
      `  <Web>${escapeXmlText(item.mediaId)}</Web>`,
      '</ComicInfo>',
    ].join('\n');
    files.push({ name: 'ComicInfo.xml', data: new Blob([new TextEncoder().encode(comicInfoXml)] as BlobPart[]) });
    files.push({ name: 'comicinfo.json', data: new Blob([new TextEncoder().encode(manifest)] as BlobPart[]) });
    const safeSlug = (item.mediaId || 'manga').replace(/[^a-z0-9_-]+/gi, '-');
    const safeCh = (item.chapterId || 'ch1').replace(/[^a-z0-9._-]+/gi, '-');
    return {
      blob: await buildStoreZipBlob(files),
      filename: `${safeSlug}-${safeCh}.cbz`,
      exportedPages: pageCount,
      totalPages,
    };
  }

  /**
   * Imports a `.cbz` / `.zip` chapter archive (both stored method 0 and DEFLATE method 8,
   * with `ComicInfo.xml` or `comicinfo.json` metadata) into `everglow-offline-manga-v1`
   * Cache Storage and registers the offline chapter item.
   */
  async importMangaChapterCbz(file: File): Promise<OfflineMediaItem | null> {
    this.init();
    const epoch = logoutEpochNow();
    try {
      if (file.size > MAX_CBZ_IMPORT_FILE_BYTES) {
        Logger.e(`OfflineMediaService: CBZ import rejected, file too large (${file.name}, ${file.size} bytes)`);
        return null;
      }
      const buf = await file.arrayBuffer();
      const entries = await parseZipEntries(buf, { maxTotalBytes: MAX_CBZ_IMPORT_DECODED_BYTES });
      if (entries.length === 0) return null;
      const manifestEntry = entries.find((e) => e.name.toLowerCase().endsWith('comicinfo.json'));
      const xmlEntry = entries.find((e) => e.name.toLowerCase().endsWith('comicinfo.xml'));
      let meta: {
        slug?: string;
        title?: string;
        subtitle?: string;
        chapterId?: string;
        coverUrl?: string;
      } = {};
      if (manifestEntry) {
        try {
          meta = JSON.parse(new TextDecoder().decode(manifestEntry.data));
        } catch {
          meta = {};
        }
      } else if (xmlEntry) {
        meta = parseComicInfoXml(new TextDecoder().decode(xmlEntry.data));
      }
      const imageEntries = entries
        .filter((e) => /\.(jpe?g|png|webp)$/i.test(e.name))
        .sort((a, b) => a.name.localeCompare(b.name));
      if (imageEntries.length === 0) return null;
      const baseName = file.name.replace(/\.(cbz|zip)$/i, '');
      const slug = (meta.slug || baseName.split('-ch')[0] || 'imported-manga')
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-');
      const chapterId = meta.chapterId || 'c1';
      const id = OfflineIds.mangaChapterId(slug, chapterId);
      const existing = this.value[id];
      const prepared = imageEntries.map((img) => ({
        img,
        mime: img.name.toLowerCase().endsWith('.png')
          ? 'image/png'
          : img.name.toLowerCase().endsWith('.webp')
            ? 'image/webp'
            : 'image/jpeg',
      }));
      let totalBytes = 0;
      const pageUrls: string[] = [];
      if (existing) {
        // Stage into temporary keys first so a quota failure never damages the existing chapter.
        for (let i = 0; i < prepared.length; i++) {
          const { img, mime } = prepared[i];
          const tmpKey = `${id}_tmp_p_${i + 1}`;
          const stored = await saveBlob(tmpKey, new Blob([img.data as BlobPart], { type: mime }), true, mime);
          if (!stored) {
            for (let j = 1; j <= i; j++) {
              await deleteBlob(`${id}_tmp_p_${j}`, true);
            }
            Logger.e(`OfflineMediaService: failed to stage CBZ page ${i + 1} for ${id}`);
            return null;
          }
        }
        const prevCount = existing.pageUrls?.length ?? 0;
        for (let i = prepared.length + 1; i <= prevCount; i++) {
          await deleteBlob(`${id}_p_${i}`, true);
        }
        for (let i = 0; i < prepared.length; i++) {
          const { img, mime } = prepared[i];
          const pageKey = `${id}_p_${i + 1}`;
          const stored = await saveBlob(pageKey, new Blob([img.data as BlobPart], { type: mime }), true, mime);
          await deleteBlob(`${id}_tmp_p_${i + 1}`, true);
          if (!stored) {
            for (let j = i + 2; j <= prepared.length; j++) {
              await deleteBlob(`${id}_tmp_p_${j}`, true);
            }
            this.putIfPresent(id, { status: 'failed', cacheMissingPages: prepared.length - i });
            Logger.e(`OfflineMediaService: failed to commit CBZ page ${i + 1} for ${id}`);
            return null;
          }
          totalBytes += img.data.byteLength;
          pageUrls.push(cacheKey(pageKey, true));
        }
      } else {
        for (let i = 0; i < prepared.length; i++) {
          const { img, mime } = prepared[i];
          const pageKey = `${id}_p_${i + 1}`;
          const stored = await saveBlob(pageKey, new Blob([img.data as BlobPart], { type: mime }), true, mime);
          if (!stored) {
            for (let j = 1; j <= i; j++) {
              await deleteBlob(`${id}_p_${j}`, true);
            }
            Logger.e(`OfflineMediaService: failed to cache CBZ page ${i + 1} for ${id}`);
            return null;
          }
          totalBytes += img.data.byteLength;
          pageUrls.push(cacheKey(pageKey, true));
        }
      }
      const restored: OfflineMediaItem = {
        id,
        type: 'manga',
        mediaId: slug,
        title: meta.title || baseName,
        subtitle: meta.subtitle || `Chapter ${chapterId.replace(/^c/i, '')}`,
        chapterId,
        coverUrl: meta.coverUrl || '',
        status: 'completed',
        progress: 1,
        totalBytes,
        downloadedBytes: totalBytes,
        downloadedAt: new Date().toISOString(),
        pageUrls,
        downloadedPages: imageEntries.length,
        blobKey: id,
      };
      // Logout mid-import: clearAll() already emptied the registry and wiped
      // Cache Storage. Writing now would resurrect the chapter under the next
      // profile on this browser, so drop the import instead. The page blobs
      // written above also survive clearStorage()'s snapshot timing, so
      // delete them — otherwise they sit as quota-eating orphans until the
      // next logout. In the re-import branch the tmp keys were already
      // deleted per page; deleting again is a no-op.
      if (epoch !== logoutEpochNow()) {
        for (let j = 1; j <= prepared.length; j++) {
          await deleteBlob(`${id}_p_${j}`, true);
          await deleteBlob(`${id}_tmp_p_${j}`, true);
        }
        return null;
      }
      this.put(restored);
      this.save();
      return restored;
    } catch (e) {
      Logger.e('OfflineMediaService: failed to import CBZ archive', e);
      return null;
    }
  }
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32Update(crc: number, bytes: Uint8Array): number {
  let c = crc;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return c;
}

async function blobCrc32(blob: Blob): Promise<number> {
  let crc = 0xffffffff;
  if (typeof blob.stream === 'function') {
    const reader = blob.stream().getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) crc = crc32Update(crc, value);
    }
  } else {
    crc = crc32Update(crc, new Uint8Array(await blob.arrayBuffer()));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function buildStoreZipBlob(files: Array<{ name: string; data: Blob }>): Promise<Blob> {
  const enc = new TextEncoder();
  const localParts: BlobPart[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = enc.encode(file.name);
    const crc = await blobCrc32(file.data);
    const size = file.data.size;

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true); // store (uncompressed)
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    localParts.push(local, file.data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.byteLength + size;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...localParts, ...centralParts, eocd] as BlobPart[], { type: 'application/vnd.comicbook+zip' });
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXmlText(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function parseComicInfoXml(xml: string): {
  slug?: string;
  title?: string;
  subtitle?: string;
  chapterId?: string;
} {
  const tag = (name: string): string | undefined => {
    const m = new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i').exec(xml);
    return m ? unescapeXmlText(m[1].trim()) : undefined;
  };
  const series = tag('Series');
  const title = tag('Title');
  const num = tag('Number');
  const web = tag('Web');
  return {
    slug: web && !/^https?:\/\//i.test(web) ? web : series?.toLowerCase().replace(/[^a-z0-9_-]+/g, '-'),
    title: series || title,
    subtitle: title || (num ? `Chapter ${num}` : undefined),
    chapterId: num ? (num.startsWith('c') ? num : `c${num}`) : undefined,
  };
}

const MAX_CBZ_ENTRIES = 500;
const MAX_CBZ_ENTRY_BYTES = 25 * 1024 * 1024;
const MAX_CBZ_TOTAL_BYTES = 250 * 1024 * 1024;
// Phone-safe CBZ import cap. importMangaChapterCbz holds the whole file as an
// ArrayBuffer plus every decoded entry in memory at once, so a 250MB archive
// means ~500MB live on a phone that may have only a few GB total. Chapters are
// per-chapter files, so anything over 80MB has no business on the main path;
// the import fails fast with the existing snackbar instead of OOMing mid-way.
export const MAX_CBZ_IMPORT_FILE_BYTES = 80 * 1024 * 1024;
// The decoded-total cap must match the file cap: a 79MB highly-compressible
// archive must not be allowed to expand toward the 250MB parseZipEntries
// default (plus the copies made while staging) and kill the tab. Real
// chapters (image entries at store/deflate of already-compressed JPEGs)
// decoded-total ≈ file size, so aligning the caps costs nothing real.
export const MAX_CBZ_IMPORT_DECODED_BYTES = MAX_CBZ_IMPORT_FILE_BYTES;
// Export holds every page blob in memory at once (see exportMangaChapterCbz),
// so cap the retained set to the same phone-safe bound as import; chapters
// over this are re-downloaded per-chapter anyway and cannot be one sane file.
export const MAX_CBZ_EXPORT_BYTES = 80 * 1024 * 1024;

async function inflateDeflateRaw(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === 'undefined' || maxBytes <= 0) return null;
  try {
    const ds = new DecompressionStream('deflate-raw');
    const writer = ds.writable.getWriter();
    const writePromise = writer
      .write(compressed as unknown as BufferSource)
      .then(() => writer.close())
      .catch(() => {});
    const reader = ds.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new ZipLimitError('ZIP entry exceeds size limit');
        }
        chunks.push(value);
      }
    } finally {
      await writePromise;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return out;
  } catch (e) {
    if (e instanceof ZipLimitError) throw e;
    return null;
  }
}

class ZipLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipLimitError';
  }
}

async function decodeZipEntryPayload(
  buf: ArrayBuffer,
  method: number,
  dataStart: number,
  compSize: number,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (compSize <= 0 || dataStart < 0 || dataStart + compSize > buf.byteLength) return null;
  if (maxBytes <= 0) throw new ZipLimitError('ZIP archive exceeds size limit');
  if (method === 0) {
    if (compSize > maxBytes) throw new ZipLimitError('ZIP entry exceeds size limit');
    return new Uint8Array(buf.slice(dataStart, dataStart + compSize));
  }
  if (method === 8) {
    const slice = new Uint8Array(buf.slice(dataStart, dataStart + compSize));
    return inflateDeflateRaw(slice, maxBytes);
  }
  return null;
}

export async function parseZipEntries(
  buf: ArrayBuffer,
  limits?: { maxEntries?: number; maxEntryBytes?: number; maxTotalBytes?: number },
): Promise<Array<{ name: string; data: Uint8Array }>> {
  const maxEntries = limits?.maxEntries ?? MAX_CBZ_ENTRIES;
  const maxEntryBytes = limits?.maxEntryBytes ?? MAX_CBZ_ENTRY_BYTES;
  const maxTotalBytes = limits?.maxTotalBytes ?? MAX_CBZ_TOTAL_BYTES;
  const view = new DataView(buf);
  const dec = new TextDecoder();
  const out: Array<{ name: string; data: Uint8Array }> = [];
  let totalDecodedBytes = 0;
  let failedFileEntries = 0;

  // Prefer Central Directory when present (handles DEFLATE + streaming data descriptors).
  const minEocdOffset = Math.max(0, buf.byteLength - 65557);
  let eocdPos = -1;
  for (let p = buf.byteLength - 22; p >= minEocdOffset; p--) {
    if (view.getUint32(p, true) === 0x06054b50) {
      eocdPos = p;
      break;
    }
  }
  if (eocdPos >= 0) {
    const rawTotalEntries = view.getUint16(eocdPos + 10, true);
    if (rawTotalEntries > maxEntries) {
      throw new ZipLimitError(`ZIP archive exceeds max entry limit (${maxEntries})`);
    }
    let cdPos = view.getUint32(eocdPos + 16, true);
    for (let i = 0; i < rawTotalEntries && cdPos + 46 <= buf.byteLength; i++) {
      if (view.getUint32(cdPos, true) !== 0x02014b50) break;
      const method = view.getUint16(cdPos + 10, true);
      const compSize = view.getUint32(cdPos + 20, true);
      const uncompSize = view.getUint32(cdPos + 24, true);
      const nameLen = view.getUint16(cdPos + 28, true);
      const extraLen = view.getUint16(cdPos + 30, true);
      const commentLen = view.getUint16(cdPos + 32, true);
      const localOffset = view.getUint32(cdPos + 42, true);
      const nextCdPos = cdPos + 46 + nameLen + extraLen + commentLen;
      if (cdPos + 46 + nameLen > buf.byteLength || nextCdPos > buf.byteLength) break;
      const name = dec.decode(new Uint8Array(buf, cdPos + 46, nameLen));
      const remainingBudget = Math.min(maxEntryBytes, maxTotalBytes - totalDecodedBytes);
      if (remainingBudget <= 0 || uncompSize > remainingBudget) {
        throw new ZipLimitError('ZIP archive exceeds size limit');
      }
      if (
        localOffset + 30 <= buf.byteLength &&
        view.getUint32(localOffset, true) === 0x04034b50
      ) {
        const localNameLen = view.getUint16(localOffset + 26, true);
        const localExtraLen = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + localNameLen + localExtraLen;
        const decoded = await decodeZipEntryPayload(buf, method, dataStart, compSize, remainingBudget);
        if (decoded) {
          totalDecodedBytes += decoded.byteLength;
          out.push({ name, data: decoded });
        } else if (!name.endsWith('/')) {
          failedFileEntries += 1;
        }
      } else if (!name.endsWith('/')) {
        failedFileEntries += 1;
      }
      cdPos = nextCdPos;
    }
    if (out.length > 0) {
      // A chapter with silent holes must fail loudly, not import "complete".
      // (All-failed falls through to the local-header walk below instead.)
      if (failedFileEntries > 0) {
        throw new Error(`ZIP archive has ${failedFileEntries} undecodable file entries`);
      }
      return out;
    }
  }

  // Fallback: walk Local File Headers sequentially.
  let pos = 0;
  while (pos + 30 <= buf.byteLength) {
    const sig = view.getUint32(pos, true);
    if (sig !== 0x04034b50) break;
    if (out.length >= maxEntries) {
      throw new ZipLimitError(`ZIP archive exceeds max entry limit (${maxEntries})`);
    }
    const method = view.getUint16(pos + 8, true);
    const compSize = view.getUint32(pos + 18, true);
    const uncompSize = view.getUint32(pos + 22, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const nameStart = pos + 30;
    const dataStart = nameStart + nameLen + extraLen;
    if (dataStart + compSize > buf.byteLength) break;
    const name = dec.decode(new Uint8Array(buf, nameStart, nameLen));
    const remainingBudget = Math.min(maxEntryBytes, maxTotalBytes - totalDecodedBytes);
    if (remainingBudget <= 0 || uncompSize > remainingBudget) {
      throw new ZipLimitError('ZIP archive exceeds size limit');
    }
    const decoded = await decodeZipEntryPayload(buf, method, dataStart, compSize, remainingBudget);
    if (decoded) {
      totalDecodedBytes += decoded.byteLength;
      out.push({ name, data: decoded });
    } else if (!name.endsWith('/')) {
      throw new Error(`ZIP entry failed to decode: ${name}`);
    }
    pos = dataStart + compSize;
  }
  return out;
}

export const offlineMedia = new OfflineMediaService();
export const OfflineIds = {
  mangaChapterId: (slug: string, chapterId: string) => `manga_${slug}_ch_${chapterId}`,
  animeEpisodeId: (animeId: string | number, episode: number, season = 1) => `anime_${animeId}_s${season}_e${episode}`,
  cinemaEpisodeId: (tmdbId: number, season: number, episode: number) => `cinema_tv_${tmdbId}_s${season}_e${episode}`,
  cinemaMovieId: (tmdbId: number) => `cinema_movie_${tmdbId}`,
};

/** Rebuilds when the download list changes (Flutter's ListenableBuilder on the service). */
export function useOfflineMedia(): OfflineMediaService {
  useEffect(() => offlineMedia.init(), []);
  useValue(offlineMedia);
  return offlineMedia;
}

function demoItems(): OfflineMediaItem[] {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
  const H = 3600 * 1000;
  const M = 60 * 1000;
  const st = 'https://image.tmdb.org/t/p/w500/49WJfeN0moxb9IPfGn8AIqMGskD.jpg';
  const fr = 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx154587-n1HJZ2s7vGgA.jpg';
  const sl = '/images/demo/poster-4.jpg';
  const pages = ['/images/demo/poster-1.jpg', '/images/demo/poster-2.jpg', '/images/demo/poster-3.jpg'];
  const base = { status: 'completed' as const, progress: 1, pageUrls: [] as string[] };
  const video = (
    id: string,
    type: OfflineMediaType,
    mediaId: string,
    title: string,
    subtitle: string,
    coverUrl: string,
    bytes: number,
    at: string,
    durationSeconds: number,
    lastPositionSeconds: number,
    season?: number,
    episode?: number,
  ): OfflineMediaItem => ({
    ...base,
    id,
    type,
    mediaId,
    title,
    subtitle,
    season,
    episode,
    coverUrl,
    sourceUrl: DEMO_SOURCE,
    totalBytes: bytes,
    downloadedBytes: bytes,
    downloadedAt: at,
    durationSeconds,
    lastPositionSeconds,
    blobKey: id,
  });
  const chapter = (n: string, subtitle: string, bytes: number, at: string): OfflineMediaItem => ({
    ...base,
    id: `manga_demo-starlight-manga_ch_${n}`,
    type: 'manga',
    mediaId: 'demo-starlight-manga',
    title: 'Fictional Starlight Manga',
    subtitle,
    chapterId: n,
    coverUrl: sl,
    totalBytes: bytes,
    downloadedBytes: bytes,
    downloadedAt: at,
    pageUrls: pages,
    blobKey: `manga_demo-starlight-manga_ch_${n}`,
  });
  const frieren = "Frieren: Beyond Journey's End";
  return [
    video(
      'cinema_movie_157336',
      'movie',
      '157336',
      'Interstellar',
      'Movie • 2014',
      'https://image.tmdb.org/t/p/w500/gEU2QniE6E77NI6lCU6MxlNBvIx.jpg',
      1520000000,
      ago(3 * H),
      10140,
      1250,
    ),
    video(
      'cinema_tv_66732_s1_e1',
      'tv',
      '66732',
      'Stranger Things',
      'S1 E1 • Chapter One: The Vanishing of Will Byers',
      st,
      740000000,
      ago(2 * H),
      2940,
      420,
      1,
      1,
    ),
    video(
      'cinema_tv_66732_s1_e2',
      'tv',
      '66732',
      'Stranger Things',
      'S1 E2 • Chapter Two: The Weirdo on Maple Street',
      st,
      710000000,
      ago(2 * H),
      3300,
      0,
      1,
      2,
    ),
    video(
      'cinema_tv_66732_s2_e1',
      'tv',
      '66732',
      'Stranger Things',
      'S2 E1 • Chapter One: MADMAX',
      st,
      780000000,
      ago(H),
      2880,
      0,
      2,
      1,
    ),
    video(
      'anime_154587_s1_e1',
      'anime',
      '154587',
      frieren,
      "Episode 1 • The Journey's End",
      fr,
      420000000,
      ago(90 * M),
      1440,
      610,
      1,
      1,
    ),
    video(
      'anime_154587_s1_e2',
      'anime',
      '154587',
      frieren,
      "Episode 2 • It Didn't Have to Be Magic...",
      fr,
      415000000,
      ago(80 * M),
      1440,
      0,
      1,
      2,
    ),
    video(
      'anime_154587_s1_e3',
      'anime',
      '154587',
      frieren,
      'Episode 3 • Killing Magic',
      fr,
      430000000,
      ago(70 * M),
      1440,
      0,
      1,
      3,
    ),
    chapter('1', "Chapter 1: I'm Used to It", 24000000, ago(50 * M)),
    chapter('2', 'Chapter 2: The Double Dungeon', 28000000, ago(40 * M)),
  ];
}
