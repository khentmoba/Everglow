import {
  failHtml,
  hlsPlayerHtml,
  resolveCinema,
  resolveEverglow,
  resolveMegaPlay,
  resolveMegavid,
  resolveProviderProfile,
  resolveYumeZone,
  rewriteScopedPlaylist,
  scopedTarget,
  sealTarget,
  openSeal,
  srtToVtt,
  stripAdCues,
  filterTsPmtAudio,
  validateAnimeParams,
} from './anime.js';

const ALLOWED_ORIGINS = new Set([
  'https://everglow-1c6db.web.app',
  'https://everglow-1c6db.firebaseapp.com',
]);

// NOTE: per-isolate in-memory buckets are a soft limit — they reset whenever
// Cloudflare recycles the isolate. Accepted deliberately: access is still
// gated on every request (JWT verification on proxyAnime, the signed seal in
// scopedTarget on proxyHls), so this is quota/abuse headroom, not an access
// hole. Move to a Rate Limiting binding/KV only if abuse ever shows up.
const WORKER_RATE_BUCKETS = new Map();

function isAllowedOriginUrl(raw, selfOrigin) {
  if (!raw) return false;
  try {
    const origin = new URL(raw).origin;
    if (ALLOWED_ORIGINS.has(origin) || (selfOrigin && origin === selfOrigin)) return true;
    return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  } catch {
    return false;
  }
}

function checkWorkerRateLimit(request, bucket, limit, windowMs = 60_000) {
  const ip =
    request?.headers?.get('cf-connecting-ip') ||
    request?.headers?.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  let entry = WORKER_RATE_BUCKETS.get(key);
  if (!entry || now >= entry.resetAt) {
    if (WORKER_RATE_BUCKETS.size >= 2000) {
      for (const [k, v] of WORKER_RATE_BUCKETS) {
        if (now >= v.resetAt) WORKER_RATE_BUCKETS.delete(k);
      }
      while (WORKER_RATE_BUCKETS.size >= 2000) {
        const oldest = WORKER_RATE_BUCKETS.keys().next().value;
        if (oldest === undefined) break;
        WORKER_RATE_BUCKETS.delete(oldest);
      }
    }
    entry = { count: 1, resetAt: now + windowMs };
    WORKER_RATE_BUCKETS.set(key, entry);
    return false;
  }
  entry.count += 1;
  return entry.count > limit;
}

const FIREBASE_PROJECT_ID = 'everglow-1c6db';

// Mirror of functions/auth_core.js trustedProfileUsername: the Worker must
// not accept just any non-anonymous Firebase token (e.g. a password-provider
// account created in the console) when every Cloud Function requires a
// trusted Everglow profile.
const LEGACY_PROFILES = new Set(['khentsgdz', 'clairjassen', 'breyan', 'octagram']);
const RESERVED_USERNAMES = new Set([
  'khentsgdz', 'clairjassen', 'breyan', 'octagram', 'khent', 'clair',
  'admin', 'system', 'everglow', 'moderator', 'mod',
]);

function hasTrustedProfile(payload) {
  if (payload?.firebase?.sign_in_provider !== 'custom') return false;
  if (typeof payload.username !== 'string') return false;
  if (LEGACY_PROFILES.has(payload.username)) return true;
  return (
    payload.accountType === 'member' &&
    /^[a-zA-Z0-9_-]{3,24}$/.test(payload.username) &&
    !RESERVED_USERNAMES.has(payload.username.toLowerCase())
  );
}
const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
// Public web API key (same value the client ships in firebaseApp.ts — not a
// secret; Identity Toolkit lookup needs only the key plus the raw ID token).
// Set FIREBASE_WEB_API_KEY to override. Revocation check on cache miss:
// compare token `iat` with the account's `validSince`; fail open to
// signature-only validity during a lookup outage, mirroring the JWKS
// stale-key fallback below.
const FIREBASE_WEB_API_KEY =
  typeof process !== 'undefined' && process.env?.FIREBASE_WEB_API_KEY
    ? process.env.FIREBASE_WEB_API_KEY
    : '';
const FIREBASE_WEB_API_KEY_FALLBACK = 'AIzaSyBMk0z4e-k_SAYzaLypYKJn3euwfx0fW5c';
const FIREBASE_WEB_API_KEY_IS_FALLBACK = !FIREBASE_WEB_API_KEY;
const IDENTITY_LOOKUP_URL = 'https://identitytoolkit.googleapis.com/v1/accounts:lookup';

let _jwksKeys = null;
let _jwksExpiresAt = 0;
const _cryptoKeyCache = new Map();
const _verifiedTokenCache = new Map();
const VERIFIED_TOKEN_MAX = 256;
// 45s matches functions/common.js. On a cache miss the Worker also checks
// revocation via Identity Toolkit (validSince vs iat) below, so the residual
// window for a revoked token is the cache TTL, not the token's full hour.
const VERIFIED_TOKEN_TTL_MS = 45_000;
const _inFlightResolves = new Map();
let _tokenVerifierOverride = null;

/** Test seam only: production code never calls this. */
export function __setTokenVerifierForTests(fn) {
  _tokenVerifierOverride = fn;
}

function base64UrlJson(seg) {
  const b64 = seg.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=');
  return JSON.parse(atob(padded));
}

