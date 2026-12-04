import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  setDoc,
  where,
  type DocumentData,
  type DocumentSnapshot,
  type QuerySnapshot,
} from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { auth, db } from '../../core/services/firebase';
import { Logger } from '../../core/system/logger';
import { Prefs } from '../../core/system/prefs';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';
import { just, snapshots, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';
import { catalogProxyGet } from '../../shared/utils/catalogProxy';
import {
  deserializeLovedTracks,
  deserializeMusicStats,
  deserializeOnThisDay,
  hasAnyMusicStats,
  mergeMusicStats,
  mergeRecentTracks,
  mergeShowdownArtwork,
  musicStatusToMap,
  musicStatusTrackKey,
  normTrackText,
  serializeLovedTracks,
  serializeMusicStats,
  serializeOnThisDay,
} from './jukeboxPure';

export const LASTFM_USER_KHENT = 'khentsgdz';
export const LASTFM_USER_CLAIR = 'clairjassen';
export const DEFAULT_SHOWDOWN_ARTIST = 'Ethel Cain';

export type LeaderboardScope = string;

const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;

export function currentManilaYear(): number {
  return new Date(Date.now() + MANILA_OFFSET_MS).getUTCFullYear();
}

export function currentManilaMonthDay(): string {
  const shifted = new Date(Date.now() + MANILA_OFFSET_MS);
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${month}-${day}`;
}

export function defaultLeaderboardScope(): LeaderboardScope {
  return String(currentManilaYear());
}

export function leaderboardScopeOptions(): Array<{ id: LeaderboardScope; label: string }> {
  const yr = currentManilaYear();
  const opts: Array<{ id: LeaderboardScope; label: string }> = [];
  if (yr < 2027) {
    opts.push({ id: '2027', label: '2027' });
  }
  opts.push({ id: String(yr), label: String(yr) });
  if (yr > 2026) {
    opts.push({ id: String(yr - 1), label: String(yr - 1) });
  }
  opts.push({ id: 'all', label: 'All Time' });
  return opts;
}

export const FUNCTIONS_BASE_URL = 'https://us-central1-everglow-1c6db.cloudfunctions.net';

export function functionEndpointUrl(endpoint: string): string {
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host !== 'localhost' && host !== '127.0.0.1' && host !== '0.0.0.0') {
      return `/api/${endpoint}`;
    }
  }
  return `${FUNCTIONS_BASE_URL}/${endpoint}`;
}

export interface MusicStatus {
  username: string;
  trackName: string;
  artistName: string;
  albumName: string;
  imageUrl: string | null;
  isPlaying: boolean;
  spotifyUrl: string;
  timestamp: Date | null;
  spotifyTrackId?: string | null;
  spotifyEmbedUrl?: string | null;
  previewUrl?: string | null;
}

export interface TopMusicTrack {
  rank: number;
  trackName: string;
  artistName: string;
  albumName?: string | null;
  playCount: number;
  imageUrl: string | null;
  spotifyUrl: string;
  mbid?: string | null;
}

export interface ShowdownTrack {
  trackName: string;
  khentPlays: number;
  clairPlays: number;
  imageUrl: string | null;
  spotifyUrl: string;
  mbid?: string | null;
}

export interface ArtistSuggestion {
  name: string;
  listeners: number;
  imageUrl: string | null;
}

export interface SpotifyLinkState {
  isLinked: boolean;
  spotifyUserId: string | null;
  displayName: string | null;
}

export function emptyMusicStatus(username: string): MusicStatus {
  return {
    username,
    trackName: 'Silent Night',
    artistName: 'Unknown Artist',
    albumName: '',
    imageUrl: null,
    isPlaying: false,
    spotifyUrl: 'https://open.spotify.com/search/Unknown%20Artist',
    timestamp: null,
  };
}

export function pickLastfmImageUrl(images: unknown): string | null {
  if (!Array.isArray(images)) return null;
  const preferred = ['extralarge', 'large', 'medium', 'small'];
  for (const size of preferred) {
    const match = images.find((img) => img && typeof img === 'object' && (img as Record<string, unknown>).size === size);
    const url = match && typeof match === 'object' ? String((match as Record<string, unknown>)['#text'] ?? '').trim() : '';
    if (url && !url.includes('2a96cbd8b46e442fc41c2b86b821562f')) return url;
  }
  return null;
}

function parseMusicStatusFromMap(d: Record<string, unknown>, fallbackUser: string): MusicStatus {
  const username = String(d.username ?? fallbackUser);
  const trackName = String(d.trackName ?? 'Silent Night');
  const artistName = String(d.artistName ?? 'Unknown Artist');
  const rawAlbum = typeof d.albumName === 'string' ? d.albumName : null;
  const albumName = rawAlbum != null && rawAlbum !== 'No Album' ? rawAlbum : '';
  const rawTs = d.timestamp;
  let timestamp: Date | null = null;
  if (typeof rawTs === 'string') {
    const parsed = new Date(rawTs);
    if (!Number.isNaN(parsed.getTime())) timestamp = parsed;
  }
  return {
    username,
    trackName,
    artistName,
    albumName,
    imageUrl: typeof d.imageUrl === 'string' && d.imageUrl ? d.imageUrl : null,
    isPlaying: d.isPlaying === true,
    spotifyUrl: String(d.spotifyUrl ?? ''),
    timestamp,
    spotifyTrackId: typeof d.spotifyTrackId === 'string' ? d.spotifyTrackId : null,
    spotifyEmbedUrl: typeof d.spotifyEmbedUrl === 'string' ? d.spotifyEmbedUrl : null,
    previewUrl: typeof d.previewUrl === 'string' ? d.previewUrl : null,
  };
}

export async function getIdToken(): Promise<string | null> {
  if (AgentMode.isActive.value && AgentMode.useDemoData.value) return null;
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken();
  } catch {
    return null;
  }
}

let cacheGeneration = 0;

function currentSessionUid(): string {
  return auth.currentUser?.uid ?? '';
}

function isCurrentSession(gen: number, uid: string): boolean {
  return gen === cacheGeneration && uid !== '' && auth.currentUser?.uid === uid;
}

const lastfmInFlight = new Map<string, Promise<Record<string, unknown> | null>>();
clearOnLogout(lastfmInFlight);

export async function fetchLastfmJson(params: Record<string, string>): Promise<Record<string, unknown> | null> {
  const gen = cacheGeneration;
  const uid = currentSessionUid();
  if (!uid) return null;
  const sortedEntries = Object.entries({ ...params, format: 'json' }).sort(([a], [b]) => a.localeCompare(b));
  const qs = new URLSearchParams(sortedEntries).toString();
  const key = `${gen}|${uid}|${qs}`;
  const existing = lastfmInFlight.get(key);
  if (existing) return existing;

  const task = (async (): Promise<Record<string, unknown> | null> => {
    const token = await getIdToken();
    if (!token || !isCurrentSession(gen, uid)) return null;
    try {
      const resp = await fetch(`${functionEndpointUrl('proxyLastfm')}?${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(12000),
      });
      if (!resp.ok) return null;
      return (await resp.json()) as Record<string, unknown>;
    } catch (e) {
      Logger.w(`Last.fm proxy fetch failed: ${String(e)}`);
      return null;
    }
  })();

  lastfmInFlight.set(key, task);
  try {
    return await task;
  } finally {
    if (lastfmInFlight.get(key) === task) lastfmInFlight.delete(key);
  }
}

export function musicStatusSource(): Source<Record<string, MusicStatus>> {
  if (AgentMode.isActive.value && AgentMode.useDemoData.value) {
    return just({
      [LASTFM_USER_KHENT]: {
        ...emptyMusicStatus(LASTFM_USER_KHENT),
        trackName: 'Demo Track One',
        artistName: 'Demo Artist A',
        imageUrl: '/images/demo/poster-2.jpg',
        isPlaying: true,
        timestamp: new Date(),
      },
      [LASTFM_USER_CLAIR]: {
        ...emptyMusicStatus(LASTFM_USER_CLAIR),
        trackName: 'Demo Track Two',
        artistName: 'Demo Artist B',
        imageUrl: '/images/demo/poster-3.jpg',
        timestamp: new Date(Date.now() - 2 * 3_600_000),
      },
    });
  }

  const q = query(collection(db, 'music_status'), where(documentId(), 'in', [LASTFM_USER_KHENT, LASTFM_USER_CLAIR]), limit(10));
  return withFirestoreTimeout(
    snapshots<QuerySnapshot<DocumentData>, Record<string, MusicStatus>>(
      (next, error) => onSnapshot(q, next, error),
      (snap) => {
        const out: Record<string, MusicStatus> = {
          [LASTFM_USER_KHENT]: emptyMusicStatus(LASTFM_USER_KHENT),
          [LASTFM_USER_CLAIR]: emptyMusicStatus(LASTFM_USER_CLAIR),
        };
        for (const d of snap.docs) {
          out[d.id] = parseMusicStatusFromMap(d.data() as Record<string, unknown>, d.id);
        }
        return out;
      },
    ),
    { label: 'music-status' },
  );
}

