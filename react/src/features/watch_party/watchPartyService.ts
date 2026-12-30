import type {
  DocumentData,
  QuerySnapshot,
  Timestamp,
} from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { Changes, lazySource, snapshots, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';

export interface WatchPartyRoom {
  id: string;
  name: string;
  hostUid: string;
  hostName: string;
  partnerUid: string;
  partnerName: string;
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  malId?: number;
  isAnime: boolean;
  season?: number;
  episode?: number;
  episodeCount?: number;
  title: string;
  posterPath: string;
  serverType?: string;
  serverName?: string;
  serverHost?: string;
  streamUrl?: string;
  subtitleUrl?: string;
  captionsOn: boolean;
  proxyEnabled: boolean;
  state: 'playing' | 'paused' | 'buffering';
  currentTime: number;
  positionAt?: Date;
  updatedAt: Date;
  updatedBy: string;
  createdAt: Date;
  active: boolean;
}

/** `MediaRef`: the title a party plays. */
export interface MediaRef {
  tmdbId: number;
  malId?: number;
  mediaType: string;
  isAnime: boolean;
  season?: number;
  episode?: number;
  episodeCount?: number;
  title: string;
  posterPath: string;
}

export interface WatchPartyChatMessage {
  id: string;
  senderUid: string;
  senderName: string;
  text: string;
  timestamp: Date;
}

/** The Everglow HLS server every new/swapped room starts on, paused at 0. */
export const EVERGLOW_SERVER = {
  serverType: 'hls',
  serverName: 'Everglow Server',
  serverHost: 'everglow',
  captionsOn: true,
  proxyEnabled: false,
  state: 'paused' as const,
  currentTime: 0,
};

/** The media fields a room doc carries, taken from `MediaRef` (or empty for a bare room). */
export function roomMediaFields(m?: MediaRef) {
  return {
    mediaType: m?.mediaType === 'tv' ? ('tv' as const) : ('movie' as const),
    tmdbId: m?.tmdbId ?? 0,
    malId: m?.malId,
    isAnime: m?.isAnime ?? false,
    season: m?.season,
    episode: m?.episode,
    episodeCount: m?.episodeCount,
    title: m?.title ?? '',
    posterPath: m?.posterPath ?? '',
  };
}

export function isRoomLive(room: WatchPartyRoom, staleMinutes = 15): boolean {
  return room.active && Date.now() - room.updatedAt.getTime() < staleMinutes * 60_000;
}

export function formatPartyTime(seconds: number): string {
  const sTotal = Math.max(0, Math.round(seconds));
  const h = Math.floor(sTotal / 3600);
  const m = Math.floor((sTotal % 3600) / 60);
  const s = sTotal % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const demoRooms = new Map<string, WatchPartyRoom>();
const demoRoomChanges = new Changes<WatchPartyRoom[]>(() =>
  [...demoRooms.values()].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()),
);

const demoChat = new Map<string, WatchPartyChatMessage[]>();
const demoChatChanges = new Changes<Record<string, WatchPartyChatMessage[]>>(() => {
  const out: Record<string, WatchPartyChatMessage[]> = {};
  for (const [id, list] of demoChat.entries()) out[id] = list;
  return out;
});

function seedDemoRooms(myUid: string, partnerUid: string) {
  if (demoRooms.size > 0) return;
  const now = new Date();
  const list: WatchPartyRoom[] = [
    {
      id: 'demo_movie_night',
      name: 'Movie Night',
      hostUid: myUid,
      hostName: 'Khent',
      partnerUid,
      partnerName: 'Clair',
      mediaType: 'movie',
      tmdbId: 550,
      isAnime: false,
      title: 'Demo Movie Night',
      posterPath: 'assets/images/demo/poster-1.jpg',
      serverType: 'everglow',
      serverName: 'Everglow',
      serverHost: 'everglow',
      captionsOn: true,
      proxyEnabled: false,
      state: 'paused',
      currentTime: 0,
      positionAt: now,
      updatedAt: now,
      updatedBy: myUid,
      createdAt: now,
      active: true,
    },
    {
      id: 'demo_anime_night',
      name: 'Anime Night',
      hostUid: partnerUid,
      hostName: 'Clair',
      partnerUid: myUid,
      partnerName: 'Khent',
      mediaType: 'tv',
      tmdbId: 21,
      malId: 21,
      isAnime: true,
      season: 1,
      episode: 3,
      episodeCount: 1000,
      title: 'Demo Anime Night',
      posterPath: 'assets/images/demo/poster-3.jpg',
      serverType: 'everglow',
      serverName: 'Everglow',
      serverHost: 'everglow',
      captionsOn: true,
      proxyEnabled: false,
      state: 'paused',
      currentTime: 0,
      positionAt: new Date(now.getTime() - 2 * 3600_000),
      updatedAt: new Date(now.getTime() - 2 * 3600_000),
      updatedBy: partnerUid,
      createdAt: new Date(now.getTime() - 24 * 3600_000),
      active: false,
    },
  ];
  for (const r of list) demoRooms.set(r.id, r);
}

export function parseFirestoreRoom(data: Record<string, unknown>, id: string): WatchPartyRoom {
  const toDate = (v: unknown, fallback = new Date()): Date => {
    if (v && typeof (v as Timestamp).toDate === 'function') return (v as Timestamp).toDate();
    if (typeof v === 'string') {
      const d = new Date(v);
      if (!Number.isNaN(d.getTime())) return d;
    }
    return fallback;
  };
  return {
    id,
    name: String(data.name ?? ''),
    hostUid: String(data.hostUid ?? ''),
    hostName: String(data.hostName ?? ''),
    partnerUid: String(data.partnerUid ?? ''),
    partnerName: String(data.partnerName ?? ''),
    mediaType: String(data.mediaType ?? 'movie') === 'tv' ? 'tv' : 'movie',
    tmdbId: Number(data.tmdbId ?? 0) || 0,
    malId: typeof data.malId === 'number' ? data.malId : undefined,
    isAnime: data.isAnime === true,
    season: typeof data.season === 'number' ? data.season : undefined,
    episode: typeof data.episode === 'number' ? data.episode : undefined,
    episodeCount: typeof data.episodeCount === 'number' ? data.episodeCount : undefined,
    title: String(data.title ?? ''),
    posterPath: String(data.posterPath ?? ''),
    serverType: typeof data.serverType === 'string' ? data.serverType : undefined,
    serverName: typeof data.serverName === 'string' ? data.serverName : undefined,
    serverHost: typeof data.serverHost === 'string' ? data.serverHost : undefined,
    streamUrl: typeof data.streamUrl === 'string' ? data.streamUrl : undefined,
    subtitleUrl: typeof data.subtitleUrl === 'string' ? data.subtitleUrl : undefined,
    captionsOn: data.captionsOn !== false,
    proxyEnabled: data.proxyEnabled === true,
    state: data.state === 'playing' ? 'playing' : data.state === 'buffering' ? 'buffering' : 'paused',
    currentTime: Number(data.currentTime ?? 0) || 0,
    positionAt: data.positionAt ? toDate(data.positionAt) : undefined,
    updatedAt: toDate(data.updatedAt),
    updatedBy: String(data.updatedBy ?? ''),
    createdAt: toDate(data.createdAt),
    active: data.active === true,
  };
}

export function roomsStream(uid: string): Source<WatchPartyRoom[]> {
  if (!uid) {
    return (l) => {
      queueMicrotask(() => l.data([]));
      return () => {};
    };
  }
  if (AgentMode.demo) {
    seedDemoRooms(uid, 'agent_demo_partner_uid');
    return demoRoomChanges.source;
  }

  return lazySource(() =>
    loadFirestore().then(({ db, fs }) => {
      const subscribe: Source<WatchPartyRoom[]> = (l) => {
        const hostMap = new Map<string, WatchPartyRoom>();
        const partMap = new Map<string, WatchPartyRoom>();
        const emit = () => {
          const merged = new Map<string, WatchPartyRoom>(partMap);
          for (const [id, r] of hostMap) merged.set(id, r);
          l.data([...merged.values()].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()));
        };
        const hostQ = fs.query(
          fs.collection(db, 'watch_party_rooms'),
          fs.where('hostUid', '==', uid),
          fs.orderBy('updatedAt', 'desc'),
          fs.limit(20),
        );
        const partQ = fs.query(
          fs.collection(db, 'watch_party_rooms'),
          fs.where('partnerUid', '==', uid),
          fs.orderBy('updatedAt', 'desc'),
          fs.limit(20),
        );
        const u1 = fs.onSnapshot(
          hostQ,
          (s) => {
            hostMap.clear();
            for (const d of s.docs) hostMap.set(d.id, parseFirestoreRoom(d.data(), d.id));
            emit();
          },
          (e) => l.error?.(e),
        );
        const u2 = fs.onSnapshot(
          partQ,
          (s) => {
            partMap.clear();
            for (const d of s.docs) partMap.set(d.id, parseFirestoreRoom(d.data(), d.id));
            emit();
          },
          (e) => l.error?.(e),
        );
        return () => {
          u1();
          u2();
        };
      };
      // Room lists change rarely; 240s avoids 90s re-attach re-reads (mirrors presence).
      return withFirestoreTimeout(subscribe, { label: 'watch-party-rooms', idleMs: 240_000, resubscribe: () => subscribe });
    }),
  );
}