function base64UrlBytes(seg) {
  const b64 = seg.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64.padEnd(Math.ceil(b64.length / 4) * 4, '=');
  const bin = atob(padded);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function loadFirebaseJwks(force = false) {
  if (!force && _jwksKeys && Date.now() < _jwksExpiresAt) return _jwksKeys;
  // Bound the fetch with split budgets: an AbortController timer guards the
  // headers only and is cleared once fetch resolves (mirroring
  // fetchPublicHls), then the body reads under its own reader deadline via
  // readLimitedText. One AbortSignal.timeout spanning both meant a cold
  // isolate with a slow-but-valid JWKS body rejected every token until a
  // later attempt landed inside budget. On any failure, fall back to stale
  // cached keys when we have them; only a cold isolate with no copy fails closed.
  const controller = new AbortController();
  const headerTimer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(FIREBASE_JWKS_URL, {
      cf: { cacheTtl: force ? 0 : 3600 },
      signal: controller.signal,
    });
    clearTimeout(headerTimer);
    if (!res.ok) throw new Error(`jwks ${res.status}`);
    const bodyText = await readLimitedText(res, 32 * 1024, 8000);
    const body = JSON.parse(bodyText);
    const keys = new Map();
    for (const jwk of body.keys || []) keys.set(jwk.kid, jwk);
    _jwksKeys = keys;
    const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') || '')?.[1]);
    _jwksExpiresAt = Date.now() + (Number.isFinite(maxAge) && maxAge > 0 ? maxAge * 1000 : 3600_000);
    return keys;
  } catch (e) {
    if (_jwksKeys && _jwksKeys.size > 0) {
      console.warn('[worker] JWKS refresh failed, using stale cached keys:', e?.message || e);
      // Short negative TTL: without it every verification with an uncached
      // token re-attempts the 5s fetch during a JWKS outage (the 45s token
      // cache only shields repeat tokens), adding latency exactly when the
      // network is already degraded.
      _jwksExpiresAt = Date.now() + 60_000;
      return _jwksKeys;
    }
    clearTimeout(headerTimer);
    throw e;
  }
}

async function verifyFirebaseIdToken(token) {
  try {
    const rawToken = String(token || '');
    const nowMs = Date.now();
    const cachedExp = _verifiedTokenCache.get(rawToken);
    if (cachedExp !== undefined) {
      if (nowMs < cachedExp) return true;
      _verifiedTokenCache.delete(rawToken);
    }
    const parts = rawToken.split('.');
    if (parts.length !== 3) return false;
    const header = base64UrlJson(parts[0]);
    const payload = base64UrlJson(parts[1]);
    if (header.alg !== 'RS256' || !header.kid) return false;
    const now = Math.floor(nowMs / 1000);
    if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) return false;
    if (payload.aud !== FIREBASE_PROJECT_ID) return false;
    if (!payload.sub || typeof payload.exp !== 'number' || payload.exp <= now) return false;
    if (typeof payload.iat === 'number' && payload.iat > now + 300) return false;
    if (!hasTrustedProfile(payload)) return false;
    let keys = await loadFirebaseJwks();
    let jwk = keys.get(header.kid);
    if (!jwk) {
      // Unknown kid: Google may have rotated keys since we cached the JWKS.
      // Refetch once (bypassing memo and edge cache) before rejecting.
      keys = await loadFirebaseJwks(true);
      jwk = keys.get(header.kid);
      if (!jwk) return false;
    }
    let cryptoKey = _cryptoKeyCache.get(header.kid);
    if (!cryptoKey) {
      cryptoKey = await crypto.subtle.importKey(
        'jwk',
        { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', use: 'sig' },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      _cryptoKeyCache.set(header.kid, cryptoKey);
    }
    const signatureValid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      base64UrlBytes(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    // Revocation: a signature check alone cannot see revokeRefreshTokens.
    // On cache miss, compare iat with validSince via Identity Toolkit.
    // Fail open only when the lookup itself fails (never when it confirms
    // the token predates the revocation), and never cache a fail-open
    // acceptance: the next request re-checks once the lookup recovers.
    const revocation = await isTokenNotRevoked(rawToken, payload);
    const valid = signatureValid && revocation.ok;
    if (valid && revocation.confirmed) {
      if (_verifiedTokenCache.size >= VERIFIED_TOKEN_MAX) {
        for (const [k, exp] of _verifiedTokenCache) {
          if (nowMs >= exp) _verifiedTokenCache.delete(k);
        }
        if (_verifiedTokenCache.size >= VERIFIED_TOKEN_MAX) {
          const oldest = _verifiedTokenCache.keys().next().value;
          if (oldest !== undefined) _verifiedTokenCache.delete(oldest);
        }
      }
      _verifiedTokenCache.set(rawToken, Math.min(payload.exp * 1000, nowMs + VERIFIED_TOKEN_TTL_MS));
    }
    return valid;
  } catch (e) {
    console.warn('[worker] Firebase token verification error:', e?.message || e);
    return false;
  }
}

// Fail-open during an Identity Toolkit outage must not add up to 5s to
// every request: negative-cache the outage per token for a short window
// (the same token skips re-checking; a *different* token still checks, so
// revocations keep applying to new tokens even mid-outage, and signature
// is always verified first). Confirmed results are never cached here.
//
// Fail-open has a bound, though: a revoked token keeps streaming for its
// whole hour if the lookup stays down. Isolate circuit breaker — after K
// consecutive lookup failures (any token) with no confirmed result in
// between, a *failed* lookup fails closed instead of open for uncached
// tokens. The lookup itself is still attempted (the per-token outage map
// still fast-fails repeats), so recovery is immediate the moment Identity
// Toolkit answers again, and noteRevocationSuccess resets the counter.
// Tokens already in the 45s verified cache never reach this function, so a
// blip (few failures) still fails open for everyone; only a sustained
// outage trips the breaker.
const revocationOutageUntilByToken = new Map();
const REVOCATION_OUTAGE_MS = 30_000;
const REVOCATION_OUTAGE_MAX = 512;
const REVOCATION_FAILURE_THRESHOLD = 5;
let consecutiveRevocationFailures = 0;

function noteRevocationSuccess() {
  consecutiveRevocationFailures = 0;
}

function noteRevocationFailure() {
  consecutiveRevocationFailures += 1;
}

function revocationBreakerTripped() {
  return consecutiveRevocationFailures >= REVOCATION_FAILURE_THRESHOLD;
}

/** Test seam only: production code never calls this. Resets breaker state so token tests stay order-independent. */
export function __resetRevocationBreakerForTests() {
  consecutiveRevocationFailures = 0;
  revocationOutageUntilByToken.clear();
}

async function isTokenNotRevoked(rawToken, payload) {
  const failOpen = { ok: true, confirmed: false };
  if (typeof payload?.iat !== 'number') return failOpen;
  const now = Date.now();
  const outageUntil = revocationOutageUntilByToken.get(rawToken);
  if (outageUntil !== undefined && now < outageUntil) {
    // This token already failed a lookup in the outage window. Before the
    // breaker trips it still fails open (short blip); after sustained
    // failures it fails closed instead of extending the window.
    return revocationBreakerTripped() ? { ok: false, confirmed: false } : failOpen;
  }
  const apiKey = FIREBASE_WEB_API_KEY || FIREBASE_WEB_API_KEY_FALLBACK;
  if (FIREBASE_WEB_API_KEY_IS_FALLBACK) {
    console.warn('[worker] FIREBASE_WEB_API_KEY not set; using hardcoded fallback key for revocation lookup');
  }
  const noteOutage = () => {
    noteRevocationFailure();
    if (revocationOutageUntilByToken.size >= REVOCATION_OUTAGE_MAX) {
      for (const [k, exp] of revocationOutageUntilByToken) {
        if (Date.now() >= exp) revocationOutageUntilByToken.delete(k);
      }
      while (revocationOutageUntilByToken.size >= REVOCATION_OUTAGE_MAX) {
        const oldest = revocationOutageUntilByToken.keys().next().value;
        if (oldest === undefined) break;
        revocationOutageUntilByToken.delete(oldest);
      }
    }
    revocationOutageUntilByToken.set(rawToken, Date.now() + REVOCATION_OUTAGE_MS);
    // The failure that trips the threshold fails closed right away; every
    // failure before it fails open (blip tolerance).
    return revocationBreakerTripped() ? { ok: false, confirmed: false } : failOpen;
  };
  try {
    // Split budgets like loadFirebaseJwks: the header timer is cleared once
    // headers arrive, then the body reads under its own deadline. One
    // AbortSignal.timeout spanning both meant a slow-but-valid Identity
    // Toolkit body past 5s aborted mid-read and failed open on slowness
    // alone (not a real outage), skipping revocation for that request.
    const controller = new AbortController();
    const headerTimer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${IDENTITY_LOOKUP_URL}?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: rawToken }),
      signal: controller.signal,
    });
    clearTimeout(headerTimer);
    if (!res.ok) {
      console.warn('[worker] revocation lookup failed; failing open for this token');
      return noteOutage();
    }
    const bodyText = await readLimitedText(res, 8000, 8000).catch(() => null);
    const body = bodyText == null ? null : JSON.parse(bodyText);
    const user = body?.users?.[0];
    if (!user) {
      console.warn('[worker] revocation lookup failed; failing open for this token');
      return noteOutage();
    }
    const validSinceSec = Number(user.validSince) / 1000;
    if (!Number.isFinite(validSinceSec) || validSinceSec <= 0) {
      console.warn('[worker] revocation lookup failed; failing open for this token');
      return noteOutage();
    }
    revocationOutageUntilByToken.delete(rawToken);
    noteRevocationSuccess();
    return { ok: payload.iat >= Math.floor(validSinceSec), confirmed: true };
  } catch (e) {
    console.warn('[worker] revocation lookup failed; failing open for this token', e?.message || e);
    return noteOutage();
  }
}

