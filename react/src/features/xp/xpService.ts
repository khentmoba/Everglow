// lib/features/xp: UserProgress, XpService.watchProgress and the daily-capped awards.
import type { DocumentData, DocumentSnapshot, Timestamp } from 'firebase/firestore';
import { playSfx, Sfx } from '../../core/audio/audioService';
import { Logger } from '../../core/system/logger';
import { AgentMode } from '../../core/agent/agentMode';
import { AgentFixtures } from '../../core/agent/fixtures';
import { auth, loadFirestore } from '../../core/services/firebaseApp';
import { logoutEpochNow } from '../../core/utils/boundedCache';
import { just, lazySource, snapshots, withFirestoreTimeout, type Source } from '../../core/utils/liveSource';
import { computeDailyAward, type XpAward } from './xpPure';

export {
  XP_PER_LEVEL,
  levelForXp,
  xpIntoLevel,
  xpToNextLevel,
  type XpAward,
} from './xpPure';

export type UserProgress = { uid: string; xpTotal: number; level: number; streak: number; lastActivity: Date };

function fromMap(uid: string, map: Record<string, unknown>): UserProgress {
  return {
    uid,
    xpTotal: Math.trunc(Number(map.xpTotal ?? 0)),
    level: Math.trunc(Number(map.level ?? 1)),
    streak: Math.trunc(Number(map.streak ?? 0)),
    lastActivity: (map.lastActivity as Timestamp | undefined)?.toDate() ?? new Date(),
  };
}

export const xpService = {
  watchProgress(uid: string): Source<UserProgress | null> {
    if (AgentMode.demo) return just(AgentFixtures.demoProgress(uid));
    return lazySource(async () => {
      const { db, fs } = await loadFirestore();
      const ref = fs.doc(db, 'users', uid, 'progress', 'main');
      return withFirestoreTimeout(
        snapshots<DocumentSnapshot<DocumentData>, UserProgress | null>(
          (next, error) => fs.onSnapshot(ref, next, error),
          (s) => (s.exists() ? fromMap(uid, s.data()) : null),
        ),
        { label: 'xp-progress', idleMs: 240_000 },
      );
    });
  },
};

export const playAward: XpAward = { amount: 3, dailyCap: 20 };
export const journalAward: XpAward = { amount: 30, dailyCap: 2 };

const todayKey = (now = new Date()) =>
  `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

let lastOp: Promise<unknown> = Promise.resolve();

// On logout, drop the queue tail: awards queued pre-logout must not execute
// after the next sign-in (they also captured a stale epoch/UID — see
// awardDaily's owner guard). In-flight transactions still settle on their
// own; only the chained queue is reset.
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    lastOp = Promise.resolve();
  });
}

/** XPService.awardDaily: one transaction per award, queued so awards never race each other. */
export function awardDaily(uid: string, action: string, award: XpAward): Promise<boolean> {
  if (AgentMode.demo) return Promise.resolve(false);
  // Owner guard (tmdbService.watchGuard pattern): capture the logout epoch +
  // signed-in UID at enqueue time; a queued award that only starts after a
  // sign-out / account switch must not write under the new session.
  const epoch = logoutEpochNow();
  const staleOwner = () => epoch !== logoutEpochNow() || (auth.currentUser?.uid ?? '') !== uid;
  let txnPromise: Promise<Awaited<ReturnType<typeof computeDailyAward>>> | null = null;
  const run = async (): Promise<boolean> => {
    if (staleOwner()) return false;
    try {
      const { db, fs } = await loadFirestore();
      if (staleOwner()) return false;
      const ref = fs.doc(db, 'users', uid, 'progress', 'main');
      txnPromise = fs.runTransaction(db, async (txn) => {
        const snap = await txn.get(ref);
        const data = snap.exists() ? (snap.data() ?? {}) : {};
        const computed = computeDailyAward(data, action, award, todayKey());
        if (computed == null) return null;
        const fields = {
          xpTotal: computed.newXp,
          level: computed.newLevel,
          dailyXp: computed.counters,
          lastActivity: fs.serverTimestamp(),
        };
        if (snap.exists()) txn.update(ref, fields);
        else txn.set(ref, { ...fields, streak: 1 });
        return computed;
      });
      // The caller stops waiting after 8s, but the queue (lastOp below) must
      // stay chained to the underlying transaction — otherwise the next award
      // can start while this one may still commit against stale reads.
      // A timeout is "unknown", not failure: the transaction is not
      // cancelled and may still land. Log the late outcome when it settles
      // so a slow-but-committed award is never mistaken for a lost one
      // (and no caller retries on `false` and double-awards).
      const outcome = await Promise.race([
        txnPromise,
        new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 8000)),
      ]);
      if (outcome === 'timeout') {
        Logger.w(`XP awardDaily timed out (${action}); result unknown, transaction may still commit`);
        void txnPromise.then(
          (late) => {
            if (late != null) Logger.i(`XP awardDaily (${action}) committed after the 8s caller timeout`);
          },
          () => undefined,
        );
        return false;
      }
      if (outcome == null) return false;
      void playSfx(outcome.leveledUp ? Sfx.levelUp : Sfx.sparkle);
      return true;
    } catch (e) {
      Logger.e(`XP awardDaily failed (${action})`, e);
      return false;
    }
  };
  const callerVisible = lastOp.then(run, run);
  // Queue tail: waits for the real commit even when the caller-facing race
  // above already resolved false on timeout, so awards never overlap. The
  // transaction's own errors are swallowed here (run() already logged them
  // when they landed inside its window); adopting the raw promise would
  // leave a late rejection unhandled until the next award attaches handlers.
  const queueTail: Promise<unknown> = callerVisible.then(
    () => txnPromise?.catch(() => undefined),
    () => txnPromise?.catch(() => undefined),
  );
  lastOp = queueTail;
  return callerVisible;
}

/** XPService.initializeProgress: create users/{uid}/progress/main once. Awaits
 * the real transaction — callers are fire-and-forget (auth sync), so there is
 * no caller to unblock, and abandoning the race let a slow init race awards. */
export async function initializeProgress(uid: string): Promise<void> {
  if (AgentMode.demo) return;
  const { db, fs } = await loadFirestore();
  const ref = fs.doc(db, 'users', uid, 'progress', 'main');
  await fs.runTransaction(db, async (txn) => {
    const snap = await txn.get(ref);
    if (!snap.exists()) txn.set(ref, { xpTotal: 0, level: 1, streak: 0, lastActivity: fs.serverTimestamp() });
  });
}
