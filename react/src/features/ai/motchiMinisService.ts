// Port of lib/features/ai/data/services/motchi_minis_service.dart and domain/models/mini_game.dart.
import type { QuerySnapshot } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { just, lazySource, parseTimestampOrNull as parseTimestamp, snapshots, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';

export type MiniGame = { id: string; title: string; html: string; createdBy: string; createdAt: Date | null };

const SHELF_LIMIT = 50;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

export const motchiMinisService = {
  watchMinis(): Source<MiniGame[]> {
    if (AgentMode.demo) return just([]);
    return lazySource(() =>
      loadFirestore().then(({ db, fs }) =>
        withFirestoreTimeout(
          snapshots<QuerySnapshot, MiniGame[]>(
            (next, error) =>
              fs.onSnapshot(fs.query(fs.collection(db, 'motchi_games'), fs.orderBy('createdAt', 'desc'), fs.limit(SHELF_LIMIT)), next, error),
            (snap) =>
              snap.docs.map((d) => {
                const data = d.data();
                return {
                  id: d.id,
                  title: str(data.title),
                  html: str(data.html),
                  createdBy: str(data.createdBy),
                  createdAt: parseTimestamp(data.createdAt),
                };
              }),
          ),
          { label: 'motchi-minis', idleMs: 240_000 },
        ),
      ),
    );
  },

  async saveMini({ title, html, createdBy }: { title: string; html: string; createdBy: string }): Promise<boolean> {
    const clean = title.trim() === '' ? 'Motchi Mini' : title.trim();
    if (html.trim() === '') return false;
    if (AgentMode.demo) return true;
    try {
      const { db, fs } = await loadFirestore();
      await withGetTimeout(
        fs.addDoc(fs.collection(db, 'motchi_games'), {
          title: clean.length > 80 ? `${clean.slice(0, 80)}…` : clean,
          html,
          createdBy,
          createdAt: fs.serverTimestamp(),
        }),
        'mini save',
        15_000,
        true,
      );
      return true;
    } catch (e) {
      Logger.e('Error saving mini game', e);
      return false;
    }
  },

  async deleteMini(id: string): Promise<void> {
    if (AgentMode.demo) return;
    try {
      const { db, fs } = await loadFirestore();
      await withGetTimeout(fs.deleteDoc(fs.doc(db, 'motchi_games', id)), 'mini delete', 15_000, true);
    } catch (e) {
      Logger.e('Error deleting mini game', e);
      // Rethrow like every sibling delete: the shelf page must not claim
      // success (and the game reappears on the next emission) when the
      // delete actually failed.
      throw e;
    }
  },
};