async function verifyWorkerToken(token) {
  if (_tokenVerifierOverride) return _tokenVerifierOverride(token);
  return verifyFirebaseIdToken(token);
}

function corsHeaders(request) {
  const origin = request?.headers?.get('origin') || '';
  let selfOrigin = '';
  try {
    selfOrigin = request?.url ? new URL(request.url).origin : '';
  } catch (_) {}
  const allowOrigin =
    origin && isAllowedOriginUrl(origin, selfOrigin)
      ? origin
      : 'https://everglow-1c6db.web.app';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Range',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges',
    'Access-Control-Max-Age': '86400',
  };
}

function htmlResponse(body, status, request) {
  return new Response(body, {
    status,
    headers: { ...corsHeaders(request), 'Content-Type': 'text/html; charset=utf-8' },
  });
}

function jsonResponse(body, status, request) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(request), 'Content-Type': 'application/json' },
  });
}

function proxyBase(request) {
  return `${new URL(request.url).origin}/proxyMegavidHls`;
}

function getEdgeCache() {
  return typeof caches !== 'undefined' && caches && caches.default ? caches.default : null;
}

function cachePut(ctx, cache, key, response) {
  if (!cache || !key || !response) return;
  const p = Promise.resolve(cache.put(key, response)).catch((e) => warnCacheFailure('put', e));
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p);
}

function withFreshCors(headers, cors) {
  const out = new Headers(headers);
  for (const [k, v] of Object.entries(cors)) out.set(k, v);
  return out;
}

function resolveCacheKey(params, selfOrigin) {
  const path =
    params.source === 'cinema'
      ? `cinema/${params.mediaType}/${params.tmdbId}/${params.season}/${params.ep}/${params.server || 'auto'}/${params.lang || ''}`
      : `${params.source}/${params.anilistId}/${params.malId}/${params.ep}/${params.audio}/${params.server || 'auto'}`;
  return new Request(
    `https://cache.everglow.internal/resolve/v1/${path}?origin=${encodeURIComponent(selfOrigin)}`,
  );
}

// Cache failures fall back correctly (miss = re-resolve), but they are
// invisible today: a put/match that throws every time looks like unexplained
// slow playback with no log trail. Warn at most once a minute per context.
const _cacheWarnAt = new Map();
function warnCacheFailure(context, e) {
  const now = Date.now();
  if (now - (_cacheWarnAt.get(context) || 0) < 60_000) return;
  _cacheWarnAt.set(context, now);
  console.warn(`[worker] edge-cache ${context} failed:`, e?.message || e);
}

function hlsCacheKey(provider, selfOrigin, target, audioLang = '', isSub = false) {
  const a = audioLang ? `&a=${encodeURIComponent(audioLang)}` : '';
  const s = isSub ? '&sub=1' : '';
  return new Request(
    `https://cache.everglow.internal/hls/v1/${encodeURIComponent(provider)}?origin=${encodeURIComponent(selfOrigin)}&target=${encodeURIComponent(target)}${a}${s}`,
  );
}

