export const VIDEASY_ORIGINS: ReadonlySet<string> = new Set([
  'https://player.videasy.to',
  'https://player.videasy.net',
]);

export const PLAYER_MESSAGE_TYPES = {
  progress: 'animex-progress',
  action: 'animex-action',
  pref: 'animex-pref',
  contentError: 'animex-content-error',
  embedFailed: 'everglow-embed-failed',
  embedScroll: 'everglow-embed-scroll',
  playerState: 'animex-player-state',
  seek: 'animex-seek',
  cinesrcNextEpisode: 'cinesrc:nextepisode',
  cinesrcLoadedMetadata: 'cinesrc:loadedmetadata',
  cinesrcTimeupdate: 'cinesrc:timeupdate',
} as const;

export interface PlayerProgress {
  positionSeconds: number;
  durationSeconds: number;
  episode?: number;
}

export type InboundPlayerMessage =
  | { kind: 'scroll'; deltaY: number }
  | { kind: 'progress'; positionSeconds: number; durationSeconds: number; episode?: number }
  | { kind: 'action'; action: 'next-episode' | 'episodes' | 'exit-theater' | 'audio'; audio?: 'sub' | 'dub' }
  | { kind: 'pref'; key: 'autoNext'; value: boolean }
  | { kind: 'content-error'; status?: number }
  | { kind: 'episode-changed'; season: number; episode: number }
  | { kind: 'loaded-metadata'; durationSeconds: number };

const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isWholePositive = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v > 0;

