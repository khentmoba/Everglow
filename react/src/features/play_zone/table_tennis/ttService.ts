// Port of lib/features/play_zone/table_tennis/data: TTRoom, TTMultiplayerService and TTBridgeService.
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type DocumentData,
  type DocumentSnapshot,
} from 'firebase/firestore';
import { db } from '../../../core/services/firebase';
import { Logger } from '../../../core/system/logger';
import { AgentMode } from '../../../core/agent/agentMode';
import { snapshots, withFirestoreTimeout, withGetTimeout, type Source } from '../../../core/utils/liveSource';

export type TTRoomStatus = 'waiting' | 'playing' | 'finished' | 'abandoned';
export type BallState = { x: number; y: number; vx: number; vy: number };
export type TTRoom = {
  id: string;
  hostUid: string;
  guestUid: string | null;
  hostSide: string;
  status: TTRoomStatus;
  hostPaddleY: number;
  guestPaddleY: number;
  ball: BallState;
  hostScore: number;
  guestScore: number;
  lastTick: number;
  updatedAt: Timestamp;
};

const COLLECTION = 'tt_rooms';
const ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const roomDoc = (id: string) => doc(db, COLLECTION, id);
const num = (v: unknown, fallback: number) => (typeof v === 'number' ? v : fallback);
const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : 0);
const zeroBall = (): BallState => ({ x: 0, y: 0, vx: 0, vy: 0 });

function statusFrom(s: unknown): TTRoomStatus {
  return s === 'playing' || s === 'finished' || s === 'abandoned' ? s : 'waiting';
}

export function ballFromMap(m: Record<string, unknown> | null | undefined): BallState {
  if (!m) return zeroBall();
  return { x: num(m.x, 0), y: num(m.y, 0), vx: num(m.vx, 0), vy: num(m.vy, 0) };
}

export function roomFromDoc(id: string, data: DocumentData | undefined): TTRoom {
  const d = data ?? {};
  const ball = d.ball && typeof d.ball === 'object' && !Array.isArray(d.ball) ? (d.ball as Record<string, unknown>) : null;
  return {
    id,
    hostUid: typeof d.hostUid === 'string' ? d.hostUid : '',
    guestUid: typeof d.guestUid === 'string' ? d.guestUid : null,
    hostSide: typeof d.hostSide === 'string' ? d.hostSide : 'near',
    status: statusFrom(d.status),
    hostPaddleY: num(d.hostPaddleY, 0.5),
    guestPaddleY: num(d.guestPaddleY, 0.5),
    ball: ballFromMap(ball),
    hostScore: int(d.hostScore),
    guestScore: int(d.guestScore),
    lastTick: int(d.lastTick),
    updatedAt: d.updatedAt instanceof Timestamp ? d.updatedAt : Timestamp.now(),
  };
}

function generateId() {
  const values = crypto.getRandomValues(new Uint32Array(8));
  return Array.from(values, (v) => ID_CHARS[v % ID_CHARS.length]).join('');
}

// Demo rooms live only in memory (AgentMode): proof/demo sessions for Play
// Zone must complete locally and never create real tt_rooms docs. watchRoom
// is a LIVE stream (listener registry keyed by id): bridge/host consumers
// must see joins and remote state, matching the real Source contract.
const demoRooms = new Map<string, TTRoom>();
const demoRoomListeners = new Map<string, Set<(r: TTRoom) => void>>();

function emitDemoRoom(roomId: string) {
  const room = demoRooms.get(roomId);
  if (!room) return;
  const listeners = demoRoomListeners.get(roomId);
  if (!listeners) return;
  for (const l of listeners) l(room);
}

function demoRoom(id: string): TTRoom | null {
  return demoRooms.get(id) ?? null;
}

