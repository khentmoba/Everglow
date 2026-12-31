import { hlsPlayerHtml } from '../../functions/hls_player.js';
import {
  YUME_ORIGIN,
  YUME_SERVER_IDS,
  yumeHeaders,
  yumeMasterUrl,
  yumeServer,
  yumeServerOrder,
  yumeSources,
} from './yumezone.js';
import {
  createMemoryHealthClient,
  providerStatusMap,
  rankCinemaRows,
} from './reliability.js';
import { resolveVidnest } from './vidnest.js';
import { MEOWTV_SERVERS, resolveMeowtvServer } from './meowtv.js';
import { fetchEverglowSubtitles } from './subtitles.js';
import { base64UrlToBytes, bytesToBase64Url, httpsUrlValue } from './helpers.js';

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const NO_SOURCE_MARKER = 'no playable stream sources';

const MEGAVID_ORIGIN = 'https://megavid.buzz';
const MEGAPLAY_ORIGIN = 'https://megaplay.buzz';
const FRAMEXTV_ORIGIN = 'https://framextv.fun';
const FRAMEXTV_API = 'https://api.framextv.tech/api/stream';
const FRAMEXTV_PROVIDERS_API = 'https://api.framextv.tech/api/providers';
const VIDNEST_HEDGE_MS = 1200;

const MEGAVID_HOSTS = new Set(['megavid.buzz', 'cdn.api-webs.com', 'megavid.se']);
const MEGAVID_EXACT_HOSTS = new Set(['cdnx.aniwatchtv.site']);

const MEGAPLAY_HOSTS = new Set([
  'megaplay.buzz',
  'nexabloom.top',
  'qeltrix.top',
  'eclipseharbor.world',
  'eclipseharbor.space',
  'emeralddrift.world',
  'emeralddrift.space',
]);

const CINEMA_PROVIDERS = new Set(['framextv', 'vidnest', 'meowtv']);

// Ordered by measured reliability from Cloudflare's edge (the network the Worker
// actually uses), best first. Row 1 is what the player opens on. Measured on a
// fixed sweep of 6 titles (4 movies, 2 TV) run through wrangler dev --remote:
// the count is verified, playable streams. Times swing 1-10s per lane, so a
// tapped row gets 8s alone before the others hedge in (see CINEMA_PICK_HEDGE_MS).
//
// All rows are Framextv providers (Framextv aggregates many upstreams behind one
// API keyed by TMDB id). fmov.my's domain expired and went to a parking page,
// which left every old lane returning 404. The rows below are the Framextv
// providers that answered with playable HLS from the edge; `light`, `glacier`
// and `direct` are left out because they missed most or all of the sweep.
const CINEMA_SERVERS = [
  { id: 'cine-1', label: 'Reel', provider: 'framextv', key: 'vega' },
  { id: 'cine-2', label: 'Matinee', provider: 'framextv', key: 'drift' },
  { id: 'cine-3', label: 'Marquee', provider: 'framextv', key: 'chorus' },
  { id: 'cine-4', label: 'Encore', provider: 'framextv', key: 'cygnus' },
  { id: 'cine-5', label: 'Premiere', provider: 'framextv', key: 'echo' },
  { id: 'cine-6', label: 'Projector', provider: 'framextv', key: 'zenith' },
  { id: 'cine-7', label: 'Overture', provider: 'framextv', key: 'sirius' },
  { id: 'cine-8', label: 'Curtain', provider: 'framextv', key: 'helios' },
  { id: 'cine-9', label: 'Spotlight', provider: 'framextv', key: 'vexa' },
  { id: 'cine-10', label: 'Balcony', provider: 'framextv', key: 'polaris' },
  { id: 'cine-11', label: 'Lobby', provider: 'framextv', key: 'cobalt' },
  { id: 'cine-12', label: 'Usher', provider: 'framextv', key: 'krypton' },
];

const CINEMA_SERVER_IDS = new Set(CINEMA_SERVERS.map((s) => s.id));

const MEGAPLAY_ENC_KEY = 'i?LMTAx0Q6,:}50U';
const MEGAPLAY_ENC_IV = "W0;27ToaUpl_P%'c";
const MEGAPLAY_HMAC_SECRET = 'MpCdnT0k3n!9f2K#xQ7vL5mR8wN1pY4s';

// The listed lanes swing 1-10s from the edge, so the budget has to sit above the
// slowest of them or the automatic pick times out on a title that would play.
// It must stay at least 5s under the app's 20s iframe load timer (LOAD_TIMEOUT
// in VideoPlayerPage), which fails over to the next provider at 20s: a resolve
// that returns at 14.5s needs the remaining seconds for the player HTML to
// arrive and signal ready before that timer fires.
const CINEMA_BUDGET_MS = 14500;
const CINEMA_PICK_BUDGET_MS = 14500;
const CINEMA_PICK_PLAYLIST_MS = 12000;
// A tapped row gets 8s on its own before the other rows join the race. After that
// the fastest row wins, so a tap on a lane slower than 8s still lands on another
// row; the window only stops a fast-but-not-instant tap from being replaced. A
// dead row rejects quickly and falls through at once. A row that hangs costs its
// 10s fetch, which leaves the fallbacks 4.5s of the 14.5s budget.
const CINEMA_PICK_HEDGE_MS = 3000;
// A movie stream shorter than this is a preview/decoy, not the feature (some
// providers list a ~20-minute sample for pre-release titles like Avengers:
// Doomsday). Feature films are ~70+ minutes, so 35 minutes is safely below any
// real film while rejecting those samples. TV episodes are checked separately.
const CINEMA_MIN_MOVIE_SECONDS = 35 * 60;
const FRAMEXTV_SOURCE_LIMIT = 4;
const FRAMEXTV_FALLBACK_SOURCE_LIMIT = 1;
const FRAMEXTV_FALLBACK_BATCH = 4;
// Cloudflare caps a Worker/DO invocation at 50 subrequests. Keep a Cinema
// resolve (including subtitle lookups) under that, leaving headroom for auth.
const CINEMA_SUBREQUEST_BUDGET = 46;
const CINEMA_HEDGE_SUBREQUEST_LIMIT = 14;
const CINEMA_HEDGE_SOURCE_LIMIT = 2;
const YUME_BUDGET_MS = 12000;
const YUME_AUTO_SERVER_MS = 4500;
const YUME_HEDGE_MS = 1800;
const EVERGLOW_BUDGET_MS = 12000;
const EVERGLOW_HEDGE_MS = 1200;

const enc = new TextEncoder();
const dec = new TextDecoder();

async function fetchT(url, init, ms, outer, consume, gate) {
  if (gate) await gate(outer);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const onAbort = () => {
    clearTimeout(timer);
    ctrl.abort();
  };
  if (outer) {
    if (outer.aborted) onAbort();
    else outer.addEventListener('abort', onAbort, { once: true });
  }
  let res;
  try {
    res = await fetch(url, { ...(init || {}), signal: ctrl.signal });
    // Headers arrived: stop the TTFB timer so a slow-but-valid body does not
    // share the header budget. Every current caller passes consume, and each
    // consume callback owns its own body deadline (readLimitedTextCf /
    // fetchSegmentHead); the outer signal still aborts during the body read.
    clearTimeout(timer);
    if (typeof consume === 'function') {
      return await consume(res);
    }
    return res;
  } finally {
    if (typeof consume === 'function' && res && res.body && !res.bodyUsed) {
      await res.body.cancel().catch(() => {});
    }
    clearTimeout(timer);
    if (outer) outer.removeEventListener('abort', onAbort);
  }
}

async function readLimitedTextCf(res, maxBytes, idleDeadlineMs = 25_000) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    let timer;
    let text;
    try {
      text = await Promise.race([
        res.text(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Upstream read timed out')), idleDeadlineMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (enc.encode(text).byteLength > maxBytes) throw new Error('Upstream response exceeded size limit');
    return text;
  }
  // fetchT clears its header timer once headers land; this read carries its
  // own idle deadline so a stalled body still fails fast, while a
  // slow-but-progressing one completes (mirrors worker.js readLimitedText).
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  let timedOut = false;
  // Re-arm on every chunk: the deadline is an idle deadline, not a total
  // budget, so a steady slow download over idleDeadlineMs still completes.
  const armDeadline = () => {
    clearTimeout(deadline);
    deadline = setTimeout(() => {
      timedOut = true;
      reader.cancel().catch(() => {});
    }, idleDeadlineMs);
  };
  let deadline = setTimeout(() => {
    timedOut = true;
    reader.cancel().catch(() => {});
  }, idleDeadlineMs);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      armDeadline();
      if (timedOut) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('Upstream response exceeded size limit');
      }
      chunks.push(value);
    }
  } finally {
    clearTimeout(deadline);
    try { reader.releaseLock(); } catch {}
  }
  if (timedOut) throw new Error('Upstream read timed out');
  const all = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.byteLength; }
  return dec.decode(all);
}

async function readLimitedJsonCf(res, maxBytes) {
  if ((!res.body || typeof res.body.getReader !== 'function') && typeof res.json === 'function' && typeof res.text !== 'function') {
    return res.json();
  }
  return JSON.parse(await readLimitedTextCf(res, maxBytes));
}

const hmacKeys = new Map();
let megaplayAesKey = null;

async function hmacSha256(secret, message) {
  const raw = String(secret);
  let key = hmacKeys.get(raw);
  if (!key) {
    key = crypto.subtle.importKey(
      'raw',
      enc.encode(raw),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    hmacKeys.set(raw, key);
  }
  return crypto.subtle.sign('HMAC', await key, enc.encode(String(message)));
}

function padKeyBytes(str, len) {
  const raw = enc.encode(String(str));
  const out = new Uint8Array(len);
  out.set(raw.subarray(0, Math.min(raw.length, len)));
  return out;
}

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normTitle(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '');
}

function isMegavidHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return (
    MEGAVID_EXACT_HOSTS.has(h) ||
    [...MEGAVID_HOSTS].some((a) => h === a || h.endsWith(`.${a}`))
  );
}

function isMegaPlayHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return [...MEGAPLAY_HOSTS].some((a) => h === a || h.endsWith(`.${a}`));
}

function isAnimeCdnHost(hostname) {
  return isMegavidHost(hostname) || isMegaPlayHost(hostname);
}

/** Browser-like origin headers for a provider host; `extra` overrides/merges. */
function makeOriginHeaders(origin, extra, includeFetchMetadata = false) {
  return {
    'User-Agent': DESKTOP_UA,
    Accept: '*/*',
    Referer: `${origin}/`,
    Origin: origin,
    ...(includeFetchMetadata
      ? { 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'same-origin' }
      : {}),
    ...(extra || {}),
  };
}

function megavidHeaders(extra) {
  return makeOriginHeaders(MEGAVID_ORIGIN, extra);
}

function megaplayHeaders(extra) {
  return makeOriginHeaders(MEGAPLAY_ORIGIN, extra);
}

function framextvHeaders(extra, includeFetchMetadata = false) {
  return makeOriginHeaders(FRAMEXTV_ORIGIN, extra, includeFetchMetadata);
}

function cinemaHeaders(provider, extra) {
  if (provider === 'vidnest' || provider === 'meowtv') {
    const out = { 'User-Agent': DESKTOP_UA, Accept: '*/*' };
    const src = extra || {};
    const referer = src.Referer ?? src.referer;
    const origin = src.Origin ?? src.origin;
    if (referer) out.Referer = referer;
    if (origin) out.Origin = origin;
    return out;
  }
  return framextvHeaders(extra);
}

function sealSourceHeaders(headers) {
  if (!headers || typeof headers !== 'object') return null;
  const referer = httpsUrlValue(headers.Referer ?? headers.referer);
  const origin = httpsUrlValue(headers.Origin ?? headers.origin);
  if (!referer || !origin) return null;
  if (origin.pathname !== '/' || origin.search || origin.hash) return null;
  return { referer: referer.href, origin: origin.origin };
}

const FRAMEXTV_RELAY_HOSTS = new Set(['lola.hybrows.workers.dev', 'crap.hybrows.workers.dev']);

function framextvSourceHeaders(originRaw, refererRaw) {
  const origin = httpsUrlValue(originRaw);
  const referer = httpsUrlValue(refererRaw);
  if (!origin || !referer) return null;
  if (origin.pathname !== '/' || origin.search || origin.hash) return null;
  return { Referer: referer.href, Origin: origin.origin };
}

/**
 * Framextv sources arrive as direct HLS URLs, lola/crap Workers relays carrying
 * `url` + `origin`/`ref`, or api.framextv.tech/api/proxy with `url` + headers.
 * Unwrap the known relays to their inner URL and source headers so the Worker
 * seals and rewrites the real CDN URLs instead of nesting relay-in-relay.
 */
