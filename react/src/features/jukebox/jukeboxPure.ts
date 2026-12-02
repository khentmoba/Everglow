import type {
  LovedTrack,
  MusicStatsData,
  MusicStatus,
  OnThisDayMusicData,
  ShowdownTrack,
  TopMusicTrack,
} from './jukeboxService';

export function normTrackText(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

export function musicStatusToMap(status: MusicStatus): Record<string, unknown> {
  return {
    username: status.username,
    trackName: status.trackName,
    artistName: status.artistName,
    albumName: status.albumName,
    imageUrl: status.imageUrl,
    isPlaying: status.isPlaying,
    spotifyUrl: status.spotifyUrl,
    timestamp: status.timestamp ? status.timestamp.toISOString() : null,
    spotifyTrackId: status.spotifyTrackId ?? null,
    spotifyEmbedUrl: status.spotifyEmbedUrl ?? null,
    previewUrl: status.previewUrl ?? null,
  };
}

export function musicStatusTrackKey(status: MusicStatus): string {
  const stamp =
    status.timestamp != null && !Number.isNaN(status.timestamp.getTime())
      ? String(status.timestamp.getTime())
      : status.isPlaying
        ? 'live'
        : '';
  return `${status.trackName}\u241f${status.artistName}\u241f${stamp}\u241f${status.isPlaying ? '1' : '0'}`;
}

export function pickPreferredMusicStatus(
  lastfmStatus: MusicStatus | null,
  spotifyCurrent: MusicStatus | null,
): MusicStatus | null {
  if (spotifyCurrent?.isPlaying && spotifyCurrent.trackName) return spotifyCurrent;
  if (lastfmStatus && lastfmStatus.trackName) {
    if (
      !lastfmStatus.isPlaying &&
      spotifyCurrent?.trackName &&
      (spotifyCurrent.timestamp?.getTime() ?? 0) > (lastfmStatus.timestamp?.getTime() ?? 0)
    ) {
      return spotifyCurrent;
    }
    return lastfmStatus;
  }
  return spotifyCurrent?.trackName ? spotifyCurrent : null;
}

export function shouldSyncPartnerStatus(
  existing: MusicStatus | null,
  lastfmLatest: MusicStatus | null,
  nowMs = Date.now(),
): boolean {
  if (!lastfmLatest || !lastfmLatest.trackName) return false;
  if (!existing || !existing.trackName) return true;
  if (lastfmLatest.isPlaying) {
    return musicStatusTrackKey(existing) !== musicStatusTrackKey(lastfmLatest);
  }
  const existingMs = existing.timestamp?.getTime() ?? 0;
  const latestMs = lastfmLatest.timestamp?.getTime() ?? 0;
  if (existing.isPlaying && existingMs > 0 && nowMs - existingMs < 10 * 60_000) {
    return false;
  }
  return latestMs > existingMs;
}

export function mergeRecentTracks(
  lastfmTracks: MusicStatus[],
  spotifyCurrent: MusicStatus | null,
  spotifyRecent: MusicStatus[],
  maxItems = 5,
): MusicStatus[] {
  const candidates: MusicStatus[] = [
    ...(spotifyCurrent?.trackName ? [spotifyCurrent] : []),
    ...spotifyRecent.filter((t) => Boolean(t.trackName)),
    ...lastfmTracks.filter((t) => Boolean(t.trackName)),
  ];

  candidates.sort((a, b) => {
    if (a.isPlaying !== b.isPlaying) return a.isPlaying ? -1 : 1;
    return (b.timestamp?.getTime() ?? 0) - (a.timestamp?.getTime() ?? 0);
  });

  const out: MusicStatus[] = [];
  const seen = new Set<string>();
  for (const item of candidates) {
    const key = `${normTrackText(item.artistName)}|${normTrackText(item.trackName)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function resolvedSpotifyUrl(s: Pick<MusicStatus, 'spotifyTrackId' | 'spotifyUrl'>): string {
  if (s.spotifyTrackId) {
    return `https://open.spotify.com/track/${encodeURIComponent(s.spotifyTrackId)}`;
  }
  try {
    const parsed = new URL(s.spotifyUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.toString();
  } catch {
    // Fall through to safe default.
  }
  return 'https://open.spotify.com/';
}

export function trackLookupKey(artist: string, track: string): string {
  return `${normTrackText(artist)}|${normTrackText(track)}`;
}

export function hasAnyMusicStats(data: MusicStatsData | null | undefined): boolean {
  if (!data) return false;
  return (
    data.topTracks.length > 0 ||
    data.clairTopTracks.length > 0 ||
    data.recentTracks.length > 0 ||
    data.clairRecentTracks.length > 0 ||
    data.khentTotalPlays > 0 ||
    data.clairTotalPlays > 0
  );
}

function carryTrackArtwork<T extends { artistName: string; trackName: string; imageUrl: string | null; albumName?: string | null }>(
  prev: T[],
  incoming: T[],
): T[] {
  if (incoming.length === 0) return prev;
  if (prev.length === 0) return incoming;
  const byKey = new Map<string, T>();
  for (const item of prev) {
    if (item.imageUrl || item.albumName) {
      byKey.set(trackLookupKey(item.artistName, item.trackName), item);
    }
  }
  if (byKey.size === 0) return incoming;
  return incoming.map((item) => {
    if (item.imageUrl && item.albumName) return item;
    const hit = byKey.get(trackLookupKey(item.artistName, item.trackName));
    if (!hit) return item;
    return {
      ...item,
      imageUrl: item.imageUrl ?? hit.imageUrl,
      albumName: item.albumName || hit.albumName || item.albumName,
    };
  });
}

export function mergeMusicStats(prev: MusicStatsData | null, incoming: MusicStatsData): MusicStatsData {
  if (!prev) return incoming;
  return {
    topTracks: carryTrackArtwork(prev.topTracks, incoming.topTracks),
    clairTopTracks: carryTrackArtwork(prev.clairTopTracks, incoming.clairTopTracks),
    recentTracks: carryTrackArtwork(prev.recentTracks, incoming.recentTracks),
    clairRecentTracks: carryTrackArtwork(prev.clairRecentTracks, incoming.clairRecentTracks),
    khentTotalPlays: incoming.khentTotalPlays > 0 ? incoming.khentTotalPlays : prev.khentTotalPlays,
    clairTotalPlays: incoming.clairTotalPlays > 0 ? incoming.clairTotalPlays : prev.clairTotalPlays,
    needsSpotifyRecentScope: incoming.needsSpotifyRecentScope ?? prev.needsSpotifyRecentScope,
  };
}

export function mergeShowdownArtwork(prev: ShowdownTrack[], incoming: ShowdownTrack[]): ShowdownTrack[] {
  if (incoming.length === 0) return prev;
  if (prev.length === 0) return incoming;
  const byTrack = new Map<string, string>();
  for (const t of prev) {
    if (t.imageUrl) byTrack.set(normTrackText(t.trackName), t.imageUrl);
  }
  if (byTrack.size === 0) return incoming;
  return incoming.map((t) => {
    if (t.imageUrl) return t;
    const img = byTrack.get(normTrackText(t.trackName));
    return img ? { ...t, imageUrl: img } : t;
  });
}

function reviveDate(raw: unknown): Date | null {
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw;
  if (typeof raw === 'string' && raw) {
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return new Date(raw);
  }
  return null;
}

export function serializeMusicStatus(s: MusicStatus): Record<string, unknown> {
  return {
    username: s.username,
    trackName: s.trackName,
    artistName: s.artistName,
    albumName: s.albumName,
    imageUrl: s.imageUrl,
    isPlaying: false,
    spotifyUrl: s.spotifyUrl,
    timestamp: s.timestamp ? s.timestamp.toISOString() : null,
    spotifyTrackId: s.spotifyTrackId ?? null,
    spotifyEmbedUrl: s.spotifyEmbedUrl ?? null,
    previewUrl: s.previewUrl ?? null,
  };
}

export function deserializeMusicStatus(raw: unknown): MusicStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  const trackName = typeof d.trackName === 'string' ? d.trackName : '';
  if (!trackName) return null;
  return {
    username: typeof d.username === 'string' ? d.username : '',
    trackName,
    artistName: typeof d.artistName === 'string' ? d.artistName : '',
    albumName: typeof d.albumName === 'string' ? d.albumName : '',
    imageUrl: typeof d.imageUrl === 'string' && d.imageUrl ? d.imageUrl : null,
    isPlaying: d.isPlaying === true,
    spotifyUrl: typeof d.spotifyUrl === 'string' ? d.spotifyUrl : '',
    timestamp: reviveDate(d.timestamp),
    spotifyTrackId: typeof d.spotifyTrackId === 'string' ? d.spotifyTrackId : null,
    spotifyEmbedUrl: typeof d.spotifyEmbedUrl === 'string' ? d.spotifyEmbedUrl : null,
    previewUrl: typeof d.previewUrl === 'string' ? d.previewUrl : null,
  };
}

function deserializeTopTrack(raw: unknown): TopMusicTrack | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  const trackName = typeof d.trackName === 'string' ? d.trackName : '';
  if (!trackName) return null;
  return {
    rank: typeof d.rank === 'number' && Number.isFinite(d.rank) ? d.rank : 1,
    trackName,
    artistName: typeof d.artistName === 'string' ? d.artistName : '',
    albumName: typeof d.albumName === 'string' ? d.albumName : null,
    playCount: typeof d.playCount === 'number' && Number.isFinite(d.playCount) ? d.playCount : 0,
    imageUrl: typeof d.imageUrl === 'string' && d.imageUrl ? d.imageUrl : null,
    spotifyUrl: typeof d.spotifyUrl === 'string' ? d.spotifyUrl : '',
    mbid: typeof d.mbid === 'string' ? d.mbid : null,
  };
}

