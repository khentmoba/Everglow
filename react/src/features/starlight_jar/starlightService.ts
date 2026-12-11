// Port of lib/features/starlight_jar/data/services/starlight_service.dart and
// domain/models/star_note.dart.
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
  type DocumentData,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { AgentFixtures, type StarNoteFixture } from '../../core/agent/fixtures';
import { db } from '../../core/services/firebase';
import { Logger } from '../../core/system/logger';
import { isPermissionDeniedError, just, parseTimestamp, snapshots, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';
import { monthDay } from '../../shared/utils/text';

export type StarNote = StarNoteFixture & { clientId?: string };

export const STAR_CATEGORIES = ['gratitude', 'memory', 'love', 'dream', 'milestone', 'surprise'] as const;

export const STAR_CATEGORY_INFO: Record<string, [emoji: string, label: string]> = {
  gratitude: ['🙏', 'Gratitude'],
  memory: ['📸', 'Memory'],
  love: ['💕', 'Love'],
  dream: ['🌙', 'Dream'],
  milestone: ['🎉', 'Milestone'],
  surprise: ['✨', 'Surprise'],
};

const COLLECTION = 'starlight_jar';

function fromDoc(d: QueryDocumentSnapshot<DocumentData>): StarNote {
  const data = d.data();
  return {
    id: d.id,
    clientId: typeof data.clientId === 'string' ? data.clientId : undefined,
    content: String(data.content ?? ''),
    author: String(data.author ?? ''),
    timestamp: parseTimestamp(data.timestamp),
    category: String(data.category ?? 'gratitude'),
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
  };
}

const demo = () => AgentMode.demo;

export const starlightService = {
  getStarNotes(): Source<StarNote[]> {
    if (demo()) return just(AgentFixtures.demoStars());
    const q = query(collection(db, COLLECTION), orderBy('timestamp', 'desc'), limit(40));
    return withFirestoreTimeout(
      snapshots<QuerySnapshot<DocumentData>, StarNote[]>(
        (next, error) => onSnapshot(q, next, error),
        (s) => s.docs.map(fromDoc),
      ),
      { label: 'starlight-jar', idleMs: 240_000 },
    );
  },

  /** Flutter ignores writes in agent mode; the jar keeps the dropped star on screen itself. */
  async addStar(content: string, author: string, category = 'gratitude', tags: string[] = [], clientId?: string): Promise<void> {
    if (content.trim() === '') return;
    if (AgentMode.isActive.value) return;
    try {
      const payload = {
        content: content.trim(),
        author: author.toLowerCase(),
        timestamp: serverTimestamp(),
        category,
        tags,
        monthDay: monthDay(new Date()),
        // Stored so the widget can match its optimistic entry by identity
        // (clientId), not by content counts — dropping a star whose text
        // matches an existing one must not vanish into the old copy.
        ...(clientId ? { clientId } : {}),
      };
      // Deterministic id + exists-check (global-chat pattern): a 25s timeout
      // after a slow-but-landing write surfaces as failure, and a retry must
      // not double-drop the star. The check is load-bearing: starlight
      // updates are restricted to content/updatedAt/opened/openedAt, so a
      // setDoc on an existing doc would be permission-denied. Two truly
      // simultaneous attempts can both pass the check; the loser's setDoc is
      // then an update and throws permission-denied — re-check and treat as
      // landed (the winner wrote the same deterministic doc).
      if (clientId) {
        const ref = doc(db, COLLECTION, clientId);
        const existing = await withGetTimeout(getDoc(ref), 'starlight add dup-check');
        if (!existing.exists()) {
          try {
            await withGetTimeout(setDoc(ref, payload), 'starlight add');
          } catch (e) {
            if (!isPermissionDeniedError(e)) throw e;
            let landedExists = false;
            try {
              landedExists = (await withGetTimeout(getDoc(ref), 'starlight add race-check')).exists();
            } catch {
              throw e; // keep the original error; a retry self-heals via the dup-check
            }
            if (!landedExists) throw e;
          }
        }
      } else {
        await withGetTimeout(setDoc(doc(db, COLLECTION, `star_${Date.now()}`), payload), 'starlight add');
      }
      Logger.i('Dropped star into jar successfully');
    } catch (e) {
      Logger.e('Error adding star', e);
      throw e;
    }
  },

  async getRandomStarNote(notes?: StarNote[]): Promise<StarNote | null> {
    if (demo()) return AgentFixtures.demoStars()[0];
    if (notes && notes.length > 0) {
      return notes[Math.floor(Math.random() * notes.length)];
    }
    try {
      const snapshot = await withGetTimeout(
        getDocs(query(collection(db, COLLECTION), orderBy('timestamp', 'desc'), limit(20))),
        'starlight random star',
      );
      if (snapshot.empty) return null;
      return fromDoc(snapshot.docs[Math.floor(Math.random() * snapshot.docs.length)]);
    } catch (e) {
      Logger.e('Error getting random star', e);
      return null;
    }
  },

  async getStarsFromThisDay(): Promise<StarNote[]> {
    if (demo()) return AgentFixtures.demoStars();
    const now = new Date();
    try {
      let snapshot = await withGetTimeout(
        getDocs(query(collection(db, COLLECTION), where('monthDay', '==', monthDay(now)), limit(100))),
        'starlight on-this-day',
      );
      if (snapshot.empty) {
        snapshot = await withGetTimeout(
          getDocs(query(collection(db, COLLECTION), orderBy('timestamp', 'desc'), limit(50))),
          'starlight on-this-day fallback',
        );
      }
      return snapshot.docs
        .map(fromDoc)
        .filter(
          (n) =>
            n.timestamp.getMonth() === now.getMonth() &&
            n.timestamp.getDate() === now.getDate() &&
            n.timestamp.getFullYear() !== now.getFullYear(),
        );
    } catch (e) {
      // Rethrow so callers keep their last good snapshot instead of caching a
      // failure as "genuinely empty today" (same pattern as chat/gallery).
      Logger.e('Error getting on-this-day stars', e);
      throw e;
    }
  },
};