export function spotifyTokenSource(uid: string | null): Source<SpotifyLinkState> {
  const empty: SpotifyLinkState = { isLinked: false, spotifyUserId: null, displayName: null };
  if (!uid || (AgentMode.isActive.value && AgentMode.useDemoData.value)) {
    return just(empty);
  }
  const ref = doc(db, 'spotify_tokens', uid);
  return withFirestoreTimeout(
    snapshots<DocumentSnapshot<DocumentData>, SpotifyLinkState>(
      (next, error) => onSnapshot(ref, next, error),
      (snap) => {
        const d = snap.data() as Record<string, unknown> | undefined;
        if (!snap.exists() || !d) return empty;
        return {
          isLinked: d.access_token != null,
          spotifyUserId: typeof d.spotify_user_id === 'string' ? d.spotify_user_id : null,
          displayName: typeof d.spotify_display_name === 'string' ? d.spotify_display_name : null,
        };
      },
    ),
    { label: 'spotify-token' },
  );
}

/** Unlinks Spotify by deleting this user's own token doc, as spotify_auth_service.dart does. */
export async function disconnectSpotify(): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  await deleteDoc(doc(db, 'spotify_tokens', uid));
}

const SPOTIFY_VERIFIER_KEY = 'spotify_code_verifier';
const SPOTIFY_STATE_KEY = 'spotify_oauth_state';
const SPOTIFY_SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-recently-played',
];

const spotifyRedirectUri = () => `${window.location.origin}/spotify/callback`;

function generateVerifier(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const bytes = crypto.getRandomValues(new Uint8Array(64));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

async function challengeFor(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  let bin = '';
  for (const b of digest) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** Starts the Spotify PKCE sign-in (spotify_auth_service.dart linkSpotify). */
export async function linkSpotify(options?: { forceDialog?: boolean }): Promise<void> {
  const clientId = (import.meta.env.VITE_SPOTIFY_CLIENT_ID as string | undefined) ?? '';
  if (clientId === '') {
    Logger.w('SpotifyAuth: VITE_SPOTIFY_CLIENT_ID missing');
    throw new Error('Spotify not configured (missing client ID)');
  }
  const opened = window.open('', '_blank');
  if (!opened) {
    throw new Error(
      `Could not open Spotify auth — pop-up blocked? Allow pop-ups for ${window.location.origin} and try again.`,
    );
  }
  opened.opener = null;
  try {
    const verifier = generateVerifier();
    const state = generateVerifier();
    const challenge = await challengeFor(verifier);
    Prefs.set(SPOTIFY_VERIFIER_KEY, verifier);
    Prefs.set(SPOTIFY_STATE_KEY, state);
    const params = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: spotifyRedirectUri(),
      scope: SPOTIFY_SCOPES.join(' '),
      code_challenge_method: 'S256',
      code_challenge: challenge,
      state,
      show_dialog: options?.forceDialog ? 'true' : 'false',
    });
    const url = `https://accounts.spotify.com/authorize?${params.toString()}`;
    opened.location.replace(url);
  } catch (e) {
    opened.close();
    throw e;
  }
}

/** Trades the returned code for tokens through the spotifyExchange helper. */
export async function handleSpotifyCallback(code: string, state?: string | null): Promise<boolean> {
  try {
    const expectedState = Prefs.getString(SPOTIFY_STATE_KEY);
    Prefs.remove(SPOTIFY_STATE_KEY);
    if (!expectedState || !state || state !== expectedState) {
      Logger.w('SpotifyAuth: state mismatch or missing');
      return false;
    }
    const verifier = Prefs.getString(SPOTIFY_VERIFIER_KEY);
    if (!verifier) {
      Logger.w('SpotifyAuth: missing PKCE verifier');
      return false;
    }
    const token = await auth.currentUser?.getIdToken();
    if (!token) throw new Error('Not authenticated');
    const body = JSON.stringify({
      code,
      redirectUri: spotifyRedirectUri(),
      codeVerifier: verifier,
    });
    const post = (url: string) =>
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body,
        signal: AbortSignal.timeout(12000),
      });
    const primaryUrl = functionEndpointUrl('spotifyExchange');
    const fallbackUrl =
      primaryUrl.startsWith('/api/') ? `${FUNCTIONS_BASE_URL}/spotifyExchange` : '/api/spotifyExchange';
    let res: Response;
    try {
      res = await post(primaryUrl);
      if (res.status === 404) throw new Error('404');
    } catch {
      res = await post(fallbackUrl);
    }
    if (res.status !== 200) {
      Logger.e(`spotifyExchange failed ${res.status}: ${await res.text()}`);
      return false;
    }
    Prefs.remove(SPOTIFY_VERIFIER_KEY);
    return true;
  } catch (e) {
    Logger.e('spotifyExchange error', e);
    return false;
  }
}

export interface MusicStatsData {
  topTracks: TopMusicTrack[];
  recentTracks: MusicStatus[];
  clairTopTracks: TopMusicTrack[];
  clairRecentTracks: MusicStatus[];
  khentTotalPlays: number;
  clairTotalPlays: number;
  needsSpotifyRecentScope?: boolean;
}

function demoMusicStats(): MusicStatsData {
  const makeTop = (user: 'khent' | 'clair'): TopMusicTrack[] =>
    user === 'khent'
      ? [
          { rank: 1, trackName: 'Demo Track One', artistName: 'Demo Artist A', albumName: 'Starlight EP', playCount: 326, imageUrl: '/images/demo/poster-1.jpg', spotifyUrl: 'https://open.spotify.com' },
          { rank: 2, trackName: 'Demo Track Two', artistName: 'Demo Artist B', albumName: 'Midnight', playCount: 280, imageUrl: '/images/demo/poster-2.jpg', spotifyUrl: 'https://open.spotify.com' },
          { rank: 3, trackName: 'Demo Track Three', artistName: 'Demo Artist C', albumName: 'Everglow', playCount: 244, imageUrl: '/images/demo/poster-3.jpg', spotifyUrl: 'https://open.spotify.com' },
          { rank: 4, trackName: 'Demo Track Four', artistName: 'Demo Artist A', albumName: 'Starlight EP', playCount: 198, imageUrl: '/images/demo/poster-4.jpg', spotifyUrl: 'https://open.spotify.com' },
        ]
      : [
          { rank: 1, trackName: 'Demo Song Alpha', artistName: 'Demo Artist D', albumName: 'Moonlight', playCount: 288, imageUrl: '/images/demo/poster-2.jpg', spotifyUrl: 'https://open.spotify.com' },
          { rank: 2, trackName: 'Demo Song Beta', artistName: 'Demo Artist E', albumName: 'Velvet', playCount: 211, imageUrl: '/images/demo/poster-3.jpg', spotifyUrl: 'https://open.spotify.com' },
          { rank: 3, trackName: 'Demo Song Gamma', artistName: 'Demo Artist F', albumName: 'Blossom', playCount: 195, imageUrl: '/images/demo/poster-4.jpg', spotifyUrl: 'https://open.spotify.com' },
          { rank: 4, trackName: 'Demo Song Delta', artistName: 'Demo Artist D', albumName: 'Moonlight', playCount: 167, imageUrl: '/images/demo/poster-1.jpg', spotifyUrl: 'https://open.spotify.com' },
        ];
  const now = Date.now();
  const makeRecent = (username: string): MusicStatus[] => [
    { username, trackName: 'Demo Recent One', artistName: 'Demo Artist A', albumName: 'Starlight EP', imageUrl: '/images/demo/poster-1.jpg', isPlaying: false, spotifyUrl: 'https://open.spotify.com', timestamp: new Date(now - 6 * 60_000) },
    { username, trackName: 'Demo Recent Two', artistName: 'Demo Artist B', albumName: 'Midnight', imageUrl: '/images/demo/poster-2.jpg', isPlaying: false, spotifyUrl: 'https://open.spotify.com', timestamp: new Date(now - 24 * 60_000) },
    { username, trackName: 'Demo Recent Three', artistName: 'Demo Artist C', albumName: 'Everglow', imageUrl: '/images/demo/poster-3.jpg', isPlaying: false, spotifyUrl: 'https://open.spotify.com', timestamp: new Date(now - 2 * 3600_000) },
  ];
  return {
    topTracks: makeTop('khent'),
    recentTracks: makeRecent(LASTFM_USER_KHENT),
    clairTopTracks: makeTop('clair'),
    clairRecentTracks: makeRecent(LASTFM_USER_CLAIR),
    khentTotalPlays: 8474,
    clairTotalPlays: 8292,
  };
}