function unwrapFramextvSource(raw) {
  let u;
  try {
    u = new URL(String(raw || ''));
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  const isWorkersRelay = FRAMEXTV_RELAY_HOSTS.has(host);
  const isProxyRelay = host === 'api.framextv.tech' && u.pathname === '/api/proxy';
  if (isWorkersRelay || isProxyRelay) {
    const target = httpsUrlValue(u.searchParams.get('url'));
    if (!target) return null;
    const headers = framextvSourceHeaders(
      u.searchParams.get('origin'),
      u.searchParams.get('ref') || u.searchParams.get('referer'),
    );
    if (headers) return { url: target.href, direct: true, headers };
    if (isProxyRelay) {
      return {
        url: `${u.origin}${u.pathname}?url=${encodeURIComponent(target.href)}`,
        direct: false,
        headers: null,
      };
    }
    return { url: target.href, direct: false, headers: null };
  }
  if (stampParts(u.href) == null) return null;
  return { url: u.href, direct: false, headers: null };
}

function streamHostPrefix(url) {
  try {
    if (isMegaPlayHost(new URL(url).hostname)) return 'megaplay';
  } catch {}
  return 'megavid';
}

const SEAL_AAD = 'everglow.seal.v1';
const SEAL_AAD_BYTES = enc.encode(SEAL_AAD);
const sealCiphers = new Map();

async function sealCipher(key) {
  const raw = String(key || '');
  if (!raw) return null;
  let cipher = sealCiphers.get(raw);
  if (!cipher) {
    const digest = await crypto.subtle.digest('SHA-256', enc.encode(raw));
    cipher = crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, [
      'encrypt',
      'decrypt',
    ]);
    sealCiphers.set(raw, cipher);
  }
  return cipher;
}

const SEAL_TTL_MS = 6 * 60 * 60 * 1000;

async function sealTarget(key, payload) {
  const cipher = await sealCipher(key);
  if (!cipher) return '';
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = {
    ...payload,
    exp: typeof payload?.exp === 'number' ? payload.exp : Date.now() + SEAL_TTL_MS,
  };
  const body = enc.encode(JSON.stringify(wrapped));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: SEAL_AAD_BYTES },
      await cipher,
      body,
    ),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv, 0);
  out.set(ct, iv.length);
  return bytesToBase64Url(out);
}

async function openSeal(key, token) {
  const cipher = await sealCipher(key);
  if (!cipher || !token) return null;
  let raw;
  try {
    raw = base64UrlToBytes(token);
  } catch {
    return null;
  }
  if (raw.length < 29) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: SEAL_AAD_BYTES },
      await cipher,
      raw.subarray(12),
    );
    const obj = JSON.parse(dec.decode(plain));
    if (!obj || typeof obj !== 'object') return null;
    if (typeof obj.exp !== 'number' || Date.now() > obj.exp) return null;
    return obj;
  } catch {
    return null;
  }
}

function isRelayHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'fmov.my' || h.endsWith('.fmov.my');
}

function hasUrlParam(absUrl) {
  const q = absUrl.indexOf('?');
  return q >= 0 && /(?:^|&)[^=&#]*=(?:https?:|https?%3a)/i.test(absUrl.slice(q + 1));
}

function stampParts(absUrl) {
  const clean = String(absUrl || '').split('#')[0];
  const q = clean.indexOf('?');
  if (q >= 0) {
    const query = clean.slice(q + 1);
    const pairs = query.split('&');
    const urls = pairs.filter((kv) => /^url=/i.test(kv));
    let inner = null;
    if (urls.length === 1) {
      try {
        inner = decodeURIComponent(urls[0].slice(4));
      } catch {
        return null;
      }
    }
    if (inner !== null && /^https?:\/\//i.test(inner)) {
      for (const kv of pairs) {
        if (/^url=/i.test(kv)) continue;
        const eq = kv.indexOf('=');
        const name = (eq < 0 ? kv : kv.slice(0, eq)).toLowerCase();
        const value = eq < 0 ? '' : kv.slice(eq + 1);
        if (/^https?(:|%3a)/i.test(value) && name !== 'referer' && name !== 'origin') return null;
      }
      if (hasUrlParam(inner)) return null;
      return { relay: clean.slice(0, q), inner };
    }
    if (urls.length > 1) return null;
  }
  let host = '';
  try {
    host = new URL(clean).hostname;
  } catch {
    return null;
  }
  if (isRelayHost(host) || hasUrlParam(clean)) return null;
  return { relay: '', inner: clean };
}

function safeRemainder(rel) {
  if (!rel) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    return null;
  }
  if (decoded[0] === '/' || decoded.includes('://')) return null;
  if (decoded.split(/[/\\]/).some((seg) => seg === '..' || seg === '.')) return null;
  return rel;
}

async function sealedUrl(proxyBase, absUrl, provider, key, audioLang = '', opts = {}) {
  const parts = stampParts(absUrl);
  if (!parts) return null;
  const audioField = audioLang ? { a: audioLang } : {};
  const subField = opts && opts.isSub ? { sub: 1 } : {};
  const sp = splitForTransport(absUrl);
  const h = opts && opts.headers ? sealSourceHeaders(opts.headers) : null;
  if (opts && opts.headers && !h) return null;
  const headerField = h && !parts.relay && !sp?.relay ? { h } : {};
  if (!sp) {
    if (parts.relay) return null;
    const whole = await sealTarget(key, {
      p: provider,
      u: parts.inner,
      ...headerField,
      ...audioField,
      ...subField,
    });
    return whole ? `${proxyBase}?t=${whole}` : null;
  }
  let scope;
  try {
    scope = sp.relay ? decodeURIComponent(sp.encFolder) : sp.folder;
  } catch {
    return null;
  }
  const token = await sealTarget(key, {
    p: provider,
    s: scope,
    r: sp.relay || '',
    ...headerField,
    ...audioField,
    ...subField,
  });
  if (!token) return null;
  if (sp.relay) {
    return (
      `${proxyBase}?t=${token}&rr=${encodeURIComponent(sp.rr)}` +
      `${sp.rq ? `&rq=${encodeURIComponent(sp.rq)}` : ''}`
    );
  }
  return `${proxyBase}?t=${token}&r=${encodeURIComponent(sp.r)}`;
}

async function scopedUrl(proxyBase, absUrl, provider, key, audioLang = '', opts = {}) {
  return sealedUrl(proxyBase, absUrl, provider, key, audioLang, opts);
}

function cinemaProxyUrl(proxyBase, absUrl, provider, key, audioLang = '', opts = {}) {
  return scopedUrl(proxyBase, absUrl, provider, key, audioLang, opts);
}

function srtToVtt(text) {
  if (typeof text !== 'string' || !text.includes('-->')) return text;
  const cleaned = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (/^\s*WEBVTT\b/.test(cleaned)) return cleaned;
  const body = cleaned.replace(
    /^(\s*)(\d{1,2}):(\d{2}:\d{2}),(\d{3})(\s*-->\s*)(\d{1,2}):(\d{2}:\d{2}),(\d{3})/gm,
    (_m, lead, h1, m1, ms1, arrow, h2, m2, ms2) =>
      `${lead}${h1.padStart(2, '0')}:${m1}.${ms1}${arrow}${h2.padStart(2, '0')}:${m2}.${ms2}`,
  );
  return `WEBVTT\n\n${body}`;
}

const ISO639_1_TO_2 = {
  af: ['afr'],
  ar: ['ara'],
  az: ['aze'],
  bg: ['bul'],
  bn: ['ben'],
  bs: ['bos'],
  ca: ['cat'],
  cn: ['zho', 'chi', 'yue'],
  cs: ['ces', 'cze'],
  da: ['dan'],
  de: ['deu', 'ger'],
  el: ['ell', 'gre'],
  en: ['eng'],
  es: ['spa'],
  et: ['est'],
  fa: ['fas', 'per'],
  fi: ['fin'],
  fr: ['fra', 'fre'],
  ga: ['gle'],
  gu: ['guj'],
  he: ['heb'],
  hi: ['hin'],
  hr: ['hrv'],
  hu: ['hun'],
  hy: ['hye', 'arm'],
  id: ['ind'],
  is: ['isl', 'ice'],
  it: ['ita'],
  ja: ['jpn'],
  ka: ['kat', 'geo'],
  kk: ['kaz'],
  km: ['khm'],
  kn: ['kan'],
  ko: ['kor'],
  lo: ['lao'],
  lt: ['lit'],
  lv: ['lav'],
  mk: ['mkd', 'mac'],
  ml: ['mal'],
  mn: ['mon'],
  mr: ['mar'],
  ms: ['msa', 'may'],
  my: ['mya', 'bur'],
  nb: ['nob', 'nor'],
  ne: ['nep'],
  nl: ['nld', 'dut'],
  nn: ['nno', 'nor'],
  no: ['nor', 'nob', 'nno'],
  pa: ['pan'],
  pl: ['pol'],
  pt: ['por'],
  ro: ['ron', 'rum'],
  ru: ['rus'],
  si: ['sin'],
  sk: ['slk', 'slo'],
  sl: ['slv'],
  sq: ['sqi', 'alb'],
  sr: ['srp'],
  sv: ['swe'],
  sw: ['swa'],
  ta: ['tam'],
  te: ['tel'],
  th: ['tha'],
  tl: ['tgl', 'fil'],
  tr: ['tur'],
  uk: ['ukr'],
  ur: ['urd'],
  uz: ['uzb'],
  vi: ['vie'],
  zh: ['zho', 'chi', 'cmn'],
};

const ISO639_2_GROUPS = Object.values(ISO639_1_TO_2);

function audioLangCodes(raw) {
  const code = String(raw || '').trim().toLowerCase().split(/[-_]/)[0];
  if (!/^[a-z]{2,3}$/.test(code)) return [];
  if (ISO639_1_TO_2[code]) return ISO639_1_TO_2[code];
  const group = ISO639_2_GROUPS.find((g) => g.includes(code));
  return group ? group : [code];
}

function audioLangMatches(trackLang, targetLang) {
  const a = String(trackLang || '').trim().toLowerCase().split(/[-_]/)[0];
  if (!a) return false;
  const aCodes = audioLangCodes(a);
  const targets = audioLangCodes(targetLang);
  return aCodes.some((c) => targets.includes(c));
}

function hasMultiAudioMaster(text) {
  let count = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^#EXT-X-MEDIA:.*TYPE=AUDIO\b/i.test(line.trim())) {
      count += 1;
      if (count >= 2) return true;
    }
  }
  return false;
}

const LANG_NAME_TO_CODE = {
  korean: 'ko',
  japanese: 'ja',
  english: 'en',
  chinese: 'zh',
  mandarin: 'zh',
  cantonese: 'cn',
  spanish: 'es',
  french: 'fr',
  german: 'de',
  italian: 'it',
  portuguese: 'pt',
  russian: 'ru',
  arabic: 'ar',
  hindi: 'hi',
  thai: 'th',
  vietnamese: 'vi',
  indonesian: 'id',
  tagalog: 'tl',
  filipino: 'tl',
  turkish: 'tr',
  polish: 'pl',
  dutch: 'nl',
  swedish: 'sv',
};

function audioLineMatchesLang(line, targetLang) {
  const langMatch = line.match(/LANGUAGE="([^"]+)"/i);
  if (langMatch && langMatch[1].toLowerCase() !== 'und' && audioLangMatches(langMatch[1], targetLang)) {
    return true;
  }
  const nameMatch = line.match(/NAME="([^"]+)"/i);
  if (nameMatch) {
    const words = nameMatch[1].toLowerCase().split(/[^a-z]+/).filter(Boolean);
    for (const w of words) {
      const code = LANG_NAME_TO_CODE[w] || (w.length <= 3 ? w : '');
      if (code && audioLangMatches(code, targetLang)) return true;
    }
  }
  return false;
}

function rewriteMasterAudioDefaults(lines, targetLang) {
  if (!targetLang) return lines;
  const groups = new Map();
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!/^#EXT-X-MEDIA:.*TYPE=AUDIO\b/i.test(trimmed)) continue;
    const gm = trimmed.match(/GROUP-ID="([^"]+)"/i);
    const gid = gm ? gm[1] : '';
    if (!groups.has(gid)) groups.set(gid, []);
    groups.get(gid).push(i);
  }
  const out = [...lines];
  const setAttr = (line, attr, val) => {
    const re = new RegExp(`(${attr}=)(?:YES|NO)`, 'i');
    return re.test(line) ? line.replace(re, `$1${val}`) : `${line},${attr}=${val}`;
  };
  let changed = false;
  for (const audioIdx of groups.values()) {
    if (audioIdx.length < 2) continue;
    const matchIdx = audioIdx.find((idx) => audioLineMatchesLang(lines[idx], targetLang));
    if (matchIdx === undefined) continue;
    changed = true;
    for (const idx of audioIdx) {
      const on = idx === matchIdx ? 'YES' : 'NO';
      out[idx] = setAttr(setAttr(out[idx], 'DEFAULT', on), 'AUTOSELECT', on);
    }
  }
  return changed ? out : lines;
}

