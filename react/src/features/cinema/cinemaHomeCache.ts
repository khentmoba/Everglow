// Port of lib/features/cinema/data/services/cinema_home_cache.dart: the last home
// rails, kept for this session and in the same shared_preferences key, so Cinema
// opens with posters instead of skeletons.
import { Logger } from '../../core/system/logger';
import { Prefs } from '../../core/system/prefs';
import type { MediaItem } from './cinemaTypes';

const PREFS_KEY = 'cinema_home_rows_v1';
const EMPTY_STRIKES_KEY = 'cinema_home_empty_strikes_v1';
export type HomeRows = Record<string, MediaItem[]>;

function readEmptyStrikes(): Record<string, number> {
  try {
    const raw = Prefs.get(EMPTY_STRIKES_KEY);
    if (!raw) return {};
    const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) if (typeof v === 'number') out[k] = v;
    return out;
  } catch {
    return {};
  }
}

function writeEmptyStrikes(strikes: Record<string, number>): void {
  try {
    if (Object.keys(strikes).length === 0) Prefs.remove(EMPTY_STRIKES_KEY);
    else Prefs.set(EMPTY_STRIKES_KEY, strikes);
  } catch {
    // Strike tracking is best-effort; a failed write only delays eviction.
  }
}

let session: HomeRows | null = null;
let savedAt: number | null = null;

if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    session = null;
    savedAt = null;
    Prefs.remove(PREFS_KEY);
    Prefs.remove(EMPTY_STRIKES_KEY);
  });
}

const toJson = (m: MediaItem) => ({
  tmdbId: m.tmdbId,
  title: m.title,
  mediaType: m.mediaType,
  posterPath: m.posterPath,
  backdropPath: m.backdropPath,
  year: m.year,
  isAnime: m.isAnime,
  source: m.source,
  ...(m.anilistId != null ? { anilistId: m.anilistId } : {}),
  synopsis: m.synopsis,
  ...(m.episodeCount != null ? { episodeCount: m.episodeCount } : {}),
  airingStatus: m.airingStatus,
  format: m.format,
  studio: m.studio,
  ...(m.genres.length ? { genres: m.genres } : {}),
  ...(m.score != null ? { score: m.score } : {}),
  ...(m.userRating != null ? { userRating: m.userRating } : {}),
  ...(m.ratedAt ? { ratedAt: m.ratedAt.getTime() } : {}),
  ...(m.trailerYoutubeId ? { trailerYoutubeId: m.trailerYoutubeId } : {}),
  addedAt: m.addedAt.getTime(),
});

function fromJson(j: Record<string, unknown>): MediaItem {
  const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
  const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
  return {
    id: '',
    tmdbId: Math.trunc(num(j.tmdbId) ?? 0),
    title: str(j.title),
    mediaType: str(j.mediaType, 'tv'),
    posterPath: str(j.posterPath),
    backdropPath: str(j.backdropPath),
    year: str(j.year),
    status: '',
    isAnime: j.isAnime === true,
    userName: '',
    addedAt: new Date(Math.trunc(num(j.addedAt) ?? 0)),
    source: str(j.source, 'jikan'),
    anilistId: num(j.anilistId),
    synopsis: str(j.synopsis),
    episodeCount: num(j.episodeCount),
    airingStatus: str(j.airingStatus),
    format: str(j.format),
    studio: str(j.studio),
    genres: Array.isArray(j.genres) ? j.genres.filter((g): g is string => typeof g === 'string') : [],
    score: num(j.score),
    userRating: num(j.userRating),
    ratedAt: typeof j.ratedAt === 'number' ? new Date(j.ratedAt) : undefined,
    remindMe: false,
    trailerYoutubeId: typeof j.trailerYoutubeId === 'string' ? j.trailerYoutubeId : undefined,
  };
}

export const CinemaHomeCache = {
  get session(): HomeRows | null {
    return session;
  },

  isFresh(windowMs: number): boolean {
    if (!session || savedAt == null) return false;
    return Date.now() - savedAt < windowMs;
  },

  read(): HomeRows | null {
    if (session) return session;
    try {
      const raw = Prefs.get(PREFS_KEY);
      if (!raw) return null;
      const decoded = (typeof raw === 'string' ? JSON.parse(raw) : raw) as unknown;
      if (!decoded || typeof decoded !== 'object') return null;
      const d = decoded as Record<string, unknown>;
      const rowsJson = (d.rows && typeof d.rows === 'object' ? d.rows : d) as Record<string, unknown>;
      const rows: HomeRows = {};
      for (const [key, value] of Object.entries(rowsJson)) {
        if (!Array.isArray(value)) continue;
        rows[key] = value.filter((v) => v && typeof v === 'object').map((v) => fromJson(v as Record<string, unknown>));
      }
      if (typeof d.savedAt === 'number') savedAt = d.savedAt;
      session ??= rows;
      return session;
    } catch (e) {
      Logger.e('Cinema: home cache read failed', e);
      return null;
    }
  },

  /**
   * Merge live rows into the cache. `emptyKeys` are rails this load round
   * fetched and found genuinely empty: one empty round is usually a
   * transient auth/network null, so a key is dropped only after two
   * consecutive empty rounds (tracked across saves, in memory + Prefs) —
   * that clears rails that emptied server-side without blanking a rail
   * because one fetch flaked.
   */
  save(liveRows: HomeRows, emptyKeys: Iterable<string> = []): void {
    try {
      const merged: HomeRows = { ...(CinemaHomeCache.read() ?? {}) };
      for (const [k, v] of Object.entries(liveRows)) if (v.length) merged[k] = v;
      const strikes = readEmptyStrikes();
      const nextStrikes: Record<string, number> = {};
      for (const key of emptyKeys) {
        const count = (strikes[key] ?? 0) + 1;
        if (count >= 2) {
          delete merged[key];
        } else {
          nextStrikes[key] = count;
        }
      }
      writeEmptyStrikes(nextStrikes);
      if (Object.keys(merged).length === 0) {
        // Total eviction must stick: clear the in-memory session and the
        // stored rows, or read() would resurrect the struck-out rails.
        session = null;
        savedAt = null;
        Prefs.remove(PREFS_KEY);
        return;
      }
      session = merged;
      savedAt = Date.now();
      Prefs.set(PREFS_KEY, {
        savedAt,
        rows: Object.fromEntries(Object.entries(merged).map(([k, v]) => [k, v.map(toJson)])),
      });
    } catch (e) {
      Logger.e('Cinema: home cache save failed', e);
    }
  },
};