interface SpotifyPlaybackResult {
  connected: boolean;
  isPlaying: boolean;
  current: MusicStatus | null;
  recentTracks: MusicStatus[];
  needsRecentScope?: boolean;
}

function mapSpotifyTrackPayload(raw: Record<string, unknown>, username: string): MusicStatus | null {
  const trackName = typeof raw.trackName === 'string' ? raw.trackName.trim() : '';
  if (!trackName) return null;
  const artistName = typeof raw.artistName === 'string' ? raw.artistName.trim() : '';
  const albumName = typeof raw.albumName === 'string' ? raw.albumName.trim() : '';
  const trackId = typeof raw.trackId === 'string' && raw.trackId ? raw.trackId : null;
  const spotifyUrl =
    typeof raw.spotifyUrl === 'string' && raw.spotifyUrl
      ? raw.spotifyUrl
      : trackId
        ? `https://open.spotify.com/track/${trackId}`
        : `https://open.spotify.com/search/${encodeURIComponent(`${artistName} ${trackName}`)}`;
  const rawTs = raw.timestamp;
  let timestamp: Date | null = null;
  if (typeof rawTs === 'number' && Number.isFinite(rawTs) && rawTs > 0) {
    timestamp = new Date(rawTs);
  } else if (typeof rawTs === 'string') {
    const parsed = new Date(rawTs);
    if (!Number.isNaN(parsed.getTime())) timestamp = parsed;
  }
  return {
    username,
    trackName,
    artistName,
    albumName,
    imageUrl: typeof raw.imageUrl === 'string' && raw.imageUrl ? raw.imageUrl : null,
    isPlaying: raw.isPlaying === true,
    spotifyUrl,
    timestamp,
    spotifyTrackId: trackId,
    spotifyEmbedUrl: typeof raw.embedUrl === 'string' ? raw.embedUrl : trackId ? `https://open.spotify.com/embed/track/${trackId}` : null,
    previewUrl: typeof raw.previewUrl === 'string' ? raw.previewUrl : null,
  };
}

const SPOTIFY_PLAYBACK_TTL_MS = 10_000;
const spotifyPlaybackInFlight = new Map<string, Promise<SpotifyPlaybackResult | null>>();
const spotifyPlaybackCache = new Map<string, { at: number; value: SpotifyPlaybackResult }>();
clearOnLogout(spotifyPlaybackInFlight, spotifyPlaybackCache);

