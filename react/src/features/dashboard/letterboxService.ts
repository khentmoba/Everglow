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
    const raw = Prefs.getString(CACHE_KEY);
    if (raw) {
      try {
        const list = JSON.parse(raw) as Array<{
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
      });
    }
  }

  private saveCache(notes: HiddenNote[]) {
    this.cachedNotes = notes;
    this.diskCacheLength = notes.length;
    try {
      Prefs.set(CACHE_KEY, JSON.stringify(notes.map((n) => ({ ...n, unlockDate: n.unlockDate.toISOString() }))));
    } catch {
      // ignore
    }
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
        { label: 'letterbox-notes-preview' },
      );
    });
  }

  notesAll(): Source<HiddenNote[]> {
    return this.notesPreview(200);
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
    let cursor: DocumentSnapshot<DocumentData> | Timestamp = fs.Timestamp.fromDate(after);
    try {
      const snap = await withGetTimeout(fs.getDoc(fs.doc(db, 'notes', afterId)), 'letterbox cursor');
      if (snap.exists()) cursor = snap;
    } catch {
      // Fall back to the timestamp cursor below.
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
    if (this.cachedNotes.length > 0) {
      this.saveCache(this.cachedNotes.map((n) => (n.id === noteId ? { ...n, isRead: true } : n)));
    }
    if (AgentMode.isActive.value) return;
    try {
      const { db, fs } = await loadFirestore();
      await fs.updateDoc(fs.doc(db, 'notes', noteId), { isRead: true });
    } catch (e) {
      Logger.e(`Error marking note ${noteId} as read`, e);
    }
  }
}

export const letterboxService = new LetterboxService();
