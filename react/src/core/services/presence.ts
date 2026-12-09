// Port of lib/core/services/presence_service.dart and
// lib/core/models/presence_status.dart.
import { AgentMode } from '../agent/agentMode';
import { Logger } from '../system/logger';
import { just, lazySource, withFirestoreTimeout, type Source } from '../utils/liveSource';
import { loadFirestore } from './firebaseApp';

export type PresenceStatus = {
  uid: string;
  username: string;
  isOnlineRaw: boolean;
  lastSeen: Date | null;
  isDoodlingRaw: boolean;
  lastDoodleAt: Date | null;
};

const ONLINE_THRESHOLD_MS = 9 * 60_000;
const DOODLE_THRESHOLD_MS = 15_000;
const DOODLE_TOUCH_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 180_000;

export const emptyPresence = (uid: string): PresenceStatus => ({
  uid,
  username: '',
  isOnlineRaw: false,
  lastSeen: null,
  isDoodlingRaw: false,
  lastDoodleAt: null,
});

export const isOnlineAt = (s: PresenceStatus, now: number) =>
  s.isOnlineRaw && s.lastSeen != null && now - s.lastSeen.getTime() <= ONLINE_THRESHOLD_MS;
export const isActivelyDoodlingAt = (s: PresenceStatus, now: number) =>
  s.isDoodlingRaw && s.lastDoodleAt != null && now - s.lastDoodleAt.getTime() <= DOODLE_THRESHOLD_MS;

const toDate = (v: unknown) =>
  v && typeof (v as { toDate?: unknown }).toDate === 'function'
    ? (v as { toDate: () => Date }).toDate()
    : v instanceof Date
      ? v
      : null;

let heartbeatTimer = 0;
let currentUid: string | null = null;
let currentUsername: string | null = null;
let activeSessionId: string | null = null;
let sessionGen = 0;
let doodlingUid: string | null = null;
let doodleIdleTimer = 0;
let visibilityHandler: (() => void) | null = null;

function clearTimers() {
  clearInterval(heartbeatTimer);
  heartbeatTimer = 0;
  clearTimeout(doodleIdleTimer);
  doodleIdleTimer = 0;
  doodlingUid = null;
  if (visibilityHandler && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', visibilityHandler);
    visibilityHandler = null;
  }
}

async function createSession(uid: string, username: string, gen: number): Promise<void> {
  try {
    const { db, fs } = await loadFirestore();
    // Deterministic per-user doc id: restarts and crash-killed tabs
    // overwrite the same session doc instead of leaking a new orphan
    // `presence_sessions` doc on every login (nothing reads the collection).
    const sid = uid;
    const ref = fs.doc(db, 'presence_sessions', sid);
    await fs.setDoc(ref, {
      uid,
      username,
      startedAt: fs.serverTimestamp(),
      lastSeenAt: fs.serverTimestamp(),
      endedAt: null,
      isActive: true,
      updatedAt: fs.serverTimestamp(),
    });
    if (gen !== sessionGen) {
      await fs.setDoc(
        fs.doc(db, 'presence_sessions', sid),
        {
          endedAt: fs.serverTimestamp(),
          isActive: false,
          lastSeenAt: fs.serverTimestamp(),
          updatedAt: fs.serverTimestamp(),
        },
        { merge: true },
      ).catch((err) => Logger.e('PresenceService stale session close failed', err));
      return;
    }
    activeSessionId = sid;
  } catch (e) {
    Logger.e('PresenceService _createSession failed', e);
    if (gen === sessionGen) activeSessionId = null;
  }
}

async function touchSession(): Promise<void> {
  const sid = activeSessionId;
  if (!sid) return;
  try {
    const { db, fs } = await loadFirestore();
    await fs.setDoc(
      fs.doc(db, 'presence_sessions', sid),
      { lastSeenAt: fs.serverTimestamp(), updatedAt: fs.serverTimestamp() },
      { merge: true },
    );
  } catch (e) {
    Logger.e('PresenceService _touchSession failed', e);
  }
}

async function closeSession(): Promise<void> {
  const sid = activeSessionId;
  activeSessionId = null;
  if (!sid) return;
  try {
    const { db, fs } = await loadFirestore();
    await fs.setDoc(
      fs.doc(db, 'presence_sessions', sid),
      {
        endedAt: fs.serverTimestamp(),
        isActive: false,
        lastSeenAt: fs.serverTimestamp(),
        updatedAt: fs.serverTimestamp(),
      },
      { merge: true },
    );
  } catch (e) {
    Logger.e('PresenceService _closeSession failed', e);
  }
}