export async function fetchSpotifyPlayback(
  includeRecent: boolean,
  username: string,
): Promise<SpotifyPlaybackResult | null> {
  const gen = cacheGeneration;
  const uid = currentSessionUid();
  if (!uid) return null;
  const cacheKey = `${gen}|${uid}|${username}|${includeRecent ? '1' : '0'}`;
  const cached = spotifyPlaybackCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SPOTIFY_PLAYBACK_TTL_MS) {
    return cached.value;
  }
  const existing = spotifyPlaybackInFlight.get(cacheKey);
  if (existing) return existing;

  const qs = includeRecent ? '?includeRecent=1' : '';
  const task = (async (): Promise<SpotifyPlaybackResult | null> => {
    const token = await getIdToken();
    if (!token || !isCurrentSession(gen, uid)) return null;
    try {
      const resp = await fetch(`${functionEndpointUrl('spotifyCurrentlyPlaying')}${qs}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as Record<string, unknown>;
      if (data.connected !== true) {
        const res: SpotifyPlaybackResult = { connected: false, isPlaying: false, current: null, recentTracks: [] };
        if (isCurrentSession(gen, uid)) spotifyPlaybackCache.set(cacheKey, { at: Date.now(), value: res });
        return res;
      }
      const current = mapSpotifyTrackPayload(data, username);
      const recentTracks = Array.isArray(data.recentTracks)
        ? data.recentTracks
            .map((item) =>
              item && typeof item === 'object' ? mapSpotifyTrackPayload(item as Record<string, unknown>, username) : null,
            )
            .filter((item): item is MusicStatus => item !== null)
        : [];
      const res: SpotifyPlaybackResult = {
        connected: true,
        isPlaying: data.isPlaying === true,
        current,
        recentTracks,
        needsRecentScope: data.needsRecentScope === true,
      };
      if (isCurrentSession(gen, uid)) spotifyPlaybackCache.set(cacheKey, { at: Date.now(), value: res });
      return res;
    } catch (e) {
      Logger.w(`Spotify playback fetch failed: ${String(e)}`);
      return null;
    }
  })();

  spotifyPlaybackInFlight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    if (spotifyPlaybackInFlight.get(cacheKey) === task) spotifyPlaybackInFlight.delete(cacheKey);
  }
}

const lastSyncedTrackKeys: Record<string, string> = {};
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    for (const key of Object.keys(lastSyncedTrackKeys)) delete lastSyncedTrackKeys[key];
  });
}

export async function syncMusicStatusPoll(
  currentUsername: string | null,
  _existingStatuses?: Record<string, MusicStatus>,
): Promise<boolean> {
  if (AgentMode.isActive.value && AgentMode.useDemoData.value) return false;
  if (currentUsername !== LASTFM_USER_KHENT && currentUsername !== LASTFM_USER_CLAIR) return false;
  const token = await getIdToken();
  if (!token) return false;

  const spotify = await fetchSpotifyPlayback(true, currentUsername);
  const status = spotify?.current ?? spotify?.recentTracks[0] ?? null;

  if (status) {
    const key = musicStatusTrackKey(status);
    if (lastSyncedTrackKeys[currentUsername] !== key) {
      try {
        await setDoc(doc(db, 'music_status', currentUsername), musicStatusToMap(status), { merge: true });
        lastSyncedTrackKeys[currentUsername] = key;
      } catch (e) {
        Logger.w(`Jukebox: failed to sync music_status for ${currentUsername}: ${String(e)}`);
      }
    }
  }

  return Boolean(status?.isPlaying);
}

const JUKEBOX_CACHE_PREFIX = 'jukebox_cache_';
const STATS_CACHE_KEY = `${JUKEBOX_CACHE_PREFIX}stats_v1`;
const TRACK_META_PERSIST_KEY = `${JUKEBOX_CACHE_PREFIX}track_meta_v1`;
const ARTIST_IMG_PERSIST_KEY = `${JUKEBOX_CACHE_PREFIX}artist_img_v1`;
const SHOWDOWN_PERSIST_KEY = `${JUKEBOX_CACHE_PREFIX}showdown_v1`;
const LOVED_PERSIST_KEY = `${JUKEBOX_CACHE_PREFIX}loved_v1`;
const OTD_PERSIST_KEY = `${JUKEBOX_CACHE_PREFIX}otd_v1`;

const MUSIC_STATS_TTL_MS = 15_000;
const SHOWDOWN_TTL_MS = 5 * 60_000;
const SHOWDOWN_CACHE_MAX = 8;
const INSIGHTS_TTL_MS = 10 * 60_000;

export interface ShowdownResult {
  khentTotal: number;
  clairTotal: number;
  tracks: ShowdownTrack[];
}

export interface TrackMetadata {
  artworkUrl: string | null;
  albumName: string | null;
}

const TRACK_META_CACHE_MAX = 120;
const ARTIST_IMAGE_CACHE_MAX = 60;
const trackMetadataCache = new Map<string, Promise<TrackMetadata | null>>();
const artistImageCache = new Map<string, Promise<string | null>>();
const resolvedTrackMeta = new Map<string, TrackMetadata>();
const resolvedArtistImages = new Map<string, string>();
let trackMetaHydrated = false;
let artistImgHydrated = false;

const musicStatsMem = new Map<string, { at: number; user: string; data: MusicStatsData }>();
const musicStatsInFlight = new Map<string, { gen: number; uid: string; user: string; promise: Promise<MusicStatsData | null> }>();

const showdownMem = new Map<string, { at: number; data: ShowdownResult }>();
const showdownInFlight = new Map<string, Promise<ShowdownResult>>();
let showdownHydrated = false;

const lovedMem = new Map<string, { at: number; data: LovedTrack[] }>();
const lovedInFlight = new Map<string, Promise<LovedTrack[]>>();
let lovedHydrated = false;

let otdMem: { at: number; dateKey: string; data: OnThisDayMusicData } | null = null;
let otdInFlight: { gen: number; uid: string; promise: Promise<OnThisDayMusicData | null> } | null = null;

function todayDateKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function hydrateTrackMetaCache(): void {
  if (trackMetaHydrated || AgentMode.demo) return;
  trackMetaHydrated = true;
  const saved = Prefs.get(TRACK_META_PERSIST_KEY);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return;
  for (const [k, v] of Object.entries(saved as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const rec = v as Record<string, unknown>;
    const artworkUrl = typeof rec.artworkUrl === 'string' && rec.artworkUrl ? rec.artworkUrl : null;
    const albumName = typeof rec.albumName === 'string' && rec.albumName ? rec.albumName : null;
    if (artworkUrl || albumName) {
      setBoundedCache(resolvedTrackMeta, k, { artworkUrl, albumName }, TRACK_META_CACHE_MAX);
    }
  }
}

function persistTrackMetaCache(): void {
  if (AgentMode.demo) return;
  const obj: Record<string, TrackMetadata> = {};
  for (const [k, v] of resolvedTrackMeta.entries()) obj[k] = v;
  Prefs.set(TRACK_META_PERSIST_KEY, obj);
}

function hydrateArtistImgCache(): void {
  if (artistImgHydrated || AgentMode.demo) return;
  artistImgHydrated = true;
  const saved = Prefs.get(ARTIST_IMG_PERSIST_KEY);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return;
  for (const [k, v] of Object.entries(saved as Record<string, unknown>)) {
    if (typeof v === 'string' && v) {
      setBoundedCache(resolvedArtistImages, k, v, ARTIST_IMAGE_CACHE_MAX);
    }
  }
}

function persistArtistImgCache(): void {
  if (AgentMode.demo) return;
  const obj: Record<string, string> = {};
  for (const [k, v] of resolvedArtistImages.entries()) obj[k] = v;
  Prefs.set(ARTIST_IMG_PERSIST_KEY, obj);
}

function hydrateShowdownCache(): void {
  if (showdownHydrated || AgentMode.demo) return;
  showdownHydrated = true;
  const saved = Prefs.get(SHOWDOWN_PERSIST_KEY);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return;
  for (const [k, v] of Object.entries(saved as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const rec = v as Record<string, unknown>;
    const khentTotal = typeof rec.khentTotal === 'number' && Number.isFinite(rec.khentTotal) ? rec.khentTotal : 0;
    const clairTotal = typeof rec.clairTotal === 'number' && Number.isFinite(rec.clairTotal) ? rec.clairTotal : 0;
    const tracks = Array.isArray(rec.tracks)
      ? rec.tracks
          .filter((t): t is ShowdownTrack => Boolean(t && typeof t === 'object' && typeof (t as ShowdownTrack).trackName === 'string'))
          .map((t) => ({
            trackName: t.trackName,
            khentPlays: Number(t.khentPlays) || 0,
            clairPlays: Number(t.clairPlays) || 0,
            imageUrl: typeof t.imageUrl === 'string' && t.imageUrl ? t.imageUrl : null,
            spotifyUrl: typeof t.spotifyUrl === 'string' ? t.spotifyUrl : '',
            mbid: typeof t.mbid === 'string' ? t.mbid : null,
          }))
      : [];
    if (khentTotal > 0 || clairTotal > 0 || tracks.length > 0) {
      setBoundedCache(showdownMem, k, { at: 0, data: { khentTotal, clairTotal, tracks } }, SHOWDOWN_CACHE_MAX);
    }
  }
}

function persistShowdownCache(): void {
  if (AgentMode.demo) return;
  const obj: Record<string, ShowdownResult> = {};
  for (const [k, v] of showdownMem.entries()) obj[k] = v.data;
  Prefs.set(SHOWDOWN_PERSIST_KEY, obj);
}

function hydrateLovedCache(): void {
  if (lovedHydrated || AgentMode.demo) return;
  lovedHydrated = true;
  const saved = Prefs.get(LOVED_PERSIST_KEY);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return;
  for (const [user, rawList] of Object.entries(saved as Record<string, unknown>)) {
    const parsed = deserializeLovedTracks(rawList);
    if (parsed && parsed.length > 0) {
      lovedMem.set(user, { at: 0, data: parsed });
    }
  }
}

function persistLovedCache(): void {
  if (AgentMode.demo) return;
  const obj: Record<string, unknown> = {};
  for (const [user, entry] of lovedMem.entries()) {
    obj[user] = serializeLovedTracks(entry.data);
  }
  Prefs.set(LOVED_PERSIST_KEY, obj);
}

clearOnLogout(trackMetadataCache, artistImageCache, resolvedTrackMeta, resolvedArtistImages, musicStatsMem, musicStatsInFlight, showdownMem, showdownInFlight, lovedMem, lovedInFlight);
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    cacheGeneration++;
    otdMem = null;
    otdInFlight = null;
    trackMetaHydrated = false;
    artistImgHydrated = false;
    showdownHydrated = false;
    lovedHydrated = false;
    for (const key of Prefs.keysWithPrefix(JUKEBOX_CACHE_PREFIX)) {
      Prefs.remove(key);
    }
  });
}

function trackMetaKey(artist: string, track: string): string {
  return `${artist.trim().toLowerCase()}\u0000${track.trim().toLowerCase()}`;
}

export function getCachedTrackMetadata(artist: string, track: string): TrackMetadata | null {
  if (AgentMode.demo) return null;
  hydrateTrackMetaCache();
  return resolvedTrackMeta.get(trackMetaKey(artist, track)) ?? null;
}

export function getCachedArtistImage(artist: string): string | null {
  const trimmed = artist.trim();
  if (!trimmed) return null;
  if (AgentMode.demo) return '/images/demo/poster-2.jpg';
  hydrateArtistImgCache();
  return resolvedArtistImages.get(trimmed.toLowerCase()) ?? null;
}

function applyCachedTrackArtwork<T extends { artistName: string; trackName: string; imageUrl: string | null; albumName?: string | null }>(
  list: T[],
): T[] {
  if (AgentMode.demo || list.length === 0) return list;
  hydrateTrackMetaCache();
  if (resolvedTrackMeta.size === 0) return list;
  return list.map((item) => {
    if (item.imageUrl && item.albumName) return item;
    const hit = resolvedTrackMeta.get(trackMetaKey(item.artistName, item.trackName));
    if (!hit) return item;
    return {
      ...item,
      imageUrl: item.imageUrl ?? hit.artworkUrl,
      albumName: item.albumName || hit.albumName || item.albumName,
    };
  });
}

function applyCachedShowdownArtwork(artist: string, tracks: ShowdownTrack[]): ShowdownTrack[] {
  if (AgentMode.demo || tracks.length === 0) return tracks;
  hydrateTrackMetaCache();
  if (resolvedTrackMeta.size === 0) return tracks;
  return tracks.map((t) => {
    if (t.imageUrl) return t;
    const hit = resolvedTrackMeta.get(trackMetaKey(artist, t.trackName));
    return hit?.artworkUrl ? { ...t, imageUrl: hit.artworkUrl } : t;
  });
}

function statsCacheKeyFor(scope: LeaderboardScope): string {
  return `${STATS_CACHE_KEY}_${scope}`;
}

export function getCachedMusicStats(scope: LeaderboardScope = defaultLeaderboardScope()): MusicStatsData | null {
  if (AgentMode.demo) {
    if (scope !== 'all' && Number(scope) > currentManilaYear()) {
      return {
        topTracks: [],
        recentTracks: [],
        clairTopTracks: [],
        clairRecentTracks: [],
        khentTotalPlays: 0,
        clairTotalPlays: 0,
        needsSpotifyRecentScope: false,
      };
    }
    return demoMusicStats();
  }
  const hit = musicStatsMem.get(scope);
  if (hit) return hit.data;
  const saved = deserializeMusicStats(Prefs.get(statsCacheKeyFor(scope)));
  if (saved) {
    musicStatsMem.set(scope, { at: 0, user: '', data: saved });
    return saved;
  }
  return null;
}

export function saveCachedMusicStats(data: MusicStatsData, scope: LeaderboardScope = defaultLeaderboardScope()): void {
  if (AgentMode.demo || !hasAnyMusicStats(data) || !currentSessionUid()) return;
  const prev = musicStatsMem.get(scope);
  musicStatsMem.set(scope, { at: prev?.at ?? 0, user: prev?.user ?? '', data });
  Prefs.set(statsCacheKeyFor(scope), serializeMusicStats(data));
}

function parseFirestoreTopTracks(raw: unknown): TopMusicTrack[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((t, i) => {
      const artistName = String(t.artistName ?? '').trim();
      const trackName = String(t.trackName ?? '').trim();
      const trackId = typeof t.trackId === 'string' && t.trackId ? t.trackId : null;
      return {
        rank: i + 1,
        trackName,
        artistName,
        albumName: typeof t.albumName === 'string' && t.albumName ? t.albumName : null,
        playCount: Number(t.playCount ?? 0) || 0,
        imageUrl: typeof t.imageUrl === 'string' && t.imageUrl ? t.imageUrl : null,
        spotifyUrl:
          typeof t.spotifyUrl === 'string' && t.spotifyUrl
            ? t.spotifyUrl
            : trackId
              ? `https://open.spotify.com/track/${trackId}`
              : `https://open.spotify.com/search/${encodeURIComponent(`${artistName} ${trackName}`)}`,
        mbid: null,
      };
    })
    .filter((t) => t.trackName.length > 0 && t.playCount > 0)
    .sort((a, b) => b.playCount - a.playCount)
    .slice(0, 10)
    .map((t, i) => ({ ...t, rank: i + 1 }));
}

