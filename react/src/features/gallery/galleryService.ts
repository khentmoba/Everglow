// Port of lib/features/gallery/data/services/gallery_service.dart + domain/models/memory_photo.dart.
import type { DocumentData, QueryDocumentSnapshot, QuerySnapshot, Timestamp } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { AgentFixtures, type MemoryPhotoFixture } from '../../core/agent/fixtures';
import { auth, loadFirestore, loadStorage } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { fetchBounded, getIdTokenBounded } from '../../core/utils/abortTimeout';
import { Changes, just, lazySource, snapshots, withFirestoreTimeout, withGetTimeout, withInstantCache, type Source } from '../../core/utils/liveSource';
import { withMediaToken } from '../../core/utils/mediaToken';
import { backfillGallerySearchStamps, galleryStampsBackfilled, stampFlags } from './galleryStampBackfill';

export type MemoryPhoto = MemoryPhotoFixture & {
  latitude?: number;
  longitude?: number;
  takenAt?: Date;
  // Search/location stamps may be absent on legacy docs.
  stamps?: { captionLower: boolean; tagsLower: boolean; hasLocation: boolean };
};

const COLLECTION = 'gallery';
// Fallback scan index reuse window; partner uploads/deletes surface after it.
const SEARCH_INDEX_TTL_MS = 5 * 60 * 1000;

export function displayGalleryUrl(url: string, _thumb = false): string {
  if (!url) return '';
  if (url.includes('firebasestorage.googleapis.com')) {
    return withMediaToken(`https://us-central1-everglow-1c6db.cloudfunctions.net/proxyGalleryImage?url=${encodeURIComponent(url)}`);
  }
  if (url.startsWith('http') || url.startsWith('/')) return url;
  if (url.startsWith('assets/')) return `/${url.slice('assets/'.length)}`;
  return url;
}

export function gridPhotoUrl(photo: MemoryPhoto): string {
  const preview = photo.thumbUrl && photo.thumbUrl.length > 0 ? photo.thumbUrl : photo.imageUrl;
  return displayGalleryUrl(preview, !(photo.thumbUrl && photo.thumbUrl.length > 0));
}

function monthDay(d: Date): string {
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseCoord(v: unknown): number | undefined {
  if (typeof v === 'number' && !Number.isNaN(v)) return v;
  if (typeof v === 'string') { const n = Number(v); return Number.isNaN(n) ? undefined : n; }
  return undefined;
}

function parseTs(v: unknown): Date {
  if (v && typeof (v as Timestamp).toDate === 'function') return (v as Timestamp).toDate();
  if (typeof v === 'number') return new Date(v);
  if (typeof v === 'string') { const d = new Date(v); if (!Number.isNaN(d.getTime())) return d; }
  return new Date();
}

function mapDoc(d: QueryDocumentSnapshot<DocumentData>): MemoryPhoto {
  const data = d.data();
  return {
    id: d.id,
    imageUrl: String(data.imageUrl ?? ''),
    thumbUrl: String(data.thumbUrl ?? ''),
    caption: String(data.caption ?? ''),
    uploadedBy: String(data.uploadedBy ?? ''),
    uploadedAt: parseTs(data.uploadedAt),
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
    locationName: typeof data.locationName === 'string' ? data.locationName : undefined,
    latitude: parseCoord(data.latitude),
    longitude: parseCoord(data.longitude),
    takenAt: data.takenAt != null ? parseTs(data.takenAt) : undefined,
    stamps: stampFlags(data),
  };
}

// Port of upload_image_preparation_web.dart: a 1600px full image and a 400px
// thumb, both JPEG 0.85; the original bytes (and no thumb) if the browser fails.
// Exported so other uploads (milestone photos) resize instead of shipping
// full-size originals to a ~300px card.
export async function prepareImages(file: Blob): Promise<{ full: Blob; thumb: Blob | null }> {
  const url = URL.createObjectURL(file);
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
    const resize = async (longestEdge: number) => {
      const scale = Math.min(1, longestEdge / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      try {
        canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.85));
        if (!blob) throw new Error('JPEG encoding failed');
        return blob;
      } finally {
        canvas.width = canvas.height = 0;
      }
    };
    return { full: await resize(1600), thumb: await resize(400) };
  } catch (e) {
    // Storage rules reject anything >= 8MB, so an oversized original can never
    // upload as-is. Fail with a clear message instead of a generic retry loop.
    if (file.size >= 8 * 1024 * 1024) {
      throw new Error('This photo is too large (over 8MB) and could not be resized on this device. Try a smaller copy.');
    }
    Logger.e('Browser image preparation failed, using original bytes', e);
    return { full: file, thumb: null };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function safeUrlPath(raw: string): string {
  try { const u = new URL(raw); return u.origin + u.pathname; } catch { return '<invalid-url>'; }
}

function isObjectNotFound(e: unknown): boolean {
  const code = (e as { code?: string } | null)?.code;
  return code === 'object-not-found' || code === 'storage/object-not-found';
}

async function deleteStorageViaFunction(imageUrl: string): Promise<void> {
  try {
    const idToken = (await getIdTokenBounded(auth.currentUser)) ?? '';
    if (!idToken) throw new Error('No authenticated user for gallery file cleanup');
    let lastError: unknown = null;
    for (const url of ['/api/deleteGalleryPhoto', 'https://us-central1-everglow-1c6db.cloudfunctions.net/deleteGalleryPhoto']) {
      try {
        const resp = await fetchBounded(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
          body: JSON.stringify({ imageUrl }),
        }, 10_000);
        if (resp.status === 200) return;
        lastError = new Error(`deleteGalleryPhoto ${url} returned ${resp.status}`);
        Logger.e('Gallery storage fallback failed', lastError);
      } catch (e) {
        Logger.e(`deleteGalleryPhoto attempt failed for ${url}`, e);
        lastError = e;
      }
    }
    throw lastError ?? new Error('Gallery storage fallback did not run');
  } catch (e) {
    Logger.e(`Gallery: storage cleanup via function failed for ${safeUrlPath(imageUrl)}`, e);
    throw e;
  }
}

