import type { DocumentData, QuerySnapshot, Timestamp } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { loadFirestore } from '../../core/services/firebaseApp';
import { Changes, isPermissionDeniedError, lazySource, snapshots, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';

export interface GlobalChatMessage {
  id: string;
  senderUid: string;
  senderName: string;
  text: string;
  createdAt: Date;
}

const now = Date.now();
let demoMessages: GlobalChatMessage[] = [
  {
    id: 'gc_1',
    senderUid: 'demo_khent',
    senderName: 'khentsgdz',
    text: 'Welcome to Everglow Global Chat! Drop movie recs or start a Watch Party anytime.',
    createdAt: new Date(now - 35 * 60_000),
  },
  {
    id: 'gc_2',
    senderUid: 'demo_octagram',
    senderName: 'octagram',
    text: 'Anyone up for an anime watch party later tonight?',
    createdAt: new Date(now - 18 * 60_000),
  },
  {
    id: 'gc_3',
    senderUid: 'demo_breyan',
    senderName: 'breyan',
    text: 'Count me in! Let us pick something on the Everglow server.',
    createdAt: new Date(now - 7 * 60_000),
  },
];

const demoChanges = new Changes<GlobalChatMessage[]>(() => [...demoMessages]);

export function watchGlobalChat(max = 100): Source<GlobalChatMessage[]> {
  if (AgentMode.demo) {
    return demoChanges.source;
  }
  return lazySource(async () => {
    const { db, fs } = await loadFirestore();
    const q = fs.query(fs.collection(db, 'global_chat_messages'), fs.orderBy('createdAt', 'desc'), fs.limit(max));
    return withFirestoreTimeout(
      snapshots<QuerySnapshot<DocumentData>, GlobalChatMessage[]>(
        (next, error) => fs.onSnapshot(q, next, error),
        (snap) =>
          snap.docs
            .map((d) => {
              const data = d.data();
              const ts = data.createdAt as Timestamp | undefined;
              return {
                id: d.id,
                senderUid: String(data.senderUid ?? ''),
                senderName: String(data.senderName ?? 'member'),
                text: String(data.text ?? ''),
                createdAt: ts && typeof ts.toDate === 'function' ? ts.toDate() : new Date(),
              };
            })
            .reverse(),
      ),
      { label: 'global-chat', idleMs: 240_000 },
    );
  });
}

export async function sendGlobalChatMessage(opts: {
  senderUid: string;
  senderName: string;
  text: string;
  /** Deterministic doc id: a retry after an ambiguous failure (first send landed, client saw timeout) must not duplicate. */
  clientId?: string;
}): Promise<void> {
  const clean = opts.text.trim();
  if (!clean) return;
  if (!opts.senderUid || !opts.senderName) throw new Error('Sign-in required before sending.');
  if (clean.length > 2000) {
    throw new Error('Message is too long (max 2000 characters).');
  }
  if (AgentMode.demo) {
    demoMessages = [
      ...demoMessages,
      {
        id: `gc_${Date.now()}`,
        senderUid: opts.senderUid,
        senderName: opts.senderName,
        text: clean,
        createdAt: new Date(),
      },
    ];
    demoChanges.emit();
    return;
  }
  const { db, fs } = await loadFirestore();
  const payload = {
    senderUid: opts.senderUid,
    senderName: opts.senderName,
    text: clean,
    createdAt: fs.serverTimestamp(),
  };
  if (opts.clientId) {
    const ref = fs.doc(db, 'global_chat_messages', opts.clientId);
    const existing = await withGetTimeout(fs.getDoc(ref), 'global chat send dup-check');
    if (existing.exists()) return;
    try {
      await withGetTimeout(fs.setDoc(ref, payload), 'global chat send');
    } catch (e) {
      if (!isPermissionDeniedError(e)) throw e;
      let landedExists = false;
      try {
        landedExists = (await withGetTimeout(fs.getDoc(ref), 'global chat send race-check')).exists();
      } catch {
        throw e;
      }
      if (!landedExists) throw e;
    }
  } else {
    await withGetTimeout(fs.setDoc(fs.doc(db, 'global_chat_messages', `${opts.senderUid}_${Date.now()}`), payload), 'global chat send');
  }
}

export async function deleteGlobalChatMessage(messageId: string): Promise<void> {
  if (!messageId) return;
  if (AgentMode.demo) {
    demoMessages = demoMessages.filter((m) => m.id !== messageId);
    demoChanges.emit();
    return;
  }
  const { db, fs } = await loadFirestore();
  await withGetTimeout(fs.deleteDoc(fs.doc(db, 'global_chat_messages', messageId)), 'global chat delete');
}