function parseFirestoreRecentTracks(raw: unknown, username: string): MusicStatus[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((t) => {
      const trackName = String(t.trackName ?? '').trim();
      const artistName = String(t.artistName ?? '').trim();
      const trackId = typeof t.trackId === 'string' && t.trackId ? t.trackId : null;
      const ts = Number(t.timestamp ?? t.playedAtMs ?? 0);
      return {
        username,
        trackName,
        artistName,
        albumName: String(t.albumName ?? ''),
        imageUrl: typeof t.imageUrl === 'string' && t.imageUrl ? t.imageUrl : null,
        isPlaying: false,
        spotifyUrl:
          typeof t.spotifyUrl === 'string' && t.spotifyUrl
            ? t.spotifyUrl
            : trackId
              ? `https://open.spotify.com/track/${trackId}`
              : `https://open.spotify.com/search/${encodeURIComponent(`${artistName} ${trackName}`)}`,
        timestamp: Number.isFinite(ts) && ts > 0 ? new Date(ts) : null,
        spotifyTrackId: trackId,
        spotifyEmbedUrl: trackId ? `https://open.spotify.com/embed/track/${trackId}` : null,
        previewUrl: typeof t.previewUrl === 'string' && t.previewUrl ? t.previewUrl : null,
      };
    })
    .filter((t) => t.trackName.length > 0)
    .slice(0, 5);
}

async function fetchLeaderboardDoc(username: string, scope: LeaderboardScope): Promise<{
  totalPlays: number;
  topTracks: TopMusicTrack[];
  recentTracks: MusicStatus[];
}> {
  try {
    const snap = await withGetTimeout(getDoc(doc(db, 'music_leaderboards', `${username}_${scope}`)));
    if (!snap.exists()) {
      return { totalPlays: 0, topTracks: [], recentTracks: [] };
    }
    const d = snap.data() as Record<string, unknown>;
    return {
      totalPlays: Number(d.totalPlays ?? 0) || 0,
      topTracks: parseFirestoreTopTracks(d.topTracks),
      recentTracks: parseFirestoreRecentTracks(d.recentTracks, username),
    };
  } catch (e) {
    Logger.w(`Jukebox: failed to read music_leaderboards/${username}_${scope}: ${String(e)}`);
    return { totalPlays: 0, topTracks: [], recentTracks: [] };
  }
}

export async function fetchMusicStats(
  currentUsername?: string,
  options?: { force?: boolean; scope?: LeaderboardScope },
): Promise<MusicStatsData | null> {
  const scope = options?.scope ?? defaultLeaderboardScope();
  if (AgentMode.demo) return getCachedMusicStats(scope);
  const gen = cacheGeneration;
  const uid = currentSessionUid();
  if (!uid) return getCachedMusicStats(scope);
  const userKey = currentUsername ?? '';
  const mem = musicStatsMem.get(scope);
  if (!options?.force && mem && mem.at > 0 && Date.now() - mem.at < MUSIC_STATS_TTL_MS) {
    if (!userKey || mem.user === userKey) {
      return mem.data;
    }
  }
  const existingFlight = musicStatsInFlight.get(scope);
  if (
    existingFlight &&
    existingFlight.gen === gen &&
    existingFlight.uid === uid &&
    (!userKey || existingFlight.user === userKey || !existingFlight.user)
  ) {
    return existingFlight.promise;
  }

  const isCoupleUser = currentUsername === LASTFM_USER_KHENT || currentUsername === LASTFM_USER_CLAIR;
  const includeLiveSpotify = scope === 'all' || scope === String(currentManilaYear());

  const promise = (async (): Promise<MusicStatsData | null> => {
    const token = await getIdToken();
    if (!token || !isCurrentSession(gen, uid)) return null;

    const spotify =
      isCoupleUser && currentUsername && includeLiveSpotify
        ? await fetchSpotifyPlayback(true, currentUsername).catch(() => null)
        : null;
    if (!isCurrentSession(gen, uid)) return null;

    const [kDoc, cDoc] = await Promise.all([
      fetchLeaderboardDoc(LASTFM_USER_KHENT, scope),
      fetchLeaderboardDoc(LASTFM_USER_CLAIR, scope),
    ]);
    if (!isCurrentSession(gen, uid)) return null;

    const fresh: MusicStatsData = {
      topTracks: applyCachedTrackArtwork(kDoc.topTracks),
      recentTracks: applyCachedTrackArtwork(
        currentUsername === LASTFM_USER_KHENT && spotify
          ? mergeRecentTracks(kDoc.recentTracks, spotify.current, spotify.recentTracks, 5)
          : kDoc.recentTracks,
      ),
      clairTopTracks: applyCachedTrackArtwork(cDoc.topTracks),
      clairRecentTracks: applyCachedTrackArtwork(
        currentUsername === LASTFM_USER_CLAIR && spotify
          ? mergeRecentTracks(cDoc.recentTracks, spotify.current, spotify.recentTracks, 5)
          : cDoc.recentTracks,
      ),
      khentTotalPlays: kDoc.totalPlays,
      clairTotalPlays: cDoc.totalPlays,
      needsSpotifyRecentScope: spotify?.needsRecentScope === true,
    };

    const prev = getCachedMusicStats(scope);
    const merged = hasAnyMusicStats(fresh) ? mergeMusicStats(prev, fresh) : fresh;
    if (isCurrentSession(gen, uid)) {
      musicStatsMem.set(scope, { at: Date.now(), user: userKey, data: merged });
      if (hasAnyMusicStats(merged)) {
        Prefs.set(statsCacheKeyFor(scope), serializeMusicStats(merged));
      }
    }
    return merged;
  })();

  musicStatsInFlight.set(scope, { gen, uid, user: userKey, promise });
  try {
    return await promise;
  } finally {
    if (musicStatsInFlight.get(scope)?.promise === promise) musicStatsInFlight.delete(scope);
  }
}

const normText = normTrackText;

function matchesItunesTrack(result: Record<string, unknown>, track: string, artist?: string): boolean {
  const rTrack = normText(String(result.trackName ?? ''));
  const tNorm = normText(track);
  if (!rTrack || !tNorm) return false;
  const trackOk = rTrack === tNorm || rTrack.includes(tNorm) || tNorm.includes(rTrack);
  if (!trackOk) return false;
  if (!artist) return true;
  const rArtist = normText(String(result.artistName ?? ''));
  const aNorm = normText(artist);
  return !rArtist || !aNorm || rArtist.includes(aNorm) || aNorm.includes(rArtist);
}

async function fetchItunesTrackMeta(artist: string, track: string): Promise<TrackMetadata | null> {
  try {
    const search = async (term: string) => {
      const resp = await catalogProxyGet('itunes', 'search', {
        query: { term, entity: 'song', media: 'music', limit: '8' },
        timeoutMs: 8000,
      });
      if (!resp.ok) return [] as Record<string, unknown>[];
      const json = (await resp.json()) as Record<string, unknown>;
      return Array.isArray(json.results) ? (json.results as Record<string, unknown>[]) : [];
    };
    const results = await search(`${artist} ${track}`);
    let selected = results.find((r) => matchesItunesTrack(r, track, artist));
    if (!selected) {
      const retry = await search(track);
      selected = retry.find((r) => matchesItunesTrack(r, track));
    }
    if (!selected) return null;
    const rawArt = typeof selected.artworkUrl100 === 'string' ? selected.artworkUrl100 : '';
    const artworkUrl = rawArt ? rawArt.replace('/100x100bb.jpg', '/600x600bb.jpg') : null;
    const rawAlbum = typeof selected.collectionName === 'string' ? selected.collectionName.trim() : '';
    const albumName = rawAlbum || null;
    return artworkUrl || albumName ? { artworkUrl, albumName } : null;
  } catch {
    return null;
  }
}