async function deleteStorageObject(imageUrl: string): Promise<void> {
  try {
    const { storage, mod } = await loadStorage();
    await mod.deleteObject(mod.ref(storage, imageUrl));
  } catch (e) {
    if (isObjectNotFound(e)) return;
    await deleteStorageViaFunction(imageUrl);
  }
}

export function anniversaryDayDiff(uploadedAt: Date, today: Date): number {
  const year = today.getFullYear();
  let best = Infinity;
  for (const candidateYear of [year - 1, year, year + 1]) {
    // Feb 29 rolls to Mar 1 in non-leap candidate years, shifting the diff by
    // a day near the 3-day "This Week" threshold. Clamp to Feb 28 so a leap-day
    // photo still surfaces in that window; getPhotosFromThisDay matches on the
    // exact month/day, so its Feb-29 hit in a non-leap year is separate.
    const feb29 = uploadedAt.getMonth() === 1 && uploadedAt.getDate() === 29;
    const day = feb29 ? Math.min(29, new Date(candidateYear, 2, 0).getDate()) : uploadedAt.getDate();
    const anniv = new Date(candidateYear, uploadedAt.getMonth(), day);
    const diff = Math.round((anniv.getTime() - today.getTime()) / 86_400_000);
    if (Math.abs(diff) < Math.abs(best)) best = diff;
  }
  return best;
}

class GalleryService {
  private demoPhotos: MemoryPhoto[] | null = null;
  private demoChanges = new Changes(() => [...(this.demoPhotos ?? AgentFixtures.demoPhotos())]);

  private ensureDemo(): MemoryPhoto[] {
    if (!this.demoPhotos) this.demoPhotos = AgentFixtures.demoPhotos();
    return this.demoPhotos;
  }

