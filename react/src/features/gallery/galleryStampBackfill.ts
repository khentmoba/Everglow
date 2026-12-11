// Legacy-doc stamp backfill for the gallery fallback scan.
//
// Moved out of galleryService.ts (already over the 700-line lint limit) so
// the backfill logic stays in one small module. Same bounds as the
// hasLocation backfill in getPhotosWithLocation.
import type { DocumentData } from 'firebase/firestore';
import { loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { withGetTimeout } from '../../core/utils/liveSource';
import type { MemoryPhoto } from './galleryService';

const COLLECTION = 'gallery';

let stampBackfillStarted = false;

if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    stampBackfillStarted = false;
  });
}

/** Which search/location stamps a raw gallery doc already carries. */
export function stampFlags(data: DocumentData): { captionLower: boolean; tagsLower: boolean; hasLocation: boolean } {
  return {
    captionLower: typeof data.captionLower === 'string',
    tagsLower: Array.isArray(data.tagsLower),
    hasLocation: data.hasLocation === true,
  };
}

/**
 * Backfills `captionLower` / `tagsLower` / `hasLocation` on legacy docs the
 * fallback scan just read, so the bounded server prefix/tag search starts
 * hitting and the 2,000-doc scan stops firing once stamps converge.
 * Bounded to the first 100 unstamped docs per session; a failed backfill
 * never fails the search that triggered it.
 */
export async function backfillGallerySearchStamps(photos: MemoryPhoto[]): Promise<void> {
  if (stampBackfillStarted) return;
  try {
    const { db, fs } = await loadFirestore();
    const batch = fs.writeBatch(db);
    let staged = 0;
    for (const p of photos) {
      if (staged >= 100) break;
      const patch: Record<string, unknown> = {};
      // Only stamp fields the doc is actually missing (see stampFlags).
      // New uploads already write all three, and the scan is newest-first,
      // so staging without this check burns the 100-write budget on
      // already-stamped docs and legacy docs at the tail never converge.
      if (p.caption && p.stamps?.captionLower !== true) patch.captionLower = p.caption.toLowerCase();
      if (p.tags.length > 0 && p.stamps?.tagsLower !== true) patch.tagsLower = p.tags.map((t) => t.toLowerCase());
      if (p.latitude != null && p.longitude != null && p.stamps?.hasLocation !== true) patch.hasLocation = true;
      if (Object.keys(patch).length === 0) continue;
      batch.update(fs.doc(db, COLLECTION, p.id), patch);
      staged++;
    }
    if (staged === 0) {
      stampBackfillStarted = true;
      return;
    }
    await withGetTimeout(batch.commit(), 'gallery search stamp backfill');
    // Latch only after a committed batch: a failed first attempt must not
    // burn the session's one shot before any doc got stamped.
    stampBackfillStarted = true;
  } catch (e) {
    Logger.e('Gallery search stamp backfill failed', e);
  }
}