async function fetchSpotifyTrackMeta(artist: string, track: string): Promise<TrackMetadata | null> {
  const token = await getIdToken();
  if (!token) return null;
  try {
    const qs = new URLSearchParams({ artist, track, type: 'track' });
    const resp = await fetch(`${functionEndpointUrl('proxySpotifySearch')}?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as Record<string, unknown>;
    const artworkUrl = typeof data.imageUrl === 'string' && data.imageUrl ? data.imageUrl : null;
    const albumName = typeof data.albumName === 'string' && data.albumName ? data.albumName : null;
    return artworkUrl || albumName ? { artworkUrl, albumName } : null;
  } catch {
    return null;
  }
}

export function fetchTrackMetadata(opts: {
  artist: string;
  track: string;
  mbid?: string | null;
}): Promise<TrackMetadata | null> {
  if (AgentMode.demo) return Promise.resolve(null);
  const gen = cacheGeneration;
  const uid = currentSessionUid();
  if (!uid) return Promise.resolve(null);
  const artist = opts.artist.trim();
  const track = opts.track.trim();
  if (!artist || !track) return Promise.resolve(null);
  const key = trackMetaKey(artist, track);
  const inFlightKey = `${gen}|${uid}|${key}`;
  hydrateTrackMetaCache();
  const persisted = resolvedTrackMeta.get(key);
  if (persisted?.artworkUrl) return Promise.resolve(persisted);
  const cached = trackMetadataCache.get(inFlightKey);
  if (cached) return cached;

  const pending = (async (): Promise<TrackMetadata | null> => {
    const itunes = await fetchItunesTrackMeta(artist, track);
    if (itunes?.artworkUrl) {
      return itunes;
    }
    const spotify = await fetchSpotifyTrackMeta(artist, track);
    if (spotify?.artworkUrl) {
      return {
        artworkUrl: spotify.artworkUrl,
        albumName: itunes?.albumName ?? spotify.albumName,
      };
    }
    return itunes ?? spotify;
  })();
  setBoundedCache(trackMetadataCache, inFlightKey, pending, TRACK_META_CACHE_MAX);
  void pending.then((val) => {
    if (val && isCurrentSession(gen, uid)) {
      setBoundedCache(resolvedTrackMeta, key, val, TRACK_META_CACHE_MAX);
      persistTrackMetaCache();
    } else if (trackMetadataCache.get(inFlightKey) === pending) {
      trackMetadataCache.delete(inFlightKey);
    }
  });
  return pending;
}

export function fetchArtistImage(artist: string): Promise<string | null> {
  const trimmed = artist.trim();
  if (!trimmed) return Promise.resolve(null);
  if (AgentMode.demo) return Promise.resolve('/images/demo/poster-2.jpg');
  const gen = cacheGeneration;
  const uid = currentSessionUid();
  if (!uid) return Promise.resolve(null);
  const key = trimmed.toLowerCase();
  const inFlightKey = `${gen}|${uid}|${key}`;
  hydrateArtistImgCache();
  const persisted = resolvedArtistImages.get(key);
  if (persisted) return Promise.resolve(persisted);
  const cached = artistImageCache.get(inFlightKey);
  if (cached) return cached;

  const pending = (async (): Promise<string | null> => {
    const token = await getIdToken();
    if (!token || !isCurrentSession(gen, uid)) return null;
    try {
      const qs = new URLSearchParams({ artist: trimmed, type: 'artist' });
      const resp = await fetch(`${functionEndpointUrl('proxySpotifySearch')}?${qs.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!resp.ok) return null;
      const data = (await resp.json()) as Record<string, unknown>;
      return typeof data.imageUrl === 'string' && data.imageUrl ? data.imageUrl : null;
    } catch {
      return null;
    }
  })();
  setBoundedCache(artistImageCache, inFlightKey, pending, ARTIST_IMAGE_CACHE_MAX);
  void pending.then((val) => {
    if (val && isCurrentSession(gen, uid)) {
      setBoundedCache(resolvedArtistImages, key, val, ARTIST_IMAGE_CACHE_MAX);
      persistArtistImgCache();
    } else if (artistImageCache.get(inFlightKey) === pending) {
      artistImageCache.delete(inFlightKey);
    }
  });
  return pending;
}

function showdownCacheKeyFor(artist: string, scope: LeaderboardScope): string {
  return `${scope}|${artist.trim().toLowerCase()}`;
}

export function getCachedArtistShowdown(
  artist: string,
  scope: LeaderboardScope = defaultLeaderboardScope(),
): ShowdownResult | null {
  const key = artist.trim().toLowerCase();
  if (!key) return null;
  if (AgentMode.demo) {
    if (scope !== 'all' && Number(scope) > currentManilaYear()) {
      return { khentTotal: 0, clairTotal: 0, tracks: [] };
    }
    return {
      khentTotal: 113,
      clairTotal: 276,
      tracks: [
        { trackName: 'Demo Ballad One', khentPlays: 20, clairPlays: 78, imageUrl: '/images/demo/poster-1.jpg', spotifyUrl: 'https://open.spotify.com' },
        { trackName: 'Demo Ballad Two', khentPlays: 27, clairPlays: 31, imageUrl: '/images/demo/poster-2.jpg', spotifyUrl: 'https://open.spotify.com' },
        { trackName: 'Demo Ballad Three', khentPlays: 30, clairPlays: 17, imageUrl: '/images/demo/poster-3.jpg', spotifyUrl: 'https://open.spotify.com' },
        { trackName: 'Demo Ballad Four', khentPlays: 12, clairPlays: 19, imageUrl: '/images/demo/poster-4.jpg', spotifyUrl: 'https://open.spotify.com' },
        { trackName: 'Demo Ballad Five', khentPlays: 18, clairPlays: 10, imageUrl: '/images/demo/poster-1.jpg', spotifyUrl: 'https://open.spotify.com' },
        { trackName: 'Demo Ballad Six', khentPlays: 0, clairPlays: 16, imageUrl: '/images/demo/poster-2.jpg', spotifyUrl: 'https://open.spotify.com' },
        { trackName: 'Demo Ballad Seven', khentPlays: 6, clairPlays: 105, imageUrl: '/images/demo/poster-3.jpg', spotifyUrl: 'https://open.spotify.com' },
      ],
    };
  }
  hydrateShowdownCache();
  return showdownMem.get(showdownCacheKeyFor(artist, scope))?.data ?? null;
}

export function saveCachedArtistShowdown(
  artist: string,
  data: ShowdownResult,
  scope: LeaderboardScope = defaultLeaderboardScope(),
): void {
  const key = showdownCacheKeyFor(artist, scope);
  if (!artist.trim() || AgentMode.demo || !currentSessionUid()) return;
  const prevAt = showdownMem.get(key)?.at ?? 0;
  setBoundedCache(showdownMem, key, { at: prevAt, data }, SHOWDOWN_CACHE_MAX);
  persistShowdownCache();
}