const TS_AUDIO_STREAM_TYPES = new Set([0x03, 0x04, 0x0f, 0x11, 0x81, 0x87]);

function isTsAudioEntry(streamType, desc) {
  if (TS_AUDIO_STREAM_TYPES.has(streamType)) return true;
  if (streamType !== 0x06 || !desc || desc.length < 2) return false;
  for (let i = 0; i + 2 <= desc.length; ) {
    const tag = desc[i];
    const len = desc[i + 1];
    if (tag === 0x6a || tag === 0x7a || tag === 0x81) return true;
    i += 2 + len;
  }
  return false;
}

function parseIso639Descriptor(desc) {
  for (let i = 0; i + 2 <= desc.length; ) {
    const tag = desc[i];
    const len = desc[i + 1];
    if (tag === 0x0a && len >= 3 && i + 5 <= desc.length) {
      return String.fromCharCode(desc[i + 2], desc[i + 3], desc[i + 4]).toLowerCase();
    }
    i += 2 + len;
  }
  return '';
}

function parsePatPmtPid(buf) {
  for (let off = 0; off + 188 <= buf.length; off += 188) {
    if (buf[off] !== 0x47) continue;
    const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
    if (pid !== 0 || (buf[off + 1] & 0x40) === 0) continue;
    const afc = (buf[off + 3] >> 4) & 0x3;
    let p = off + 4;
    if (afc === 2) continue;
    if (afc === 3) p += 1 + buf[p];
    if (p >= off + 188) continue;
    p += 1 + buf[p];
    if (p + 8 > off + 188 || buf[p] !== 0x00) continue;
    const secLen = ((buf[p + 1] & 0x0f) << 8) | buf[p + 2];
    const end = Math.min(off + 188, p + 3 + secLen - 4);
    for (let i = p + 8; i + 4 <= end; i += 4) {
      const progNum = (buf[i] << 8) | buf[i + 1];
      if (progNum !== 0) return ((buf[i + 2] & 0x1f) << 8) | buf[i + 3];
    }
  }
  return -1;
}

function parsePmtEntries(buf, p, pktEnd) {
  if (p + 12 > pktEnd || buf[p] !== 0x02) return null;
  const secLen = ((buf[p + 1] & 0x0f) << 8) | buf[p + 2];
  const sectionEnd = p + 3 + secLen;
  if (sectionEnd > pktEnd || secLen < 13) return null;
  const progInfoLen = ((buf[p + 10] & 0x0f) << 8) | buf[p + 11];
  const entriesStart = p + 12 + progInfoLen;
  const crcStart = sectionEnd - 4;
  if (entriesStart > crcStart) return null;
  const entries = [];
  let i = entriesStart;
  while (i + 5 <= crcStart) {
    const streamType = buf[i];
    const elemPid = ((buf[i + 1] & 0x1f) << 8) | buf[i + 2];
    const esInfoLen = ((buf[i + 3] & 0x0f) << 8) | buf[i + 4];
    const entryEnd = i + 5 + esInfoLen;
    if (entryEnd > crcStart) return null;
    const desc = buf.subarray(i + 5, entryEnd);
    entries.push({
      start: i,
      end: entryEnd,
      streamType,
      pid: elemPid,
      isAudio: isTsAudioEntry(streamType, desc),
      lang: parseIso639Descriptor(desc),
    });
    i = entryEnd;
  }
  return { entries, entriesStart, sectionEnd };
}

function parseTsAudioTracks(buf) {
  if (!buf || buf.length < 376) return [];
  const pmtPid = parsePatPmtPid(buf);
  if (pmtPid < 0) return [];
  for (let off = 0; off + 188 <= buf.length; off += 188) {
    if (buf[off] !== 0x47) continue;
    const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
    if (pid !== pmtPid || (buf[off + 1] & 0x40) === 0) continue;
    const afc = (buf[off + 3] >> 4) & 0x3;
    let p = off + 4;
    if (afc === 2) continue;
    if (afc === 3) p += 1 + buf[p];
    if (p >= off + 188) continue;
    p += 1 + buf[p];
    const parsed = parsePmtEntries(buf, p, off + 188);
    if (!parsed) continue;
    return parsed.entries
      .filter((e) => e.isAudio)
      .map((e) => ({ pid: e.pid, streamType: e.streamType, lang: e.lang }));
  }
  return [];
}

function mpeg2Crc32(bytes, start, end) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) {
    crc ^= bytes[i] << 24;
    for (let b = 0; b < 8; b++) {
      crc = (crc & 0x80000000) !== 0 ? ((crc << 1) ^ 0x04c11db7) >>> 0 : (crc << 1) >>> 0;
    }
  }
  return crc >>> 0;
}

function filterTsPmtAudio(buf, targetLang) {
  if (!buf || !targetLang || buf.length < 376) return buf;
  const pmtPid = parsePatPmtPid(buf);
  if (pmtPid < 0) return buf;
  const droppedPids = new Set();
  for (let off = 0; off + 188 <= buf.length; off += 188) {
    if (buf[off] !== 0x47) continue;
    const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
    if (pid !== pmtPid || (buf[off + 1] & 0x40) === 0) continue;
    const afc = (buf[off + 3] >> 4) & 0x3;
    let p = off + 4;
    if (afc === 2) continue;
    if (afc === 3) p += 1 + buf[p];
    if (p >= off + 188) continue;
    p += 1 + buf[p];
    const pktEnd = off + 188;
    const parsed = parsePmtEntries(buf, p, pktEnd);
    if (!parsed) continue;
    const audioEntries = parsed.entries.filter((e) => e.isAudio);
    if (audioEntries.length < 2) continue;
    const matching = audioEntries.filter((e) => audioLangMatches(e.lang, targetLang));
    if (!matching.length) continue;
    const match = matching.find((e) => e.streamType === 0x0f) || matching[0];
    for (const e of audioEntries) {
      if (e !== match) droppedPids.add(e.pid);
    }
    const kept = parsed.entries.filter((e) => !e.isAudio || e === match);
    const chunks = kept.map((e) => buf.slice(e.start, e.end));
    let cursor = parsed.entriesStart;
    for (const chunk of chunks) {
      buf.set(chunk, cursor);
      cursor += chunk.length;
    }
    const newSecLen = (cursor - (p + 3)) + 4;
    buf[p + 1] = (buf[p + 1] & 0xf0) | ((newSecLen >> 8) & 0x0f);
    buf[p + 2] = newSecLen & 0xff;
    const crc = mpeg2Crc32(buf, p, cursor);
    buf[cursor] = (crc >>> 24) & 0xff;
    buf[cursor + 1] = (crc >>> 16) & 0xff;
    buf[cursor + 2] = (crc >>> 8) & 0xff;
    buf[cursor + 3] = crc & 0xff;
    buf.fill(0xff, cursor + 4, pktEnd);
  }
  if (droppedPids.size > 0) {
    for (let off = 0; off + 188 <= buf.length; off += 188) {
      if (buf[off] !== 0x47) continue;
      const pid = ((buf[off + 1] & 0x1f) << 8) | buf[off + 2];
      if (!droppedPids.has(pid)) continue;
      buf[off + 1] = 0x1f;
      buf[off + 2] = 0xff;
      buf[off + 3] = 0x10;
      buf.fill(0xff, off + 4, off + 188);
    }
  }
  return buf;
}

const AD_URL_RE =
  /(?:https?:\/\/|www\.)\S+|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:ru|com|net|org|to|tv|io|me|xyz|site|live|cc|info|biz|co)\b/i;

function stripAdCues(vtt) {
  if (typeof vtt !== 'string' || !vtt.includes('-->')) return vtt;
  const blocks = vtt.split(/\r?\n\r?\n/);
  const kept = [];
  let dropped = 0;
  for (const block of blocks) {
    if (!block.trim()) continue;
    const lines = block.split(/\r?\n/);
    const arrow = lines.findIndex((l) => l.includes('-->'));
    if (arrow >= 0 && AD_URL_RE.test(lines.slice(arrow + 1).join(' '))) {
      dropped += 1;
      continue;
    }
    kept.push(block);
  }
  if (dropped === 0) return vtt;
  return `${kept.join('\n\n')}\n`;
}

async function megaplayProxyUrl(proxyBase, absUrl, key, opts = {}) {
  return scopedUrl(proxyBase, absUrl, 'megaplay', key, '', opts);
}

async function scopedTarget(params, key) {
  const sealed = await openSeal(key, params.get('t') || '');
  if (!sealed) return null;
  const provider = String(sealed.p || '');
  if (!provider) return null;
  const scope = String(sealed.s || '');
  const relay = String(sealed.r || '');
  let target = String(sealed.u || '');
  if (!target) {
    if (!scope.startsWith('https://') || !scope.endsWith('/')) return null;
    if (relay) {
      const rr = safeRemainder(params.get('rr'));
      const rq = params.get('rq') || '';
      if (rr === null) return null;
      target = `${relay}?url=${encodeURIComponent(scope)}${rr}${rq ? `&${rq}` : ''}`;
    } else {
      const rel = safeRemainder(params.get('r'));
      if (rel === null) return null;
      target = scope + rel;
    }
  }
  const parts = stampParts(target);
  if (!parts) return null;
  let headers = null;
  if (sealed.h != null) {
    const h = sealSourceHeaders(sealed.h);
    if (!h || parts.relay) return null;
    headers = { Referer: h.referer, Origin: h.origin };
  }
  let innerHref;
  try {
    innerHref = new URL(parts.inner).href;
  } catch {
    return null;
  }
  if (scope && !innerHref.startsWith(normalizeHref(scope))) return null;
  if (relay && parts.relay !== relay) return null;
  const audioLang = typeof sealed.a === 'string' && /^[a-z]{2,3}$/i.test(sealed.a)
    ? sealed.a.toLowerCase()
    : '';
  const isSub = Boolean(sealed.sub);
  return { provider, target, relay: parts.relay, scope, audioLang, isSub, headers };
}

function normalizeHref(url) {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

function baseContext(base) {
  let b;
  try {
    b = new URL(base);
  } catch {
    b = new URL('https://invalid.example/');
  }
  return {
    href: b.href,
    origin: b.origin,
    apiKey: b.searchParams.get('api_key') || b.searchParams.get('apikey') || '',
  };
}

function resolveWithContext(ctx, ref) {
  const r = String(ref || '').trim();
  if (!r || r.startsWith('#')) return null;
  if (r.startsWith('https://') || r.startsWith('http://')) {
    if (!ctx.apiKey) return r;
    if (
      r.startsWith(`${ctx.origin}/`) &&
      !r.includes('api_key=') &&
      !r.includes('apikey=')
    ) {
      return `${r}${r.includes('?') ? '&' : '?'}api_key=${encodeURIComponent(ctx.apiKey)}`;
    }
    return r;
  }
  try {
    const u = new URL(r, ctx.href);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (ctx.apiKey && u.origin === ctx.origin && !u.searchParams.has('api_key')) {
      u.searchParams.set('api_key', ctx.apiKey);
    }
    return u.toString();
  } catch {
    return null;
  }
}

function resolvePlaylistUrl(ref, base) {
  try {
    return resolveWithContext(baseContext(base), ref);
  } catch {
    return null;
  }
}

function playlistUris(text, base, { variantsOnly = false } = {}) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;
    if (variantsOnly) {
      const prev = (lines[i - 1] || '').trim();
      if (!prev.startsWith('#EXT-X-STREAM-INF')) continue;
    }
    const abs = resolvePlaylistUrl(line, base);
    if (abs && !out.includes(abs)) out.push(abs);
  }
  return out;
}

