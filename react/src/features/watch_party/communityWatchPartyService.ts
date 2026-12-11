import {
  addDoc,
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type DocumentData,
  type QuerySnapshot,
  type Timestamp,
} from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { auth, db } from '../../core/services/firebase';
import { Logger } from '../../core/system/logger';
import { fetchBounded, getIdTokenBounded } from '../../core/utils/abortTimeout';
import { Changes, snapshots, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';
import { stripPatchMediaTokens, type MediaRef, type WatchPartyChatMessage, type WatchPartyRoom } from './watchPartyService';

export interface CommunityWatchPartyRoom extends WatchPartyRoom {
  isCommunity: true;
  hasPassword: boolean;
}

// Capped at 64 (see markCommunityRoomUnlocked) and cleared on logout below.
const unlockedRooms = new Set<string>();

if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    unlockedRooms.clear();
  });
}

export function markCommunityRoomUnlocked(roomId: string): void {
  // Re-insert so a re-joined room counts as most-recent; evict oldest first.
  unlockedRooms.delete(roomId);
  unlockedRooms.add(roomId);
  while (unlockedRooms.size > 64) {
    const oldest = unlockedRooms.values().next().value;
    if (oldest === undefined) break;
    unlockedRooms.delete(oldest);
  }
}

export function isCommunityRoomUnlocked(roomId: string): boolean {
  return unlockedRooms.has(roomId);
}

function communityAccessUrls(): string[] {
  const direct = 'https://us-central1-everglow-1c6db.cloudfunctions.net/communityWatchPartyAccess';
  if (typeof window !== 'undefined' && /^https?:/i.test(window.location.protocol)) {
    const host = window.location.hostname;
    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0';
    return isLocal ? [direct] : ['/api/communityWatchPartyAccess', direct];
  }
  return [direct];
}

const demoCommunityRooms = new Map<string, CommunityWatchPartyRoom>();
const demoCommunityPasswords = new Map<string, string>();
const demoCommunityChanges = new Changes<CommunityWatchPartyRoom[]>(() =>
  [...demoCommunityRooms.values()].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()),
);

const demoCommunityChat = new Map<string, WatchPartyChatMessage[]>();
const demoCommunityChatChanges = new Changes<Record<string, WatchPartyChatMessage[]>>(() => {
  const out: Record<string, WatchPartyChatMessage[]> = {};
  for (const [id, list] of demoCommunityChat.entries()) out[id] = list;
  return out;
});

function seedDemoCommunityRooms() {
  if (demoCommunityRooms.size > 0) return;
  const now = new Date();
  const seeded: CommunityWatchPartyRoom[] = [
    {
      id: 'hub_open_anime',
      name: 'Open Anime Watch Party',
      hostUid: 'demo_octagram',
      hostName: 'octagram',
      partnerUid: '',
      partnerName: '',
      mediaType: 'tv',
      tmdbId: 21,
      malId: 21,
      isAnime: true,
      season: 1,
      episode: 1,
      episodeCount: 1000,
      title: 'Demo Anime Night',
      posterPath: 'assets/images/demo/poster-3.jpg',
      serverType: 'hls',
      serverName: 'Everglow Server',
      serverHost: 'everglow',
      captionsOn: true,
      proxyEnabled: false,
      state: 'paused',
      currentTime: 0,
      positionAt: now,
      updatedAt: now,
      updatedBy: 'demo_octagram',
      createdAt: now,
      active: true,
      isCommunity: true,
      hasPassword: false,
    },
    {
      id: 'hub_locked_movie',
      name: 'Friday Movie Night',
      hostUid: 'demo_breyan',
      hostName: 'breyan',
      partnerUid: '',
      partnerName: '',
      mediaType: 'movie',
      tmdbId: 550,
      isAnime: false,
      title: 'Demo Movie Night',
      posterPath: 'assets/images/demo/poster-1.jpg',
      serverType: 'hls',
      serverName: 'Everglow Server',
      serverHost: 'everglow',
      captionsOn: true,
      proxyEnabled: false,
      state: 'paused',
      currentTime: 0,
      positionAt: new Date(now.getTime() - 4 * 60_000),
      updatedAt: new Date(now.getTime() - 4 * 60_000),
      updatedBy: 'demo_breyan',
      createdAt: new Date(now.getTime() - 30 * 60_000),
      active: true,
      isCommunity: true,
      hasPassword: true,
    },
  ];
  for (const r of seeded) demoCommunityRooms.set(r.id, r);
  demoCommunityPasswords.set('hub_locked_movie', '1234');
}