/** `WatchPartyService.getRooms`: a one-off read of both room queries, newest first. */
export async function getWatchPartyRooms(uid: string): Promise<WatchPartyRoom[]> {
  if (!uid) return [];
  if (AgentMode.demo) {
    seedDemoRooms(uid, 'agent_demo_partner_uid');
    return [...demoRooms.values()].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  }
  const { db, fs } = await loadFirestore();
  const map = new Map<string, WatchPartyRoom>();
  const snaps = await Promise.all(
    (['hostUid', 'partnerUid'] as const).map((field) =>
      withGetTimeout(
        fs.getDocs(fs.query(fs.collection(db, 'watch_party_rooms'), fs.where(field, '==', uid), fs.orderBy('updatedAt', 'desc'), fs.limit(20))),
        'watch party rooms',
      ),
    ),
  );
  for (const s of snaps) {
    for (const d of s.docs) map.set(d.id, parseFirestoreRoom(d.data(), d.id));
  }
  return [...map.values()].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
}

export function roomStream(roomId: string): Source<WatchPartyRoom | null> {
  if (!roomId) {
    return (l) => {
      queueMicrotask(() => l.data(null));
      return () => {};
    };
  }
  if (AgentMode.demo) {
    return (l) =>
      demoRoomChanges.source({
        data: (list) => l.data(list.find((r) => r.id === roomId) ?? null),
      });
  }
  return lazySource(() =>
    loadFirestore().then(({ db, fs }) => {
      const ref = fs.doc(db, 'watch_party_rooms', roomId);
      return withFirestoreTimeout(
        snapshots<DocumentData, WatchPartyRoom | null>(
          (next, error) => fs.onSnapshot(ref, (snap) => next(snap), error),
          (snap) => (snap.exists() ? parseFirestoreRoom(snap.data(), snap.id) : null),
        ),
        // A paused room is quiet for hours; 240s avoids 90s re-attach churn.
        { label: `watch-party-room-${roomId}`, idleMs: 240_000 },
      );
    }),
  );
}