export async function fetchArtistShowdown(
  artist: string,
  options?: { force?: boolean; scope?: LeaderboardScope },
): Promise<ShowdownResult> {
  const scope = options?.scope ?? defaultLeaderboardScope();
  if (AgentMode.demo) {
    return getCachedArtistShowdown(artist, scope) ?? { khentTotal: 0, clairTotal: 0, tracks: [] };
  }
  const gen = cacheGeneration;
  const uid = currentSessionUid();
  const trimmed = artist.trim();
  const artistKey = normTrackText(trimmed);
  const cacheKey = showdownCacheKeyFor(trimmed, scope);
  if (!trimmed || !artistKey) {
    return { khentTotal: 0, clairTotal: 0, tracks: [] };
  }
  hydrateShowdownCache();
  const cached = showdownMem.get(cacheKey);
  if (!uid) {
    return cached?.data ?? { khentTotal: 0, clairTotal: 0, tracks: [] };
  }
  if (!options?.force && cached && cached.at > 0 && Date.now() - cached.at < SHOWDOWN_TTL_MS) {
    return cached.data;
  }
  const inFlightKey = `${gen}|${uid}|${cacheKey}`;
  const existing = showdownInFlight.get(inFlightKey);
  if (existing) return existing;

  const fetchUserArtistCounts = async (
    user: string,
  ): Promise<Map<string, { name: string; count: number; image: string | null; spotifyUrl: string }> | null> => {
    try {
      const q = query(
        collection(db, 'music_leaderboards', `${user}_${scope}`, 'tracks'),
        where('artistKey', '==', artistKey),
        limit(100),
      );
      const snap = await withGetTimeout(getDocs(q));
      const out = new Map<string, { name: string; count: number; image: string | null; spotifyUrl: string }>();
      for (const d of snap.docs) {
        const data = d.data() as Record<string, unknown>;
        const trackName = String(data.trackName ?? '').trim();
        if (!trackName) continue;
        const key = trackName.toLowerCase();
        const count = Number(data.playCount ?? 0) || 0;
        if (count <= 0) continue;
        const prev = out.get(key);
        const image = typeof data.imageUrl === 'string' && data.imageUrl ? data.imageUrl : null;
        const trackId = typeof data.trackId === 'string' && data.trackId ? data.trackId : null;
        const spotifyUrl =
          typeof data.spotifyUrl === 'string' && data.spotifyUrl
            ? data.spotifyUrl
            : trackId
              ? `https://open.spotify.com/track/${trackId}`
              : `https://open.spotify.com/search/${encodeURIComponent(`${trimmed} ${trackName}`)}`;
        out.set(key, {
          name: trackName,
          count: (prev?.count ?? 0) + count,
          image: prev?.image ?? image,
          spotifyUrl: prev?.spotifyUrl || spotifyUrl,
        });
      }
      return out;
    } catch (e) {
      Logger.w(`Jukebox: failed to query showdown tracks for ${user}_${scope}: ${String(e)}`);
      return null;
    }
  };

  const task = (async (): Promise<ShowdownResult> => {
    const token = await getIdToken();
    if (!token || !isCurrentSession(gen, uid)) {
      return cached?.data ?? { khentTotal: 0, clairTotal: 0, tracks: [] };
    }
    const [kMap, cMap] = await Promise.all([
      fetchUserArtistCounts(LASTFM_USER_KHENT),
      fetchUserArtistCounts(LASTFM_USER_CLAIR),
    ]);
    if (!kMap || !cMap || !isCurrentSession(gen, uid)) {
      return cached?.data ?? { khentTotal: 0, clairTotal: 0, tracks: [] };
    }

    const keys = new Set([...kMap.keys(), ...cMap.keys()]);
    const rawTracks: ShowdownTrack[] = [];
    let khentTotal = 0;
    let clairTotal = 0;
    for (const key of keys) {
      const k = kMap.get(key);
      const c = cMap.get(key);
      const kp = k?.count ?? 0;
      const cp = c?.count ?? 0;
      khentTotal += kp;
      clairTotal += cp;
      const trackName = k?.name ?? c?.name ?? key;
      rawTracks.push({
        trackName,
        khentPlays: kp,
        clairPlays: cp,
        imageUrl: k?.image ?? c?.image ?? null,
        mbid: null,
        spotifyUrl: k?.spotifyUrl || c?.spotifyUrl || `https://open.spotify.com/search/${encodeURIComponent(`${trimmed} ${trackName}`)}`,
      });
    }
    rawTracks.sort((a, b) => b.khentPlays + b.clairPlays - (a.khentPlays + a.clairPlays));
    const prevTracks = cached?.data.tracks ?? [];
    const tracks = applyCachedShowdownArtwork(trimmed, mergeShowdownArtwork(prevTracks, rawTracks));
    const result: ShowdownResult = { khentTotal, clairTotal, tracks };
    if (isCurrentSession(gen, uid)) {
      setBoundedCache(showdownMem, cacheKey, { at: Date.now(), data: result }, SHOWDOWN_CACHE_MAX);
      if (khentTotal > 0 || clairTotal > 0 || tracks.length > 0) {
        persistShowdownCache();
      }
      return result;
    }
    return cached?.data ?? result;
  })();

  showdownInFlight.set(inFlightKey, task);
  try {
    return await task;
  } finally {
    if (showdownInFlight.get(inFlightKey) === task) showdownInFlight.delete(inFlightKey);
  }
}

function parseMusicPlayDoc(data: Record<string, unknown>): MusicStatus | null {
  const trackName = String(data.trackName ?? '').trim();
  if (!trackName) return null;
  const artistName = String(data.artistName ?? '').trim();
  const trackId = typeof data.trackId === 'string' && data.trackId ? data.trackId : null;
  const playedAtMs = Number(data.playedAtMs ?? 0);
  return {
    username: String(data.username ?? ''),
    trackName,
    artistName,
    albumName: String(data.albumName ?? ''),
    imageUrl: typeof data.imageUrl === 'string' && data.imageUrl ? data.imageUrl : null,
    isPlaying: false,
    spotifyUrl:
      typeof data.spotifyUrl === 'string' && data.spotifyUrl
        ? data.spotifyUrl
        : trackId
          ? `https://open.spotify.com/track/${trackId}`
          : `https://open.spotify.com/search/${encodeURIComponent(`${artistName} ${trackName}`)}`,
    timestamp: Number.isFinite(playedAtMs) && playedAtMs > 0 ? new Date(playedAtMs) : null,
    spotifyTrackId: trackId,
    spotifyEmbedUrl: trackId ? `https://open.spotify.com/embed/track/${trackId}` : null,
    previewUrl: typeof data.previewUrl === 'string' && data.previewUrl ? data.previewUrl : null,
  };
}

export async function fetchArtistShowdownHistory(artist: string): Promise<{
  khent: MusicStatus[];
  clair: MusicStatus[];
}> {
  if (AgentMode.demo) {
    const now = Date.now();
    return {
      khent: [
        { username: LASTFM_USER_KHENT, trackName: 'Demo Ballad Three', artistName: artist, albumName: 'Demo Album', imageUrl: '/images/demo/poster-3.jpg', isPlaying: false, spotifyUrl: 'https://open.spotify.com', timestamp: new Date(now - 3 * 3600_000) },
      ],
      clair: [
        { username: LASTFM_USER_CLAIR, trackName: 'Demo Ballad One', artistName: artist, albumName: 'Demo Album', imageUrl: '/images/demo/poster-1.jpg', isPlaying: false, spotifyUrl: 'https://open.spotify.com', timestamp: new Date(now - 5 * 3600_000) },
      ],
    };
  }
  const artistKey = normTrackText(artist);
  if (!artistKey || !currentSessionUid()) return { khent: [], clair: [] };
  try {
    const q = query(collection(db, 'music_plays'), where('artistKey', '==', artistKey), limit(100));
    const snap = await withGetTimeout(getDocs(q));
    const khent: MusicStatus[] = [];
    const clair: MusicStatus[] = [];
    for (const d of snap.docs) {
      const parsed = parseMusicPlayDoc(d.data() as Record<string, unknown>);
      if (!parsed) continue;
      if (parsed.username === LASTFM_USER_KHENT) khent.push(parsed);
      else if (parsed.username === LASTFM_USER_CLAIR) clair.push(parsed);
    }
    const byNewest = (a: MusicStatus, b: MusicStatus) => (b.timestamp?.getTime() ?? 0) - (a.timestamp?.getTime() ?? 0);
    khent.sort(byNewest);
    clair.sort(byNewest);
    return { khent: khent.slice(0, 50), clair: clair.slice(0, 50) };
  } catch (e) {
    Logger.w(`Jukebox: failed to load artist history for ${artist}: ${String(e)}`);
    return { khent: [], clair: [] };
  }
}