function fromFirestoreCommunityRoom(data: Record<string, unknown>, id: string): CommunityWatchPartyRoom {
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
    name: String(data.name ?? 'Watch Party'),
    hostUid: String(data.hostUid ?? ''),
    hostName: String(data.hostName ?? 'Host'),
    partnerUid: '',
    partnerName: '',
    mediaType: String(data.mediaType ?? 'movie') === 'tv' ? 'tv' : 'movie',
    tmdbId: Number(data.tmdbId ?? 0) || 0,
    malId: typeof data.malId === 'number' ? data.malId : undefined,
    isAnime: data.isAnime === true,
    season: typeof data.season === 'number' ? data.season : undefined,
    episode: typeof data.episode === 'number' ? data.episode : undefined,
    episodeCount: typeof data.episodeCount === 'number' ? data.episodeCount : undefined,
    title: String(data.title ?? ''),
    posterPath: String(data.posterPath ?? ''),
    serverType: data.serverType === 'embed' ? 'embed' : 'hls',
    serverName: 'Everglow Server',
    serverHost: 'everglow',
    streamUrl: undefined,
    subtitleUrl: undefined,
    captionsOn: data.captionsOn !== false,
    proxyEnabled: false,
    state: data.state === 'playing' ? 'playing' : data.state === 'buffering' ? 'buffering' : 'paused',
    currentTime: Number(data.currentTime ?? 0) || 0,
    positionAt: data.positionAt ? toDate(data.positionAt) : undefined,
    updatedAt: toDate(data.updatedAt),
    updatedBy: String(data.updatedBy ?? ''),
    createdAt: toDate(data.createdAt),
    active: data.active === true,
    isCommunity: true,
    hasPassword: data.hasPassword === true,
  };
}

export function communityRoomsStream(): Source<CommunityWatchPartyRoom[]> {
  if (AgentMode.demo) {
    seedDemoCommunityRooms();
    return demoCommunityChanges.source;
  }
  const q = query(collection(db, 'community_watch_rooms'), orderBy('updatedAt', 'desc'), limit(30));
  return withFirestoreTimeout(
    snapshots<QuerySnapshot<DocumentData>, CommunityWatchPartyRoom[]>(
      (next, error) => onSnapshot(q, next, error),
      (snap) => snap.docs.map((d) => fromFirestoreCommunityRoom(d.data(), d.id)),
    ),
    // The room list changes rarely; 240s avoids 90s re-attach re-reads.
    { label: 'community-watch-rooms', idleMs: 240_000 },
  );
}

export function communityRoomStream(roomId: string): Source<CommunityWatchPartyRoom | null> {
  if (!roomId) {
    return (l) => {
      queueMicrotask(() => l.data(null));
      return () => {};
    };
  }
  if (AgentMode.demo) {
    seedDemoCommunityRooms();
    return (l) =>
      demoCommunityChanges.source({
        data: (list) => l.data(list.find((r) => r.id === roomId) ?? null),
      });
  }
  const ref = doc(db, 'community_watch_rooms', roomId);
  return withFirestoreTimeout(
    snapshots<DocumentData, CommunityWatchPartyRoom | null>(
      (next, error) => onSnapshot(ref, (snap) => next(snap), error),
      (snap) => (snap.exists() ? fromFirestoreCommunityRoom(snap.data(), snap.id) : null),
    ),
    // A paused room is quiet for hours; 240s avoids 90s re-attach churn.
    { label: `community-watch-room-${roomId}`, idleMs: 240_000 },
  );
}