export const ttService = {
  async createRoom(hostUid: string): Promise<TTRoom> {
    const room: TTRoom = {
      id: generateId(),
      hostUid,
      guestUid: null,
      hostSide: Date.now() % 2 === 0 ? 'near' : 'far',
      status: 'waiting',
      hostPaddleY: 0.5,
      guestPaddleY: 0.5,
      ball: zeroBall(),
      hostScore: 0,
      guestScore: 0,
      lastTick: 0,
      updatedAt: Timestamp.now(),
    };
    if (AgentMode.demo) {
      demoRooms.set(room.id, room);
      emitDemoRoom(room.id);
      return room;
    }
    const { id, ...fields } = room;
    await withGetTimeout(setDoc(roomDoc(id), fields), 'table tennis create room', 15_000, true);
    return room;
  },

  async findOpenRoom(myUid: string): Promise<TTRoom | null> {
    if (AgentMode.demo) {
      const now = Date.now();
      for (const room of demoRooms.values()) {
        if (room.status !== 'waiting' || room.hostUid === myUid) continue;
        if ((room.updatedAt?.toMillis?.() ?? 0) >= now - 10 * 60 * 1000) return room;
      }
      return null;
    }
    // Newest waiting rooms first: an unordered limit(10) returned doc-ID
    // order, so once abandoned rooms accumulated past 10 a fresh room could
    // never appear in the result set. hostUid filtering is client-side
    // (Firestore requires the first orderBy to match an inequality field).
    const snap = await withGetTimeout(
      getDocs(query(collection(db, COLLECTION), where('status', '==', 'waiting'), orderBy('updatedAt', 'desc'), limit(20))),
      'table tennis open room',
    );
    if (snap.empty) return null;
    const cutoffMs = Date.now() - 10 * 60 * 1000;
    for (const d of snap.docs) {
      const room = roomFromDoc(d.id, d.data());
      if (room.hostUid === myUid) continue;
      const updatedMs = room.updatedAt?.toMillis?.() ?? 0;
      if (updatedMs >= cutoffMs) return room;
    }
    return null;
  },

  joinRoom(roomId: string, guestUid: string): Promise<TTRoom> {
    if (AgentMode.demo) {
      const current = demoRoom(roomId);
      if (!current) return Promise.reject(new Error('Bad state: Room not found'));
      if (current.guestUid != null) return Promise.reject(new Error('Bad state: Room already has a guest'));
      if (current.status !== 'waiting') return Promise.reject(new Error('Bad state: Match already in progress'));
      if (current.hostUid === guestUid) return Promise.reject(new Error('Bad state: You cannot join your own room'));
      const joined: TTRoom = { ...current, guestUid, status: 'playing', lastTick: current.lastTick + 1, updatedAt: Timestamp.now() };
      demoRooms.set(roomId, joined);
      emitDemoRoom(roomId);
      return Promise.resolve(joined);
    }
    const ref = roomDoc(roomId);
    return withGetTimeout(
      runTransaction(db, async (txn) => {
        const result = await txn.get(ref);
        if (!result.exists()) throw new Error('Bad state: Room not found');
        const current = roomFromDoc(result.id, result.data());
        if (current.guestUid != null) throw new Error('Bad state: Room already has a guest');
        if (current.status !== 'waiting') throw new Error('Bad state: Match already in progress');
        if (current.hostUid === guestUid) throw new Error('Bad state: You cannot join your own room');
        const lastTick = current.lastTick + 1;
        txn.update(ref, { guestUid, status: 'playing', lastTick, updatedAt: serverTimestamp() });
        return { ...current, guestUid, status: 'playing' as const, lastTick, updatedAt: Timestamp.now() };
      }),
      'table tennis join room',
      15_000,
      true,
    );
  },

  watchRoom(roomId: string): Source<TTRoom> {
    if (AgentMode.demo) {
      return (listener) => {
        let live = true;
        const push = (r: TTRoom) => {
          if (live) listener.data(r);
        };
        let set = demoRoomListeners.get(roomId);
        if (!set) {
          set = new Set();
          demoRoomListeners.set(roomId, set);
        }
        set.add(push);
        queueMicrotask(() => {
          push(
            demoRoom(roomId) ?? {
              id: roomId,
              hostUid: '',
              guestUid: null,
              hostSide: 'near',
              status: 'waiting',
              hostPaddleY: 0.5,
              guestPaddleY: 0.5,
              ball: zeroBall(),
              hostScore: 0,
              guestScore: 0,
              lastTick: 0,
              updatedAt: Timestamp.now(),
            },
          );
        });
        return () => {
          live = false;
          set!.delete(push);
          if (set!.size === 0) demoRoomListeners.delete(roomId);
        };
      };
    }
    const ref = roomDoc(roomId);
    return withFirestoreTimeout(
      snapshots<DocumentSnapshot<DocumentData>, TTRoom>(
        (next, error) => onSnapshot(ref, next, error),
        (s) => roomFromDoc(s.id, s.data()),
      ),
      { label: `tt-room-${roomId}` },
    );
  },

  /**
   * Plain updateDoc instead of a read+write transaction every TT_SYNC_MS tick:
   * rules keep host/guest immutable after the seat claim, and both clients
   * sync lastTick from room snapshots before incrementing it. Host and
   * guest write disjoint fields, so a raced tick cannot clobber the peer.
   * The write carries a short 5s deadline: without one, a single stalled
   * updateDoc wedged the LatestValueWriter loop forever (ticks coalesce
   * into one pending write, so nothing ever advanced again) and the
   * peer's view froze. The bridge's failure backoff below still guards
   * against storms once the deadline fails the write.
   */
  async guardedUpdate(roomId: string, localTick: number, fields: Record<string, unknown>, label: string): Promise<boolean> {
    if (AgentMode.demo) {
      const current = demoRoom(roomId);
      if (!current) return false;
      const next: TTRoom = { ...current, lastTick: localTick, updatedAt: Timestamp.now() };
      if (typeof fields.hostPaddleY === 'number') next.hostPaddleY = fields.hostPaddleY;
      if (typeof fields.guestPaddleY === 'number') next.guestPaddleY = fields.guestPaddleY;
      if (fields.ball && typeof fields.ball === 'object') next.ball = ballFromMap(fields.ball as Record<string, unknown>);
      if (typeof fields.hostScore === 'number') next.hostScore = fields.hostScore;
      if (typeof fields.guestScore === 'number') next.guestScore = fields.guestScore;
      if (typeof fields.status === 'string') next.status = statusFrom(fields.status);
      demoRooms.set(roomId, next);
      emitDemoRoom(roomId);
      void label;
      return true;
    }
    try {
      // Short deadline: a hung write must not stall the LatestValueWriter
      // loop forever (finding: one stalled updateDoc froze the peer's view).
      await withGetTimeout(
        updateDoc(roomDoc(roomId), { ...fields, lastTick: localTick, updatedAt: serverTimestamp() }),
        label,
        5_000,
        true,
      );
      return true;
    } catch (e) {
      Logger.e(`${label} failed`, e);
      return false;
    }
  },

  endMatch(roomId: string) {
    if (AgentMode.demo) {
      const current = demoRoom(roomId);
      if (current) {
        demoRooms.set(roomId, { ...current, status: 'finished', updatedAt: Timestamp.now() });
        emitDemoRoom(roomId);
      }
      return Promise.resolve();
    }
    return withGetTimeout(updateDoc(roomDoc(roomId), { status: 'finished', updatedAt: serverTimestamp() }), 'table tennis end match', 15_000, true);
  },

  deleteRoom(roomId: string) {
    if (AgentMode.demo) {
      // Emit a waiting shell so subscribers learn the room is gone (mirrors
      // the real path's roomFromDoc(undefined) and academy's null emit);
      // emitDemoRoom alone would early-return on the missing room.
      demoRooms.delete(roomId);
      const listeners = demoRoomListeners.get(roomId);
      if (listeners) {
        const shell: TTRoom = {
          id: roomId,
          hostUid: '',
          guestUid: null,
          hostSide: 'near',
          status: 'waiting',
          hostPaddleY: 0.5,
          guestPaddleY: 0.5,
          ball: zeroBall(),
          hostScore: 0,
          guestScore: 0,
          lastTick: 0,
          updatedAt: Timestamp.now(),
        };
        for (const l of listeners) l(shell);
      }
      return Promise.resolve();
    }
    return withGetTimeout(deleteDoc(roomDoc(roomId)), 'table tennis delete room', 15_000, true);
  },
};