async function prewarmPlaylists(prefetched, base, selfOrigin, sealKey, edgeCache, ctx) {
  if (!edgeCache || !sealKey || !Array.isArray(prefetched) || !prefetched.length) return;
  const work = Promise.all(
    prefetched.map(async (item) => {
      if (!item || !item.url || !item.text || !item.text.includes('#EXTM3U')) return;
      try {
        const audioLang = item.audioLang || '';
        const profile = resolveProviderProfile(
          item.provider || 'megavid',
          new URL(item.url).hostname,
          item.headers || null,
        );
        const rewritten = await rewriteScopedPlaylist(
          item.text,
          item.url,
          base,
          profile.rewriteProvider,
          sealKey,
          audioLang,
          profile.rewriteHeaders,
        );
        const key = hlsCacheKey(profile.provider, selfOrigin, item.url, audioLang);
        const res = new Response(rewritten, {
          status: 200,
          headers: {
            'Content-Type': 'application/vnd.apple.mpegurl',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'Cache-Control': 'public, max-age=45',
          },
        });
        await edgeCache.put(key, res);
      } catch (e) {
        warnCacheFailure('prewarm', e);
      }
    }),
  ).catch((e) => warnCacheFailure('prewarm', e));
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work);
}

async function handleProxyAnime(request, env, ctx) {
  const cors = corsHeaders(request);
  if (request.method === 'OPTIONS') {
    return new Response('', { status: 204, headers: cors });
  }
  if (request.method !== 'GET') {
    return htmlResponse(failHtml('Method not allowed', 'GET only.'), 405, request);
  }
  const selfOrigin = new URL(request.url).origin;
  const reqOrigin = request.headers.get('origin');
  const reqReferer = request.headers.get('referer');
  if (
    (reqOrigin && !isAllowedOriginUrl(reqOrigin, selfOrigin)) ||
    (reqReferer && !isAllowedOriginUrl(reqReferer, selfOrigin))
  ) {
    return jsonResponse({ error: 'Forbidden origin' }, 403, request);
  }
  // Error-page postMessage target: the validated framing origin, so the
  // notify script never broadcasts to '*'. Same allow-check as the 403
  // gate above (prod allow-list, self, or localhost dev); else prod site.
  let parentOrigin = 'https://everglow-1c6db.web.app';
  for (const raw of [reqOrigin, reqReferer]) {
    if (!raw) continue;
    try {
      const origin = new URL(raw).origin;
      if (isAllowedOriginUrl(raw, selfOrigin)) {
        parentOrigin = origin;
        break;
      }
    } catch {}
  }
  // Rate-limit before token verification: verifyWorkerToken loads JWKS and
  // runs an RSA signature check for uncached tokens, so checking the bucket
  // first bounds junk-token floods instead of paying a verification per
  // unique token.
  if (checkWorkerRateLimit(request, 'proxyAnime', 60)) {
    return jsonResponse({ error: 'Too many requests' }, 429, request);
  }
  const query = Object.fromEntries(new URL(request.url).searchParams);
  const wantsJson = String(query.format || '').toLowerCase() === 'json';
  const authHeader = request.headers.get('authorization') || '';
  const bearerToken = /^Bearer\s+(.+)$/i.exec(authHeader.trim())?.[1]?.trim() || '';
  const queryToken = String(query.t || '').trim();
  // Picker URLs carry a short-lived scoped seal (CDN_STAMP_KEY) instead of the
  // raw Firebase ID token, so the token never lands in history/logs. Sealed
  // picker clicks open the seal; every other request still needs a verified
  // Firebase ID token (header, or the client's own ?t= for <img>/<video>).
  const sealedPicker =
    !bearerToken && queryToken ? await openSeal(env.CDN_STAMP_KEY || null, queryToken) : null;
  const workerToken = bearerToken || queryToken;
  const workerAuthed =
    bearerToken || (!sealedPicker && queryToken)
      ? await verifyWorkerToken(workerToken)
      : Boolean(sealedPicker && sealedPicker.a === 'picker');
  if (!workerAuthed) {
    return wantsJson
      ? jsonResponse({ error: 'Authentication required' }, 401, request)
      : htmlResponse(failHtml('Sign-in required', 'Please sign in to Everglow, then try again.', { notify: true, parentOrigin }), 401, request);
  }
  const params = validateAnimeParams(query);
  const notify = true;
  if (params.error) {
    return wantsJson
      ? jsonResponse({ error: params.error }, 400, request)
      : htmlResponse(failHtml('Bad request', params.error, { notify, parentOrigin }), 400, request);
  }

  const base = proxyBase(request);
  const key = env.CDN_STAMP_KEY || null;
  const sendFail = (msg) => {
    console.warn(`[proxyAnime] ${params.source}: ${msg}`);
    return wantsJson
      ? jsonResponse({ error: msg }, 502, request)
      : htmlResponse(failHtml('Episode unavailable', msg, { notify, parentOrigin }), 502, request);
  };

  const edgeCache = getEdgeCache();
  const bypassCache = query.fresh === '1';
  const resCacheKey = edgeCache && key && !bypassCache ? resolveCacheKey(params, selfOrigin) : null;

  try {
    let out = null;
    if (resCacheKey) {
      try {
        const hit = await edgeCache.match(resCacheKey);
        if (hit && hit.ok) {
          const parsed = await hit.json();
          if (parsed && parsed.src) out = parsed;
        }
      } catch (e) {
        warnCacheFailure('match', e);
      }
    }

    if (!out) {
      const resolveOnce = async () => {
        if (params.source === 'yumezone') {
          return resolveYumeZone(
            params.anilistId,
            params.ep,
            params.audio,
            params.server,
            base,
            key,
            { malId: params.malId },
          );
        }
        if (params.source === 'megavid') {
          return resolveMegavid(
            params.anilistId,
            params.malId,
            params.ep,
            params.audio,
            base,
            key,
          );
        }
        if (params.source === 'megaplay') {
          return resolveMegaPlay(
            params.anilistId,
            params.malId,
            params.ep,
            params.audio,
            base,
            key,
          );
        }
        if (params.source === 'everglow') {
          return resolveEverglow(
            params.anilistId,
            params.malId,
            params.ep,
            params.audio,
            params.server,
            base,
            key,
          );
        }
        return resolveCinema(
          params.mediaType,
          params.tmdbId,
          params.season,
          params.ep,
          base,
          key,
          { server: params.server, lang: params.lang },
        );
      };
      const flightKey = resCacheKey ? resCacheKey.url : null;
      let shared = flightKey ? _inFlightResolves.get(flightKey) : null;
      let isLeader = false;
      if (!shared) {
        shared = resolveOnce();
        if (flightKey) {
          _inFlightResolves.set(flightKey, shared);
          isLeader = true;
        }
      }
      try {
        out = await shared;
      } finally {
        if (isLeader && flightKey && _inFlightResolves.get(flightKey) === shared) {
          _inFlightResolves.delete(flightKey);
        }
      }
      if (!out || !out.src) throw new Error('resolver returned no src');
      if ((isLeader || !flightKey) && edgeCache && key) {
        prewarmPlaylists(out.prefetched, base, selfOrigin, key, edgeCache, ctx);
        if (resCacheKey) {
          const ttl = out.server === 'megaplay' ? 30 : 90;
          const cachedPayload = {
            src: out.src,
            tracks: Array.isArray(out.tracks) ? out.tracks : [],
            title: out.title,
            ep: out.ep,
            server: out.server || '',
            ...(typeof out.hardsub === 'boolean' ? { hardsub: out.hardsub } : {}),
            servers: Array.isArray(out.servers) ? out.servers : [],
          };
          cachePut(
            ctx,
            edgeCache,
            resCacheKey,
            new Response(JSON.stringify(cachedPayload), {
              status: 200,
              headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': `public, max-age=${ttl}`,
              },
            }),
          );
        }
      }
    }
    const isCinema = params.source === 'cinema';
    const cinemaTail =
      params.mediaType === 'tv'
        ? `&type=tv&tmdbId=${params.tmdbId}&s=${params.season}&e=${params.ep}`
        : `&type=movie&tmdbId=${params.tmdbId}`;
    const cinemaLangParam = params.lang ? `&lang=${encodeURIComponent(params.lang)}` : '';
    // The embedded player's server picker re-fetches these URLs without any
    // Authorization header, so carry a short-lived scoped seal (10 min,
    // picker-only scope) instead of the raw Firebase ID token — the token
    // then never lands in browser history or Worker access logs.
    // Fail closed when the seal key is missing (or sealing fails): without a
    // scoped seal the picker URLs below would have to embed the raw verified
    // Firebase ID token — which then lands in browser history and Worker
    // access logs, exactly what the seal exists to prevent. Production
    // always sets CDN_STAMP_KEY, so a missing key here is a misconfiguration;
    // a 503 is safer than a silent token leak. wrangler dev keeps the
    // raw-token fallback (its history/logs are the developer's own machine).
    const isLocalDevOrigin = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(selfOrigin);
    if (!key && !isLocalDevOrigin) {
      console.warn('[proxyAnime] CDN_STAMP_KEY not configured — refusing to embed the raw ID token in picker URLs.');
      return wantsJson
        ? jsonResponse({ error: 'Stream picker misconfigured' }, 503, request)
        : htmlResponse(failHtml('Episode unavailable', 'Stream picker is misconfigured — contact Khent.', { notify, parentOrigin }), 503, request);
    }
    const pickerSeal = key
      ? await sealTarget(key, { a: 'picker', exp: Date.now() + 10 * 60 * 1000 }).catch((e) => {
          console.warn('[proxyAnime] picker seal failed — refusing to fall back to the raw ID token:', e && e.message ? e.message : e);
          return '';
        })
      : '';
    if (key && !pickerSeal && !isLocalDevOrigin) {
      return wantsJson
        ? jsonResponse({ error: 'Stream picker misconfigured' }, 503, request)
        : htmlResponse(failHtml('Episode unavailable', 'Stream picker is misconfigured — contact Khent.', { notify, parentOrigin }), 503, request);
    }
    if (!key) {
      console.warn(
        '[proxyAnime] CDN_STAMP_KEY not configured — picker URLs fall back to embedding the raw ID token (local dev only).',
      );
    }
    const authedServers = (Array.isArray(out.servers) ? out.servers : []).map((s) => {
      if (!s) return s;
      const rawUrl =
        typeof s.url === 'string'
          ? s.url
          : isCinema && s.id
            ? `${selfOrigin}/proxyAnime?source=cinema&format=json${cinemaTail}${cinemaLangParam}&server=${encodeURIComponent(s.id)}`
            : '';
      if (!rawUrl) return s;
      try {
        const u = new URL(rawUrl, selfOrigin);
        // Fall back to the raw verified token only when no seal key is
        // configured (local dev, logged above); production always has
        // CDN_STAMP_KEY and so always carries the scoped seal instead.
        u.searchParams.set('t', pickerSeal || workerToken);
        return { ...s, url: u.toString() };
      } catch {
        return s;
      }
    });
    const named = String(query.title || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const title = isCinema && named
      ? params.mediaType === 'tv' ? `${named} · ${out.title}` : named
      : out.title;
    if (wantsJson) {
      return new Response(
        JSON.stringify({
          src: out.src,
          tracks: Array.isArray(out.tracks) ? out.tracks : [],
          title,
          ep: out.ep,
          hasEpisodes: isCinema && params.mediaType === 'tv',
          servers: authedServers,
          current: out.server || '',
          ...(typeof out.hardsub === 'boolean' ? { hardsub: out.hardsub } : {}),
        }),
        {
          status: 200,
          headers: {
            ...cors,
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        },
      );
    }
    const page = hlsPlayerHtml({
      src: out.src,
      tracks: out.tracks,
      title,
      kind: isCinema ? 'cinema' : 'anime',
      hasEpisodes: isCinema && params.mediaType === 'tv',
      token: '',
      ep: out.ep,
      audio: params.audio,
      servers: authedServers,
      current: out.server || '',
    });
    return new Response(page, {
      status: 200,
      headers: {
        ...cors,
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy':
          "frame-ancestors 'self' https://everglow-1c6db.web.app https://everglow-1c6db.firebaseapp.com http://localhost:* http://127.0.0.1:*",
      },
    });
  } catch (e) {
    console.warn('[proxyAnime] resolve failed:', e && e.message);
    return sendFail('No stream found — try another server.');
  }
}

function isBlockedRedirectHost(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(h)) {
    const [a, b, c] = h.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 0 && c === 0) return true;
    if (a === 192 && b === 168) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (h.includes(':')) {
    if (h === '::1' || h === '::' || /^fe[89ab][0-9a-f]:/i.test(h) || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('::ffff:') || h.startsWith('64:ff9b:')) {
      return true;
    }
  }
  return false;
}