export function serializeMusicStats(data: MusicStatsData): Record<string, unknown> {
  return {
    topTracks: data.topTracks,
    clairTopTracks: data.clairTopTracks,
    recentTracks: data.recentTracks.map(serializeMusicStatus),
    clairRecentTracks: data.clairRecentTracks.map(serializeMusicStatus),
    khentTotalPlays: data.khentTotalPlays,
    clairTotalPlays: data.clairTotalPlays,
    needsSpotifyRecentScope: data.needsSpotifyRecentScope === true,
  };
}

export function deserializeMusicStats(raw: unknown): MusicStatsData | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  const topTracks = Array.isArray(d.topTracks)
    ? d.topTracks.map(deserializeTopTrack).filter((t): t is TopMusicTrack => t !== null)
    : [];
  const clairTopTracks = Array.isArray(d.clairTopTracks)
    ? d.clairTopTracks.map(deserializeTopTrack).filter((t): t is TopMusicTrack => t !== null)
    : [];
  const recentTracks = Array.isArray(d.recentTracks)
    ? d.recentTracks.map(deserializeMusicStatus).filter((t): t is MusicStatus => t !== null)
    : [];
  const clairRecentTracks = Array.isArray(d.clairRecentTracks)
    ? d.clairRecentTracks.map(deserializeMusicStatus).filter((t): t is MusicStatus => t !== null)
    : [];
  const khentTotalPlays = typeof d.khentTotalPlays === 'number' && Number.isFinite(d.khentTotalPlays) ? d.khentTotalPlays : 0;
  const clairTotalPlays = typeof d.clairTotalPlays === 'number' && Number.isFinite(d.clairTotalPlays) ? d.clairTotalPlays : 0;
  const out: MusicStatsData = {
    topTracks,
    clairTopTracks,
    recentTracks,
    clairRecentTracks,
    khentTotalPlays,
    clairTotalPlays,
    needsSpotifyRecentScope: d.needsSpotifyRecentScope === true,
  };
  return hasAnyMusicStats(out) ? out : null;
}

