// Third Cinema resolver: MeowTV API (independent of Framextv and Vidnest).
// Uses single-use tickets from api.meowtv.ru and decrypts the payload via
// enc-dec.app/api/dec-meowtv so Cinema still resolves HLS from Cloudflare's
// edge when Framextv is down (521) and Vidnest rate-limits Workers IPs (403).

const MEOWTV_ORIGIN = 'https://meowtv.ru';
const MEOWTV_API = 'https://api.meowtv.ru';
const MEOWTV_DECRYPT_API = 'https://enc-dec.app/api/dec-meowtv';
const MEOWTV_TIMEOUT_MS = 9500;
const MEOWTV_SOURCE_LIMIT = 4;
const MEOWTV_MAX_BYTES = 512 * 1024;
const MEOWTV_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36';

const MEOWTV_SERVERS = [
  { key: 'acme', query: 's=acme&list=1' },
  { key: 'english', query: 's=english' },
];

const BLOCKED_STREAM_HOSTS = [
  'youtube.com',
  'youtu.be',
  'youtube-nocookie.com',
  'vimeo.com',
  'dailymotion.com',
  'imdb.com',
  'decoy.invalid',
];

function meowtvHeaders(extra = {}) {
  return {
    Accept: 'application/json, text/plain, */*',
    'User-Agent': MEOWTV_UA,
    Origin: MEOWTV_ORIGIN,
    Referer: `${MEOWTV_ORIGIN}/`,
    ...extra,
  };
}

function httpsUrl(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u;
  } catch {
    return null;
  }
}

function isBlockedStreamHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h) return true;
  return BLOCKED_STREAM_HOSTS.some((blocked) => h === blocked || h.endsWith(`.${blocked}`));
}