export async function createWatchPartyRoom(opts: {
  hostUid: string;
  hostName: string;
  partnerUid: string;
  partnerName: string;
  name: string;
  media?: MediaRef;
}): Promise<WatchPartyRoom> {
  const now = new Date();
  const room: WatchPartyRoom = {
    id: `demo_${now.getTime()}`,
    name: opts.name.trim() || 'Our room',
    hostUid: opts.hostUid,
    hostName: opts.hostName,
    partnerUid: opts.partnerUid,
    partnerName: opts.partnerName,
    ...roomMediaFields(opts.media),
    ...EVERGLOW_SERVER,
    positionAt: now,
    updatedAt: now,
    updatedBy: opts.hostUid,
    createdAt: now,
    active: true,
  };
  if (AgentMode.demo) {
    demoRooms.set(room.id, room);
    demoRoomChanges.emit();
    return room;
  }
  const { db, fs } = await loadFirestore();
  const ref = fs.doc(fs.collection(db, 'watch_party_rooms'));
  const saved = { ...room, id: ref.id };
  await withGetTimeout(fs.setDoc(ref, {
    name: saved.name,
    hostUid: saved.hostUid,
    hostName: saved.hostName,
    partnerUid: saved.partnerUid,
    partnerName: saved.partnerName,
    mediaType: saved.mediaType,
    tmdbId: saved.tmdbId,
    ...(saved.malId != null ? { malId: saved.malId } : {}),
    isAnime: saved.isAnime,
    ...(saved.season != null ? { season: saved.season } : {}),
    ...(saved.episode != null ? { episode: saved.episode } : {}),
    ...(saved.episodeCount != null ? { episodeCount: saved.episodeCount } : {}),
    title: saved.title,
    posterPath: saved.posterPath,
    serverType: saved.serverType,
    serverName: saved.serverName,
    serverHost: saved.serverHost,
    captionsOn: saved.captionsOn,
    proxyEnabled: saved.proxyEnabled,
    state: saved.state,
    currentTime: saved.currentTime,
    updatedBy: saved.updatedBy,
    active: true,
    createdAt: fs.serverTimestamp(),
    updatedAt: fs.serverTimestamp(),
    positionAt: fs.serverTimestamp(),
  }), 'watch-party room create', 15_000, true);
  return saved;
}

