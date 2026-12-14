// Port of lib/features/canvas: doodle_stroke.dart, canvas_point_utils.dart
// and canvas_service.dart.
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  writeBatch,
  type DocumentData,
} from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { db } from '../../core/services/firebase';
import { Logger } from '../../core/system/logger';
import { just, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';

export type CanvasPoint = { x: number; y: number };

export const LEGACY_CANVAS_ASPECT_RATIO = 2.0;

export type DoodleStroke = {
  id: string;
  points: CanvasPoint[];
  color: string;
  strokeWidth: number;
  canvasAspectRatio: number;
  createdAt: Date | null;
  userId: string;
  text: string | null;
};

export const isTextAnnotation = (s: DoodleStroke) => s.text != null && s.text !== '';

function parsePoints(raw: unknown): CanvasPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: CanvasPoint[] = [];
  for (const p of raw) {
    if (p && typeof p === 'object') {
      const { x, y } = p as Record<string, unknown>;
      if (typeof x === 'number' && typeof y === 'number') out.push({ x, y });
    }
  }
  return out;
}

export function strokeFromMap(data: DocumentData, id: string): DoodleStroke {
  return {
    id,
    points: parsePoints(data.points),
    color: typeof data.color === 'string' ? data.color : '#FFC0CB',
    strokeWidth: typeof data.strokeWidth === 'number' ? data.strokeWidth : 3.0,
    canvasAspectRatio: typeof data.canvasAspectRatio === 'number' ? data.canvasAspectRatio : LEGACY_CANVAS_ASPECT_RATIO,
    createdAt: data.createdAt instanceof Timestamp ? data.createdAt.toDate() : null,
    userId: typeof data.userId === 'string' ? data.userId : '',
    text: typeof data.text === 'string' ? data.text : null,
  };
}

export const MAX_STROKE_POINTS = 1500;

/**
 * Decimate to at most MAX_STROKE_POINTS (keep first/last, stride the rest).
 * Firestore docs cap at 1 MiB; a long scribble through RDP at default
 * epsilon can still exceed it, and the save then failed with the stroke
 * already gone from the canvas. Each point is two small doubles, so
 * 1,500 points stays far under the limit while keeping the shape.
 */
export function capStrokePoints(points: CanvasPoint[], max = MAX_STROKE_POINTS): CanvasPoint[] {
  if (points.length <= max) return points;
  const out: CanvasPoint[] = [points[0]];
  const stride = Math.ceil((points.length - 2) / (max - 2));
  for (let i = stride; i < points.length - 1; i += stride) out.push(points[i]);
  out.push(points[points.length - 1]);
  return out;
}

function strokeToMap(s: DoodleStroke) {
  return {
    points: capStrokePoints(s.points),
    color: s.color,
    strokeWidth: s.strokeWidth,
    canvasAspectRatio: s.canvasAspectRatio,
    createdAt: s.createdAt ? Timestamp.fromDate(s.createdAt) : serverTimestamp(),
    userId: s.userId,
    ...(s.text != null ? { text: s.text } : {}),
  };
}

/** Where a stored (0..1) point lands in a viewport, letterboxed to the stroke's aspect ratio. */
export function mapCanvasPointToViewport(x: number, y: number, w: number, h: number, canvasAspectRatio: number) {
  const aspect = Number.isFinite(canvasAspectRatio) && canvasAspectRatio > 0 ? canvasAspectRatio : 2.0;
  const scale = Math.min(w / aspect, h);
  const cw = aspect * scale;
  const ch = scale;
  return { x: (w - cw) / 2 + x * cw, y: (h - ch) / 2 + y * ch };
}

function perpendicularDistanceSquared(p: CanvasPoint, a: CanvasPoint, b: CanvasPoint) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy);
  t = Math.min(1, Math.max(0, t));
  const nx = a.x + t * dx;
  const ny = a.y + t * dy;
  return (p.x - nx) ** 2 + (p.y - ny) ** 2;
}

/**
 * Ramer–Douglas–Peucker, as in canvas_point_utils.dart. Iterative with an
 * explicit stack: the old recursive form sliced both halves at every split,
 * so an unbalanced split (max deviation near an end) made depth approach the
 * point count — slow O(n²) slicing plus a stack-overflow risk on long
 * strokes. Results are identical; the keep-mask walks index ranges instead.
 */
export function simplifyCanvasPoints(points: CanvasPoint[], epsilon = 0.001): CanvasPoint[] {
  if (points.length <= 2) return points;
  const epsSq = epsilon * epsilon;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop()!;
    if (hi - lo < 2) continue;
    const a = points[lo]!;
    const b = points[hi]!;
    let index = -1;
    let maxDist = 0;
    for (let i = lo + 1; i < hi; i++) {
      const d = perpendicularDistanceSquared(points[i]!, a, b);
      if (d > maxDist) {
        index = i;
        maxDist = d;
      }
    }
    if (maxDist > epsSq && index > lo && index < hi) {
      keep[index] = 1;
      stack.push([lo, index], [index, hi]);
    }
  }
  const out: CanvasPoint[] = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]!);
  return out;
}