export const presenceService = {
  // ci:unbounded-stream — onSnapshot listens to a single doc(db, 'presence', uid); collection() is only used for addDoc.
  watchPresence(uid: string): Source<PresenceStatus> {
    if (AgentMode.demo) return just(emptyPresence(uid));
    const src: Source<PresenceStatus> = lazySource(async () => {
      const { db, fs } = await loadFirestore();
      return (l) =>
        fs.onSnapshot(
          fs.doc(db, 'presence', uid),
          (snap) => {
            const data = snap.data();
            if (!data) return l.data(emptyPresence(uid));
            l.data({
              uid,
              username: typeof data.username === 'string' ? data.username : '',
              isOnlineRaw: data.isOnline === true,
              lastSeen: toDate(data.lastSeen),
              isDoodlingRaw: data.isDoodling === true,
              lastDoodleAt: toDate(data.lastDoodleAt),
            });
          },
          (e) => {
            l.error?.(e);
          },
        );
    });
    return withFirestoreTimeout(src, { label: 'presence' });
  },

  startHeartbeat(uid: string, username: string): void {
    if (!uid || AgentMode.demo) return;
    if (currentUid === uid && heartbeatTimer !== 0) return;
    if (currentUid != null && currentUid !== uid && activeSessionId != null) {
      void closeSession();
    }
    clearTimers();
    sessionGen += 1;
    const gen = sessionGen;
    currentUid = uid;
    currentUsername = username;

    void presenceService.setOnline(uid, username);
    if (activeSessionId == null) void createSession(uid, username, gen);
    else void touchSession();

    heartbeatTimer = window.setInterval(() => {
      if (!currentUid || (typeof document !== 'undefined' && document.hidden)) return;
      void presenceService.setOnline(currentUid, currentUsername ?? '');
      void touchSession();
    }, HEARTBEAT_INTERVAL_MS);

    // The interval skips hidden tabs, so after a long hide the partner's
    // dot stays stale-offline until the next tick. Refresh the moment the
    // tab becomes visible again (removed in clearTimers).
    if (typeof document !== 'undefined') {
      visibilityHandler = () => {
        if (document.visibilityState !== 'visible' || !currentUid) return;
        void presenceService.setOnline(currentUid, currentUsername ?? '');
        void touchSession();
      };
      document.addEventListener('visibilitychange', visibilityHandler);
    }
  },

  async stopHeartbeat(): Promise<void> {
    const uid = currentUid;
    sessionGen += 1;
    clearTimers();
    currentUid = null;
    currentUsername = null;
    if (uid) {
      await closeSession();
      await presenceService.setOffline(uid);
    } else if (activeSessionId != null) {
      await closeSession();
    }
  },

  async setOnline(uid: string, username: string): Promise<void> {
    if (!uid || AgentMode.demo) return;
    try {
      const { db, fs } = await loadFirestore();
      await fs.setDoc(
        fs.doc(db, 'presence', uid),
        {
          isOnline: true,
          lastSeen: fs.serverTimestamp(),
          username,
          updatedAt: fs.serverTimestamp(),
        },
        { merge: true },
      );
    } catch (e) {
      Logger.e(`PresenceService.setOnline FAILED for ${uid} (${username})`, e);
    }
  },

  async setOffline(uid: string): Promise<void> {
    if (!uid || AgentMode.demo) return;
    if (currentUid === uid) clearTimers();
    try {
      const { db, fs } = await loadFirestore();
      await fs.setDoc(
        fs.doc(db, 'presence', uid),
        {
          isOnline: false,
          isDoodling: false,
          lastSeen: fs.serverTimestamp(),
          updatedAt: fs.serverTimestamp(),
        },
        { merge: true },
      );
    } catch (e) {
      Logger.e(`PresenceService.setOffline FAILED for ${uid}`, e);
    }
  },

  async markDoodling(uid: string): Promise<void> {
    if (uid === '' || AgentMode.demo) return;
    doodlingUid = uid;
    try {
      const { db, fs } = await loadFirestore();
      await fs.setDoc(
        fs.doc(db, 'presence', uid),
        {
          isOnline: true,
          isDoodling: true,
          lastSeen: fs.serverTimestamp(),
          lastDoodleAt: fs.serverTimestamp(),
          updatedAt: fs.serverTimestamp(),
        },
        { merge: true },
      );
    } catch (e) {
      Logger.e('PresenceService markDoodling error', e);
    }
    clearTimeout(doodleIdleTimer);
    doodleIdleTimer = window.setTimeout(() => void presenceService.clearDoodling(uid), DOODLE_TOUCH_MS);
  },

  async clearDoodling(uid: string): Promise<void> {
    if (uid === '' || AgentMode.demo) return;
    clearTimeout(doodleIdleTimer);
    if (doodlingUid !== uid) return;
    doodlingUid = null;
    try {
      const { db, fs } = await loadFirestore();
      await fs.setDoc(fs.doc(db, 'presence', uid), { isDoodling: false, updatedAt: fs.serverTimestamp() }, { merge: true });
    } catch (e) {
      Logger.e('PresenceService clearDoodling error', e);
    }
  },
};