/** TTMultiplayerState: the latest values the game iframe reported. */
export const ttLocalState = {
  localPaddleY: -1,
  latestBall: null as BallState | null,
  latestHostScore: 0,
  latestGuestScore: 0,
};

/** Clear the previous match's paddle/ball/scores so a fresh room never
 * inherits them before the new iframe reports its first LOCAL_* events. */
export function resetTTLocalState() {
  ttLocalState.localPaddleY = -1;
  ttLocalState.latestBall = null;
  ttLocalState.latestHostScore = 0;
  ttLocalState.latestGuestScore = 0;
}

export function handleTTMessage(event: MessageEvent) {
  if (event.origin !== window.location.origin) return;
  const map = event.data as Record<string, unknown> | null;
  if (!map || typeof map !== 'object' || Array.isArray(map)) return;
  switch (map.type) {
    case 'LOCAL_PADDLE':
      ttLocalState.localPaddleY = num(map.y, 0.5);
      break;
    case 'LOCAL_BALL':
      ttLocalState.latestBall = ballFromMap(map);
      break;
    case 'LOCAL_SCORE':
      ttLocalState.latestHostScore = int(map.hostScore);
      ttLocalState.latestGuestScore = int(map.guestScore);
      break;
  }
}

export const findTTIframe = () => document.querySelector<HTMLIFrameElement>('iframe[data-everglow-tt="1"]');