async function fetchPublicHls(initialTarget, initialHeaders, timeoutMs = 25_000, method = 'GET') {
  // The timeout bounds time-to-headers (including redirect hops) only. It is
  // cleared as soon as a final response arrives, so a slow media body that
  // legitimately takes longer than the timeout to download is not aborted.
  const controller = new AbortController();
  const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 25_000;
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    let current = new URL(initialTarget);
    const reqHeaders = { ...initialHeaders };
    for (let hop = 0; hop <= 5; hop++) {
      if (current.protocol !== 'https:' || current.username || current.password || isBlockedRedirectHost(current.hostname)) {
        throw new Error('Redirect host not allowed');
      }
      const resp = await fetch(current.toString(), {
        method,
        headers: reqHeaders,
        redirect: 'manual',
        signal: controller.signal,
      });
      if ([301, 302, 303, 307, 308].includes(resp.status)) {
        const loc = resp.headers.get('location');
        await resp.body?.cancel().catch(() => {});
        if (!loc || hop === 5) throw new Error('Invalid or excessive redirects');
        const next = new URL(loc, current);
        if (next.origin !== current.origin) {
          for (const key of Object.keys(reqHeaders)) {
            const lower = key.toLowerCase();
            if (lower === 'referer' || lower === 'cookie' || lower === 'authorization') {
              delete reqHeaders[key];
            }
          }
        }
        current = next;
        continue;
      }
      return resp;
    }
    throw new Error('Excessive redirects');
  } finally {
    clearTimeout(timer);
  }
}