  watchPhotosByIds(ids: string[]): Source<MemoryPhoto[]> {
    if (ids.length === 0) return just([]);
    if (AgentMode.isActive.value) return just(AgentFixtures.demoPhotos().filter((p) => ids.includes(p.id)));
    return lazySource(async () => {
      const { db, fs } = await loadFirestore();
      // Firestore 'in' caps at 30 ids: chunk like academyService.getQuestionsByIds
      // instead of silently dropping everything past the first chunk.
      const chunks: string[][] = [];
      for (let i = 0; i < ids.length; i += 20) chunks.push(ids.slice(0 + i, i + 20));
      const subscribe: Source<MemoryPhoto[]> = (l) => {
        let live = true;
        const unsubs: Array<() => void> = [];
        const byId = new Map<string, MemoryPhoto>();
        const emit = () => {
          if (live) l.data(ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])));
        };
        for (const chunk of chunks) {
          // Bounded by the documentId 'in' chunk (max 20 ids).
          // ci:unbounded-stream
          const q = fs.query(fs.collection(db, COLLECTION), fs.where(fs.documentId(), 'in', chunk));
          unsubs.push(
            // ci:unbounded-stream
            fs.onSnapshot(
              q,
              (snap) => {
                // Rebuild this chunk's slice so deleted/link-removed photos
                // leave the merged map (the single-query version rebuilt
                // the whole map per snapshot).
                const present = new Set(snap.docs.map((d) => d.id));
                for (const id of chunk) if (!present.has(id)) byId.delete(id);
                for (const d of snap.docs) byId.set(d.id, mapDoc(d));
                emit();
              },
              (e) => {
                if (live) l.error?.(e);
              },
            ),
          );
        }
        return () => {
          live = false;
          for (const u of unsubs) u();
          unsubs.length = 0;
        };
      };
      return withFirestoreTimeout(subscribe, { label: 'gallery-by-ids', resubscribe: () => subscribe });
    });
  }

  getPhotosStream(max = 40): Source<MemoryPhoto[]> {
    if (AgentMode.demo) {
      this.ensureDemo();
      return this.demoChanges.source;
    }
    return withInstantCache(
      `gallery:photos:${auth.currentUser?.uid ?? 'none'}:${max}`,
      lazySource(async () => {
        const { db, fs } = await loadFirestore();
        const q = fs.query(fs.collection(db, COLLECTION), fs.orderBy('uploadedAt', 'desc'), fs.limit(max));
        return withFirestoreTimeout(
          snapshots<QuerySnapshot<DocumentData>, MemoryPhoto[]>(
            (next, error) => fs.onSnapshot(q, next, error),
            (s) => s.docs.map(mapDoc),
          ),
          { label: 'gallery-grid', idleMs: 240_000 },
        );
      }),
    );
  }

  getRecentPhotos(max = 6): Source<MemoryPhoto[]> {
    return this.getPhotosStream(max);
  }

  async fetchOlderPhotos(
    cursor: QueryDocumentSnapshot<DocumentData> | null,
    before: Date,
    max = 40,
    boundaryId?: string,
  ): Promise<{ items: MemoryPhoto[]; nextCursor: QueryDocumentSnapshot<DocumentData> | null; hasMore: boolean }> {
    if (AgentMode.demo) return { items: [], nextCursor: null, hasMore: false };
    const { db, fs } = await loadFirestore();
    // Cursor on the boundary snapshot (id tiebreak); timestamp only if gone.
    let effectiveCursor = cursor;
    if (!effectiveCursor && boundaryId) {
      const boundarySnap = await withGetTimeout(
        fs.getDoc(fs.doc(db, COLLECTION, boundaryId)),
        'gallery older photos boundary doc',
        4000,
        true,
      );
      if (boundarySnap.exists()) effectiveCursor = boundarySnap as QueryDocumentSnapshot<DocumentData>;
    }
    // No boundary doc: cursor on the bare timestamp directly.
    const q = effectiveCursor
      ? fs.query(fs.collection(db, COLLECTION), fs.orderBy('uploadedAt', 'desc'), fs.startAfter(effectiveCursor), fs.limit(max))
      : fs.query(fs.collection(db, COLLECTION), fs.orderBy('uploadedAt', 'desc'), fs.startAfter(fs.Timestamp.fromDate(before)), fs.limit(max));
    const snap = await withGetTimeout(fs.getDocs(q), 'gallery older photos');
    return {
      items: snap.docs.map(mapDoc),
      nextCursor: snap.docs.length < max ? null : snap.docs[snap.docs.length - 1],
      hasMore: snap.docs.length === max,
    };
  }

  // Partner deletes stay searchable until the index expires or a local mutation.
  private searchIndex: Promise<{ photos: MemoryPhoto[]; complete: boolean }> | null = null;
  // When the fallback scan index was built: zero-hit searches reuse it
  // briefly instead of re-reading up to 800 docs per term.
  private searchIndexAt = 0;
  // Compat alias for the mutation sites that already clear the stamp.
  private get partialIndexAt(): number { return this.searchIndexAt; }
  private set partialIndexAt(v: number) { this.searchIndexAt = v; }
  private searchIndexTimer: number | null = null;
  // Zero-hit terms that already paid a full scan: re-asking within 60s
  // returns empty without another 800-doc scan (a typo search must not
  // bill reads on every attempt).
  private searchMisses = new Map<string, number>();

  /** Drops the retained scan and its expiry timer (timer alone would pin it). */
  private dropSearchIndex(): void {
    this.searchIndex = null;
    this.searchIndexAt = 0;
    this.searchMisses.clear();
    if (this.searchIndexTimer != null) {
      window.clearTimeout(this.searchIndexTimer);
      this.searchIndexTimer = null;
    }
  }

  clearCache(): void {
    this.dropSearchIndex();
  }

  /** Keeps a scan briefly (SEARCH_INDEX_TTL_MS), then drops it by timer. */
  private retainPartialIndex(index: Promise<{ photos: MemoryPhoto[]; complete: boolean }>): void {
    if (this.searchIndex !== index || this.searchIndexAt !== 0) return;
    this.searchIndexAt = Date.now();
    // Expire by timer, not lazily: retaining the index all session is waste.
    if (this.searchIndexTimer != null) window.clearTimeout(this.searchIndexTimer);
    this.searchIndexTimer = window.setTimeout(() => {
      if (this.searchIndex === index) { this.searchIndex = null; this.searchIndexAt = 0; this.searchIndexTimer = null; }
    }, SEARCH_INDEX_TTL_MS);
  }

  /** Drops any index past its reuse window, before a caller awaits it. */
  private expirePartialIndexIfStale(): void {
    if (this.searchIndex != null && this.searchIndexAt !== 0 && Date.now() - this.searchIndexAt > SEARCH_INDEX_TTL_MS) {
      this.searchIndex = null; this.searchIndexAt = 0;
    }
  }

  // Fallback scan used only when the server-side prefix/tag search finds nothing.
  private async readAllPhotos(): Promise<{ photos: MemoryPhoto[]; complete: boolean }> {
    const { db, fs } = await loadFirestore();
    const pageSize = 200;
    // Fallback only: cap the scan (server prefix/tag search is the common path).
    const maxPages = 4;
    const photos: MemoryPhoto[] = [];
    let complete = true;
    let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
    // Overall deadline so a hanging network can't spin for minutes.
    const deadline = Date.now() + 8_000;
    for (let page = 0; page < maxPages; page++) {
      if (Date.now() > deadline) {
        complete = false;
        break;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        complete = false;
        break;
      }
      const base = fs.query(fs.collection(db, COLLECTION), fs.orderBy('uploadedAt', 'desc'));
      const pageQuery = cursor
        ? fs.query(base, fs.startAfter(cursor), fs.limit(pageSize))
        : fs.query(base, fs.limit(pageSize));
      // Read gets the remaining deadline (respectMs beats the 25s floor).
      let snap: QuerySnapshot<DocumentData> | null = null;
      try {
        snap = (await withGetTimeout(fs.getDocs(pageQuery), 'gallery search scan page', remaining, true)) as QuerySnapshot<DocumentData>;
      } catch (e) {
        if (photos.length === 0) throw e;
        Logger.e('Gallery search scan page failed, returning partial index', e);
        complete = false;
        break;
      }
      photos.push(...snap.docs.map(mapDoc));
      cursor = snap.docs.length < pageSize ? null : snap.docs[snap.docs.length - 1];
      if (!cursor) break;
      // Last allowed page full: probe once (within deadline) for incompleteness.
      if (page === maxPages - 1) {
        const probeRemaining = deadline - Date.now();
        if (probeRemaining <= 0) {
          complete = false;
        } else {
          try {
            const probe = await withGetTimeout(
              fs.getDocs(fs.query(base, fs.startAfter(cursor), fs.limit(1))),
              'gallery search scan tail probe',
              probeRemaining,
              true,
            );
            if (probe.docs.length > 0) complete = false;
          } catch {
            complete = false;
          }
        }
        break;
      }
    }
    return { photos, complete };
  }

  private async searchViaServer(q: string): Promise<MemoryPhoto[]> {
    const { db, fs } = await loadFirestore();
    const col = fs.collection(db, COLLECTION);
    const [capSnap, tagSnap] = await Promise.all([
      withGetTimeout(
        fs.getDocs(
          fs.query(col, fs.where('captionLower', '>=', q), fs.where('captionLower', '<=', `${q}\uf8ff`), fs.orderBy('captionLower'), fs.limit(100)),
        ),
        'gallery caption search',
      ),
      withGetTimeout(
        fs.getDocs(fs.query(col, fs.where('tagsLower', 'array-contains', q), fs.limit(100))),
        'gallery tag search',
      ),
    ]);
    const byId = new Map<string, MemoryPhoto>();
    for (const doc of [...capSnap.docs, ...tagSnap.docs]) {
      const photo = mapDoc(doc);
      byId.set(photo.id, photo);
    }
    return [...byId.values()];
  }

  async searchPhotos(term: string, recent: MemoryPhoto[] = []): Promise<MemoryPhoto[]> {
    const q = term.toLowerCase().trim();
    const matches = (p: MemoryPhoto) => p.caption.toLowerCase().includes(q) || p.tags.some((t) => t.toLowerCase().includes(q));
    if (AgentMode.demo) return AgentFixtures.demoPhotos().filter(matches);
    if (!q) return [];
    const recentFiltered = recent.filter(matches);
    const missAt = this.searchMisses.get(q);
    if (missAt != null) {
      if (Date.now() - missAt < 60_000) return recentFiltered;
      this.searchMisses.delete(q);
    }
    let serverHits: MemoryPhoto[] = [];
    try {
      serverHits = await this.searchViaServer(q);
      // Legacy photos without stamps are missed by the server query until
      // the scan backfills them, so only short-circuit once backfilled.
      if (serverHits.length > 0 && galleryStampsBackfilled()) {
        const recentIds = new Set(recent.map((p) => p.id));
        return [...recentFiltered, ...serverHits.filter((p) => !recentIds.has(p.id))].filter(matches);
      }
    } catch (e) {
      Logger.e('Gallery server search failed, falling back to scan', e);
    }
    this.expirePartialIndexIfStale();
    const index = (this.searchIndex ??= this.readAllPhotos());
    let all: MemoryPhoto[];
    let scannedComplete = false;
    try {
      const scanned = await index; all = scanned.photos; scannedComplete = scanned.complete;
      // Stamp every completed scan (complete or partial) so the index
      // expires after SEARCH_INDEX_TTL_MS and partner-side uploads/deletes
      // become visible to substring search. A cached complete index no
      // longer lives forever; a failed first stamp commit still gets its
      // backfill re-kick on the next search within the window.
      this.retainPartialIndex(index);
      if (scanned.complete) void backfillGallerySearchStamps(all);
    } catch (e) {
      if (this.searchIndex === index) { this.searchIndex = null; this.partialIndexAt = 0; }
      Logger.e('Gallery searchPhotos failed', e);
      throw e;
    }
    const recentIds = new Set(recent.map((p) => p.id));
    const allOnly: MemoryPhoto[] = [];
    const seenIds = new Set(recentIds);
    for (const p of all) {
      if (!seenIds.has(p.id)) {
        seenIds.add(p.id);
        allOnly.push(p);
      }
    }
    const extras = serverHits.filter((p) => !seenIds.has(p.id));
    const result = [...recent, ...allOnly, ...extras].filter(matches);
    // Only a complete scan proves the term truly has no hits; a partial
    // scan's empty result must not suppress the next search.
    if (result.length === 0 && scannedComplete) {
      this.searchMisses.set(q, Date.now());
      if (this.searchMisses.size > 64) {
        const oldest = this.searchMisses.keys().next().value;
        if (oldest !== undefined) this.searchMisses.delete(oldest);
      }
    }
    return result;
  }

  async getPhotosWithLocation(max = 100): Promise<MemoryPhoto[]> {
    if (AgentMode.demo) {
      return this.ensureDemo().filter((p) => p.latitude != null && p.longitude != null);
    }
    // Server-side first via the hasLocation stamp; scan below merges.
    const located: MemoryPhoto[] = [];
    const stampedIds = new Set<string>();
    try {
      const { db, fs } = await loadFirestore();
      const col = fs.collection(db, COLLECTION);
      // One capped stamped query (newest first): paging up to 4x this limit
      // before falling through to the scan could bill ~1,200 reads on a cold
      // first Map open. Legacy unstamped pins merge from the cached index
      // below; only a full Map or converged stamps short-circuit it.
      const snap: QuerySnapshot<DocumentData> = await withGetTimeout(
        fs.getDocs(fs.query(col, fs.where('hasLocation', '==', true), fs.orderBy('uploadedAt', 'desc'), fs.limit(max))),
        'gallery located photos page',
      );
      const mapped = snap.docs.map(mapDoc);
      for (const photo of mapped) {
        stampedIds.add(photo.id);
        if (photo.latitude != null && photo.longitude != null) located.push(photo);
      }
      const stampedExhausted = snap.docs.length < max;
      if (located.length >= max || (stampedExhausted && galleryStampsBackfilled())) return located.slice(0, max);
    } catch (e) {
      Logger.e('Gallery server location query failed, falling back to scan', e);
    }
    // Merge legacy unstamped pins from the cached search index. On a cold
    // open (no index yet) the scan warms deferred (idle) instead of blocking
    // this open or competing with it for bandwidth; its hasLocation backfill
    // stamps legacy pins so the gap closes for the next open.
    this.expirePartialIndexIfStale();
    const index = this.searchIndex;
    if (!index) {
      // Cold open, stamps not converged: warm the index in the background so
      // legacy pins stamp for the next open instead of being pinned away as
      // a partial/empty result the page cannot retry (mapPhotos stays set).
      const startWarm = () => {
        if (this.searchIndex) return;
        const warm = (this.searchIndex ??= this.readAllPhotos());
        void warm
          .then((scanned) => {
            this.retainPartialIndex(warm);
            if (scanned.complete) void backfillGallerySearchStamps(scanned.photos);
          })
          .catch((e) => {
            // Evict identity-checked: a rejected warm cached forever would make
            // the first Try-again retry await a dead promise without rescanning.
            if (this.searchIndex === warm) { this.searchIndex = null; this.partialIndexAt = 0; }
            Logger.e('Gallery location background index warm failed', e);
          });
      };
      // Defer the 800-doc scan to idle time: starting it immediately competed
      // with the stamped query for bandwidth and billed a full read on every
      // cold Map open. The user already has pins on screen; the warm only
      // needs to finish before a second open/search needs it.
      if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
        window.requestIdleCallback(startWarm, { timeout: 10_000 });
      } else if (typeof window !== 'undefined') {
        // `window` narrows to never inside the else-if after the first check
        // consumes it — use the bare global instead.
        setTimeout(startWarm, 2_000);
      } else {
        startWarm();
      }
      if (located.length === 0) throw new Error('Gallery location query unavailable and no cached index');
      return located.slice(0, max);
    }
    let all: MemoryPhoto[];
    try {
      const scanned = await index;
      all = scanned.photos;
      this.retainPartialIndex(index);
      if (scanned.complete) void backfillGallerySearchStamps(all);
    } catch (e) {
      if (this.searchIndex === index) { this.searchIndex = null; this.partialIndexAt = 0; }
      // Stamped pins already in hand beat failing the whole Map open.
      if (located.length > 0) {
        Logger.e('Gallery location scan failed, returning stamped pins', e);
        return located.slice(0, max);
      }
      throw e;
    }
    // Merge, stamped first (they OFTEN include pins past the scan window),
    // deduped by id, newest first — exactly the Map's old ordering.
    const scanLocated = all.filter((p) => p.latitude != null && p.longitude != null);
    // Backfill the hasLocation stamp on legacy located docs (bounded: first
    // 100 per open) so the stamped query above converges and the 800-doc
    // scan stops firing once every located photo is stamped. Gallery
    // updates are couple-only in firestore.rules, so no rule change needed.
    // A failed backfill must never fail the Map open — log and move on.
    const unstamped = scanLocated.filter((p) => !stampedIds.has(p.id)).slice(0, 100);
    if (unstamped.length > 0) {
      try {
        const { db, fs } = await loadFirestore();
        const batch = fs.writeBatch(db);
        for (const p of unstamped) batch.update(fs.doc(db, COLLECTION, p.id), { hasLocation: true });
        await withGetTimeout(batch.commit(), 'gallery hasLocation backfill');
      } catch (e) {
        Logger.e('Gallery hasLocation backfill failed', e);
      }
    }
    const byId = new Map<string, MemoryPhoto>();
    for (const p of [...located, ...scanLocated]) if (!byId.has(p.id)) byId.set(p.id, p);
    return [...byId.values()]
      .sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime())
      .slice(0, max);
  }

  async getPhotosFromThisWeek(): Promise<MemoryPhoto[]> {
    if (AgentMode.demo) {
      return this.ensureDemo();
    }
    try {
      return await this.getPhotosFromThisWeekInner();
    } catch (e) {
      Logger.e('Gallery getPhotosFromThisWeek failed', e);
      throw e;
    }
  }

  private async getPhotosFromThisWeekInner(): Promise<MemoryPhoto[]> {
    const { db, fs } = await loadFirestore();
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const windowMonthDays = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(today.getTime() + (i - 3) * 86_400_000);
      return monthDay(d);
    });
    const col = fs.collection(db, COLLECTION);
    let snap = await withGetTimeout(
      // monthDay + uploadedAt has a composite index (firestore.indexes.json);
      // ordering keeps the newest 200 when the 7-day window matches >200 docs
      // across years instead of an arbitrary doc-ID subset.
      fs.getDocs(fs.query(col, fs.where('monthDay', 'in', windowMonthDays), fs.orderBy('uploadedAt', 'desc'), fs.limit(200))),
      'gallery this-week',
    );
    if (snap.empty) {
      snap = await withGetTimeout(
        fs.getDocs(fs.query(col, fs.orderBy('uploadedAt', 'desc'), fs.limit(200))),
        'gallery this-week fallback',
      );
    }
    return snap.docs
      .map(mapDoc)
      .filter((p) => {
        if (p.uploadedAt.getFullYear() === now.getFullYear()) return false;
        return Math.abs(anniversaryDayDiff(p.uploadedAt, today)) <= 3;
      })
      .sort((a, b) => b.uploadedAt.getTime() - a.uploadedAt.getTime());
  }

  async uploadPhoto(opts: {
    file: Blob;
    fileName: string;
    caption: string;
    uploadedBy: string;
    userId: string;
    tags?: string[];
    locationName?: string;
    latitude?: number;
    longitude?: number;
    takenAt?: Date;
    onProgress?: (progress: number) => void;
    /** Deterministic doc id: a retry after an ambiguous landing must not duplicate the photo. */
    clientId?: string;
  }): Promise<MemoryPhoto> {
    if (AgentMode.demo) return AgentFixtures.demoPhotos()[0];
    if (!opts.userId) throw new Error('Sign-in required before uploading.');
    const tags = opts.tags ?? [];
    // With a clientId the storage stem is deterministic per attempt, so a
    // retry re-uploads to the same paths and can never leave the landed doc
    // pointing at deleted objects while orphaning a fresh copy. Without one,
    // the timestamp stem keeps each call unique as before.
    const stem = opts.clientId ?? `${Date.now()}`;
    const base = `gallery/${opts.userId}/${stem}_${opts.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    // Pre-upload dup-check: if a previous attempt already landed its doc,
    // return it without uploading anything (no orphan objects, no re-bill).
    if (opts.clientId) {
      const { db, fs } = await loadFirestore();
      const existing = await withGetTimeout(
        fs.getDoc(fs.doc(db, COLLECTION, opts.clientId)),
        'gallery upload dup-check',
      );
      if (existing.exists()) {
        this.dropSearchIndex();
        return mapDoc(existing as QueryDocumentSnapshot<DocumentData>);
      }
    }
    const images = await prepareImages(opts.file);
    const uploaded: string[] = [];
    const total = images.full.size + (images.thumb?.size ?? 0);
    let sent = 0;
    const report = (inFlight: number) =>
      opts.onProgress?.(total > 0 ? Math.min(1, Math.max(0, (sent + inFlight) / total)) : 1);
    const put = async (path: string, blob: Blob) => {
      const { storage, mod } = await loadStorage();
      const fileRef = mod.ref(storage, path);
      // Resized blobs are always JPEG; the original-bytes fallback keeps its
      // real type (e.g. PNG/HEIC) instead of being mislabelled as JPEG.
      const contentType = blob.type.startsWith('image/') ? blob.type : 'image/jpeg';
      const task = mod.uploadBytesResumable(fileRef, blob, { contentType, cacheControl: 'public, max-age=31536000' });
      // Stall deadline (180s, re-armed on any progress), not an absolute cap:
      // a slow-but-progressing large photo on mobile data must survive past
      // 120s; a stuck or offline upload is still cancelled. Mirrors the
      // offline-media idle-timeout pattern.
      let timer: number | undefined;
      const armStall = () => {
        if (timer !== undefined) window.clearTimeout(timer);
        timer = window.setTimeout(() => {
          task.cancel();
          rejectStall(new Error('Upload stalled — check your connection and try again.'));
        }, 180_000);
      };
      let rejectStall: (e: Error) => void = () => {};
      const stall = new Promise<never>((_resolve, reject) => {
        rejectStall = reject;
        armStall();
      });
      const stop = task.on(
        'state_changed',
        (snap) => {
          armStall();
          report(snap.bytesTransferred);
        },
        () => {},
      );
      try {
        await Promise.race([task, stall]);
      } finally {
        if (timer !== undefined) window.clearTimeout(timer);
        stop();
      }
      const url = await mod.getDownloadURL(fileRef);
      uploaded.push(url);
      sent += blob.size;
      report(0);
      return url;
    };

    const imageUrl = await put(`${base}_full.jpg`, images.full);
    let thumbUrl: string | undefined;
    if (images.thumb) {
      try {
        thumbUrl = await put(`${base}_thumb.jpg`, images.thumb);
      } catch (e) {
        Logger.e('Thumbnail upload failed, grid falls back to full', e);
      }
    }

    const { db, fs } = await loadFirestore();
    const payload: Record<string, unknown> = {
      imageUrl,
      ...(thumbUrl != null ? { thumbUrl } : {}),
      caption: opts.caption,
      captionLower: opts.caption.toLowerCase(),
      uploadedBy: opts.uploadedBy,
      uploadedAt: fs.serverTimestamp(),
      tags,
      tagsLower: tags.map((t) => t.toLowerCase()),
      monthDay: monthDay(new Date()),
      ...(opts.latitude != null ? { latitude: opts.latitude } : {}),
      ...(opts.longitude != null ? { longitude: opts.longitude } : {}),
      hasLocation: opts.latitude != null && opts.longitude != null,
      ...(opts.locationName ? { locationName: opts.locationName } : {}),
      ...(opts.takenAt ? { takenAt: fs.Timestamp.fromDate(opts.takenAt) } : {}),
    };
    let refDoc;
    try {
      if (opts.clientId) {
        // Deterministic doc id. The pre-upload check above already returned
        // a landed doc; a concurrent first attempt could still race in
        // between, so re-check here and reuse (same deterministic storage
        // paths, so the landed doc's URLs are exactly these objects).
        const ref = fs.doc(db, COLLECTION, opts.clientId);
        const existing = await withGetTimeout(fs.getDoc(ref), 'gallery upload dup-check');
        if (existing.exists()) {
          this.searchIndex = null;
          this.partialIndexAt = 0;
          return mapDoc(existing as QueryDocumentSnapshot<DocumentData>);
        }
        await withGetTimeout(fs.setDoc(ref, payload), 'gallery upload doc');
        refDoc = ref;
      } else {
        refDoc = await withGetTimeout(fs.addDoc(fs.collection(db, COLLECTION), payload), 'gallery upload doc');
      }
    } catch (e) {
      // With a clientId, never delete on doc-write failure: the write may
      // have landed despite the error, and the landed doc points at these
      // (deterministic) objects. A retry reuses the same paths; a doc that
      // truly never landed leaves invisible orphans (no storage sweep runs —
      // the lesser evil vs. breaking a landed photo). Without a clientId
      // the doc id is unknowable, so clean up.
      if (!opts.clientId) {
        for (const url of uploaded) {
          try {
            await deleteStorageObject(url);
          } catch (err) {
            Logger.e(`Gallery: failed to clean uploaded file ${safeUrlPath(url)}`, err);
          }
        }
      }
      throw e;
    }
    // A cached fallback search index would miss this new photo until logout.
    this.dropSearchIndex();
    return {
      id: refDoc.id,
      imageUrl,
      thumbUrl: thumbUrl ?? '',
      caption: opts.caption,
      uploadedBy: opts.uploadedBy,
      uploadedAt: new Date(),
      tags,
      latitude: opts.latitude,
      longitude: opts.longitude,
      locationName: opts.locationName,
      takenAt: opts.takenAt,
    };
  }

  async deletePhoto(photo: MemoryPhoto): Promise<void> {
    if (AgentMode.demo) return;
    try {
      const { db, fs } = await loadFirestore();
      // Doc first, storage second: a failed doc delete must leave the photo
      // intact (the caller rolls back on throw), while orphaned storage
      // files are invisible (no sweep runs). Deleting storage first left a
      // live doc pointing at dead URLs on failure.
      await withGetTimeout(fs.deleteDoc(fs.doc(db, COLLECTION, photo.id)), 'gallery delete doc');
      for (const url of [...new Set([photo.imageUrl, ...(photo.thumbUrl ? [photo.thumbUrl] : [])])].filter((u) => u !== '')) {
        try {
          await deleteStorageObject(url);
        } catch (err) {
          Logger.e(`Gallery: failed to delete file ${safeUrlPath(url)} for photo ${photo.id}`, err);
        }
      }
      if (this.searchIndex) {
        const derived = this.searchIndex.then((scanned) => ({
          photos: scanned.photos.filter((p) => p.id !== photo.id),
          complete: scanned.complete,
        }));
        derived.catch(() => {
          if (this.searchIndex === derived) this.dropSearchIndex();
        });
        this.searchIndex = derived;
        this.searchIndexAt = 0;
      }
    } catch (e) {
      Logger.e(`Error deleting photo: ${photo.id}`, e);
      throw e;
    }
  }
}

export const galleryService = new GalleryService();
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    galleryService.clearCache();
  });
}

/** `getPhotosFromThisDay`: photos uploaded on today's date in earlier years (none in demo mode). */
export async function getPhotosFromThisDay(): Promise<MemoryPhoto[]> {
  if (AgentMode.demo) return [];
  const now = new Date();
  try {
    const { db, fs } = await loadFirestore();
    const col = fs.collection(db, COLLECTION);
    let snap = await withGetTimeout(
      fs.getDocs(fs.query(col, fs.where('monthDay', '==', monthDay(now)), fs.orderBy('uploadedAt', 'desc'), fs.limit(100))),
      'gallery on-this-day',
    );
    if (snap.empty) {
      // Fallback only for legacy docs without monthDay: newest-50 is a
      // bounded hint, not an exhaustive search.
      snap = await withGetTimeout(fs.getDocs(fs.query(col, fs.orderBy('uploadedAt', 'desc'), fs.limit(50))), 'gallery on-this-day fallback');
    }
    return snap.docs
      .map(mapDoc)
      .filter(
        (p) =>
          p.uploadedAt.getMonth() === now.getMonth() &&
          p.uploadedAt.getDate() === now.getDate() &&
          p.uploadedAt.getFullYear() !== now.getFullYear(),
      );
  } catch (e) {
    // Propagate: the only caller (On This Day) must distinguish failure
    // from a genuine empty result, or it overwrites its cache with [].
    Logger.e('Error getting on-this-day photos', e);
    throw e;
  }
}