export function originOfUrl(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

export function isPlayerMessageOriginAllowed(frameUrl: string, origin: string): boolean {
  let u: URL;
  try {
    u = new URL(frameUrl);
  } catch {
    return false;
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.host || u.username || u.password) {
    return false;
  }
  if (VIDEASY_ORIGINS.has(u.origin)) return VIDEASY_ORIGINS.has(origin);
  return origin === u.origin;
}

export function decodeJsonMessage(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function parseEmbedScrollDelta(data: unknown): number | null {
  const d = decodeJsonMessage(data) as Record<string, unknown> | null;
  if (!d || typeof d !== 'object' || d.type !== PLAYER_MESSAGE_TYPES.embedScroll) return null;
  if (!isFiniteNum(d.deltaY)) return null;
  const mode = isFiniteNum(d.deltaMode) ? Math.trunc(d.deltaMode) : 0;
  const dy = d.deltaY * (mode === 1 ? 40 : mode === 2 ? 600 : 1);
  return dy === 0 || !Number.isFinite(dy) ? null : dy;
}

export function parseVideasyProgress(origin: string, data: unknown): PlayerProgress | null {
  if (!VIDEASY_ORIGINS.has(origin) || typeof data !== 'string') return null;
  const json = decodeJsonMessage(data) as Record<string, unknown> | null;
  if (!json || typeof json !== 'object') return null;
  const position = json.timestamp;
  const duration = json.duration;
  if (!isFiniteNum(position) || position < 0 || !isFiniteNum(duration) || duration <= 0 || position > duration) {
    return null;
  }
  return {
    positionSeconds: position,
    durationSeconds: duration,
    episode: isFiniteNum(json.episode) ? Math.trunc(json.episode) : undefined,
  };
}

export function parseEverglowProgress(
  data: unknown,
  opts: { expectedEpisode?: number; requireEpisode?: boolean } = {},
): PlayerProgress | null {
  const d = decodeJsonMessage(data) as Record<string, unknown> | null;
  if (!d || typeof d !== 'object' || d.type !== PLAYER_MESSAGE_TYPES.progress) return null;
  const { position, duration, episode } = d;
  if (!isFiniteNum(position) || position < 0 || !isFiniteNum(duration) || duration <= 0 || position > duration) {
    return null;
  }
  if (opts.requireEpisode) {
    if (!isFiniteNum(episode) || episode <= 0 || episode !== opts.expectedEpisode) return null;
  } else if (opts.expectedEpisode != null && isFiniteNum(episode) && Math.trunc(episode) !== opts.expectedEpisode) {
    return null;
  }
  return {
    positionSeconds: position,
    durationSeconds: duration,
    episode: isFiniteNum(episode) ? Math.trunc(episode) : undefined,
  };
}

export function extractGenericPlayback(value: unknown): PlayerProgress | null {
  if (Array.isArray(value)) {
    for (const child of value) {
      const found = extractGenericPlayback(child);
      if (found) return found;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  let position = -1;
  let duration = 0;
  for (const [key, child] of Object.entries(value)) {
    const name = key.replace(/_/g, '').toLowerCase();
    if (typeof child === 'number' && Number.isFinite(child) && child >= 0) {
      if (name === 'currenttime' || name === 'position' || name === 'time') position = Math.round(child);
      else if (name === 'duration') duration = Math.round(child);
    }
  }
  if (position >= 0 && duration > 0) return { positionSeconds: position, durationSeconds: duration };
  for (const child of Object.values(value)) {
    const found = extractGenericPlayback(child);
    if (found) return found;
  }
  return null;
}

export interface DecodeInboundOptions {
  origin: string;
  frameUrl: string;
  data: unknown;
  allowEverglowProgress?: boolean;
  requireEpisode?: boolean;
  expectedEpisode?: number;
  allowEverglowControls?: boolean;
  allowContentError?: boolean;
  allowCinesrcEpisode?: boolean;
  allowCinesrcProgress?: boolean;
  allowGenericPlayback?: boolean;
}

export function decodeInboundPlayerMessage(opts: DecodeInboundOptions): InboundPlayerMessage | null {
  const { origin, frameUrl, data } = opts;
  if (data == null || !isPlayerMessageOriginAllowed(frameUrl, origin)) return null;

  const dy = parseEmbedScrollDelta(data);
  if (dy != null) return { kind: 'scroll', deltaY: dy };

  const decoded = decodeJsonMessage(data);
  const obj =
    decoded && typeof decoded === 'object' && !Array.isArray(decoded)
      ? (decoded as Record<string, unknown>)
      : null;

  if (opts.allowEverglowControls && obj) {
    if (obj.type === PLAYER_MESSAGE_TYPES.action) {
      const act = obj.action;
      if (act === 'next-episode' || act === 'episodes' || act === 'exit-theater') {
        return { kind: 'action', action: act };
      }
      if (act === 'audio' && (obj.audio === 'sub' || obj.audio === 'dub')) {
        return { kind: 'action', action: 'audio', audio: obj.audio };
      }
      return null;
    }
    if (obj.type === PLAYER_MESSAGE_TYPES.pref && obj.key === 'autoNext' && typeof obj.value === 'boolean') {
      return { kind: 'pref', key: 'autoNext', value: obj.value };
    }
  }

  if (
    opts.allowContentError !== false &&
    (data === PLAYER_MESSAGE_TYPES.contentError || decoded === PLAYER_MESSAGE_TYPES.contentError)
  ) {
    return { kind: 'content-error' };
  }
  if (
    opts.allowContentError !== false &&
    obj &&
    (obj.type === PLAYER_MESSAGE_TYPES.contentError || obj.type === PLAYER_MESSAGE_TYPES.embedFailed)
  ) {
    const status = isFiniteNum(obj.status) ? Math.trunc(obj.status) : undefined;
    return status ? { kind: 'content-error', status } : { kind: 'content-error' };
  }

  if (opts.allowEverglowProgress) {
    const prog = parseEverglowProgress(data, {
      expectedEpisode: opts.expectedEpisode,
      requireEpisode: opts.requireEpisode,
    });
    if (prog) return { kind: 'progress', ...prog };
  }

  const videasy = parseVideasyProgress(origin, data);
  if (videasy) return { kind: 'progress', ...videasy };

  const rawMap =
    data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;

  if (rawMap?.type === PLAYER_MESSAGE_TYPES.cinesrcNextEpisode && opts.allowCinesrcEpisode) {
    if (isWholePositive(rawMap.season) && isWholePositive(rawMap.episode)) {
      return { kind: 'episode-changed', season: rawMap.season, episode: rawMap.episode };
    }
    return null;
  }

  if (rawMap?.type === PLAYER_MESSAGE_TYPES.cinesrcLoadedMetadata && opts.allowCinesrcProgress) {
    if (isFiniteNum(rawMap.duration) && rawMap.duration > 0) {
      return { kind: 'loaded-metadata', durationSeconds: Math.round(rawMap.duration) };
    }
    return null;
  }

  if (rawMap?.type === PLAYER_MESSAGE_TYPES.cinesrcTimeupdate && opts.allowCinesrcProgress) {
    const pos = rawMap.currentTime;
    const dur = rawMap.duration;
    if (isFiniteNum(pos) && isFiniteNum(dur) && pos >= 0 && dur > 0 && pos <= dur) {
      const ps = Math.round(pos);
      const ds = Math.round(dur);
      if (ds > 0 && ps <= ds) return { kind: 'progress', positionSeconds: ps, durationSeconds: ds };
    }
    return null;
  }

  if (opts.allowGenericPlayback && rawMap && (rawMap.type === 'MEDIA_DATA' || rawMap.type === 'PLAYER_EVENT')) {
    const playback = extractGenericPlayback(rawMap);
    if (playback) return { kind: 'progress', ...playback };
  }

  return null;
}

export function buildSeekMessage(seconds: number) {
  return { type: PLAYER_MESSAGE_TYPES.seek, seconds: Math.max(0, Math.round(seconds)) };
}