async function readLimitedText(response, maxBytes, deadlineMs = 25_000) {
  const makeTooLarge = () => {
    const err = new Error('Upstream response exceeded size limit');
    err.code = 'TOO_LARGE';
    return err;
  };
  if (!response.body || typeof response.body.getReader !== 'function') {
    const text = await Promise.race([
      response.text(),
      new Promise((_, reject) => {
        setTimeout(() => {
          const err = new Error('Upstream read timed out');
          err.code = 'READ_TIMEOUT';
          reject(err);
        }, deadlineMs);
      }),
    ]);
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw makeTooLarge();
    }
    return text;
  }
  // fetchPublicHls clears its timeout once headers arrive (correct for
  // media bodies), but playlist/subtitle reads go through here — a
  // slow-drip upstream must not hang the request until the platform kills it.
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let out = '';
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    reader.cancel().catch(() => {});
  }, deadlineMs);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (timedOut) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw makeTooLarge();
      }
      out += decoder.decode(value, { stream: true });
    }
  } finally {
    clearTimeout(deadline);
    reader.releaseLock();
  }
  if (timedOut) {
    const err = new Error('Upstream read timed out');
    err.code = 'READ_TIMEOUT';
    throw err;
  }
  out += decoder.decode();
  return out;
}

async function readBytesOrPassthrough(response, maxBytes, deadlineMs = 25_000) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const bytes = new Uint8Array(await Promise.race([
      response.arrayBuffer(),
      new Promise((_, reject) => {
        setTimeout(() => {
          const err = new Error('Upstream read timed out');
          err.code = 'READ_TIMEOUT';
          reject(err);
        }, deadlineMs);
      }),
    ]));
    if (bytes.byteLength > maxBytes) {
      const err = new Error('Upstream response exceeded passthrough size limit');
      err.code = 'TOO_LARGE';
      throw err;
    }
    return { bytes, stream: null };
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  // Same slow-drip guard as readLimitedText: the TS-audio-filter read below
  // 8MB must not hang until the platform kills the request. The deadline
  // cancels the reader and surfaces READ_TIMEOUT (mapped to 502 by callers).
  let timedOut = false;
  const deadline = setTimeout(() => {
    timedOut = true;
    reader.cancel().catch(() => {});
  }, deadlineMs);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (timedOut) break;
      if (!value || !value.byteLength) continue;
      total += value.byteLength;
      chunks.push(value);
      if (total > maxBytes) {
        let idx = 0;
        clearTimeout(deadline);
        let passthroughTimedOut = false;
        let idleTimer = 0;
        const armIdle = () => {
          clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            passthroughTimedOut = true;
            reader.cancel().catch(() => {});
          }, deadlineMs);
        };
        const stream = new ReadableStream({
          async pull(controller) {
            if (idx < chunks.length) {
              controller.enqueue(chunks[idx++]);
              return;
            }
            armIdle();
            let next;
            try {
              next = await reader.read();
            } catch (e) {
              clearTimeout(idleTimer);
              if (passthroughTimedOut) {
                const err = new Error('Upstream read timed out');
                err.code = 'READ_TIMEOUT';
                controller.error(err);
              } else {
                controller.error(e);
              }
              return;
            }
            clearTimeout(idleTimer);
            if (passthroughTimedOut) {
              const err = new Error('Upstream read timed out');
              err.code = 'READ_TIMEOUT';
              controller.error(err);
              return;
            }
            if (next.done) {
              controller.close();
              return;
            }
            if (next.value && next.value.byteLength) controller.enqueue(next.value);
          },
          cancel(reason) {
            clearTimeout(idleTimer);
            return reader.cancel(reason);
          },
        });
        return { bytes: null, stream };
      }
    }
    if (timedOut) {
      const err = new Error('Upstream read timed out');
      err.code = 'READ_TIMEOUT';
      throw err;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { bytes: out, stream: null };
  } finally {
    clearTimeout(deadline);
  }
}