export function serializeOnThisDay(data: OnThisDayMusicData): Record<string, unknown> {
  return {
    khentOnThisDay: data.khentOnThisDay.map(serializeMusicStatus),
    clairOnThisDay: data.clairOnThisDay.map(serializeMusicStatus),
    khentAnniversary: data.khentAnniversary.map(serializeMusicStatus),
    clairAnniversary: data.clairAnniversary.map(serializeMusicStatus),
  };
}

export function deserializeOnThisDay(raw: unknown): OnThisDayMusicData | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  const readList = (val: unknown) =>
    Array.isArray(val) ? val.map(deserializeMusicStatus).filter((t): t is MusicStatus => t !== null) : [];
  return {
    khentOnThisDay: readList(d.khentOnThisDay),
    clairOnThisDay: readList(d.clairOnThisDay),
    khentAnniversary: readList(d.khentAnniversary),
    clairAnniversary: readList(d.clairAnniversary),
  };
}

export function serializeLovedTracks(list: LovedTrack[]): Record<string, unknown>[] {
  return list.map((t) => ({
    name: t.name,
    artist: t.artist,
    imageUrl: t.imageUrl,
    lovedAt: t.lovedAt ? t.lovedAt.toISOString() : null,
    url: t.url ?? null,
  }));
}

export function deserializeLovedTracks(raw: unknown): LovedTrack[] | null {
  if (!Array.isArray(raw)) return null;
  const out: LovedTrack[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const d = item as Record<string, unknown>;
    const name = typeof d.name === 'string' ? d.name : '';
    if (!name) continue;
    out.push({
      name,
      artist: typeof d.artist === 'string' ? d.artist : '',
      imageUrl: typeof d.imageUrl === 'string' ? d.imageUrl : '',
      lovedAt: reviveDate(d.lovedAt) ?? undefined,
      url: typeof d.url === 'string' ? d.url : undefined,
    });
  }
  return out;
}