export async function updateWatchPartyRoom(roomId: string, patch: Record<string, unknown>): Promise<void> {
  const clean = stripPatchMediaTokens(patch);
  const updatesPosition = clean.state != null || clean.currentTime != null;
  if (AgentMode.demo) {
    const cur = demoRooms.get(roomId);
    if (cur) {
      const now = new Date();
      demoRooms.set(roomId, {
        ...cur,
        ...clean,
        updatedAt: now,
        ...(updatesPosition ? { positionAt: now } : {}),
      } as WatchPartyRoom);
      demoRoomChanges.emit();
    }
    return;
  }
  const { db, fs } = await loadFirestore();
  await withGetTimeout(
    fs.updateDoc(fs.doc(db, 'watch_party_rooms', roomId), {
      ...clean,
      updatedAt: fs.serverTimestamp(),
      ...(updatesPosition ? { positionAt: fs.serverTimestamp() } : {}),
    }),
    'watch-party room update',
    15_000,
    true,
  );
}

/**
 * Strips bearer media tokens from any patch before it reaches Firestore:
 * room docs are readable by the partner (and, for community rooms, every
 * profile), so a token-bearing proxy URL must never be persisted. Tokens
 * are re-attached at fetch time via withMediaToken.
 */
export function stripPatchMediaTokens(patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...patch };
  for (const key of ['streamUrl', 'subtitleUrl']) {
    const v = out[key];
    if (typeof v === 'string' && v.includes('t=')) {
      try {
        const u = new URL(v, window.location.href);
        u.searchParams.delete('t');
        u.searchParams.delete('_r');
        out[key] = u.toString();
      } catch {
        out[key] = '';
      }
    }
  }
  return out;
}

/** `WatchPartyService.updateMedia`: swap the room to a new title, paused at 0 on the Everglow server. */
export async function updateRoomMedia(roomId: string, media: MediaRef, updatedBy: string): Promise<void> {
  if (AgentMode.demo) {
    const cur = demoRooms.get(roomId);
    if (!cur) return;
    const now = new Date();
    demoRooms.set(roomId, {
      ...cur,
      ...roomMediaFields(media),
      ...EVERGLOW_SERVER,
      subtitleUrl: undefined,
      positionAt: now,
      updatedAt: now,
      updatedBy,
      active: true,
    });
    demoRoomChanges.emit();
    return;
  }
  try {
    const { db, fs } = await loadFirestore();
    await withGetTimeout(fs.updateDoc(fs.doc(db, 'watch_party_rooms', roomId), {
      ...roomMediaFields(media),
      malId: media.malId ?? fs.deleteField(),
      season: media.season ?? fs.deleteField(),
      episode: media.episode ?? fs.deleteField(),
      episodeCount: media.episodeCount ?? fs.deleteField(),
      ...EVERGLOW_SERVER,
      streamUrl: fs.deleteField(),
      subtitleUrl: fs.deleteField(),
      positionAt: fs.serverTimestamp(),
      updatedAt: fs.serverTimestamp(),
      updatedBy,
      active: true,
    }), 'watch-party update media', 15_000, true);
  } catch (e) {
    Logger.e(`WatchParty: updateMedia failed for ${roomId}`, e);
    throw e;
  }
}

export async function deleteWatchPartyRoom(roomId: string): Promise<void> {
  if (AgentMode.demo) {
    demoRooms.delete(roomId);
    demoRoomChanges.emit();
    return;
  }
  const { db, fs } = await loadFirestore();
  await withGetTimeout(fs.deleteDoc(fs.doc(db, 'watch_party_rooms', roomId)), 'watch-party room delete', 15_000, true);
}

