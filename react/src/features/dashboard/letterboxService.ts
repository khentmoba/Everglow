// Port of lib/features/dashboard/data/services/letterbox_service.dart + HiddenNote.
import type { DocumentData, DocumentSnapshot, QuerySnapshot, Timestamp } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { AgentFixtures, type HiddenNoteFixture } from '../../core/agent/fixtures';
import { loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { Prefs } from '../../core/system/prefs';
import { just, lazySource, snapshots, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';

export type HiddenNote = HiddenNoteFixture;

export const isNoteUnlocked = (n: HiddenNote) => Date.now() >= n.unlockDate.getTime();

const CACHE_KEY = 'letterbox_notes_cache_v1';

class LetterboxService {
  cachedNotes: HiddenNote[] = [];
  // Length of the persisted cache. A small preview must not shrink it;
  // a full-window emission (limit >= persisted length) may, which is how
  // server-side deletions reach the disk cache and the unread badge.
  private diskCacheLength = 0;

  constructor() {
    const raw = Prefs.get(CACHE_KEY);
    if (raw) {
      try {
        const list = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Array<{
          id: string;
          title: string;
          content: string;
          unlockDate: string;
          isRead: boolean;
        }>;
        this.cachedNotes = list.map((n) => ({ ...n, unlockDate: new Date(n.unlockDate) }));
        this.diskCacheLength = this.cachedNotes.length;
      } catch {
        // ignore corrupt cache
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('everglow:logout', () => {
        this.cachedNotes = [];
        this.diskCacheLength = 0;
        this.pendingCacheNotes = null;
        if (this.cacheWriteHandle != null) {
          const w = window as Window & {
            cancelIdleCallback?: (id: number) => void;
          };
          if (typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(this.cacheWriteHandle);
          else window.clearTimeout(this.cacheWriteHandle);
          this.cacheWriteHandle = null;
        }
      });
      window.addEventListener('pagehide', () => {
        if (this.cacheWriteHandle != null) this.flushCacheWrite();
      });
    }
  }

  // Disk writes are coalesced to idle time: a full-window emission can carry
  // 200 letters, and stringifying + writing that synchronously inside the
  // Firestore callback janks the main thread and burns quota on every edit.
  // The notes are captured at save time: reading this.cachedNotes at flush
  // time could persist a small-preview emission that landed meanwhile and
  // shrink the 200-note cache to 10.
  private cacheWriteHandle: number | null = null;
  private pendingCacheNotes: HiddenNote[] | null = null;

  private scheduleCacheWrite() {
    if (this.cacheWriteHandle != null) return;
    const w = typeof window !== 'undefined'
      ? (window as Window & {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
          cancelIdleCallback?: (id: number) => void;
        })
      : null;
    if (w && typeof w.requestIdleCallback === 'function') {
      this.cacheWriteHandle = w.requestIdleCallback(() => this.flushCacheWrite(), { timeout: 1200 });
    } else {
      this.cacheWriteHandle = globalThis.setTimeout(() => this.flushCacheWrite(), 300);
    }
  }

  private flushCacheWrite() {
    if (this.cacheWriteHandle != null) {
      const w = window as Window & { cancelIdleCallback?: (id: number) => void };
      if (typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(this.cacheWriteHandle);
      else window.clearTimeout(this.cacheWriteHandle);
      this.cacheWriteHandle = null;
    }
    if (this.pendingCacheNotes == null) return;
    const notes = this.pendingCacheNotes;
    this.pendingCacheNotes = null;
    try {
      Prefs.set(CACHE_KEY, notes.map((n) => ({ ...n, unlockDate: n.unlockDate.toISOString() })));
    } catch (e) {
      // A corrupt cached unlockDate must not escape uncaught from the
      // idle/pagehide callback (the old saveCache swallowed this).
      Logger.w(`Letterbox: disk cache write failed: ${String(e)}`);
    }
  }

  private saveCache(notes: HiddenNote[]) {
    this.cachedNotes = notes;
    this.diskCacheLength = notes.length;
    this.pendingCacheNotes = notes;
    this.scheduleCacheWrite();
  }

  notesPreview(max = 10): Source<HiddenNote[]> {
    if (AgentMode.demo) {
      const notes = AgentFixtures.demoNotes();
      this.cachedNotes = notes;
      return just(notes);
    }
    return lazySource(async () => {
      const { db, fs } = await loadFirestore();
      const q = fs.query(fs.collection(db, 'notes'), fs.orderBy('unlockDate', 'asc'), fs.limit(max));
      return withFirestoreTimeout(
        snapshots<QuerySnapshot<DocumentData>, HiddenNote[]>(
          (next, error) => fs.onSnapshot(q, next, error),
          (s) => {
            const out: HiddenNote[] = s.docs.map((d) => {
              const data = d.data();
              return {
                id: d.id,
                title: String(data.title ?? ''),
                content: String(data.content ?? ''),
                unlockDate: (data.unlockDate as Timestamp | undefined)?.toDate() ?? new Date(),
                isRead: Boolean(data.isRead),
              };
            });
            // Deleted notes must leave the badge: a full-window emission
            // (this query's limit covers the whole persisted cache) always
            // replaces the disk cache, deletions included. A small preview
            // (dashboard, limit 10) never shrinks the 200-note disk cache
            // written by notesAll. In-memory state always updates.
            const fullWindow = max >= this.diskCacheLength;
            if (fullWindow) {
              this.saveCache(out);
            } else {
              this.cachedNotes = out;
            }
            return out;
          },
        ),
        { label: 'letterbox-notes-preview', idleMs: 240_000 },
      );
    });
  }

  notesAll(): Source<HiddenNote[]> {
    return this.notesPreview(200);
  }

  /**
   * Unread, unlocked count for the dashboard badge. The 10-note preview
   * (oldest first) undercounts once more than 10 letters are unread, so the
   * badge reads this dedicated query instead: unread only, unlocked only.
   * The count comes from the server-side count() aggregation, not from
   * counting a limited snapshot's docs, so it stays exact past any limit.
   */
  unreadCount(): Source<number> {
    if (AgentMode.demo) {
      const n = AgentFixtures.demoNotes().filter((x) => isNoteUnlocked(x) && !x.isRead).length;
      return just(n);
    }
    return lazySource(async () => {
      const { db, fs } = await loadFirestore();
      // The raw source constructs the query at subscribe time: a once-built
      // query froze "now" at subscribe time, so letters unlocking while the
      // dashboard stayed open never raised the badge until remount. The
      // wrapper's resubscribe rebuilds this raw source per re-attach (never
      // nesting another timeout layer).
      const raw = (): Source<number> => (listener) => {
        let cancelled = false;
        let timer = 0;
        const emitCount = async () => {
          try {
            const snap = await withGetTimeout(
              fs.getCountFromServer(
                fs.query(
                  fs.collection(db, 'notes'),
                  fs.where('isRead', '==', false),
                  fs.where('unlockDate', '<=', fs.Timestamp.fromDate(new Date())),
                ),
              ),
              'letterbox unread count',
            );
            if (!cancelled) listener.data(snap.data().count);
          } catch (e) {
            if (!cancelled) listener.error?.(e);
          }
        };
        // Guard the initial emit too: the wrapper re-attaches on its idle
        // watchdog regardless of visibility, and the visibilitychange
        // handler below covers the refresh-on-return case.
        if (document.visibilityState === 'visible') void emitCount();
        // Refresh on a slow cadence so the badge does not need a snapshot
        // subscription (which would download every matching doc just to
        // count them). The wrapper's idle re-attach also rebuilds this
        // source with a fresh "now", so unlocks surface within the idle
        // window as well. A hidden tab stops the interval entirely
        // (CODING_STANDARDS: pause background work when hidden) and
        // re-counts on visibility return; a resubscribe while hidden
        // starts muted and the next visibilitychange starts ticking.
        const tick = () => {
          if (document.visibilityState === 'visible') void emitCount();
        };
        const startTicking = () => {
          if (!timer && document.visibilityState === 'visible') {
            // 5 min cadence: a 60s aggregation poll bills ~1,440 count reads
            // per open-tab-day for a badge that only moves on unlock/read;
            // visibility-return refresh is immediate, so nothing feels stale.
            timer = window.setInterval(tick, 300_000);
          }
        };
        const stopTicking = () => {
          window.clearInterval(timer);
          timer = 0;
        };
        const onVisibility = () => {
          if (document.visibilityState === 'visible') {
            void emitCount();
            startTicking();
          } else {
            stopTicking();
          }
        };
        startTicking();
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
          cancelled = true;
          stopTicking();
          document.removeEventListener('visibilitychange', onVisibility);
        };
      };
      return withFirestoreTimeout(raw(), { label: 'letterbox-unread-count', idleMs: 240_000, resubscribe: raw });
    });
  }

  /**
   * One page of notes after the last loaded one (the archive's "load more"
   * past the live first 200). Pages from the last doc snapshot, not its
   * timestamp: letters share exact unlockDates (saved at 09:00), so a
   * timestamp cursor would silently skip same-day letters at a boundary.
   */
  async fetchNotesAfter(afterId: string, after: Date, limit = 200): Promise<HiddenNote[]> {
    if (AgentMode.isActive.value) return [];
    const { db, fs } = await loadFirestore();
    // The boundary doc must be fetched: a timestamp fallback silently skips
    // every letter sharing this timestamp at the boundary (saved 09:00), and
    // the archive hides the gap for the whole session. Throw instead — the
    // caller already shows a Retry snackbar. A deleted boundary doc falls
    // back to the newest doc at or before its timestamp (desc + limit 1),
    // still a snapshot cursor, never a bare timestamp.
    const boundary = await withGetTimeout(fs.getDoc(fs.doc(db, 'notes', afterId)), 'letterbox cursor');
    let cursor: DocumentSnapshot<DocumentData>;
    if (boundary.exists()) {
      cursor = boundary;
    } else {
      const before = await withGetTimeout(
        fs.getDocs(
          fs.query(
            fs.collection(db, 'notes'),
            fs.where('unlockDate', '<=', fs.Timestamp.fromDate(after)),
            fs.orderBy('unlockDate', 'desc'),
            fs.limit(1),
          ),
        ),
        'letterbox cursor boundary',
      );
      if (before.empty) throw new Error('Letterbox cursor boundary not found');
      cursor = before.docs[0];
    }
    const q = fs.query(fs.collection(db, 'notes'), fs.orderBy('unlockDate', 'asc'), fs.startAfter(cursor), fs.limit(limit));
    const snap = await withGetTimeout(fs.getDocs(q), 'letterbox older notes');
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        title: String(data.title ?? ''),
        content: String(data.content ?? ''),
        unlockDate: (data.unlockDate as Timestamp | undefined)?.toDate() ?? new Date(),
        isRead: Boolean(data.isRead),
      };
    });
  }

  /** Seeds one sample note when the letterbox is empty (cache, disk and server all checked). */
  async ensureSeeded(): Promise<void> {
    if (AgentMode.isActive.value) return;
    try {
      if (this.cachedNotes.length > 0) return;
      await new Promise((r) => setTimeout(r, 4000));
      if (this.cachedNotes.length > 0) return;
      const { db, fs } = await loadFirestore();
      const existing = await withGetTimeout(fs.getDocs(fs.query(fs.collection(db, 'notes'), fs.limit(1))), 'letterbox seed check');
      if (!existing.empty) return;
      // Deterministic id: two racing seeders write the same doc, not duplicates.
      await fs.setDoc(fs.doc(db, 'notes', 'seed-my-favorite-number'), {
        title: 'My Favorite Number',
        content: '1111',
        unlockDate: fs.Timestamp.fromDate(new Date()),
        isRead: false,
      });
      Logger.i('Letterbox: seeded initial sample note');
    } catch (e) {
      Logger.e('Letterbox ensureSeeded failed (likely permission)', e);
    }
  }

  async markAsRead(noteId: string): Promise<void> {
    if (AgentMode.isActive.value) {
      if (this.cachedNotes.length > 0) {
        this.saveCache(this.cachedNotes.map((n) => (n.id === noteId ? { ...n, isRead: true } : n)));
      }
      return;
    }
    // Server first, disk second: writing the cache before updateDoc left
    // disk saying "read" after a failed write until the next full emission.
    // Read cachedNotes after the await: a snapshot emission landing during
    // the write must not be rolled back by a stale pre-write snapshot.
    // Bounded + rethrown: a swallowed failure left the letter badged NEW/
    // unread forever with no signal; callers show a snackbar and only patch
    // local state on success. The write may still land after a timeout —
    // marking read is idempotent, so a retry is safe.
    const { db, fs } = await loadFirestore();
    try {
      await withGetTimeout(fs.updateDoc(fs.doc(db, 'notes', noteId), { isRead: true }), 'letterbox mark read', 15_000, true);
    } catch (e) {
      Logger.e(`Error marking note ${noteId} as read`, e);
      throw e;
    }
    const current = this.cachedNotes;
    if (current.length > 0) {
      this.saveCache(current.map((n) => (n.id === noteId ? { ...n, isRead: true } : n)));
    }
  }
}

export const letterboxService = new LetterboxService();
