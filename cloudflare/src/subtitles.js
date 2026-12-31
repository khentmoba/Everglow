// Dedicated Cinema subtitle resolver backed by TMDB external_ids -> OpenSubtitles
// REST search -> subs5.strem.io UTF-8 mirror, sealed through the Everglow Worker
// proxy (which converts SRT -> VTT and strips ad cues).

const TMDB_API = 'https://api.themoviedb.org/3';
const OPENSUBTITLES_SEARCH_API = 'https://rest.opensubtitles.org/search';
const OPENSUBTITLES_UA = 'TemporaryUserAgent';
const SUBS_MIRROR_BASE = 'https://subs5.strem.io/en/download/subencoding-utf8/src-api/file';

const IMDB_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const SUB_CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 256;
const MAX_EVERGLOW_SUBS = 4;

const imdbCache = new Map();
const subCache = new Map();

function cacheGet(map, key, now = Date.now()) {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (now >= entry.expiresAt) {
    map.delete(key);
    return undefined;
  }
  return entry.value;
}

function cacheSet(map, key, value, ttlMs, now = Date.now()) {
  if (map.size >= CACHE_MAX && !map.has(key)) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, { value, expiresAt: now + ttlMs });
}

export function __resetSubtitleCachesForTests() {
  imdbCache.clear();
  subCache.clear();
}

function normalizeImdbId(raw) {
  const m = /^tt(\d{5,10})$/i.exec(String(raw || '').trim());
  return m ? `tt${m[1]}` : '';
}

async function fetchJsonWithTimeout(url, init, timeoutMs, outerSignal, gate) {
  try {
    if (gate) await gate();
  } catch {
    return null;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const onAbort = () => ctrl.abort();
  if (outerSignal) {
    if (outerSignal.aborted) {
      clearTimeout(timer);
      throw new Error('aborted');
    }
    outerSignal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) {
      try {
        await res.body?.cancel?.();
      } catch {}
      return null;
    }
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    if (outerSignal) outerSignal.removeEventListener('abort', onAbort);
  }
}

export async function resolveTmdbToImdb(mediaType, tmdbId, tmdbApiKey, signal, gate) {
  const key = String(tmdbApiKey || '').trim();
  const id = Number(tmdbId);
  if (!key || !Number.isInteger(id) || id <= 0) return '';
  const type = mediaType === 'tv' ? 'tv' : 'movie';
  const cacheKey = `${type}:${id}`;
  const cached = cacheGet(imdbCache, cacheKey);
  if (cached !== undefined) return cached;

  const url = `${TMDB_API}/${type}/${id}/external_ids?api_key=${encodeURIComponent(key)}`;
  const data = await fetchJsonWithTimeout(
    url,
    { headers: { Accept: 'application/json' } },
    2500,
    signal,
    gate,
  );
  const imdb = normalizeImdbId(data?.imdb_id);
  if (imdb) cacheSet(imdbCache, cacheKey, imdb, IMDB_CACHE_TTL_MS);
  return imdb;
}

export function rankOpenSubtitles(rows, maxCount = MAX_EVERGLOW_SUBS) {
  if (!Array.isArray(rows) || !rows.length) return [];
  const usable = [];
  const seenIds = new Set();
  const seenFiles = new Set();

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const fileId = String(row.IDSubtitleFile || '').trim();
    if (!/^\d{4,14}$/.test(fileId) || seenIds.has(fileId)) continue;
    const format = String(row.SubFormat || '').trim().toLowerCase();
    if (format && format !== 'srt' && format !== 'vtt') continue;
    const langId = String(row.SubLanguageID || row.ISO639 || '').trim().toLowerCase();
    const langName = String(row.LanguageName || '').trim().toLowerCase();
    if (langId && langId !== 'eng' && langId !== 'en' && langName !== 'english') continue;
    const fileName = String(row.SubFileName || '').trim().toLowerCase();
    if (fileName && seenFiles.has(fileName)) continue;

    seenIds.add(fileId);
    if (fileName) seenFiles.add(fileName);
    usable.push({
      id: fileId,
      hi: String(row.SubHearingImpaired || '0') === '1',
      downloads: Number.parseInt(String(row.SubDownloadsCnt || '0'), 10) || 0,
      rating: Number.parseFloat(String(row.SubRating || '0')) || 0,
    });
  }

  usable.sort((a, b) => b.downloads - a.downloads || b.rating - a.rating);
  const standard = usable.filter((u) => !u.hi);
  const hi = usable.filter((u) => u.hi);

  // Pick top standard English tracks first, keeping up to 1 HI (CC) track so
  // viewers have both clean and SDH options when available.
  const picked = [];
  const standardQuota = hi.length > 0 ? Math.max(1, maxCount - 1) : maxCount;
  for (const item of standard.slice(0, standardQuota)) picked.push(item);
  if (hi.length > 0 && picked.length < maxCount) picked.push(hi[0]);
  for (const item of standard.slice(standardQuota)) {
    if (picked.length >= maxCount) break;
    picked.push(item);
  }
  for (const item of hi.slice(1)) {
    if (picked.length >= maxCount) break;
    picked.push(item);
  }

  let stdIdx = 0;
  let hiIdx = 0;
  return picked.map((item) => {
    let label;
    if (item.hi) {
      hiIdx++;
      label = hiIdx === 1 ? 'Everglow • English (CC)' : `Everglow • English (CC) ${hiIdx}`;
    } else {
      stdIdx++;
      label = stdIdx === 1 ? 'Everglow • English' : `Everglow • English ${stdIdx}`;
    }
    return {
      file: `${SUBS_MIRROR_BASE}/${item.id}`,
      label,
      provider: 'everglow-subs',
    };
  });
}

export async function fetchEverglowSubtitles(mediaType, tmdbId, season, ep, opts = {}) {
  const type = mediaType === 'tv' ? 'tv' : 'movie';
  const id = Number(tmdbId);
  const s = Number(season) || 1;
  const e = Number(ep) || 1;
  const cacheKey = type === 'tv' ? `tv:${id}:${s}:${e}` : `movie:${id}`;
  const cached = cacheGet(subCache, cacheKey);
  if (cached !== undefined) return cached;

  const imdb =
    normalizeImdbId(opts.imdbId) ||
    (await resolveTmdbToImdb(type, id, opts.tmdbApiKey, opts.signal, opts.gate));
  if (!imdb) return [];

  const imdbNum = imdb.slice(2);
  const searchUrl =
    type === 'tv'
      ? `${OPENSUBTITLES_SEARCH_API}/episode-${e}/imdbid-${imdbNum}/season-${s}/sublanguageid-eng`
      : `${OPENSUBTITLES_SEARCH_API}/imdbid-${imdbNum}/sublanguageid-eng`;

  const rows = await fetchJsonWithTimeout(
    searchUrl,
    {
      headers: {
        'User-Agent': OPENSUBTITLES_UA,
        'X-User-Agent': OPENSUBTITLES_UA,
        Accept: 'application/json',
      },
    },
    3500,
    opts.signal,
    opts.gate,
  );
  if (!Array.isArray(rows)) return [];

  const tracks = rankOpenSubtitles(rows, opts.maxCount || MAX_EVERGLOW_SUBS);
  if (tracks.length > 0) cacheSet(subCache, cacheKey, tracks, SUB_CACHE_TTL_MS);
  return tracks;
}