const DISALLOWED_MEDIA_CT_RE =
  /^(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml|text\/javascript|application\/javascript|text\/ecmascript|application\/ecmascript)$/;

async function handleProxyHls(request, env, ctx) {
  const cors = corsHeaders(request);
  if (request.method === 'OPTIONS') {
    return new Response('', { status: 204, headers: cors });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return jsonResponse({ error: 'GET only' }, 405, request);
  }
  const url = new URL(request.url);
  // Rate-limit before seal verification: junk floods pay an HMAC open before
  // being 429'd otherwise. Mirrors the proxyAnime ordering rationale above.
  if (checkWorkerRateLimit(request, 'proxyHls', 600)) {
    return jsonResponse({ error: 'Too many requests' }, 429, request);
  }
  const sealed = await scopedTarget(url.searchParams, env.CDN_STAMP_KEY || null);
  if (!sealed) return jsonResponse({ error: 'Host not allowed' }, 400, request);
  const target = sealed.target;
  const provider = sealed.provider;
  const audioLang = sealed.audioLang || '';
  const isSub = Boolean(sealed.isSub);

  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return jsonResponse({ error: 'Invalid url' }, 400, request);
  }
  if (parsed.protocol !== 'https:') {
    return jsonResponse({ error: 'Host not allowed' }, 400, request);
  }

  const range = request.headers.get('Range');
  const edgeCache = getEdgeCache();
  const canCache = Boolean(edgeCache && request.method === 'GET' && !range);
  const cacheKey = canCache ? hlsCacheKey(provider, url.origin, target, audioLang, isSub) : null;
  if (cacheKey) {
    try {
      const hit = await edgeCache.match(cacheKey);
      if (hit && hit.status === 200) {
        return new Response(hit.body, {
          status: 200,
          headers: withFreshCors(hit.headers, cors),
        });
      }
    } catch (e) {
      warnCacheFailure('hls-match', e);
    }
  }

  const profile = resolveProviderProfile(provider, parsed.hostname, sealed.headers || null);
  const headers = { ...profile.headers };
  if (range) headers.Range = range;

  let upstream;
  try {
    upstream = await fetchPublicHls(
      target,
      headers,
      25_000,
      request.method === 'HEAD' ? 'HEAD' : 'GET',
    );
  } catch (e) {
    console.warn(`[proxyMegavidHls] failed (${parsed.hostname}):`, e.message);
    return jsonResponse({ error: 'Upstream fetch failed' }, 502, request);
  }
  if (!upstream.ok && upstream.status !== 206) {
    await upstream.body?.cancel().catch(() => {});
    const status = upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502;
    return jsonResponse({ error: `Upstream ${upstream.status}` }, status, request);
  }

  const upstreamCt = (upstream.headers.get('content-type') || '').toLowerCase();
  const looksLikePlaylist =
    upstreamCt.includes('mpegurl') ||
    upstreamCt.includes('x-mpegurl') ||
    parsed.pathname.toLowerCase().includes('.m3u8') ||
    (parsed.search.toLowerCase().includes('.m3u8') && !upstreamCt.includes('video/'));

  let consumed = null;
  if (looksLikePlaylist) {
    if (request.method === 'HEAD') {
      await upstream.body?.cancel().catch(() => {});
      return new Response(null, {
        status: 200,
        headers: {
          ...cors,
          'Content-Type': 'application/vnd.apple.mpegurl',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Cache-Control': 'public, max-age=30',
        },
      });
    }
    let text;
    try {
      text = await readLimitedText(upstream, 2 * 1024 * 1024);
    } catch (e) {
      console.warn(`[proxyMegavidHls] playlist read failed (${parsed.hostname}):`, e.message);
      return jsonResponse(
        { error: e && e.code === 'TOO_LARGE' ? 'Playlist too large' : 'Upstream read failed' },
        502,
        request,
      );
    }
    if (text && text.includes('#EXTM3U')) {
      const base = proxyBase(request);
      const sealKey = env.CDN_STAMP_KEY || null;
      const finalUrl = upstream.url || target;
      const rewritten = await rewriteScopedPlaylist(
        text,
        finalUrl,
        base,
        profile.rewriteProvider,
        sealKey,
        audioLang,
        profile.rewriteHeaders,
      );
      const response = new Response(rewritten, {
        status: 200,
        headers: {
          ...cors,
          'Content-Type': 'application/vnd.apple.mpegurl',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'Cache-Control': 'public, max-age=45',
        },
      });
      if (cacheKey) cachePut(ctx, edgeCache, cacheKey, response.clone());
      return response;
    }
    consumed = text;
  }

  const lowerPath = parsed.pathname.toLowerCase();
  const looksLikeVtt =
    isSub ||
    upstreamCt.includes('text/vtt') ||
    upstreamCt.includes('application/x-subrip') ||
    lowerPath.endsWith('.vtt') ||
    lowerPath.endsWith('.srt') ||
    lowerPath.includes('/subtitles/') ||
    (upstreamCt.includes('text/plain') && /(?:format(?:=|%3d)srt|\.srt|\.vtt)/i.test(parsed.search));
  if (looksLikeVtt) {
    const vttHeaders = {
      ...cors,
      'Content-Type': 'text/vtt; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'public, max-age=3600',
    };
    if (request.method === 'HEAD') {
      await upstream.body?.cancel().catch(() => {});
      return new Response(null, { status: 200, headers: vttHeaders });
    }
    let text;
    try {
      text = consumed !== null ? consumed : await readLimitedText(upstream, 4 * 1024 * 1024);
    } catch (e) {
      console.warn(`[proxyMegavidHls] subtitle read failed (${parsed.hostname}):`, e.message);
      return jsonResponse(
        { error: e && e.code === 'TOO_LARGE' ? 'Subtitle too large' : 'Upstream read failed' },
        502,
        request,
      );
    }
    if (upstreamCt.includes('text/html') || /^\s*(?:<!doctype\b|<html\b)/i.test(text)) {
      return jsonResponse({ error: 'Upstream returned HTML instead of subtitles' }, 502, request);
    }
    const cleaned = stripAdCues(srtToVtt(text));
    const hasCues = cleaned.includes('-->') || /^\s*WEBVTT\b/.test(cleaned);
    const vttResponse = new Response(cleaned, {
      status: 200,
      headers: hasCues ? vttHeaders : { ...vttHeaders, 'Cache-Control': 'no-store' },
    });
    if (cacheKey && hasCues) cachePut(ctx, edgeCache, cacheKey, vttResponse.clone());
    return vttResponse;
  }

  const baseCt = (upstream.headers.get('content-type') || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  const safeCt = DISALLOWED_MEDIA_CT_RE.test(baseCt)
    ? 'application/octet-stream'
    : (upstream.headers.get('content-type') || 'application/octet-stream');

  const outHeaders = { ...cors };
  outHeaders['Content-Type'] = safeCt;
  outHeaders['X-Content-Type-Options'] = 'nosniff';
  outHeaders['Content-Security-Policy'] = "default-src 'none'; sandbox";
  // Range is forwarded upstream. Key the cache on it so a full response is
  // never replayed for a byte-range request. A cached 206 must not be reused
  // for a different range — that stalls or corrupts video playback.
  outHeaders['Vary'] = 'Origin, Range';
  outHeaders['Cache-Control'] = upstream.status === 206
    ? 'private, no-store'
    : 'public, max-age=3600';
  for (const h of ['accept-ranges', 'content-range', 'content-length']) {
    const v = upstream.headers.get(h);
    if (v) outHeaders[h.replace(/(^|-)([a-z])/g, (_m, a, b) => a + b.toUpperCase())] = v;
  }
  if (consumed !== null) delete outHeaders['Content-Length'];

  if (request.method === 'HEAD') {
    await upstream.body?.cancel().catch(() => {});
    return new Response(null, { status: upstream.status === 206 ? 206 : 200, headers: outHeaders });
  }

  const mediaStatus = upstream.status === 206 ? 206 : 200;
  let body = consumed !== null ? consumed : upstream.body;
  const rawCl = Number.parseInt(upstream.headers.get('content-length') || '', 10);
  const isMp4Ct = baseCt === 'video/mp4' || baseCt === 'audio/mp4';
  const maxTsFilterBytes = 8 * 1024 * 1024;
  const sizeAllowsTsFilter = !Number.isFinite(rawCl) || (rawCl >= 376 && rawCl <= maxTsFilterBytes);
  let tsFilterHandled = false;
  if (audioLang && consumed === null && !isMp4Ct && sizeAllowsTsFilter && (mediaStatus === 200 || mediaStatus === 206)) {
    tsFilterHandled = true;
    try {
      const loaded = await readBytesOrPassthrough(upstream, maxTsFilterBytes);
      body = loaded.bytes ? filterTsPmtAudio(loaded.bytes, audioLang) : loaded.stream;
    } catch (e) {
      console.warn(`[proxyMegavidHls] ts audio filter failed (${parsed.hostname}):`, e.message);
      return jsonResponse({ error: 'Upstream read failed' }, 502, request);
    }
  }
  // Idle deadline on the plain passthrough: without it a slow-drip segment
  // hangs until the platform kills the request. Skipped when consumed text
  // or the TS-filter path already owns (and bounds) the body.
  if (!tsFilterHandled && consumed === null && body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    let idleTimer = 0;
    let idleTimedOut = false;
    const armIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        idleTimedOut = true;
        reader.cancel().catch(() => {});
      }, 30_000);
    };
    body = new ReadableStream({
      async pull(controller) {
        armIdle();
        let next;
        try {
          next = await reader.read();
        } catch (e) {
          clearTimeout(idleTimer);
          if (idleTimedOut) {
            const err = new Error('Upstream read timed out');
            err.code = 'READ_TIMEOUT';
            controller.error(err);
          } else {
            controller.error(e);
          }
          return;
        }
        // reader.cancel() on timeout resolves read() with {done:true}, so the
        // timeout flag must be re-checked before the done branch — otherwise
        // a slow-drip segment closes cleanly and the truncated body gets
        // edge-cached below. Same pattern as readBytesOrPassthrough (:954).
        clearTimeout(idleTimer);
        if (idleTimedOut) {
          const err = new Error('Upstream read timed out');
          err.code = 'READ_TIMEOUT';
          controller.error(err);
          return;
        }
        if (next.done) {
          controller.close();
          return;
        }
        if (next.value && next.value.byteLength) controller.enqueue(next.value);
      },
      async cancel(reason) {
        clearTimeout(idleTimer);
        await reader.cancel(reason).catch(() => {});
      },
    });
  }
  const mediaResponse = new Response(body, {
    status: mediaStatus,
    headers: outHeaders,
  });
  // Edge-cache full 200 segments only when the upstream URL is stable:
  // providers that rotate expiring tokens in the query never hit again, so
  // an unconditional put just pays storage per segment. Playlists/subtitles
  // above keep their existing gating (own cacheKey + hasCues).
  const targetStable = !/(?:^|[?&])(?:exp|expires|expiry|expire|token|sig|signature|hmac|auth|key|session|ts|timestamp)=/i.test(parsed.search);
  if (cacheKey && mediaStatus === 200 && targetStable) {
    cachePut(ctx, edgeCache, cacheKey, mediaResponse.clone());
  }
  return mediaResponse;
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/proxyAnime') return handleProxyAnime(request, env, ctx);
    if (pathname === '/proxyMegavidHls') return handleProxyHls(request, env, ctx);
    if (pathname === '/health') return new Response('ok', { headers: corsHeaders(request) });
    return new Response('Not found', { status: 404, headers: corsHeaders(request) });
  },
};

export { handleProxyAnime, handleProxyHls, verifyFirebaseIdToken, fetchPublicHls };