const STROKES = 'canvas_strokes';
const LIVE = 'live_canvas';
let demoStrokeSeq = 0;
// Opening Canvas maps/repaints this many full strokes, and every new stroke
// re-emits the whole window. 150 newest keeps the board instant on Clair's
// phone while staying far more than any session draws; older strokes stay
// in Firestore (clear/undo still reach them via session ids) instead of
// being streamed on every open.
export const MAX_STROKES = 150;

class CanvasService {
  getStrokesStream(): Source<DoodleStroke[]> {
    if (AgentMode.demo) return just([]);
    const subscribe: Source<DoodleStroke[]> = (l) => {
      let active = true;
      // One listener at the cap: Firestore bills the docs returned, not the
      // limit, so starting small and doubling only re-billed every snapshot.
      const unsub = onSnapshot(
        query(collection(db, STROKES), orderBy('createdAt', 'desc'), limit(MAX_STROKES)),
        (snap) => {
          if (active) l.data(snap.docs.map((d) => strokeFromMap(d.data(), d.id)).reverse());
        },
        (e) => {
          if (active) l.error?.(e);
        },
      );
      return () => {
        active = false;
        unsub();
      };
    };
    return withFirestoreTimeout(subscribe, { label: 'canvas-strokes', idleMs: 240_000, resubscribe: () => subscribe });
  }

  async saveStroke(stroke: DoodleStroke): Promise<DoodleStroke> {
    if (AgentMode.demo) {
      demoStrokeSeq += 1;
      return { ...stroke, id: `demo-stroke-${demoStrokeSeq}` };
    }
    try {
      // Bounded + idempotent: a bare addDoc can hang until reconnect on
      // flaky/offline data (the promise holds the caller's state — text
      // never appears, redo looks lost). withGetTimeout races the write so
      // an overdue one rejects and the UI can tell Clair. The timeout does
      // not cancel the queued write, so it may still land on reconnect;
      // writing to a client-chosen doc id (the stroke's own id on redo, a
      // fresh generated id otherwise) makes a retry overwrite the same doc
      // instead of duplicating the stroke.
      const id = stroke.id || doc(collection(db, STROKES)).id;
      await withGetTimeout(setDoc(doc(db, STROKES, id), strokeToMap(stroke)), 'canvas saveStroke');
      return { ...stroke, id };
    } catch (e) {
      Logger.e('Canvas saveStroke failed', e);
      throw e;
    }
  }

  async deleteStroke(id: string): Promise<void> {
    if (AgentMode.demo) return;
    try {
      // Bounded like saveStroke: an unbounded deleteDoc held pending offline
      // would wedge undo (the caller holds its in-flight guard across this).
      await withGetTimeout(deleteDoc(doc(db, STROKES, id)), 'canvas deleteStroke');
    } catch (e) {
      Logger.e('Canvas deleteStroke failed', e);
      throw e;
    }
  }

  async updateActiveStroke(userId: string, stroke: DoodleStroke): Promise<void> {
    if (AgentMode.demo) return;
    try {
      // Bounded so a stalled offline write cannot wedge the live-stroke loop.
      await withGetTimeout(setDoc(doc(db, LIVE, userId), strokeToMap(stroke)), 'canvas updateActiveStroke', 15_000, true);
    } catch (e) {
      Logger.e('Canvas updateActiveStroke failed', e);
      throw e;
    }
  }

  async clearActiveStroke(userId: string): Promise<void> {
    if (AgentMode.demo) return;
    try {
      await withGetTimeout(deleteDoc(doc(db, LIVE, userId)), 'canvas clearActiveStroke', 15_000, true);
    } catch (e) {
      Logger.e('Canvas clearActiveStroke failed', e);
      throw e;
    }
  }

  getLiveStrokesStream(): Source<DoodleStroke[]> {
    if (AgentMode.demo) return just([]);
    const src: Source<DoodleStroke[]> = (l) =>
      onSnapshot(
        query(collection(db, LIVE), limit(50)),
        (snap) => l.data(snap.docs.map((d) => strokeFromMap(d.data(), d.id))),
        (e) => l.error?.(e),
      );
    return withFirestoreTimeout(src, { label: 'canvas-live', idleMs: 240_000 });
  }

  async clearAllStrokes(): Promise<void> {
    if (AgentMode.demo) return;
    try {
      await this.deleteCollectionChunked(STROKES, 'canvas clear strokes');
      await this.deleteCollectionChunked(LIVE, 'canvas clear live');
    } catch (e) {
      Logger.e('Canvas clearAllStrokes failed', e);
      throw e;
    }
  }

  private async deleteCollectionChunked(name: string, label: string) {
    for (;;) {
      // ci:dynamic-collection canvas_strokes/live_canvas (STROKES/LIVE consts at the two call sites)
      const snap = await withGetTimeout(getDocs(query(collection(db, name), limit(500))), label);
      if (snap.empty) break;
      const batch = writeBatch(db);
      for (const d of snap.docs) batch.delete(d.ref);
      // Deadline-bounded like the other canvas writes: an unbounded commit
      // hung an offline clear forever. Deletes are idempotent if the batch
      // lands after the timeout.
      await withGetTimeout(batch.commit(), 'canvas clear batch', 15_000, true);
      if (snap.docs.length < 500) break;
    }
  }
}

export const canvasService = new CanvasService();