/** `WatchPartyChatService.clearMessages`. */
export async function clearRoomChat(roomId: string): Promise<void> {
  if (!roomId) return;
  if (AgentMode.demo) {
    demoChat.delete(roomId);
    demoChatChanges.emit();
    return;
  }
  const { db, fs } = await loadFirestore();
  const messagesCol = fs.collection(db, 'watch_party_chats', roomId, 'messages');
  while (true) {
    const snap = await withGetTimeout(fs.getDocs(fs.query(messagesCol, fs.limit(450))), 'party chat clear scan');
    if (snap.empty) break;
    const batch = fs.writeBatch(db);
    for (const d of snap.docs) batch.delete(d.ref);
    await withGetTimeout(batch.commit(), 'party chat clear commit', 15_000, true);
    if (snap.docs.length < 450) break;
  }
}

export function createRoomChatStream(
  collectionName: string,
  roomId: string,
  demoChanges: Changes<Record<string, WatchPartyChatMessage[]>>,
  defaultSender: string,
  labelPrefix: string,
): Source<WatchPartyChatMessage[]> {
  if (!roomId) {
    return (l) => {
      queueMicrotask(() => l.data([]));
      return () => {};
    };
  }
  if (AgentMode.demo) {
    return (l) =>
      demoChanges.source({
        data: (all) => l.data(all[roomId] ?? []),
      });
  }
  return lazySource(() =>
    loadFirestore().then(({ db, fs }) => {
      // ci:dynamic-collection watch_party_chats/community_watch_rooms (roomChatStream + communityRoomChatStream call sites)
      const q = fs.query(fs.collection(db, collectionName, roomId, 'messages'), fs.orderBy('timestamp', 'desc'), fs.limit(200));
      return withFirestoreTimeout(
        snapshots<QuerySnapshot<DocumentData>, WatchPartyChatMessage[]>(
          (next, error) => fs.onSnapshot(q, next, error),
          (s) =>
            s.docs
              .map((d) => {
                const data = d.data();
                const ts = data.timestamp as Timestamp | undefined;
                return {
                  id: d.id,
                  senderUid: String(data.senderUid ?? ''),
                  senderName: String(data.senderName ?? defaultSender),
                  text: String(data.text ?? ''),
                  timestamp: ts?.toDate ? ts.toDate() : new Date(),
                };
              })
              .reverse(),
        ),
        { label: `${labelPrefix}-${roomId}`, idleMs: 240_000 },
      );
    }),
  );
}

export async function sendFirestoreRoomChat(
  collectionName: string,
  roomId: string,
  senderUid: string,
  senderName: string,
  text: string,
  clientId: string | undefined,
  demoMap: Map<string, WatchPartyChatMessage[]>,
  demoChanges: Changes<Record<string, WatchPartyChatMessage[]>>,
  idPrefix: string,
  labelPrefix: string,
): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed || !roomId) return;
  if (AgentMode.demo) {
    const prev = demoMap.get(roomId) ?? [];
    demoMap.set(roomId, [
      ...prev,
      { id: clientId ?? `${idPrefix}_${Date.now()}`, senderUid, senderName, text: trimmed, timestamp: new Date() },
    ]);
    demoChanges.emit();
    return;
  }
  const { db, fs } = await loadFirestore();
  const payload = {
    senderUid,
    senderName,
    text: trimmed,
    timestamp: fs.serverTimestamp(),
  };
  // ci:dynamic-collection watch_party_chats/community_watch_rooms (roomChatStream + communityRoomChatStream call sites)
  if (clientId) {
    const ref = fs.doc(db, collectionName, roomId, 'messages', clientId);
    const existing = await withGetTimeout(fs.getDoc(ref), `${labelPrefix} dup-check`);
    if (!existing.exists()) await withGetTimeout(fs.setDoc(ref, payload), labelPrefix);
  } else {
    // ci:dynamic-collection watch_party_chats/community_watch_rooms (roomChatStream + communityRoomChatStream call sites)
    await withGetTimeout(fs.addDoc(fs.collection(db, collectionName, roomId, 'messages'), payload), labelPrefix);
  }
}

export function roomChatStream(roomId: string): Source<WatchPartyChatMessage[]> {
  return createRoomChatStream('watch_party_chats', roomId, demoChatChanges, 'User', 'watch-party-chat');
}

export async function sendRoomChatMessage(
  roomId: string,
  senderUid: string,
  senderName: string,
  text: string,
  clientId?: string,
): Promise<void> {
  if (!text.trim() || !roomId) return;
  if (!senderUid) throw new Error('Sign-in required before sending.');
  await sendFirestoreRoomChat(
    'watch_party_chats',
    roomId,
    senderUid,
    senderName,
    text,
    clientId,
    demoChat,
    demoChatChanges,
    'msg',
    'watch-party chat send',
  );
}