function post(iframe: HTMLIFrameElement, type: string, data: Record<string, unknown>) {
  try {
    iframe.contentWindow?.postMessage({ type, ...data }, window.location.origin);
  } catch (e) {
    Logger.w(`[TTBridgeService] Failed to post message to iframe: ${String(e)}`);
  }
}

/** TTBridgeService: Firestore room <-> game iframe, newest-only writes on this tick. */
const TT_SYNC_MS = 400;

export class TTBridge {
  private roomId: string | null = null;
  private isHost = false;
  private localTick = 0;
  private lastState = '';
  private generation = 0;
  private running = false;
  private unsub: (() => void) | null = null;
  private timer = 0;
  private pending: (() => Promise<void>) | null = null;
  private writing = false;
  private roomStatus: TTRoomStatus | null = null;
  private writeFailures = 0;
  private nextWriteAt = 0;
  private visibilityListenerBound = false;
  private onVisibilityChange = () => {
    if (typeof document === 'undefined') return;
    if (document.hidden) {
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = 0;
      }
    } else if (this.running && !this.timer) {
      this.timer = window.setInterval(() => this.sendState(), TT_SYNC_MS);
      this.sendState();
    }
  };

  connect(roomId: string, isHost: boolean) {
    clearInterval(this.timer);
    this.unsub?.();
    this.pending = null;
    resetTTLocalState();
    ++this.generation;
    this.roomId = roomId;
    this.isHost = isHost;
    this.localTick = 0;
    this.running = true;
    this.lastState = '';
    this.roomStatus = null;
    this.writeFailures = 0;
    this.nextWriteAt = 0;

    const iframe = findTTIframe();
    if (iframe) post(iframe, 'START_MP', { isHost, side: isHost ? 'near' : 'far' });

    this.unsub = ttService.watchRoom(roomId)({
      data: (room) => {
        if (!this.running || this.roomId !== roomId) return;
        this.roomStatus = room.status;
        this.localTick = Math.max(this.localTick, room.lastTick);
        const f = findTTIframe();
        if (!f) return;
        post(f, 'REMOTE_PADDLE', { y: isHost ? room.guestPaddleY : room.hostPaddleY });
        if (!isHost) post(f, 'REMOTE_BALL', { ...room.ball });
        post(f, 'REMOTE_SCORE', { hostScore: room.hostScore, guestScore: room.guestScore });
      },
    });
    this.timer = window.setInterval(() => this.sendState(), TT_SYNC_MS);
    if (!this.visibilityListenerBound && typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
      this.visibilityListenerBound = true;
    }
  }

  private sendState() {
    if (typeof document !== 'undefined' && document.hidden) return;
    const roomId = this.roomId;
    const paddle = ttLocalState.localPaddleY;
    if (!this.running || roomId == null || paddle < 0) return;
    if (this.roomStatus != null && this.roomStatus !== 'playing') return;
    const ball = ttLocalState.latestBall ?? zeroBall();
    const hostScore = ttLocalState.latestHostScore;
    const guestScore = ttLocalState.latestGuestScore;
    // Guest paddle quantized to 2dp so micro-jitter doesn't spam writes;
    // host ball/score change every frame so dedupe mainly guards idle ticks.
    const guestPaddle = Math.round(paddle * 100) / 100;
    const signature = this.isHost
      ? `${paddle}|${ball.x}|${ball.y}|${ball.vx}|${ball.vy}|${hostScore}|${guestScore}`
      : `${guestPaddle}`;
    if (this.lastState === signature) return;
    // Host ball state changes nearly every tick during a rally; the 400ms
    // cadence above still writes ~150x/minute. A dead ball (no velocity,
    // scores unchanged) is fully covered by the signature dedupe, so idle
    // ticks cost nothing — only real rallies write, as they must.
    // Failure backoff: a failing write used to retry on the very next
    // tick forever — a steady write storm exactly when the network
    // is worst. Wait out an exponentially backed-off window instead
    // (1s -> 2s -> 4s -> 5s cap); the newest state still goes out the
    // moment the window lapses.
    if (Date.now() < this.nextWriteAt) return;
    const generation = this.generation;
    const host = this.isHost;
    this.add(async () => {
      if (!this.running || generation !== this.generation) return;
      const tick = ++this.localTick;
      let ok: boolean;
      if (host) {
        ok = await ttService.guardedUpdate(
          roomId,
          tick,
          { hostPaddleY: paddle, ball: { ...ball }, hostScore, guestScore, status: 'playing' },
          'writeHostState',
        );
      } else {
        ok = await ttService.guardedUpdate(roomId, tick, { guestPaddleY: guestPaddle }, 'writeGuestPaddle');
      }
      if (!this.running || generation !== this.generation) return;
      if (ok) {
        this.lastState = signature;
        this.writeFailures = 0;
        this.nextWriteAt = 0;
      } else {
        // Only advance lastState after a successful write (above): a
        // failed write must retry after backoff instead of freezing the
        // peer's paddle forever, without hammering Firestore meanwhile.
        this.writeFailures += 1;
        const backoff = Math.min(5_000, 1_000 * 2 ** (this.writeFailures - 1));
        this.nextWriteAt = Date.now() + backoff;
      }
    });
  }

  /** LatestValueWriter: one write at a time; only the newest waiting write runs next. */
  private add(save: () => Promise<void>) {
    this.pending = save;
    if (this.writing) return;
    this.writing = true;
    void (async () => {
      while (this.pending) {
        const next = this.pending;
        this.pending = null;
        try {
          await next();
        } catch (e) {
          Logger.e('Table tennis sync failed', e);
        }
      }
      this.writing = false;
    })();
  }

  disconnect() {
    this.running = false;
    resetTTLocalState();
    this.unsub?.();
    this.unsub = null;
    clearInterval(this.timer);
    this.timer = 0;
    if (this.visibilityListenerBound && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
      this.visibilityListenerBound = false;
    }
    ++this.generation;
    this.pending = null;
    if (this.roomId != null) {
      ttService.endMatch(this.roomId).catch((e) => Logger.e('Table tennis endMatch failed', e));
    }
    this.roomId = null;
  }
}