export async function checkCommunityRoomMembership(roomId: string, uid: string): Promise<boolean> {
  if (!roomId || !uid) return false;
  if (isCommunityRoomUnlocked(roomId)) return true;
  if (AgentMode.demo) return false;
  try {
    const snap = await withGetTimeout(
      getDoc(doc(db, 'community_watch_rooms', roomId, 'members', uid)),
      'community watch room membership',
    );
    if (snap.exists()) {
      markCommunityRoomUnlocked(roomId);
      return true;
    }
  } catch (e) {
    Logger.e(`CommunityWatchParty: checkMembership failed for ${roomId}`, e);
  }
  return false;
}

export async function unlockCommunityWatchPartyRoom(
  roomId: string,
  candidatePassword: string,
): Promise<{ ok: boolean; error?: string }> {
  if (AgentMode.demo) {
    seedDemoCommunityRooms();
    const expected = demoCommunityPasswords.get(roomId);
    if (!expected || expected === candidatePassword.trim()) {
      markCommunityRoomUnlocked(roomId);
      return { ok: true };
    }
    return { ok: false, error: 'Incorrect room password.' };
  }
  const token = await getIdTokenBounded(auth.currentUser);
  if (!token) return { ok: false, error: 'Sign in required.' };
  let lastError = 'Could not verify room password.';
  for (const url of communityAccessUrls()) {
    try {
      const resp = await fetchBounded(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ action: 'unlockRoom', roomId, password: candidatePassword.trim() }),
        },
        10_000,
      );
      const data = (await resp.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (resp.ok && data.ok === true) {
        markCommunityRoomUnlocked(roomId);
        return { ok: true };
      }
      lastError = data.error || `HTTP ${resp.status}`;
      if (resp.status === 400 || resp.status === 401 || resp.status === 403 || resp.status === 404 || resp.status === 429) {
        return { ok: false, error: lastError };
      }
    } catch (e) {
      Logger.e(`CommunityWatchParty: unlockRoom ${url} failed`, e);
      lastError = 'Could not reach server. Try again.';
    }
  }
  return { ok: false, error: lastError };
}