function headerValue(headers, ...names) {
  if (!headers || typeof headers !== 'object') return '';
  for (const name of names) {
    const v = headers[name];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function hasCustomHeaders(headers) {
  if (!headers || typeof headers !== 'object') return false;
  return Boolean(
    headerValue(headers, 'Referer', 'referer') ||
      headerValue(headers, 'Origin', 'origin') ||
      headerValue(headers, 'User-Agent', 'user-agent'),
  );
}

function sourceHeaders(headers) {
  if (!headers || typeof headers !== 'object') return null;
  const referer = httpsUrl(headerValue(headers, 'Referer', 'referer'));
  const rawOrigin = headerValue(headers, 'Origin', 'origin');
  const origin = rawOrigin ? httpsUrl(rawOrigin) : referer ? httpsUrl(referer.origin) : null;
  if (!referer || !origin) return null;
  if (origin.pathname !== '/' || origin.search || origin.hash) return null;
  return { Referer: referer.href, Origin: origin.origin };
}

const LANG_ALIASES = {
  en: ['english', 'eng'],
  es: ['spanish', 'spa', 'espanol', 'español', 'latino', 'castellano'],
  fr: ['french', 'fra', 'fre'],
  de: ['german', 'deu', 'ger'],
  it: ['italian', 'ita'],
  pt: ['portuguese', 'por'],
  ja: ['japanese', 'jpn'],
  ko: ['korean', 'kor'],
  zh: ['chinese', 'zho', 'chi', 'mandarin', 'cantonese'],
  hi: ['hindi', 'hin'],
  tl: ['tagalog', 'filipino', 'tgl', 'fil'],
};

function languageRank(lang, preferredLang = '') {
  const value = String(lang || '').trim().toLowerCase();
  const pref = String(preferredLang || '').trim().toLowerCase();
  if (pref) {
    const aliases = LANG_ALIASES[pref] || [];
    if (
      value === pref ||
      value.startsWith(`${pref}-`) ||
      aliases.some((alias) => value === alias || value.includes(alias))
    ) {
      return 0;
    }
  }
  if (!value || value === 'en' || value === 'eng' || value.includes('english') || value === 'auto') {
    return 1;
  }
  return 2;
}

function extractMeowtvStreams(payload) {
  if (!payload || typeof payload !== 'object') return [];
  const raw = [];
  const push = (item) => {
    if (!item || typeof item !== 'object' || typeof item.url !== 'string' || !item.url.trim()) return;
    raw.push({
      url: item.url.trim(),
      language: typeof item.language === 'string' ? item.language.trim() : '',
      headers: item.headers && typeof item.headers === 'object' ? item.headers : null,
    });
  };
  if (Array.isArray(payload.streams)) payload.streams.forEach(push);
  if (typeof payload.url === 'string') push(payload);
  return raw;
}

function meowtvCandidates(streams, limit = MEOWTV_SOURCE_LIMIT, preferredLang = '') {
  const ordered = (Array.isArray(streams) ? streams : [])
    .map((s, idx) => ({ s, idx, rank: languageRank(s?.language, preferredLang) }))
    .sort((a, b) => a.rank - b.rank || a.idx - b.idx)
    .map((entry) => entry.s);
  const out = [];
  const seen = new Set();
  for (const s of ordered) {
    if (!s || typeof s.url !== 'string') continue;
    const u = httpsUrl(s.url);
    if (!u || isBlockedStreamHost(u.hostname)) continue;
    if (/\.(?:mp4|mkv|webm|mpd)(?:\?|#|$)/i.test(u.pathname)) continue;
    let candidate;
    if (hasCustomHeaders(s.headers)) {
      const headers = sourceHeaders(s.headers);
      if (!headers) continue;
      candidate = { url: u.href, direct: true, headers };
    } else {
      candidate = { url: u.href, direct: false, headers: null };
    }
    const dedupeKey = `${candidate.url}|${candidate.headers?.Referer || ''}|${candidate.headers?.Origin || ''}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push(candidate);
    if (out.length >= limit) break;
  }
  return out;
}

async function fetchJson(url, init, signal) {
  const res = await fetch(url, { ...init, signal });
  if (!res.ok) {
    try {
      await res.body?.cancel?.();
    } catch {}
    throw new Error(`meowtv HTTP ${res.status}`);
  }
  const text = await res.text();
  if (text.length > MEOWTV_MAX_BYTES) throw new Error('meowtv response too large');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('meowtv invalid JSON');
  }
}

async function fetchMeowtvServer(server, mediaType, tmdbId, season, ep, signal) {
  const isTv = mediaType === 'tv';
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), MEOWTV_TIMEOUT_MS);
  try {
    const ticketBody = await fetchJson(
      `${MEOWTV_API}/streams/ticket`,
      {
        method: 'POST',
        headers: meowtvHeaders({ 'Content-Type': 'application/json' }),
        body: '{}',
      },
      ctrl.signal,
    );
    const ticket = typeof ticketBody?.ticket === 'string' ? ticketBody.ticket.trim() : '';
    if (!ticket) throw new Error(`meowtv ${server.key}: missing ticket`);

    const path = isTv
      ? `/streams/tv/${encodeURIComponent(tmdbId)}/${encodeURIComponent(season)}/${encodeURIComponent(ep)}`
      : `/streams/movie/${encodeURIComponent(tmdbId)}`;
    const enc = await fetchJson(
      `${MEOWTV_API}${path}?${server.query}`,
      {
        method: 'GET',
        headers: meowtvHeaders({ 'X-Stream-Ticket': ticket }),
      },
      ctrl.signal,
    );
    if (enc && (typeof enc.url === 'string' || Array.isArray(enc.streams))) {
      return extractMeowtvStreams(enc);
    }
    if (!enc || typeof enc.n !== 'string' || typeof enc.d !== 'string') {
      throw new Error(`meowtv ${server.key}: unexpected envelope`);
    }
    const dec = await fetchJson(
      MEOWTV_DECRYPT_API,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': MEOWTV_UA,
        },
        body: JSON.stringify({ data: enc }),
      },
      ctrl.signal,
    );
    if (!dec || dec.status !== 200 || !dec.result || typeof dec.result !== 'object') {
      throw new Error(`meowtv ${server.key}: decrypt failed`);
    }
    return extractMeowtvStreams(dec.result);
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function resolveMeowtvServer(server, mediaType, tmdbId, season, ep, signal, opts = {}) {
  const limit = opts.candidateLimit || MEOWTV_SOURCE_LIMIT;
  const preferredLang = opts.preferredLang || '';
  const streams = await fetchMeowtvServer(server, mediaType, tmdbId, season, ep, signal);
  const candidates = meowtvCandidates(streams, limit, preferredLang);
  if (!candidates.length) throw new Error(`meowtv ${server.key}: no playable source`);
  return {
    key: 'meowtv',
    provider: 'meowtv',
    candidates,
    subtitles: [],
    baseOrigin: MEOWTV_ORIGIN,
  };
}

async function resolveMeowtv(mediaType, tmdbId, season, ep, signal, opts = {}) {
  const local = new AbortController();
  const onAbort = () => local.abort();
  if (signal) {
    if (signal.aborted) local.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    return await Promise.any(
      MEOWTV_SERVERS.map((server) =>
        resolveMeowtvServer(server, mediaType, tmdbId, season, ep, local.signal, opts),
      ),
    );
  } catch (e) {
    throw new Error('meowtv: no playable source', { cause: e });
  } finally {
    local.abort();
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

export {
  MEOWTV_ORIGIN,
  MEOWTV_API,
  MEOWTV_DECRYPT_API,
  MEOWTV_SERVERS,
  MEOWTV_SOURCE_LIMIT,
  extractMeowtvStreams,
  meowtvCandidates,
  resolveMeowtvServer,
  resolveMeowtv,
};
