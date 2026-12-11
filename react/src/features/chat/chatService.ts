// Port of lib/features/chat/data/services/chat_service.dart + domain/models/chat_message.dart.
import type { DocumentData, QuerySnapshot } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { AgentFixtures, type ChatMessageFixture } from '../../core/agent/fixtures';
import { loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { isPermissionDeniedError, just, lazySource, parseTimestamp, snapshots, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';
import { monthDay } from '../../shared/utils/text';

export type ChatMessage = ChatMessageFixture & {
  clientId?: string;
  isOptimistic?: boolean;
  isFailed?: boolean;
};

function fromDoc(id: string, data: DocumentData): ChatMessage {
  return {
    id,
    ...(typeof data.clientId === 'string' && data.clientId ? { clientId: data.clientId } : {}),
    sender: String(data.sender ?? ''),
    senderUid: String(data.senderUid ?? ''),
    text: String(data.text ?? ''),
    timestamp: parseTimestamp(data.timestamp),
  };
}

class ChatService {
  /** getMessagesStream: the newest 50, oldest first. Agent mode shows the demo chat. */
  watchMessages(): Source<ChatMessage[]> {
    if (AgentMode.demo) return just(AgentFixtures.demoChatMessages());
    return lazySource(async () => {
      const { db, fs } = await loadFirestore();
      const q = fs.query(fs.collection(db, 'sanctuary_messages'), fs.orderBy('timestamp', 'desc'), fs.limit(50));
      return withFirestoreTimeout(
        snapshots<QuerySnapshot<DocumentData>, ChatMessage[]>(
          (next, error) => fs.onSnapshot(q, next, error),
          (s) => {
            const messages: ChatMessage[] = [];
            for (const d of s.docs) {
              try {
                messages.push(fromDoc(d.id, d.data()));
              } catch (e) {
                Logger.e(`Error parsing message document ${d.id}`, e);
              }
            }
            return messages.reverse();
          },
        ),
        { label: 'sanctuary-chat', idleMs: 240_000 },
      );
    });
  }

  /**
   * One page older than `before`, oldest first (mirrors the journal/gallery
   * cursor pattern). Without this the live newest-50 window was all Clair
   * could ever see — everything older sat in Firestore, unreachable.
   * Cursors on the boundary document snapshot (id tiebreak), not the bare
   * timestamp, so messages sharing the boundary millisecond aren't skipped.
   */
  async fetchOlderMessages(before: ChatMessage, max = 50): Promise<ChatMessage[]> {
    if (AgentMode.demo) {
      const bt = before.timestamp.getTime();
      return AgentFixtures.demoChatMessages()
        .filter((m) => m.timestamp.getTime() < bt || (m.timestamp.getTime() === bt && m.id < before.id))
        .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime() || (a.id < b.id ? 1 : -1))
        .slice(0, max)
        .reverse()
        .map((m) => ({ ...m }));
    }
    const { db, fs } = await loadFirestore();
    // Boundary read gets a short respecting budget, not the 25s floor: a
    // slow-but-valid boundary plus a slow page query stacks to ~50s of
    // spinner for one "load older" tap.
    const boundary = await withGetTimeout(
      fs.getDoc(fs.doc(db, 'sanctuary_messages', before.id)),
      'sanctuary older messages boundary',
      4000,
      true,
    );
    const base = fs.query(fs.collection(db, 'sanctuary_messages'), fs.orderBy('timestamp', 'desc'));
    // The boundary doc came from the live window moments ago and chat has no
    // delete path, so the timestamp fallback is unreachable in practice; it
    // only keeps a stale-id caller from crashing (same-ms ties aside).
    const q = boundary.exists()
      ? fs.query(base, fs.startAfter(boundary), fs.limit(max))
      : fs.query(base, fs.startAfter(fs.Timestamp.fromDate(before.timestamp)), fs.limit(max));
    const snap = await withGetTimeout(fs.getDocs(q), 'sanctuary older messages');
    const messages: ChatMessage[] = [];
    for (const d of snap.docs) {
      try {
        messages.push(fromDoc(d.id, d.data()));
      } catch (e) {
        Logger.e(`Error parsing older message document ${d.id}`, e);
      }
    }
    return messages.reverse();
  }

  async sendMessage(text: string, sender: string, senderUid: string, clientId?: string): Promise<void> {
    if (text.trim() === '') return;
    if (!senderUid || senderUid === 'anonymous') throw new Error('Sign-in required before sending.');
    if (AgentMode.demo) {
      Logger.i(`Agent session simulated chat send: ${text}`);
      return;
    }
    const { db, fs } = await loadFirestore();
    const payload = {
      ...(clientId ? { clientId } : {}),
      sender,
      senderUid,
      text: text.trim(),
      timestamp: fs.serverTimestamp(),
      monthDay: monthDay(new Date()),
    };
    // Deterministic doc id from clientId: a retry after an ambiguous failure
    // (first send landed, client still retries) must not create a permanent
    // duplicate. setDoc on an existing doc is an *update*, and the
    // sanctuary_messages update rule only allows text/updatedAt/editedAt/
    // edited — a fresh serverTimestamp would be permission-denied. So
    // pre-check: if the doc already exists, the first send landed; skip
    // the write and report success. Two truly simultaneous attempts can
    // both pass the check; the loser's setDoc then throws permission-denied —
    // re-check and treat as landed (the winner wrote the same doc).
    if (clientId) {
      const ref = fs.doc(db, 'sanctuary_messages', clientId);
      const existing = await withGetTimeout(fs.getDoc(ref), 'sanctuary send dup-check');
      if (existing.exists()) return;
      try {
        await withGetTimeout(fs.setDoc(ref, payload), 'sanctuary send');
      } catch (e) {
        if (!isPermissionDeniedError(e)) throw e;
        let landedExists = false;
        try {
          landedExists = (await withGetTimeout(fs.getDoc(ref), 'sanctuary send race-check')).exists();
        } catch {
          throw e; // keep the original error; a retry self-heals via the dup-check
        }
        if (!landedExists) throw e;
      }
    } else {
      await withGetTimeout(fs.addDoc(fs.collection(db, 'sanctuary_messages'), payload), 'sanctuary send');
    }
  }

  /** Messages sent on today's date in earlier years (On This Day). */
  async getMessagesFromThisDay(): Promise<ChatMessage[]> {
    if (AgentMode.demo) return [];
    const now = new Date();
    try {
      const { db, fs } = await loadFirestore();
      const col = fs.collection(db, 'sanctuary_messages');
      let snap = await withGetTimeout(
        fs.getDocs(fs.query(col, fs.where('monthDay', '==', monthDay(now)), fs.limit(100))),
        'chat on-this-day',
      );
      if (snap.empty) {
        // Fallback only for legacy docs without monthDay: the newest-50 scan
        // is a bounded hint, not an exhaustive search (On This Day runs once
        // per day, but every doc read lands on Clair's mobile data).
        snap = await withGetTimeout(fs.getDocs(fs.query(col, fs.orderBy('timestamp', 'desc'), fs.limit(50))), 'chat on-this-day fallback');
      }
      return snap.docs
        .map((d) => fromDoc(d.id, d.data()))
        .filter(
          (m) =>
            m.timestamp.getMonth() === now.getMonth() &&
            m.timestamp.getDate() === now.getDate() &&
            m.timestamp.getFullYear() !== now.getFullYear(),
        );
    } catch (e) {
      // Propagate: the only caller (On This Day) must distinguish failure
      // from a genuine empty result, or it overwrites its cache with [].
      Logger.e('Error getting on-this-day messages', e);
      throw e;
    }
  }
}

export const chatService = new ChatService();