function firstM3u8(node, out) {
  const found = out || [];
  const walk = (v) => {
    if (typeof v === 'string') {
      const m = v.match(/https?:\/\/[^"'<>\s]+\.m3u8[^"'<>\s]*/i);
      if (m && !found.includes(m[0])) found.push(m[0]);
    } else if (Array.isArray(v)) {
      v.forEach(walk);
    } else if (v && typeof v === 'object') {
      Object.values(v).forEach(walk);
    }
  };
  walk(node);
  return found;
}

function playlistDuration(text) {
  let total = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^#EXTINF:\s*([0-9]+(?:\.[0-9]+)?)/);
    if (m) total += Number.parseFloat(m[1]);
  }
  return total;
}

const MIN_MEGAVID_SECONDS = 120;


function splitForTransport(abs) {
  const hash = abs.indexOf('#');
  const clean = hash < 0 ? abs : abs.slice(0, hash);
  const q = clean.indexOf('?');
  if (q >= 0) {
    const query = clean.slice(q + 1);
    const at = query.startsWith('url=') ? 0 : query.indexOf('&url=') + 1;
    if (at > 0 || query.startsWith('url=')) {
      const start = at + 4;
      const amp = query.indexOf('&', start);
      const raw = amp < 0 ? query.slice(start) : query.slice(start, amp);
      if (/^https?%3A%2F%2F/i.test(raw)) {
        const rest = amp < 0 ? '' : query.slice(amp + 1);
        const rawPath = raw.split(/%3F/i)[0];
        const cut = rawPath.toUpperCase().lastIndexOf('%2F');
        if (cut < 0) return null;
        const encFolder = raw.slice(0, cut + 3);
        const before = at > 0 ? query.slice(0, at - 1) : '';
        return {
          relay: clean.slice(0, q),
          group: `${clean.slice(0, q)}|${encFolder}`,
          encFolder,
          rr: raw.slice(encFolder.length),
          rq: rest,
          lossless: !before && hash < 0,
        };
      }
    }
  }
  const path = q < 0 ? clean : clean.slice(0, q);
  const slash = path.lastIndexOf('/');
  if (slash < 8) return null;
  const hostEnd = clean.indexOf('/', 8);
  if (isRelayHost(clean.slice(8, hostEnd < 0 ? undefined : hostEnd).split(':')[0])) return null;
  const folder = clean.slice(0, slash + 1);
  return { relay: '', group: `|${folder}`, folder, r: clean.slice(slash + 1), lossless: hash < 0 };
}

async function rewriteScopedPlaylist(
  text,
  playlistUrl,
  proxyBase,
  provider,
  key,
  audioLang = '',
  headers = null,
) {
  const ctx = baseContext(playlistUrl);
  const rawLines = String(text || '').split(/\r?\n/);
  const isMultiAudioMaster = hasMultiAudioMaster(text);
  const lines = audioLang ? rewriteMasterAudioDefaults(rawLines, audioLang) : rawLines;
  // Multi-audio master playlists already separate audio into #EXT-X-MEDIA renditions,
  // so child playlists/segments do not need TS PMT filtering (which would buffer every segment in Worker RAM).
  const audioField = audioLang && !isMultiAudioMaster ? { a: audioLang } : {};
  const h = headers ? sealSourceHeaders(headers) : null;

  const items = new Map();
  const consider = (ref) => {
    if (items.has(ref)) return;
    const abs = resolveWithContext(ctx, ref);
    if (!abs || !abs.startsWith('https://')) return items.set(ref, null);
    const split = splitForTransport(abs);
    items.set(ref, split ? { abs, split } : null);
  };
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (t[0] === '#') {
      if (t.includes('URI="')) for (const m of t.matchAll(/URI="([^"]+)"/g)) consider(m[1]);
    } else {
      consider(t);
    }
  }

  const groups = new Map();
  for (const item of items.values()) {
    if (!item || groups.has(item.split.group)) continue;
    const sp = item.split;
    if (!sp.lossless) continue;
    let scope;
    try {
      scope = sp.relay ? decodeURIComponent(sp.encFolder) : sp.folder;
    } catch {
      groups.set(sp.group, null);
      continue;
    }
    const headerField = h && !sp.relay ? { h } : {};
    const token = await sealTarget(key, {
      p: provider,
      s: scope,
      r: sp.relay || '',
      ...headerField,
      ...audioField,
    });
    groups.set(sp.group, token ? { t: token } : null);
  }

  const ungrouped = new Map();
  const emitSync = (ref) => {
    const item = items.get(ref);
    if (!item) return null;
    const sp = item.split;
    const g = sp.lossless ? groups.get(sp.group) : null;
    if (!g) return ungrouped.get(ref) || null;
    if (sp.relay) {
      return (
        `${proxyBase}?t=${g.t}&rr=${encodeURIComponent(sp.rr)}` +
        `${sp.rq ? `&rq=${encodeURIComponent(sp.rq)}` : ''}`
      );
    }
    return `${proxyBase}?t=${g.t}&r=${encodeURIComponent(sp.r)}`;
  };

  const ungroupedRefs = [];
  for (const [ref, item] of items) {
    if (!item) continue;
    const sp = item.split;
    if (!sp.lossless || !groups.get(sp.group)) ungroupedRefs.push([ref, item.abs]);
  }
  if (ungroupedRefs.length > 0) {
    await Promise.all(
      ungroupedRefs.map(async ([ref, abs]) => {
        const headerField = h && !stampParts(abs)?.relay ? { h } : {};
        const token = await sealTarget(key, { p: provider, u: abs, ...headerField, ...audioField });
        if (token) ungrouped.set(ref, `${proxyBase}?t=${token}`);
      }),
    );
  }

  const dead = `${proxyBase}?t=0`;
  const out = new Array(lines.length);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (!t) {
      out[i] = line;
      continue;
    }
    if (t[0] === '#') {
      if (t.includes('URI="')) {
        let replaced = line;
        for (const m of t.matchAll(/URI="([^"]+)"/g)) {
          const r = emitSync(m[1]);
          if (r) replaced = replaced.replace(`URI="${m[1]}"`, `URI="${r}"`);
          else if (m[1].startsWith('http')) replaced = replaced.replace(`URI="${m[1]}"`, `URI="${dead}"`);
        }
        out[i] = replaced;
      } else {
        out[i] = line;
      }
      continue;
    }
    const sealed = emitSync(t);
    out[i] = sealed || (t.startsWith('http') ? dead : t);
  }
  return out.join('\n');
}

function resolveProviderProfile(provider, hostname = '', sealedHeaders = null) {
  const normalized = provider || 'megavid';
  if (normalized === 'everglow-subs') {
    return {
      provider: 'everglow-subs',
      rewriteProvider: 'everglow-subs',
      headers: { 'User-Agent': DESKTOP_UA, Accept: '*/*' },
      rewriteHeaders: null,
    };
  }
  if (CINEMA_PROVIDERS.has(normalized)) {
    return {
      provider: normalized,
      rewriteProvider: normalized,
      headers: cinemaHeaders(normalized, sealedHeaders || undefined),
      rewriteHeaders: sealedHeaders || null,
    };
  }
  if (normalized === 'yumezone') {
    return {
      provider: 'yumezone',
      rewriteProvider: 'yumezone',
      headers: yumeHeaders(),
      rewriteHeaders: null,
    };
  }
  if (normalized === 'megaplay' || (hostname && isMegaPlayHost(hostname))) {
    return {
      provider: normalized,
      rewriteProvider: 'megaplay',
      headers: megaplayHeaders(),
      rewriteHeaders: null,
    };
  }
  return {
    provider: normalized,
    rewriteProvider: normalized,
    headers: megavidHeaders(),
    rewriteHeaders: sealedHeaders || null,
  };
}

async function fetchPlaylist(url, timeoutMs, label, headers = megavidHeaders(), signal, gate) {
  const prefix = streamHostPrefix(url);
  return fetchT(url, { headers }, timeoutMs, signal, async (res) => {
    if (!res.ok) throw new Error(`${prefix} ${label} ${res.status}`);
    const text = await readLimitedTextCf(res, 1024 * 1024);
    if (!text || !text.includes('#EXTM3U')) {
      throw new Error(`${prefix} ${label} is not a playlist`);
    }
    return text;
  }, gate);
}

async function fetchSegmentHead(url, timeoutMs, label, headers = megavidHeaders(), signal, gate) {
  const prefix = streamHostPrefix(url);
  return fetchT(
    url,
    { headers: { ...headers, Range: 'bytes=0-1023' } },
    timeoutMs,
    signal,
    async (res) => {
      if (!res.ok) throw new Error(`${prefix} ${label} ${res.status}`);
      // fetchT cleared its header timer above, so this read owns an idle
      // deadline: a stalled segment body must fail, not hang verifyStream.
      const SEGMENT_HEAD_IDLE_MS = 15_000;
      if (!res.body) {
        let timer;
        let buf;
        try {
          buf = await Promise.race([
            res.arrayBuffer(),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error(`${prefix} ${label} timed out`)), SEGMENT_HEAD_IDLE_MS);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
        if (!buf.byteLength) throw new Error(`${prefix} ${label} is empty`);
        return new Uint8Array(buf.slice(0, 1024));
      }
      const reader = res.body.getReader();
      let timedOut = false;
      const deadline = setTimeout(() => {
        timedOut = true;
        reader.cancel().catch(() => {});
      }, SEGMENT_HEAD_IDLE_MS);
      try {
        const { done, value } = await reader.read();
        if (timedOut) throw new Error(`${prefix} ${label} timed out`);
        if (done || !value || !value.byteLength) {
          throw new Error(`${prefix} ${label} is empty`);
        }
        return value.slice ? value.slice(0, 1024) : value;
      } finally {
        clearTimeout(deadline);
        try {
          await reader.cancel();
        } catch {}
      }
    },
    gate,
  );
}

function startsWithBytes(chunk, bytes) {
  if (!chunk || chunk.length < bytes.length) return false;
  for (let i = 0; i < bytes.length; i++) {
    if (chunk[i] !== bytes[i]) return false;
  }
  return true;
}

function isMp4Box(chunk) {
  if (!chunk || chunk.length < 8) return false;
  const tag = String.fromCharCode(chunk[4], chunk[5], chunk[6], chunk[7]);
  return tag === 'ftyp' || tag === 'styp' || tag === 'moof' || tag === 'moov' || tag === 'sidx';
}

function assertPlayableHead(chunk, url, label, opts = {}) {
  const path = String(url).split('?')[0].toLowerCase();
  const prefix = streamHostPrefix(url);
  const bytes = chunk || new Uint8Array();
  if (opts.encrypted) return;
  const isTs = bytes[0] === 0x47;
  const isMp4 = isMp4Box(bytes);
  let textAt = 0;
  while (textAt < bytes.length) {
    const b = bytes[textAt];
    if (b !== 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) break;
    textAt++;
  }
  const firstText = bytes[textAt];
  const isImage =
    startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47]) ||
    startsWithBytes(bytes, [0xff, 0xd8, 0xff]) ||
    startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38]) ||
    startsWithBytes(bytes, [0x42, 0x4d]) ||
    (startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) &&
      bytes.length >= 12 &&
      String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === 'WEBP');
  const isText =
    firstText === 0x3c ||
    firstText === 0x7b ||
    firstText === 0x5b ||
    (firstText === 0x25 && startsWithBytes(bytes.subarray(textAt), [0x25, 0x50, 0x44, 0x46]));
  if (isImage || isText) {
    throw new Error(`${prefix} ${label} is not video data`);
  }
  if ((path.endsWith('.ts') || path.endsWith('.jpg') || path.endsWith('.png')) && !isTs && !isMp4) {
    throw new Error(`${prefix} ${label} is not video data`);
  }
}