export async function createCommunityWatchPartyRoom(opts: {
  hostUid: string;
  hostName: string;
  name: string;
  password?: string;
  media?: MediaRef;
}): Promise<CommunityWatchPartyRoom> {
  const now = new Date();
  const cleanName = opts.name.trim().slice(0, 80) || 'Watch Party';
  const cleanPassword = (opts.password ?? '').trim();
  const hasPassword = cleanPassword.length > 0;
  const m = opts.media;

  const clientRoomId = `hub_${now.getTime()}_${Math.random().toString(36).slice(2, 10)}`;
  const room: CommunityWatchPartyRoom = {
    id: clientRoomId,
    name: cleanName,
    hostUid: opts.hostUid,
    hostName: opts.hostName,
    partnerUid: '',
    partnerName: '',
    mediaType: m?.mediaType === 'tv' ? 'tv' : 'movie',
    tmdbId: m?.tmdbId ?? 0,
    malId: m?.malId,
    isAnime: m?.isAnime ?? false,
    season: m?.season,
    episode: m?.episode,
    episodeCount: m?.episodeCount,
    title: m?.title ?? '',
    posterPath: m?.posterPath ?? '',
    serverType: 'hls',
    serverName: 'Everglow Server',
    serverHost: 'everglow',
    captionsOn: true,
    proxyEnabled: false,
    state: 'paused',
    currentTime: 0,
    positionAt: now,
    updatedAt: now,
    updatedBy: opts.hostUid,
    createdAt: now,
    active: true,
    isCommunity: true,
    hasPassword,
  };

  if (AgentMode.demo) {
    demoCommunityRooms.set(room.id, room);
    if (hasPassword) demoCommunityPasswords.set(room.id, cleanPassword);
    markCommunityRoomUnlocked(room.id);
    demoCommunityChanges.emit();
    return room;
  }

  const token = await getIdTokenBounded(auth.currentUser);
  if (!token) throw new Error('Sign in required to host a room.');
  let lastError = 'Could not create watch party room.';
  for (const url of communityAccessUrls()) {
    try {
      const resp = await fetchBounded(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            action: 'createRoom',
            roomId: clientRoomId,
            name: cleanName,
            password: cleanPassword,
            media: m ?? null,
          }),
        },
        10_000,
      );
      const data = (await resp.json().catch(() => ({}))) as { roomId?: string; error?: string };
      if (resp.ok && data.roomId) {
        const saved: CommunityWatchPartyRoom = { ...room, id: data.roomId };
        markCommunityRoomUnlocked(saved.id);
        return saved;
      }
      // HTTP ok but body unreadable: the room likely committed server-side.
      // Retrying against the fallback URL would create a second room — bail
      // with the client room id instead (the server is idempotent on it).
      if (resp.ok) {
        const saved: CommunityWatchPartyRoom = { ...room, id: clientRoomId };
        markCommunityRoomUnlocked(saved.id);
        return saved;
      }
      lastError = data.error || `HTTP ${resp.status}`;
      if (resp.status === 400 || resp.status === 401 || resp.status === 403 || resp.status === 429) {
        throw new Error(lastError);
      }
    } catch (e) {
      const label = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      if (!/fetch|network|abort|timeout/i.test(label)) throw e;
      Logger.e(`CommunityWatchParty: createRoom ${url} failed`, e);
      lastError = e instanceof Error ? e.message : String(e);
    }
  }
  throw new Error(lastError);
}

export async function updateCommunityWatchPartyRoom(
  roomId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const safePatch: Record<string, unknown> = {
    ...stripPatchMediaTokens(patch),
    serverHost: 'everglow',
    serverName: 'Everglow Server',
  };
  if ('serverType' in patch && patch.serverType !== undefined) {
    safePatch.serverType = patch.serverType === 'embed' ? 'embed' : 'hls';
  } else {
    delete safePatch.serverType;
  }
  if (AgentMode.demo) {
    const cur = demoCommunityRooms.get(roomId);
    if (cur) {
      demoCommunityRooms.set(roomId, { ...cur, ...safePatch, updatedAt: new Date() } as CommunityWatchPartyRoom);
      demoCommunityChanges.emit();
    }
    return;
  }
  await withGetTimeout(
    updateDoc(doc(db, 'community_watch_rooms', roomId), {
      ...safePatch,
      updatedAt: serverTimestamp(),
      ...(safePatch.state != null || safePatch.currentTime != null ? { positionAt: serverTimestamp() } : {}),
    }),
    'community watch-party room update',
    15_000,
    true,
  );
}

export async function updateCommunityRoomMedia(
  roomId: string,
  media: MediaRef,
  updatedBy: string,
): Promise<void> {
  if (AgentMode.demo) {
    const cur = demoCommunityRooms.get(roomId);
    if (!cur) return;
    const now = new Date();
    demoCommunityRooms.set(roomId, {
      ...cur,
      mediaType: media.mediaType === 'tv' ? 'tv' : 'movie',
      tmdbId: media.tmdbId,
      malId: media.malId,
      isAnime: media.isAnime,
      season: media.season,
      episode: media.episode,
      episodeCount: media.episodeCount,
      title: media.title,
      posterPath: media.posterPath,
      serverType: 'hls',
      serverName: 'Everglow Server',
      serverHost: 'everglow',
      state: 'paused',
      currentTime: 0,
      positionAt: now,
      updatedAt: now,
      updatedBy,
      active: true,
    });
    demoCommunityChanges.emit();
    return;
  }
  try {
    await withGetTimeout(updateDoc(doc(db, 'community_watch_rooms', roomId), {
      mediaType: media.mediaType === 'tv' ? 'tv' : 'movie',
      tmdbId: media.tmdbId,
      malId: media.malId ?? deleteField(),
      season: media.season ?? deleteField(),
      episode: media.episode ?? deleteField(),
      episodeCount: media.episodeCount ?? deleteField(),
      isAnime: media.isAnime,
      title: media.title,
      posterPath: media.posterPath,
      serverType: 'hls',
      serverName: 'Everglow Server',
      serverHost: 'everglow',
      state: 'paused',
      currentTime: 0,
      positionAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy,
    }), 'community watch-party update media', 15_000, true);
  } catch (e) {
    Logger.e(`CommunityWatchParty: updateMedia failed for ${roomId}`, e);
    throw e;
  }
}