export async function searchLastfmArtists(queryStr: string): Promise<ArtistSuggestion[]> {
  const q = queryStr.trim();
  if (!q) return [];
  const token = await getIdToken();
  if (!token) return [];
  try {
    const qs = new URLSearchParams({ artist: q, type: 'artist' }).toString();
    const resp = await fetch(`${functionEndpointUrl('proxySpotifySearch')}?${qs}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) return [];
    const data = (await resp.json()) as Record<string, unknown>;
    const rawList = Array.isArray(data.artists) ? (data.artists as Record<string, unknown>[]) : [];
    if (rawList.length > 0) {
      return rawList
        .map((a) => ({
          name: String(a.name ?? '').trim(),
          listeners: Number(a.followers ?? 0) || 0,
          imageUrl: typeof a.imageUrl === 'string' && a.imageUrl ? a.imageUrl : null,
        }))
        .filter((a) => a.name.length > 0);
    }
    const singleName = typeof data.artistName === 'string' ? data.artistName.trim() : '';
    if (!singleName) return [];
    return [
      {
        name: singleName,
        listeners: Number(data.followers ?? 0) || 0,
        imageUrl: typeof data.imageUrl === 'string' && data.imageUrl ? data.imageUrl : null,
      },
    ];
  } catch {
    return [];
  }
}

export interface LovedTrack {
  name: string;
  artist: string;
  imageUrl: string;
  lovedAt?: Date;
  url?: string;
}

export interface OnThisDayMusicData {
  khentOnThisDay: MusicStatus[];
  clairOnThisDay: MusicStatus[];
  khentAnniversary: MusicStatus[];
  clairAnniversary: MusicStatus[];
}

function demoLovedTracks(user: string): LovedTrack[] {
  const isKhent = user === LASTFM_USER_KHENT;
  return isKhent
    ? [
        { name: 'Pink + White', artist: 'Frank Ocean', imageUrl: '/images/demo/poster-3.jpg', lovedAt: new Date(2026, 1, 14) },
        { name: 'Lover', artist: 'Taylor Swift', imageUrl: '/images/demo/poster-1.jpg', lovedAt: new Date(2026, 0, 20) },
        { name: 'About You', artist: 'The 1975', imageUrl: '/images/demo/poster-2.jpg', lovedAt: new Date(2025, 11, 5) },
      ]
    : [
        { name: 'Glue Song', artist: 'beabadoobee', imageUrl: '/images/demo/poster-4.jpg', lovedAt: new Date(2026, 1, 14) },
        { name: 'From The Start', artist: 'Laufey', imageUrl: '/images/demo/poster-2.jpg', lovedAt: new Date(2026, 1, 2) },
        { name: 'Soft Spot', artist: 'keshi', imageUrl: '/images/demo/poster-1.jpg', lovedAt: new Date(2025, 10, 18) },
      ];
}

export function getCachedLovedTracks(user: string): LovedTrack[] | null {
  if (AgentMode.demo) return demoLovedTracks(user);
  hydrateLovedCache();
  return lovedMem.get(user)?.data ?? null;
}

export async function fetchLovedTracks(user: string, maxCount = 12): Promise<LovedTrack[]> {
  if (AgentMode.demo) return demoLovedTracks(user);
  const gen = cacheGeneration;
  const uid = currentSessionUid();
  hydrateLovedCache();
  const cached = lovedMem.get(user);
  if (!uid) return cached?.data ?? [];
  if (cached && cached.at > 0 && Date.now() - cached.at < INSIGHTS_TTL_MS) {
    return cached.data.slice(0, maxCount);
  }
  const inFlightKey = `${gen}|${uid}|${user}`;
  const existing = lovedInFlight.get(inFlightKey);
  if (existing) return existing;

  const task = (async (): Promise<LovedTrack[]> => {
    const lb = await fetchLeaderboardDoc(user, 'all');
    if (!isCurrentSession(gen, uid)) return cached?.data ?? [];
    const list: LovedTrack[] = lb.topTracks.slice(0, maxCount).map((t) => ({
      name: t.trackName,
      artist: t.artistName,
      imageUrl: t.imageUrl ?? '',
      url: t.spotifyUrl || undefined,
    }));
    if (list.length > 0 && isCurrentSession(gen, uid)) {
      lovedMem.set(user, { at: Date.now(), data: list });
      persistLovedCache();
      return list;
    }
    return cached?.data ?? [];
  })();

  lovedInFlight.set(inFlightKey, task);
  try {
    return await task;
  } finally {
    if (lovedInFlight.get(inFlightKey) === task) lovedInFlight.delete(inFlightKey);
  }
}

async function fetchPlaysForMonthDay(
  monthDay: string,
  options: { beforeYear?: number; maxPerUser?: number },
): Promise<{ khent: MusicStatus[]; clair: MusicStatus[] }> {
  try {
    const q = query(collection(db, 'music_plays'), where('monthDay', '==', monthDay), limit(80));
    const snap = await withGetTimeout(getDocs(q));
    const khent: MusicStatus[] = [];
    const clair: MusicStatus[] = [];
    for (const d of snap.docs) {
      const raw = d.data() as Record<string, unknown>;
      const year = Number(raw.year ?? 0);
      if (options.beforeYear !== undefined && year >= options.beforeYear) continue;
      const parsed = parseMusicPlayDoc(raw);
      if (!parsed) continue;
      if (parsed.username === LASTFM_USER_KHENT) khent.push(parsed);
      else if (parsed.username === LASTFM_USER_CLAIR) clair.push(parsed);
    }
    const cap = options.maxPerUser ?? 4;
    const byNewest = (a: MusicStatus, b: MusicStatus) => (b.timestamp?.getTime() ?? 0) - (a.timestamp?.getTime() ?? 0);
    khent.sort(byNewest);
    clair.sort(byNewest);
    return { khent: khent.slice(0, cap), clair: clair.slice(0, cap) };
  } catch (e) {
    Logger.w(`Jukebox: failed to query on-this-day plays (${monthDay}): ${String(e)}`);
    return { khent: [], clair: [] };
  }
}

function demoOnThisDayMusic(): OnThisDayMusicData {
  const lastYear = new Date();
  lastYear.setFullYear(lastYear.getFullYear() - 1);
  const annDate = new Date(lastYear.getFullYear(), 1, 14, 20, 0);
  return {
    khentOnThisDay: [
      { username: LASTFM_USER_KHENT, trackName: 'Sparks', artistName: 'Coldplay', albumName: 'Parachutes', imageUrl: '/images/demo/poster-3.jpg', isPlaying: false, spotifyUrl: 'https://open.spotify.com', timestamp: lastYear },
    ],
    clairOnThisDay: [
      { username: LASTFM_USER_CLAIR, trackName: 'Valentine', artistName: 'Laufey', albumName: 'Everything I Know About Love', imageUrl: '/images/demo/poster-1.jpg', isPlaying: false, spotifyUrl: 'https://open.spotify.com', timestamp: lastYear },
    ],
    khentAnniversary: [
      { username: LASTFM_USER_KHENT, trackName: 'Lover', artistName: 'Taylor Swift', albumName: 'Lover', imageUrl: '/images/demo/poster-2.jpg', isPlaying: false, spotifyUrl: 'https://open.spotify.com', timestamp: annDate },
    ],
    clairAnniversary: [
      { username: LASTFM_USER_CLAIR, trackName: 'Glue Song', artistName: 'beabadoobee', albumName: 'Glue Song', imageUrl: '/images/demo/poster-4.jpg', isPlaying: false, spotifyUrl: 'https://open.spotify.com', timestamp: annDate },
    ],
  };
}

export function getCachedOnThisDayMusic(): OnThisDayMusicData | null {
  if (AgentMode.demo) return demoOnThisDayMusic();
  const key = todayDateKey();
  if (otdMem && otdMem.dateKey === key) return otdMem.data;
  const saved = Prefs.get(OTD_PERSIST_KEY);
  if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
    const rec = saved as Record<string, unknown>;
    if (rec.dateKey === key) {
      const parsed = deserializeOnThisDay(rec.data);
      if (parsed) {
        otdMem = { at: 0, dateKey: key, data: parsed };
        return parsed;
      }
    }
  }
  return null;
}

export async function fetchOnThisDayMusic(): Promise<OnThisDayMusicData | null> {
  if (AgentMode.demo) return demoOnThisDayMusic();
  const gen = cacheGeneration;
  const uid = currentSessionUid();
  if (!uid) return getCachedOnThisDayMusic();
  const key = todayDateKey();
  if (otdMem && otdMem.dateKey === key && otdMem.at > 0 && Date.now() - otdMem.at < INSIGHTS_TTL_MS) {
    return otdMem.data;
  }
  if (otdInFlight && otdInFlight.gen === gen && otdInFlight.uid === uid) return otdInFlight.promise;

  const task = (async (): Promise<OnThisDayMusicData | null> => {
    const token = await getIdToken();
    if (!token || !isCurrentSession(gen, uid)) return null;

    const todayMd = currentManilaMonthDay();
    const curYear = currentManilaYear();

    const [todayPlays, annPlays] = await Promise.all([
      fetchPlaysForMonthDay(todayMd, { beforeYear: curYear, maxPerUser: 4 }),
      fetchPlaysForMonthDay('02-14', { maxPerUser: 4 }),
    ]);
    if (!isCurrentSession(gen, uid)) return null;
    const fresh: OnThisDayMusicData = {
      khentOnThisDay: todayPlays.khent,
      clairOnThisDay: todayPlays.clair,
      khentAnniversary: annPlays.khent,
      clairAnniversary: annPlays.clair,
    };
    const hasFresh =
      fresh.khentOnThisDay.length > 0 ||
      fresh.clairOnThisDay.length > 0 ||
      fresh.khentAnniversary.length > 0 ||
      fresh.clairAnniversary.length > 0;
    const prev = getCachedOnThisDayMusic();
    if (!hasFresh && prev) return prev;
    if (isCurrentSession(gen, uid)) {
      otdMem = { at: Date.now(), dateKey: key, data: fresh };
      if (hasFresh) {
        Prefs.set(OTD_PERSIST_KEY, { dateKey: key, data: serializeOnThisDay(fresh) });
      }
    }
    return fresh;
  })();

  otdInFlight = { gen, uid, promise: task };
  try {
    return await task;
  } finally {
    if (otdInFlight?.promise === task) otdInFlight = null;
  }
}

export function prefetchMusicData(currentUsername?: string | null): void {
  if (AgentMode.demo) return;
  if (!auth.currentUser) return;
  void fetchMusicStats(currentUsername ?? undefined);
  void fetchArtistShowdown(DEFAULT_SHOWDOWN_ARTIST);
  void fetchArtistImage(DEFAULT_SHOWDOWN_ARTIST);
}