function parseMediaPlaylist(text, { stopAfterSeconds = 0 } = {}) {
  const src = String(text || '');
  let duration = 0;
  const uris = [];
  let pos = 0;
  const len = src.length;
  while (pos < len) {
    let nl = src.indexOf('\n', pos);
    if (nl < 0) nl = len;
    const raw = nl > pos && src.charCodeAt(nl - 1) === 13 ? src.slice(pos, nl - 1) : src.slice(pos, nl);
    pos = nl + 1;
    const t = raw.trim();
    if (!t) continue;
    if (t[0] === '#') {
      if (t.startsWith('#EXTINF:')) {
        const d = t.match(/^#EXTINF:\s*([0-9]+(?:\.[0-9]+)?)/);
        if (d) duration += Number.parseFloat(d[1]);
      }
      continue;
    }
    uris.push(t);
    if (stopAfterSeconds > 0 && duration >= stopAfterSeconds) break;
  }
  return { duration, uris };
}

async function verifyStream(masterUrl, headers = megavidHeaders(), signal, opts = {}) {
  const prefix = streamHostPrefix(masterUrl);
  const playlistMs = opts.playlistMs || 8000;
  const segmentMs = opts.segmentMs || 10000;
  const gate = opts.gate;
  const masterText = await fetchPlaylist(masterUrl, playlistMs, 'playlist', headers, signal, gate);
  const variants = playlistUris(masterText, masterUrl, { variantsOnly: true });
  const medias =
    variants.length > 0
      ? await Promise.all(
          variants.slice(0, 1).map(async (v) => ({
            url: v,
            text: await fetchPlaylist(v, playlistMs, 'variant', headers, signal, gate),
          })),
        )
      : [{ url: masterUrl, text: masterText }];
  const first = medias[0];
  const fullDuration = playlistDuration(first.text);
  if (opts.minDurationSeconds && fullDuration > 0 && fullDuration < opts.minDurationSeconds) {
    throw new Error(`${prefix}: playlist too short to be the feature`);
  }
  const firstParsed = parseMediaPlaylist(first.text, {
    stopAfterSeconds: MIN_MEGAVID_SECONDS,
  });
  const checks = [];
  const keyMatch = first.text.match(/#EXT-X-KEY[^\r\n]*URI="([^"]+)"/);
  if (keyMatch) {
    const keyUrl = resolvePlaylistUrl(keyMatch[1], first.url);
    if (keyUrl) checks.push(fetchSegmentHead(keyUrl, segmentMs, 'key', headers, signal, gate));
  }
  const mapMatch = first.text.match(/#EXT-X-MAP[^\r\n]*URI="([^"]+)"/);
  if (mapMatch) {
    const mapUrl = resolvePlaylistUrl(mapMatch[1], first.url);
    if (mapUrl) checks.push(fetchSegmentHead(mapUrl, segmentMs, 'init map', headers, signal, gate));
  }
  let audioTracks = [];
  for (const { url: mediaUrl, text: mediaText } of medias) {
    const parsed =
      mediaText === first.text
        ? firstParsed
        : parseMediaPlaylist(mediaText, {
            stopAfterSeconds: MIN_MEGAVID_SECONDS,
          });
    if (parsed.duration < MIN_MEGAVID_SECONDS) {
      throw new Error(`${prefix}: playlist too short to be the episode`);
    }
    if (!parsed.uris.length) throw new Error(`${prefix}: playlist has no segments`);
    const segment = resolvePlaylistUrl(parsed.uris[0], mediaUrl);
    if (!segment) throw new Error(`${prefix}: playlist has no segments`);
    checks.push(
      fetchSegmentHead(segment, segmentMs, 'segment', headers, signal, gate).then((head) => {
        assertPlayableHead(head, segment, 'segment', { encrypted: Boolean(keyMatch) });
        if (!audioTracks.length) audioTracks = parseTsAudioTracks(head);
        return true;
      }),
    );
  }
  await Promise.all(checks);
  const prefetched = [{ url: masterUrl, text: masterText }];
  if (first.url !== masterUrl) prefetched.push({ url: first.url, text: first.text });
  return {
    masterUrl,
    masterText,
    variantUrl: first.url,
    variantText: first.text,
    segmentUrl: resolvePlaylistUrl(firstParsed.uris[0], first.url),
    prefetched,
    audioTracks,
  };
}

function verifyMegavidStream(masterUrl, signal) {
  return verifyStream(masterUrl, megavidHeaders(), signal);
}

function verifyMegaPlayStream(masterUrl, signal) {
  return verifyStream(masterUrl, megaplayHeaders(), signal);
}

function verifyCinemaStream(masterUrl, provider, signal, opts, headerOverride) {
  return verifyStream(masterUrl, cinemaHeaders(provider, headerOverride), signal, opts);
}

async function decryptMegaPlayPayload(encStr) {
  if (!megaplayAesKey) {
    const keyBytes = padKeyBytes(MEGAPLAY_ENC_KEY, 32);
    megaplayAesKey = crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, [
      'decrypt',
    ]);
  }
  const iv = padKeyBytes(MEGAPLAY_ENC_IV, 16);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-CBC', iv },
    await megaplayAesKey,
    base64UrlToBytes(encStr),
  );
  try {
    return JSON.parse(dec.decode(plain));
  } catch (e) {
    throw new Error(`megaplay: undecryptable payload (${e.message})`);
  }
}

async function makeMegaPlayToken(path) {
  const exp = Math.floor(Date.now() / 1000) + 90;
  const payload = `${exp}|${path}`;
  const sig = await hmacSha256(MEGAPLAY_HMAC_SECRET, payload);
  return `${bytesToBase64Url(enc.encode(payload))}.${bytesToBase64Url(sig)}`;
}

async function resolveMegavid(anilistId, malId, ep, audio, proxyBase, key, opts = {}) {
  const isDub = audio === 'dub' ? 'dub' : 'sub';
  const url =
    anilistId > 0
      ? `https://megavid.buzz/ani/${anilistId}/${ep}/${isDub}/source`
      : `https://megavid.buzz/mal/${malId}/${ep}/${isDub}/source`;
  const data = await fetchT(
    url,
    { headers: megavidHeaders({ Accept: 'application/json' }) },
    10000,
    opts.signal,
    async (res) => {
      if (!res.ok) throw new Error(`megavid ${res.status}`);
      return readLimitedJsonCf(res, 1024 * 1024);
    },
  );
  if (data.status !== 'ok' || !data.source) throw new Error('megavid: no stream');
  const verified = await verifyMegavidStream(data.source, opts.signal);
  const audioLang = selectPreferredTsAudioLang(verified, isDub === 'dub' ? 'en' : 'ja');
  const selectedSubs = selectAnimeSubtitleTracks(data.tracks, MEGAVID_ORIGIN);
  const [src, ...tracks] = await Promise.all([
    sealedUrl(proxyBase, data.source, 'megavid', key, audioLang),
    ...selectedSubs.map(async (t) => ({
      ...t,
      file: await sealedUrl(proxyBase, t.file, 'megavid', key, '', { isSub: true }),
    })),
  ]);
  if (!src) throw new Error('megavid: stream cannot be sealed');
  return {
    src,
    tracks: tracks.filter((t) => t.file),
    title: `Episode ${ep}`,
    ep,
    server: 'megavid',
    hardsub: false,
    servers: everglowServerLinks(proxyBase, { anilistId, malId, ep, audio }),
    prefetched: (verified?.prefetched || []).map((p) => ({
      ...p,
      provider: 'megavid',
      audioLang,
    })),
  };
}

async function resolveMegaPlay(anilistId, malId, ep, audio, proxyBase, key, opts = {}) {
  const isDub = audio === 'dub' ? 'dub' : 'sub';
  const pageUrl =
    anilistId > 0
      ? `https://megaplay.buzz/stream/ani/${anilistId}/${ep}/${isDub}`
      : `https://megaplay.buzz/stream/mal/${malId}/${ep}/${isDub}`;
  const html = await fetchT(
    pageUrl,
    { headers: megaplayHeaders() },
    10000,
    opts.signal,
    async (pageRes) => {
      if (!pageRes.ok) throw new Error(`megaplay page ${pageRes.status}`);
      return readLimitedTextCf(pageRes, 2 * 1024 * 1024);
    },
  );
  const idMatch = html.match(
    /id=["']megaplay-player["'][^>]*data-id=["']([0-9a-zA-Z_-]+)["']/i,
  );
  if (!idMatch) throw new Error('megaplay: data-id not found');
  const dataId = idMatch[1];

  const data = await fetchT(
    `https://megaplay.buzz/stream/getSources?id=${dataId}&platform=OTHER`,
    { headers: megaplayHeaders({ 'X-Requested-With': 'XMLHttpRequest' }) },
    10000,
    opts.signal,
    async (sourcesRes) => {
      if (!sourcesRes.ok) throw new Error(`megaplay sources ${sourcesRes.status}`);
      return readLimitedJsonCf(sourcesRes, 1024 * 1024);
    },
  );
  if (!data || !data.enc) throw new Error('megaplay: no enc payload');

  const decrypted = await decryptMegaPlayPayload(data.enc);
  if (!decrypted || !decrypted.file) throw new Error('megaplay: decrypted no file');

  const m = decrypted.file.match(/\/anime\/([^/]+\/[^/]+)\/master\.m3u8/);
  const streamPath = m ? m[1] : '';
  const token = streamPath ? await makeMegaPlayToken(streamPath) : '';
  const masterUrl = token ? `${decrypted.file}?token=${token}` : decrypted.file;

  const verified = await verifyMegaPlayStream(masterUrl, opts.signal);
  const audioLang = selectPreferredTsAudioLang(verified, isDub === 'dub' ? 'en' : 'ja');
  const selectedSubs = selectAnimeSubtitleTracks(data.tracks, MEGAPLAY_ORIGIN);

  const [src, ...tracks] = await Promise.all([
    sealedUrl(proxyBase, masterUrl, 'megaplay', key, audioLang),
    ...selectedSubs.map(async (t) => ({
      ...t,
      file: await megaplayProxyUrl(proxyBase, t.file, key, { isSub: true }),
    })),
  ]);
  return {
    src,
    tracks: tracks.filter((t) => t.file),
    title: `Episode ${ep}`,
    ep,
    server: 'megaplay',
    hardsub: false,
    servers: everglowServerLinks(proxyBase, { anilistId, malId, ep, audio }),
    prefetched: (verified?.prefetched || []).map((p) => ({
      ...p,
      provider: 'megaplay',
      audioLang,
    })),
  };
}

const EVERGLOW_DIRECT_SERVERS = [
  { id: 'megaplay', label: 'Nova', source: 'megaplay' },
  { id: 'megavid', label: 'Iris', source: 'megavid' },
];

function everglowServerList(audio, { anilistId = 0 } = {}) {
  const list = EVERGLOW_DIRECT_SERVERS.map((s) => ({ ...s }));
  if (anilistId > 0) {
    for (const server of yumeServerOrder(audio)) {
      list.push({ id: server.id, label: server.label, source: 'yumezone' });
    }
  }
  return list;
}

function everglowServerLinks(proxyBase, { anilistId, malId, ep, audio }) {
  let origin;
  try {
    origin = new URL(proxyBase).origin;
  } catch {
    return [];
  }
  const language = audio === 'dub' ? 'dub' : 'sub';
  return everglowServerList(audio, { anilistId }).map((server) => ({
    id: server.id,
    label: server.label,
    url:
      `${origin}/proxyAnime?source=${server.source}&format=json` +
      `&anilistId=${anilistId}&malId=${malId}&ep=${ep}&audio=${language}` +
      (server.source === 'yumezone' ? `&server=${server.id}` : ''),
  }));
}

async function resolveEverglow(
  anilistId,
  malId,
  ep,
  audio,
  serverId,
  proxyBase,
  key,
  opts = {},
) {
  const list = everglowServerList(audio, { anilistId });
  const order = serverId ? list.filter((s) => s.id === serverId) : list;
  if (!order.length) throw new Error(`everglow: unknown server ${serverId}`);
  const budgetMs = opts.budgetMs || EVERGLOW_BUDGET_MS;
  const deadline = Date.now() + budgetMs;
  const ctrl = new AbortController();
  const budgetTimer = setTimeout(() => ctrl.abort(), budgetMs);

  const runServer = async (server, signal) => {
    let out;
    if (server.source === 'yumezone') {
      out = await resolveYumeZone(anilistId, ep, audio, server.id, proxyBase, key, {
        signal,
        budgetMs: Math.max(1, deadline - Date.now()),
        malId,
      });
    } else if (server.source === 'megavid') {
      out = await resolveMegavid(anilistId, malId, ep, audio, proxyBase, key, { signal });
    } else {
      out = await resolveMegaPlay(anilistId, malId, ep, audio, proxyBase, key, { signal });
    }
    if (!out || !out.src) throw new Error(`everglow: ${server.id} returned no src`);
    return out;
  };

  try {
    if (serverId) {
      return await runServer(order[0], ctrl.signal);
    }
    const direct = order.filter((s) => s.source !== 'yumezone');
    const hasYume = anilistId > 0 && order.some((s) => s.source === 'yumezone');
    const hedgeMs = typeof opts.hedgeMs === 'number' ? opts.hedgeMs : EVERGLOW_HEDGE_MS;

    return await new Promise((resolve, reject) => {
      let settled = false;
      let yumeStarted = false;
      let pending = direct.length;
      let lastError = null;
      let hedgeTimer = null;

      const finish = (out) => {
        if (settled) return;
        settled = true;
        if (hedgeTimer) clearTimeout(hedgeTimer);
        ctrl.abort();
        resolve(out);
      };

      const maybeReject = () => {
        if (settled) return;
        if (pending === 0 && (!hasYume || yumeStarted)) {
          settled = true;
          if (hedgeTimer) clearTimeout(hedgeTimer);
          reject(new Error('everglow: no playable stream', { cause: lastError }));
        }
      };

      const startYume = () => {
        if (settled || yumeStarted || !hasYume) return;
        if (Date.now() >= deadline || ctrl.signal.aborted) {
          yumeStarted = true;
          maybeReject();
          return;
        }
        yumeStarted = true;
        if (hedgeTimer) {
          clearTimeout(hedgeTimer);
          hedgeTimer = null;
        }
        pending += 1;
        resolveYumeZone(anilistId, ep, audio, '', proxyBase, key, {
          signal: ctrl.signal,
          budgetMs: Math.max(1, deadline - Date.now()),
          malId,
        }).then(
          (out) => {
            if (out && out.src) finish(out);
            else {
              lastError = new Error('everglow: yumezone returned no src');
              pending -= 1;
              maybeReject();
            }
          },
          (e) => {
            lastError = e;
            pending -= 1;
            maybeReject();
          },
        );
      };

      if (hasYume && hedgeMs > 0 && hedgeMs < budgetMs) {
        hedgeTimer = setTimeout(startYume, hedgeMs);
      }

      if (direct.length === 0) {
        startYume();
        return;
      }

      for (const server of direct) {
        runServer(server, ctrl.signal).then(
          (out) => finish(out),
          (e) => {
            lastError = e;
            pending -= 1;
            if (pending === 0 && hasYume && !yumeStarted) {
              startYume();
            } else {
              maybeReject();
            }
          },
        );
      }
    });
  } catch (e) {
    if (e instanceof Error && e.message === 'everglow: no playable stream') throw e;
    throw new Error('everglow: no playable stream', { cause: e });
  } finally {
    clearTimeout(budgetTimer);
  }
}

async function resolveYumeZone(anilistId, ep, audio, serverId, proxyBase, key, opts = {}) {
  if (!anilistId || anilistId <= 0) throw new Error('yumezone: needs an AniList id');
  if (!key) throw new Error('yumezone: seal key unavailable');
  let order = yumeServerOrder(audio);
  if (serverId) {
    const picked = yumeServer(serverId);
    if (!picked) throw new Error(`yumezone: unknown server ${serverId}`);
    order = [picked];
  }
  const budgetMs = opts.budgetMs || YUME_BUDGET_MS;
  const deadline = Date.now() + budgetMs;
  const ctrl = new AbortController();
  const budgetTimer = setTimeout(() => ctrl.abort(), budgetMs);
  const outer = opts.signal;
  const onAbort = () => ctrl.abort();
  if (outer) {
    if (outer.aborted) ctrl.abort();
    else outer.addEventListener('abort', onAbort, { once: true });
  }

  const tryOne = async (server, timeoutMs) => {
    const payload = await yumeSources({
      animeId: anilistId,
      episode: ep,
      language: audio,
      provider: server.provider,
      signal: ctrl.signal,
      timeoutMs,
    });
    if (!payload || payload.available === false) {
      throw new Error(payload && payload.message ? payload.message : 'no sources');
    }
    const master = yumeMasterUrl(payload);
    if (!master) throw new Error('no master playlist');
    const verified = await verifyStream(master, yumeHeaders(), ctrl.signal);
    const preferredLang = String(audio || 'sub').toLowerCase() === 'dub' ? 'en' : 'ja';
    const audioLang = selectPreferredTsAudioLang(verified, preferredLang);
    const selectedSubs = server.hardsub
      ? []
      : selectAnimeSubtitleTracks(payload.subtitles || payload.tracks, YUME_ORIGIN);
    const [src, ...rawTracks] = await Promise.all([
      sealedUrl(proxyBase, master, 'yumezone', key, audioLang),
      ...selectedSubs.map(async (t) => ({
        ...t,
        file: await sealedUrl(proxyBase, t.file, 'yumezone', key, '', { isSub: true }),
      })),
    ]);
    if (!src) throw new Error('yumezone: master URL cannot be sealed');
    return {
      src,
      tracks: rawTracks.filter((t) => t.file),
      title: `Episode ${ep}`,
      ep,
      server: server.id,
      hardsub: Boolean(server.hardsub),
      servers: everglowServerLinks(proxyBase, { anilistId, malId: opts.malId || 0, ep, audio }),
      prefetched: (verified?.prefetched || []).map((p) => ({
        ...p,
        provider: 'yumezone',
        audioLang,
      })),
    };
  };

  try {
    if (serverId || order.length === 1) {
      return await tryOne(order[0], Math.min(9000, Math.max(1, deadline - Date.now())));
    }
    const hedgeMs = typeof opts.hedgeMs === 'number' ? opts.hedgeMs : YUME_HEDGE_MS;
    return await new Promise((resolve, reject) => {
      let idx = 0;
      let inFlight = 0;
      let settled = false;
      let lastError = null;
      let hedgeTimer = null;

      const clearHedge = () => {
        if (hedgeTimer) {
          clearTimeout(hedgeTimer);
          hedgeTimer = null;
        }
      };

      const launchNext = () => {
        if (settled || idx >= order.length || Date.now() >= deadline || ctrl.signal.aborted) {
          if (!settled && inFlight === 0) {
            settled = true;
            clearHedge();
            reject(new Error('yumezone: no playable stream', { cause: lastError }));
          }
          return;
        }
        const server = order[idx++];
        inFlight += 1;
        if (inFlight === 1 && idx < order.length && hedgeMs > 0) {
          clearHedge();
          hedgeTimer = setTimeout(() => {
            hedgeTimer = null;
            if (!settled && inFlight < 2 && idx < order.length) launchNext();
          }, hedgeMs);
        }
        const perTimeout = Math.min(YUME_AUTO_SERVER_MS, Math.max(1, deadline - Date.now()));
        tryOne(server, perTimeout).then(
          (out) => {
            if (settled) return;
            settled = true;
            clearHedge();
            ctrl.abort();
            resolve(out);
          },
          (e) => {
            lastError = e;
            inFlight -= 1;
            clearHedge();
            if (!settled) launchNext();
          },
        );
      };

      launchNext();
    });
  } catch (e) {
    if (e instanceof Error && e.message === 'yumezone: no playable stream') throw e;
    throw new Error('yumezone: no playable stream', { cause: e });
  } finally {
    clearTimeout(budgetTimer);
    if (outer) outer.removeEventListener('abort', onAbort);
  }
}

function selectAnimeSubtitleTracks(rawTracks, baseOrigin = '') {
  if (!Array.isArray(rawTracks)) return [];
  const candidates = [];
  for (const t of rawTracks) {
    if (!t || typeof t !== 'object') continue;
    const kind = String(t.kind || '').trim().toLowerCase();
    if (kind && kind !== 'captions' && kind !== 'subtitles') continue;
    if (t.is_ass === true) continue;
    const fmt = String(t.format || t.type || '').trim().toLowerCase();
    if (fmt === 'ass' || fmt === 'ssa') continue;
    const abs = resolvePlaylistUrl(t.file || t.url || t.src || '', baseOrigin);
    if (!abs || !abs.startsWith('https://')) continue;
    const path = abs.split('?')[0].toLowerCase();
    if (path.endsWith('.ass') || path.endsWith('.ssa')) continue;
    const isSrt = fmt === 'srt' || path.endsWith('.srt') || /(?:^|[?&%])format(?:=|%3d)srt\b/i.test(abs);
    const rawLabel = String(t.label || t.language || t.lang || 'Subtitles').trim();
    const norm = rawLabel.toLowerCase();
    let rank = 2;
    if (norm === 'english' || norm === 'en' || norm === 'eng') rank = 0;
    else if (/^english\b|^en[-_]/i.test(norm)) rank = 1;
    const formatRank = isSrt ? 1 : 0;
    const defaultRank = t.default === true ? 0 : 1;
    const dedupeKey = norm.replace(/\s*\d+$/, '').replace(/\s+/g, ' ').trim();
    candidates.push({ file: abs, label: rawLabel, rank, formatRank, defaultRank, dedupeKey });
  }
  candidates.sort(
    (a, b) => a.rank - b.rank || a.formatRank - b.formatRank || a.defaultRank - b.defaultRank,
  );
  const seen = new Set();
  const out = [];
  for (const c of candidates) {
    if (seen.has(c.dedupeKey)) continue;
    seen.add(c.dedupeKey);
    out.push({ file: c.file, label: c.label });
    if (out.length >= 16) break;
  }
  return out;
}

function selectCinemaSubtitleTracks(rawTracks, baseOrigin = FRAMEXTV_ORIGIN) {
  if (!Array.isArray(rawTracks)) return [];
  const candidates = [];
  for (const t of rawTracks) {
    if (!t || typeof t !== 'object') continue;
    const kind = String(t.kind || '').trim().toLowerCase();
    if (kind && kind !== 'captions' && kind !== 'subtitles') continue;
    if (t.is_ass === true) continue;
    const type = String(t.format || t.type || '').trim().toLowerCase();
    if (type === 'ass' || type === 'ssa') continue;
    const abs = resolvePlaylistUrl(t.file || t.url || t.src || '', baseOrigin);
    if (!abs || !abs.startsWith('https://')) continue;
    const path = abs.split('?')[0].toLowerCase();
    if (path.endsWith('.ass') || path.endsWith('.ssa')) continue;
    const isVtt = type === 'vtt' || type === 'webvtt' || path.endsWith('.vtt');
    const rawLabel = String(t.label || t.lang || t.language || 'Subtitles').trim();
    const norm = rawLabel.toLowerCase();
    const rawLang = String(t.lang || t.language || '').trim().toLowerCase();
    let rank = 2;
    if (norm === 'english' || norm === 'en' || norm === 'eng' || rawLang === 'en' || rawLang === 'eng') rank = 0;
    else if (/^english\b|^en[-_]/i.test(norm) || /^en[-_]/i.test(rawLang)) rank = 1;
    const formatRank = isVtt ? 0 : 1;
    const defaultRank = t.default === true ? 0 : 1;
    const dedupeKey = norm.replace(/\s*\d+$/, '').replace(/\s+/g, ' ').trim();
    candidates.push({ file: abs, label: rawLabel, rank, formatRank, defaultRank, dedupeKey });
  }
  candidates.sort(
    (a, b) => a.rank - b.rank || a.formatRank - b.formatRank || a.defaultRank - b.defaultRank,
  );
  const seen = new Set();
  const out = [];
  for (const c of candidates) {
    if (seen.has(c.dedupeKey)) continue;
    seen.add(c.dedupeKey);
    out.push({ file: c.file, label: c.label });
    if (out.length >= 8) break;
  }
  return out;
}

function isPlaceholderStream(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    return (host === 'framextv.app' || host.endsWith('.framextv.app')) && path === '/bumper.m3u8';
  } catch {
    return false;
  }
}

function framextvCandidates(sources, baseOrigin = FRAMEXTV_ORIGIN, limit = FRAMEXTV_SOURCE_LIMIT) {
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(sources) ? sources : []) {
    if (!s || typeof s.url !== 'string') continue;
    const kind = String(s.type || 'hls').toLowerCase();
    const rawUrl = s.url;
    const looksHls =
      kind === 'hls' || /\.m3u8(\?|#|$)/i.test(rawUrl) || rawUrl.includes('/api/playlist/');
    if (!looksHls) continue;
    const abs = resolvePlaylistUrl(rawUrl, baseOrigin);
    if (!abs || !abs.startsWith('https://')) continue;
    if (isPlaceholderStream(abs)) continue;
    const candidate = unwrapFramextvSource(abs);
    if (!candidate || isPlaceholderStream(candidate.url)) continue;
    const key = `${candidate.url}|${candidate.headers?.Referer || ''}|${candidate.headers?.Origin || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
    if (out.length >= limit) break;
  }
  return out;
}

function playableCandidate(entry) {
  if (typeof entry === 'string') return { url: entry, direct: false, headers: null };
  if (!entry || typeof entry.url !== 'string') return null;
  return {
    url: entry.url,
    direct: entry.direct === true,
    headers: entry.direct === true && entry.headers ? entry.headers : null,
  };
}

async function firstPlayable(candidates, provider, signal, opts) {
  const list = (Array.isArray(candidates) ? candidates : [])
    .map(playableCandidate)
    .filter(Boolean);
  if (!list.length) throw new Error(`cinema ${provider}: no playable source`);
  if (list.length === 1) {
    const candidate = list[0];
    const verified = await verifyCinemaStream(
      candidate.url,
      provider,
      signal,
      opts,
      candidate.headers,
    );
    return {
      masterUrl: candidate.url,
      verified,
      direct: candidate.direct,
      headers: candidate.direct ? candidate.headers : null,
    };
  }
  const localCtrl = new AbortController();
  const onAbort = () => localCtrl.abort();
  if (signal) {
    if (signal.aborted) localCtrl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    return await Promise.any(
      list.map(async (candidate) => {
        const verified = await verifyCinemaStream(
          candidate.url,
          provider,
          localCtrl.signal,
          opts,
          candidate.headers,
        );
        return {
          masterUrl: candidate.url,
          verified,
          direct: candidate.direct,
          headers: candidate.direct ? candidate.headers : null,
        };
      }),
    );
  } catch {
    throw new Error(`cinema ${provider}: no playable source`);
  } finally {
    localCtrl.abort();
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function fetchFramextvProviderStatuses(signal) {
  const data = await fetchT(
    FRAMEXTV_PROVIDERS_API,
    { headers: framextvHeaders({ Accept: 'application/json' }, true) },
    2500,
    signal,
    async (res) => {
      if (!res.ok) throw new Error(`framextv providers ${res.status}`);
      return readLimitedJsonCf(res, 256 * 1024);
    },
  );
  return providerStatusMap(data?.providers);
}

const defaultHealthClient = createMemoryHealthClient();

/** Test seam only: clears in-memory provider health between direct resolver tests. */
function __resetDefaultHealthForTests() {
  defaultHealthClient.__reset();
}

async function resolveFramextv(mediaType, tmdbId, season, ep, providerKey, signal, opts = {}) {
  const isTv = mediaType === 'tv';
  const params = new URLSearchParams({ type: isTv ? 'tv' : 'movie', id: String(tmdbId) });
  if (isTv) {
    params.set('season', String(season));
    params.set('episode', String(ep));
  }
  if (providerKey) params.set('provider', providerKey);
  params.set('codecs', 'hevc');
  const label = providerKey || 'auto';
  const data = await fetchT(
    `${FRAMEXTV_API}?${params.toString()}`,
    // Framextv serves a 15-second bumper placeholder unless the request looks
    // like a browser CORS fetch (Sec-Fetch-Mode). Workers fetch omits that
    // header by default, so send the fetch metadata explicitly.
    { headers: framextvHeaders({ Accept: 'application/json' }, true) },
    10000,
    signal,
    async (res) => {
      if (!res.ok) {
        const error = new Error(`framextv ${label} ${res.status}`);
        error.status = res.status;
        throw error;
      }
      return readLimitedJsonCf(res, 2 * 1024 * 1024);
    },
    opts.gate,
  );
  if (!data || data.success !== true) throw new Error(`framextv ${label} miss`);
  const provider = String(data.provider || providerKey || '');
  const candidates = framextvCandidates(
    data.sources,
    FRAMEXTV_ORIGIN,
    opts.candidateLimit || FRAMEXTV_SOURCE_LIMIT,
  );
  if (!candidates.length) throw new Error(`framextv ${label}: no playable source`);
  return {
    key: providerKey || provider,
    provider: 'framextv',
    candidates,
    subtitles: Array.isArray(data.subtitles) ? data.subtitles : [],
    baseOrigin: FRAMEXTV_ORIGIN,
  };
}

// Reliability ranking for the automatic pick. resolveCinema tries Framextv's
// own pick first and falls back through these rows in batches, so the fast rows
// win on their own and a dead row costs one batch instead of the whole budget.
const CINEMA_SOURCE_ORDER = CINEMA_SERVERS.map((s) => s.id);

function cinemaServer(id) {
  return CINEMA_SERVERS.find((s) => s.id === id) || null;
}

function cinemaServerId(hit) {
  const row = CINEMA_SERVERS.find((s) => s.provider === hit.provider && s.key === hit.key);
  return row ? row.id : '';
}

function createCinemaSubrequestGate() {
  let total = 0;
  let hedge = 0;
  let framextvPending = 0;
  let waiters = [];
  const spend = () => {
    if (total >= CINEMA_SUBREQUEST_BUDGET) {
      throw new Error('cinema: subrequest budget exhausted');
    }
    total += 1;
  };
  const release = () => {
    if (framextvPending > 0) return;
    const pending = waiters;
    waiters = [];
    for (const waiter of pending) {
      waiter.cleanup?.();
      waiter.resolve();
    }
  };
  return {
    framextv: () => spend(),
    hedge: async (signal) => {
      while (framextvPending > 0 && hedge >= CINEMA_HEDGE_SUBREQUEST_LIMIT) {
        if (signal?.aborted) throw new Error('cinema: subrequest aborted');
        await new Promise((resolve, reject) => {
          const waiter = { resolve, reject };
          waiters.push(waiter);
          if (!signal) return;
          const onAbort = () => {
            waiters = waiters.filter((w) => w !== waiter);
            reject(new Error('cinema: subrequest aborted'));
          };
          signal.addEventListener('abort', onAbort, { once: true });
          waiter.cleanup = () => signal.removeEventListener('abort', onAbort);
        });
      }
      if (signal?.aborted) throw new Error('cinema: subrequest aborted');
      spend();
      hedge += 1;
    },
    trackFramextv() {
      framextvPending += 1;
      let settled = false;
      return () => {
        if (settled) return;
        settled = true;
        framextvPending -= 1;
        if (framextvPending <= 0) {
          framextvPending = 0;
          release();
        }
      };
    },
  };
}

function selectPreferredTsAudioLang(verified, preferredLang) {
  if (!preferredLang) return '';
  const audioTracks = verified?.audioTracks;
  if (Array.isArray(audioTracks) && audioTracks.length >= 2) {
    const match = audioTracks.find((t) => t && audioLangMatches(t.lang, preferredLang));
    if (match) return match.lang;
  }
  if (verified?.masterText && hasMultiAudioMaster(verified.masterText)) {
    const codes = audioLangCodes(preferredLang);
    return codes[0] || preferredLang;
  }
  return '';
}

async function resolveCinema(mediaType, tmdbId, season, ep, proxyBase, key, opts = {}) {
  const isTv = mediaType === 'tv';
  if (!key) throw new Error('cinema: stamp key unavailable');
  const subrequests = createCinemaSubrequestGate();
  const framextvGate = subrequests.framextv;
  const hedgeGate = subrequests.hedge;
  const picked = opts.server ? cinemaServer(opts.server) : null;
  if (opts.server && !picked) throw new Error('cinema: unknown server');
  const preferredLang =
    typeof opts.lang === 'string' && /^[a-z]{2,3}$/i.test(opts.lang.trim())
      ? opts.lang.trim().toLowerCase()
      : '';
  const healthClient = opts.health || defaultHealthClient;
  let healthSnap = opts.healthSnapshot || null;
  if (!healthSnap) {
    try {
      if (opts.health) framextvGate();
      healthSnap = await healthClient.snapshot();
    } catch {
      healthSnap = null;
    }
  }
  const healthMap = healthSnap?.providers || {};
  const statuses = opts.providerStatuses || healthSnap?.statuses || {};
  const rankedRows = rankCinemaRows(CINEMA_SERVERS, { health: healthMap, statuses, now: Date.now() });
  const rankedIds = rankedRows.map((row) => row.id);
  const budgetMs = opts.budgetMs || (picked ? CINEMA_PICK_BUDGET_MS : CINEMA_BUDGET_MS);
  const pickHedgeMs = opts.pickHedgeMs ?? CINEMA_PICK_HEDGE_MS;
  const fallbackOrder = picked ? rankedIds.filter((id) => id !== picked.id) : rankedIds;
  const recordHealth = (provider, ok, ms) => {
    if (!provider) return;
    try {
      if (opts.health) framextvGate();
      const pending = healthClient.record(provider, ok, ms);
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {}
  };
  const logAttempt = (fields) => {
    try {
      console.log(JSON.stringify({ event: 'cinema.attempt', ...fields }));
    } catch {}
  };
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('cinema: timed out')), budgetMs);
  });
  const budgetCtrl = new AbortController();
  const budgetTimer = setTimeout(() => budgetCtrl.abort(), budgetMs);
  let hit = null;
  let masterUrl = null;
  let verified = null;
  let playableHeaders = null;
  let fallbackSubs = null;
  let hedgeTimer = null;
  let vidnestTimer = null;
  let everglowSubsDone = false;
  let everglowSubsResolved = [];
  const everglowSubsPromise =
    opts.tmdbApiKey || opts.imdbId
      ? fetchEverglowSubtitles(mediaType, tmdbId, season, ep, {
          tmdbApiKey: opts.tmdbApiKey,
          imdbId: opts.imdbId,
          gate: framextvGate,
        })
          .then((tracks) => {
            everglowSubsDone = true;
            everglowSubsResolved = Array.isArray(tracks) ? tracks : [];
            return everglowSubsResolved;
          })
          .catch(() => {
            everglowSubsDone = true;
            everglowSubsResolved = [];
            return [];
          })
      : null;
  try {
    const attemptRow = async (row, verifyOpts, candidateLimit, signal) => {
      const rowKey = row ? row.key : '';
      const startedAt = Date.now();
      try {
        const candidate = await resolveFramextv(
          mediaType,
          tmdbId,
          season,
          ep,
          row ? row.key : '',
          signal,
          { candidateLimit, gate: framextvGate },
        );
        if (!row && !cinemaServerId(candidate)) {
          throw new Error(`framextv auto picked an unlisted provider: ${candidate.key}`);
        }
        if (!fallbackSubs && Array.isArray(candidate.subtitles) && candidate.subtitles.length > 0) {
          const usable = selectCinemaSubtitleTracks(candidate.subtitles, candidate.baseOrigin);
          if (usable.length > 0) {
            fallbackSubs = {
              tracks: usable,
              provider: candidate.provider,
            };
          }
        }
        const playable = await firstPlayable(
          candidate.candidates,
          candidate.provider,
          signal,
          {
            ...(verifyOpts || {}),
            ...(isTv ? {} : { minDurationSeconds: CINEMA_MIN_MOVIE_SECONDS }),
            gate: framextvGate,
          },
        );
        const ms = Date.now() - startedAt;
        const providerKey = rowKey || candidate.key;
        recordHealth(providerKey, true, ms);
        logAttempt({ row: row ? row.id : 'auto', provider: providerKey, ok: true, ms });
        return {
          candidate,
          masterUrl: playable.masterUrl,
          verified: playable.verified,
          headers: playable.direct ? playable.headers : null,
        };
      } catch (e) {
        const aborted = Boolean(signal?.aborted || e?.name === 'AbortError');
        const ms = Date.now() - startedAt;
        if (rowKey && !aborted) recordHealth(rowKey, false, ms);
        logAttempt({
          row: row ? row.id : 'auto',
          provider: rowKey,
          ok: false,
          ms,
          aborted,
          error: e?.message || String(e),
        });
        throw e;
      }
    };
    const attemptVidnest = async (verifyOpts, signal) => {
      const startedAt = Date.now();
      try {
        const candidate = await resolveVidnest(mediaType, tmdbId, season, ep, signal, {
          candidateLimit: CINEMA_HEDGE_SOURCE_LIMIT,
          gate: hedgeGate,
        });
        const playable = await firstPlayable(
          candidate.candidates,
          candidate.provider,
          signal,
          {
            ...(verifyOpts || {}),
            ...(isTv ? {} : { minDurationSeconds: CINEMA_MIN_MOVIE_SECONDS }),
            gate: hedgeGate,
          },
        );
        const ms = Date.now() - startedAt;
        recordHealth('vidnest', true, ms);
        logAttempt({ row: 'vidnest', provider: 'vidnest', ok: true, ms });
        return {
          candidate,
          masterUrl: playable.masterUrl,
          verified: playable.verified,
          headers: playable.direct ? playable.headers : null,
        };
      } catch (e) {
        const aborted = Boolean(signal?.aborted || e?.name === 'AbortError');
        const ms = Date.now() - startedAt;
        if (!aborted) recordHealth('vidnest', false, ms);
        logAttempt({
          row: 'vidnest',
          provider: 'vidnest',
          ok: false,
          ms,
          aborted,
          error: e?.message || String(e),
        });
        throw e;
      }
    };
    const attemptMeowtv = async (verifyOpts, signal) => {
      const startedAt = Date.now();
      const local = new AbortController();
      const onAbort = () => local.abort();
      if (signal) {
        if (signal.aborted) local.abort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
      try {
        const result = await Promise.any(
          MEOWTV_SERVERS.map(async (server) => {
            const candidate = await resolveMeowtvServer(
              server,
              mediaType,
              tmdbId,
              season,
              ep,
              local.signal,
              { candidateLimit: CINEMA_HEDGE_SOURCE_LIMIT, preferredLang, gate: hedgeGate },
            );
            const playable = await firstPlayable(
              candidate.candidates,
              candidate.provider,
              local.signal,
              {
                ...(verifyOpts || {}),
                ...(isTv ? {} : { minDurationSeconds: CINEMA_MIN_MOVIE_SECONDS }),
                gate: hedgeGate,
              },
            );
            return {
              candidate,
              masterUrl: playable.masterUrl,
              verified: playable.verified,
              headers: playable.direct ? playable.headers : null,
            };
          }),
        );
        const ms = Date.now() - startedAt;
        recordHealth('meowtv', true, ms);
        logAttempt({ row: 'meowtv', provider: 'meowtv', ok: true, ms });
        return result;
      } catch (e) {
        const aborted = Boolean(signal?.aborted || e?.name === 'AbortError');
        const ms = Date.now() - startedAt;
        if (!aborted) recordHealth('meowtv', false, ms);
        logAttempt({
          row: 'meowtv',
          provider: 'meowtv',
          ok: false,
          ms,
          aborted,
          error: 'meowtv: no playable source',
        });
        throw new Error('meowtv: no playable source', { cause: e });
      } finally {
        local.abort();
        if (signal) signal.removeEventListener('abort', onAbort);
      }
    };
    const attemptIndependent = (verifyOpts, signal) =>
      Promise.any([attemptVidnest(verifyOpts, signal), attemptMeowtv(verifyOpts, signal)]);
    const isOriginDownError = (e) => {
      const status = Number(e?.status);
      return status >= 520 && status <= 530;
    };
    const raceRows = async (rowIds, verifyOpts, candidateLimit, signal) => {
      const rows = rowIds.map((id) => cinemaServer(id)).filter(Boolean);
      if (!rows.length) throw new Error('cinema: no rows to race');
      const local = new AbortController();
      const onAbort = () => local.abort();
      if (signal.aborted) local.abort();
      else signal.addEventListener('abort', onAbort, { once: true });
      try {
        return await Promise.any(
          rows.map((row) => attemptRow(row, verifyOpts, candidateLimit, local.signal)),
        );
      } finally {
        local.abort();
        signal.removeEventListener('abort', onAbort);
      }
    };
    const raceFallback = async (rowIds, verifyOpts) => {
      let lastError = null;
      for (let i = 0; i < rowIds.length; i += FRAMEXTV_FALLBACK_BATCH) {
        if (budgetCtrl.signal.aborted) throw budgetCtrl.signal.reason || new Error('cinema: aborted');
        try {
          return await raceRows(
            rowIds.slice(i, i + FRAMEXTV_FALLBACK_BATCH),
            verifyOpts,
            FRAMEXTV_FALLBACK_SOURCE_LIMIT,
            budgetCtrl.signal,
          );
        } catch (e) {
          lastError = e;
          const errs = Array.isArray(e?.errors) ? e.errors : [e];
          if (errs.length > 0 && errs.every(isOriginDownError)) break;
          if (errs.some((err) => err?.message?.startsWith('cinema: subrequest'))) break;
        }
      }
      throw lastError || new Error('cinema: no playable stream');
    };
    let winner;
    if (picked) {
      const donePicked = subrequests.trackFramextv();
      const pickedAttempt = attemptRow(
        picked,
        { playlistMs: CINEMA_PICK_PLAYLIST_MS },
        FRAMEXTV_SOURCE_LIMIT,
        budgetCtrl.signal,
      );
      pickedAttempt.catch(() => {});
      const pickedOrFallback = new Promise((resolve, reject) => {
        let fallbackStarted = false;
        const startFallback = (err) => {
          if (fallbackStarted) return;
          fallbackStarted = true;
          const fallbacks = [pickedAttempt];
          if (!isOriginDownError(err)) {
            const fallbackRace = raceFallback(fallbackOrder, undefined);
            fallbackRace.catch(() => {});
            const doneFallback = subrequests.trackFramextv();
            fallbackRace.then(doneFallback, doneFallback);
            fallbacks.push(fallbackRace);
          }
          fallbacks.push(attemptIndependent(undefined, budgetCtrl.signal));
          Promise.any(fallbacks).then(resolve, reject);
        };
        pickedAttempt.then(resolve, startFallback);
        pickedAttempt.then(donePicked, donePicked);
        if (fallbackOrder.length > 0) {
          hedgeTimer = setTimeout(() => startFallback(), pickHedgeMs);
        }
      });
      winner = await Promise.race([pickedOrFallback, deadline]);
    } else {
      const autoAttempt = attemptRow(
        null,
        undefined,
        FRAMEXTV_SOURCE_LIMIT,
        budgetCtrl.signal,
      );
      autoAttempt.catch(() => {});
      const doneFramextv = subrequests.trackFramextv();
      const framextvPath = autoAttempt.catch((err) => {
        if (isOriginDownError(err)) throw err;
        return raceFallback(fallbackOrder, undefined);
      });
      framextvPath.then(doneFramextv, doneFramextv);
      let vidnestStarted = false;
      let resolveVidnest;
      let rejectVidnest;
      const vidnestPath = new Promise((resolve, reject) => {
        resolveVidnest = resolve;
        rejectVidnest = reject;
      });
      vidnestPath.catch(() => {});
      const startVidnest = () => {
        if (vidnestStarted) return;
        vidnestStarted = true;
        if (vidnestTimer) {
          clearTimeout(vidnestTimer);
          vidnestTimer = null;
        }
        attemptIndependent(undefined, budgetCtrl.signal).then(resolveVidnest, rejectVidnest);
      };
      vidnestTimer = setTimeout(startVidnest, VIDNEST_HEDGE_MS);
      framextvPath.catch(() => startVidnest());
      winner = await Promise.race([Promise.any([framextvPath, vidnestPath]), deadline]);
    }
    hit = winner.candidate;
    masterUrl = winner.masterUrl;
    verified = winner.verified;
    playableHeaders = winner.headers;
  } catch (e) {
    throw new Error('cinema: no playable stream', { cause: e });
  } finally {
    if (hedgeTimer) clearTimeout(hedgeTimer);
    if (vidnestTimer) clearTimeout(vidnestTimer);
    budgetCtrl.abort();
    clearTimeout(timer);
    clearTimeout(budgetTimer);
  }

  const audioLang = selectPreferredTsAudioLang(verified, preferredLang);
  let hostSubs = selectCinemaSubtitleTracks(hit.subtitles, hit.baseOrigin);
  let subProvider = hit.provider;
  if (!hostSubs.length && fallbackSubs) {
    hostSubs = fallbackSubs.tracks;
    subProvider = fallbackSubs.provider;
  }
  const hostHasEnglish = hostSubs.some((t) => /\benglish\b|\beng\b|^en\b/i.test(t.label || ''));
  let everglowSubs = [];
  if (everglowSubsPromise) {
    if (everglowSubsDone) {
      everglowSubs = everglowSubsResolved;
    } else if (!hostHasEnglish) {
      let subGraceTimer;
      try {
        everglowSubs = await Promise.race([
          everglowSubsPromise,
          new Promise((resolve) => {
            subGraceTimer = setTimeout(() => resolve([]), 1200);
          }),
        ]);
      } catch {
        everglowSubs = [];
      } finally {
        clearTimeout(subGraceTimer);
      }
    }
  }
  const mergedSubs = [
    ...everglowSubs.map((t) => ({ file: t.file, label: t.label, provider: 'everglow-subs' })),
    ...hostSubs.map((t) => ({ file: t.file, label: t.label, provider: subProvider })),
  ]
    .filter((t) => t.file && t.file.startsWith('https://'))
    .slice(0, 12);
  const [src, ...rawTracks] = await Promise.all([
    cinemaProxyUrl(
      proxyBase,
      masterUrl,
      hit.provider,
      key,
      audioLang,
      playableHeaders ? { headers: playableHeaders } : {},
    ),
    ...mergedSubs.map(async (t) => ({
      file: await cinemaProxyUrl(proxyBase, t.file, t.provider, key, '', { isSub: true }),
      label: t.label,
    })),
  ]);
  const tracks = rawTracks.filter((t) => t.file);
  if (!src) throw new Error('cinema: master URL cannot be stamped');
  return {
    src,
    tracks,
    title: isTv ? `S${season} E${ep}` : 'Movie',
    ep: isTv ? ep : 1,
    servers: CINEMA_SERVERS.map(({ id, label }) => ({ id, label })),
    server: cinemaServerId(hit),
    prefetched: (verified?.prefetched || []).map((p) => ({
      ...p,
      provider: hit.provider,
      audioLang,
      ...(playableHeaders ? { headers: playableHeaders } : {}),
    })),
  };
}

function failHtml(title, detail, { notify = false, parentOrigin = '', status = 0 } = {}) {
  const code = Number.isInteger(status) && status > 0 ? status : 0;
  const payload = code
    ? JSON.stringify({ type: 'animex-content-error', status: code })
    : '"animex-content-error"';
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>' + escHtml(title) + '</title></head>' +
    '<body style="margin:0;background:#000;color:#8b8b9e;' +
    'font-family:sans-serif;display:flex;align-items:center;' +
    'justify-content:center;height:100vh;text-align:center">' +
    '<div><p style="font-size:15px;color:#e2e2ea">' + escHtml(title) + '</p>' +
    '<p style="font-size:12px">' + escHtml(detail) + '</p>' +
    '<p style="font-size:12px">' + NO_SOURCE_MARKER + ' — try another server.</p></div>' +
    (notify && parentOrigin
      ? '<script>(function(){try{if(window.parent&&window.parent!==window){' +
        'window.parent.postMessage(' +
        payload +
        ',' +
        JSON.stringify(parentOrigin) +
        ');}}catch(e){}' +
        'try{if(window.EverglowPlayer&&window.EverglowPlayer.postMessage){' +
        'window.EverglowPlayer.postMessage("animex-content-error");}}catch(e){}})();</script>'
      : '') +
    '</body></html>'
  );
}

function validateAnimeParams(query) {
  const source = String(query.source || '').toLowerCase();
  if (
    source !== 'megavid' &&
    source !== 'megaplay' &&
    source !== 'everglow' &&
    source !== 'cinema' &&
    source !== 'yumezone'
  ) {
    return { error: 'source must be megavid, megaplay, everglow, cinema, or yumezone' };
  }
  if (source === 'cinema') {
    const mediaType = String(query.type || 'movie').toLowerCase();
    if (mediaType !== 'movie' && mediaType !== 'tv') {
      return { error: 'type must be movie or tv' };
    }
    const tmdbId = Number.parseInt(String(query.tmdbId || '0'), 10) || 0;
    if (tmdbId <= 0 || tmdbId > 100000000) {
      return { error: 'tmdbId is required' };
    }
    const rawS = query.s == null || query.s === '' ? '1' : String(query.s);
    const season = mediaType === 'tv' ? Number.parseInt(rawS, 10) : 1;
    if (!Number.isFinite(season) || season < 1 || season > 500) {
      return { error: 's must be 1..500' };
    }
    const rawEp =
      query.e != null && query.e !== ''
        ? String(query.e)
        : query.ep == null || query.ep === ''
          ? '1'
          : String(query.ep);
    const ep = mediaType === 'tv' ? Number.parseInt(rawEp, 10) : 1;
    if (!Number.isFinite(ep) || ep < 1 || ep > 5000) {
      return { error: 'e must be 1..5000' };
    }
    const rawServer = String(query.server || '').trim();
    if (rawServer && !CINEMA_SERVER_IDS.has(rawServer)) {
      return { error: 'unknown server' };
    }
    const rawLang = String(query.lang || '').trim().toLowerCase();
    const lang = /^[a-z]{2,3}$/.test(rawLang) ? rawLang : '';
    return { source, mediaType, tmdbId, season, ep, server: rawServer, lang };
  }
  const anilistId = Number.parseInt(String(query.anilistId || '0'), 10) || 0;
  const malId = Number.parseInt(String(query.malId || '0'), 10) || 0;
  if (anilistId <= 0 && malId <= 0) {
    return { error: 'anilistId or malId is required' };
  }
  const rawEp = query.ep == null || query.ep === '' ? '1' : String(query.ep);
  const ep = Number.parseInt(rawEp, 10);
  if (!Number.isFinite(ep) || ep < 1 || ep > 3000) {
    return { error: 'ep must be 1..3000' };
  }
  const audio = String(query.audio || 'sub').toLowerCase();
  if (audio !== 'sub' && audio !== 'dub') {
    return { error: 'audio must be sub or dub' };
  }
  const rawServer = String(query.server || '').trim();
  const pinnedDirect =
    source === 'everglow' && EVERGLOW_DIRECT_SERVERS.some((s) => s.id === rawServer);
  if (rawServer && !YUME_SERVER_IDS.has(rawServer) && !pinnedDirect) {
    return { error: 'unknown server' };
  }
  return { source, anilistId, malId, ep, audio, server: rawServer };
}

export {
  normTitle,
  validateAnimeParams,
  failHtml,
  hlsPlayerHtml,
  firstM3u8,
  resolvePlaylistUrl,
  baseContext,
  resolveWithContext,
  playlistUris,
  playlistDuration,
  parseMediaPlaylist,
  MIN_MEGAVID_SECONDS,
  NO_SOURCE_MARKER,
  isMegavidHost,
  isMegaPlayHost,
  isAnimeCdnHost,
  makeOriginHeaders,
  megavidHeaders,
  megaplayHeaders,
  framextvHeaders,
  cinemaHeaders,
  MEGAVID_ORIGIN,
  MEGAPLAY_ORIGIN,
  MEGAPLAY_HOSTS,
  MEGAVID_HOSTS,
  FRAMEXTV_ORIGIN,
  FRAMEXTV_PROVIDERS_API,
  fetchFramextvProviderStatuses,
  isPlaceholderStream,
  __resetDefaultHealthForTests,
  CINEMA_PROVIDERS,
  CINEMA_SERVERS,
  CINEMA_SERVER_IDS,
  cinemaServer,
  cinemaServerId,
  CINEMA_SOURCE_ORDER,
  sealTarget,
  openSeal,
  sealedUrl,
  scopedUrl,
  stampParts,
  scopedTarget,
  isRelayHost,
  unwrapFramextvSource,
  framextvCandidates,
  cinemaProxyUrl,
  srtToVtt,
  stripAdCues,
  audioLangMatches,
  parseTsAudioTracks,
  filterTsPmtAudio,
  megaplayProxyUrl,
  resolveProviderProfile,
  rewriteScopedPlaylist,
  assertPlayableHead,
  verifyStream,
  verifyMegavidStream,
  verifyMegaPlayStream,
  verifyCinemaStream,
  decryptMegaPlayPayload,
  makeMegaPlayToken,
  selectAnimeSubtitleTracks,
  selectCinemaSubtitleTracks,
  everglowServerList,
  everglowServerLinks,
  resolveEverglow,
  resolveMegavid,
  resolveMegaPlay,
  resolveYumeZone,
  resolveCinema,
  readLimitedTextCf,
};