export async function deleteCommunityWatchPartyRoom(roomId: string): Promise<void> {
  if (AgentMode.demo) {
    demoCommunityRooms.delete(roomId);
    demoCommunityChanges.emit();
    return;
  }
  await withGetTimeout(deleteDoc(doc(db, 'community_watch_rooms', roomId)), 'community watch-party room delete', 15_000, true);
}

export function communityRoomChatStream(roomId: string): Source<WatchPartyChatMessage[]> {
  if (!roomId) {
    return (l) => {
      queueMicrotask(() => l.data([]));
      return () => {};
    };
  }
  if (AgentMode.demo) {
    return (l) =>
      demoCommunityChatChanges.source({
        data: (all) => l.data(all[roomId] ?? []),
      });
  }
  const q = query(collection(db, 'community_watch_rooms', roomId, 'messages'), orderBy('timestamp', 'desc'), limit(200));
  return withFirestoreTimeout(
    snapshots<QuerySnapshot<DocumentData>, WatchPartyChatMessage[]>(
      (next, error) => onSnapshot(q, next, error),
      (snap) =>
        snap.docs
          .map((d) => {
            const data = d.data();
            const ts = data.timestamp as Timestamp | undefined;
            return {
              id: d.id,
              senderUid: String(data.senderUid ?? ''),
              senderName: String(data.senderName ?? 'member'),
              text: String(data.text ?? ''),
              timestamp: ts?.toDate ? ts.toDate() : new Date(),
            };
          })
          .reverse(),
    ),
    // A quiet chat window re-bills its whole limit(200) on every 90s re-attach.
    { label: `community-watch-chat-${roomId}`, idleMs: 240_000 },
  );
}

export async function sendCommunityRoomChatMessage(
  roomId: string,
  senderUid: string,
  senderName: string,
  text: string,
  clientId?: string,
): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed || !roomId) return;
  if (!senderUid || !senderName) throw new Error('Sign-in required before sending.');
  if (AgentMode.demo) {
    const prev = demoCommunityChat.get(roomId) ?? [];
    demoCommunityChat.set(roomId, [
      ...prev,
      { id: clientId ?? `cmsg_${Date.now()}`, senderUid, senderName, text: trimmed, timestamp: new Date() },
    ]);
    demoCommunityChatChanges.emit();
    return;
  }
  const payload = {
    senderUid,
    senderName,
    text: trimmed,
    timestamp: serverTimestamp(),
  };
  // Deterministic doc id + deadline (global-chat pattern). Payload fields
  // are unchanged, so the create-only hasOnly([...]) rule still passes.
  if (clientId) {
    const ref = doc(db, 'community_watch_rooms', roomId, 'messages', clientId);
    const existing = await withGetTimeout(getDoc(ref), 'community watch chat send dup-check');
    if (!existing.exists()) await withGetTimeout(setDoc(ref, payload), 'community watch chat send');
  } else {
    await withGetTimeout(
      addDoc(collection(db, 'community_watch_rooms', roomId, 'messages'), payload),
      'community watch chat send',
    );
  }
}
