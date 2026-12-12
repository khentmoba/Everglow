'use strict';

const net = require('net');
const http = require('node:http');
const https = require('node:https');
const dns = require('dns').promises;
const { trustedProfileUsername } = require('./auth_core.js');

const _httpAgent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const _httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64 });

const _verifiedTokenCache = new Map();
const VERIFIED_TOKEN_CACHE_MAX = 256;
const VERIFIED_TOKEN_CACHE_TTL_MS = 45_000;

const APP_VERSION = '6.4.0+1';

let _admin;
function getAdmin() {
  if (!_admin) {
    const { getAdminCompat } = require('./admin_compat.js');
    _admin = getAdminCompat();
  }
  return _admin;
}

function getDb() {
  return getAdmin().firestore();
}

function pruneTtlMap(map, max, now) {
  if (map.size < max) return;
  for (const [k, v] of map) {
    if (now >= v.expiresAt) map.delete(k);
  }
  if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

async function verifyProfileToken(idToken, res) {
  try {
    const now = Date.now();
    const cached = _verifiedTokenCache.get(idToken);
    if (cached && now < cached.expiresAt) {
      return cached.decoded;
    }
    if (cached) _verifiedTokenCache.delete(idToken);

    const decoded = await getAdmin().auth().verifyIdToken(idToken, true);
    if (decoded.firebase?.sign_in_provider === 'anonymous') {
      res.status(401).json({ error: 'A signed-in profile is required' });
      return null;
    }
    if (!trustedProfileUsername(decoded)) {
      res.status(403).json({ error: 'An approved profile is required — please log in with your passcode' });
      return null;
    }
    if (typeof decoded.exp === 'number' && decoded.exp * 1000 > now) {
      const expiresAt = Math.min(now + VERIFIED_TOKEN_CACHE_TTL_MS, decoded.exp * 1000);
      pruneTtlMap(_verifiedTokenCache, VERIFIED_TOKEN_CACHE_MAX, now);
      _verifiedTokenCache.set(idToken, { decoded, expiresAt });
    }
    return decoded;
  } catch (e) {
    console.warn('Auth verification failed:', e.message);
    res.status(401).json({ error: 'Invalid or expired auth token' });
    return null;
  }
}

async function requireAuth(req, res) {
  const header = req.get('Authorization') || req.headers.authorization || '';
  const idToken = String(header).replace(/^Bearer\s+/i, '').trim();
  if (!idToken) {
    res.status(401).json({ error: 'Authentication required' });
    return null;
  }
  return verifyProfileToken(idToken, res);
}

/**
 * Media proxies serve both fetch() callers (Authorization header) and <img>
 * tag callers (cannot set headers). Accept the ID token from the header, or
 * from the `?t=` query param the client appends to image URLs (tokens only
 * live an hour; never log them). Both paths require a trusted profile.
 */
async function authorizeMediaRequest(req, res) {
  const header = req.get('Authorization') || req.headers.authorization || '';
  const headerToken = String(header).replace(/^Bearer\s+/i, '').trim();
  if (headerToken) return verifyProfileToken(headerToken, res);
  const queryToken = typeof req.query?.t === 'string' ? req.query.t.trim() : '';
  if (queryToken) return verifyProfileToken(queryToken, res);
  res.status(401).json({ error: 'Authentication required' });
  return null;
}

const nonPublicIps = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10],
  ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 3],
]) nonPublicIps.addSubnet(address, prefix, 'ipv4');
const publicIpv6 = new net.BlockList();
publicIpv6.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
]) nonPublicIps.addSubnet(address, prefix, 'ipv6');

function isPrivateIpv4(ip) {
  return !net.isIPv4(ip) || nonPublicIps.check(ip, 'ipv4');
}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return isPrivateIpv4(ip);
  if (!net.isIPv6(ip)) return true;
  return !publicIpv6.check(ip, 'ipv6') || nonPublicIps.check(ip, 'ipv6');
}

const _dnsCache = new Map();
const DNS_CACHE_TTL_MS = 60_000;
const DNS_CACHE_MAX = 256;
const _origDnsLookup = dns.lookup;

async function lookupPublicDnsRecords(hostname) {
  const key = String(hostname || '').toLowerCase();
  const useCache = dns.lookup === _origDnsLookup;
  const now = Date.now();
  if (useCache) {
    const cached = _dnsCache.get(key);
    if (cached && now < cached.expiresAt) {
      return cached.records;
    }
  }
  const records = await dns.lookup(key, { all: true });
  if (!records.length || records.some(({ address }) => isPrivateIp(address))) {
    if (useCache) _dnsCache.delete(key);
    return null;
  }
  if (useCache) {
    pruneTtlMap(_dnsCache, DNS_CACHE_MAX, now);
    _dnsCache.set(key, { records, expiresAt: now + DNS_CACHE_TTL_MS });
  }
  return records;
}

async function fetchPublicUrl(target, { method = 'GET', headers, signal, httpsOnly = false, isAllowedUrl } = {}) {
  const { Readable } = require('node:stream');
  const upperMethod = String(method || 'GET').toUpperCase();
  if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
    throw new Error('Only GET and HEAD methods are allowed');
  }
  const reqHeaders = headers ? { ...headers } : {};
  let url = new URL(target);
  for (let hop = 0; hop <= 5; hop++) {
    const allowedProtocol = httpsOnly
      ? url.protocol === 'https:'
      : ['http:', 'https:'].includes(url.protocol);
    if (!allowedProtocol || url.username || url.password) {
      throw new Error(
        httpsOnly
          ? 'Only credential-free https urls are allowed'
          : 'Only credential-free http(s) urls are allowed',
      );
    }
    if (url.hostname === '' || url.port && !/^\d+$/.test(url.port)) {
      throw new Error('Invalid URL');
    }
    if (typeof isAllowedUrl === 'function' && !isAllowedUrl(url)) {
      throw new Error('Host not allowed');
    }
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const records = net.isIP(hostname)
      ? (isPrivateIp(hostname) ? null : [{ address: hostname, family: net.isIP(hostname) }])
      : await lookupPublicDnsRecords(hostname);
    if (!records || !records.length) {
      throw new Error('Host not allowed');
    }
    const transport = url.protocol === 'https:' ? https : http;
    const incoming = await new Promise((resolve, reject) => {
      const request = transport.request(url, {
        method: upperMethod,
        headers: reqHeaders, signal,
        agent: url.protocol === 'https:' ? _httpsAgent : _httpAgent,
        lookup: (_host, options, callback) => {
          callback(null, options.all ? records : records[0].address, records[0].family);
        },
      }, resolve);
      request.on('error', reject);
      request.end();
    });
    if ([301, 302, 303, 307, 308].includes(incoming.statusCode)) {
      incoming.destroy();
      if (!incoming.headers.location || hop === 5) throw new Error('Invalid or excessive redirects');
      const nextUrl = new URL(incoming.headers.location, url);
      if (nextUrl.origin !== url.origin) {
        for (const key of Object.keys(reqHeaders)) {
          const lower = key.toLowerCase();
          if (lower === 'referer' || lower === 'cookie' || lower === 'authorization') {
            delete reqHeaders[key];
          }
        }
      }
      url = nextUrl;
      continue;
    }
    return {
      ok: incoming.statusCode >= 200 && incoming.statusCode < 300,
      status: incoming.statusCode,
      url: url.toString(),
      headers: new Headers(Object.entries(incoming.headers).map(([key, value]) => [key, String(value)])),
      body: Readable.toWeb(incoming),
    };
  }
}

// Bounds only time-to-headers: callers clear the timer once fetch resolves,
// so a slow body no longer shares the budget (AbortSignal.timeout spans the
// body stream, and aborting it truncates a slow-drip image/catalog read).
function ttfbSignal(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Upstream timeout')), ms);
  if (typeof timer.unref === 'function') timer.unref();
  return {
    signal: controller.signal,
    clear() {
      clearTimeout(timer);
    },
  };
}

async function readLimitedText(body, maxBytes = 4 * 1024 * 1024, idleTimeoutMs = 15000) {
  if (!body) return '';
  if (typeof body.getReader !== 'function') {
    // No reader: bound bytes incrementally instead of buffering the whole
    // body before the size check (latent OOM on a huge upstream body).
    const streamReader = (typeof body === 'object' && body !== null && typeof body.pipe === 'function')
      ? null
      : new Response(body).body?.getReader?.();
    if (streamReader) {
      const chunks = [];
      let total = 0;
      let timedOut = false;
      const deadline = setTimeout(() => {
        timedOut = true;
        streamReader.cancel().catch(() => {});
      }, idleTimeoutMs);
      if (typeof deadline.unref === 'function') deadline.unref();
      try {
        while (true) {
          const { done, value } = await streamReader.read();
          if (done) break;
          if (timedOut) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            await streamReader.cancel().catch(() => {});
            throw new Error('Upstream response exceeded size limit');
          }
          chunks.push(Buffer.from(value));
        }
      } finally {
        clearTimeout(deadline);
        try { streamReader.releaseLock(); } catch (_) {}
      }
      if (timedOut) throw new Error('Upstream body idle timeout');
      return Buffer.concat(chunks, total).toString('utf8');
    }
    const text = await new Promise((resolve, reject) => {
      let settled = false;
      const fail = (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      const timer = setTimeout(() => {
        body.cancel?.().catch(() => {});
        fail(new Error('Upstream body idle timeout'));
      }, idleTimeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      new Response(body)
        .text()
        .then(
          (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
          },
          (error) => {
            clearTimeout(timer);
            fail(error);
          },
        );
    });
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('Upstream response exceeded size limit');
    }
    return text;
  }
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Upstream body idle timeout')), idleTimeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
        reader.read().then(
          (result) => {
            clearTimeout(timer);
            resolve(result);
          },
          (error) => {
            clearTimeout(timer);
            reject(error);
          },
        );
      });
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error('Upstream response exceeded size limit');
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    try { reader.releaseLock(); } catch (_) {}
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

function isAllowedBookTextUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  const allowed =
    host === 'gutenberg.org' ||
    host.endsWith('.gutenberg.org') ||
    host === 'archive.org' ||
    host.endsWith('.archive.org');
  return allowed;
}

async function getVerifiedUsername(decoded) {
  return trustedProfileUsername(decoded);
}

const _externalCache = new Map();
const _EXTERNAL_CACHE_TTLS = {
  tmdb: 10 * 60 * 1000,
  lastfm: 5 * 60 * 1000,
  weather: 15 * 60 * 1000,
  books: 30 * 60 * 1000,
  anime: 10 * 60 * 1000,
  trending: 10 * 60 * 1000,
  web_search: 15 * 60 * 1000,
  web_search_long: 60 * 60 * 1000,
  web_page: 30 * 60 * 1000,
};
const EXTERNAL_CACHE_MAX_ENTRIES = 200;
const EXTERNAL_CACHE_MAX_BYTES = 32 * 1024 * 1024;
let _externalCacheBytes = 0;

function _externalCacheEntryBytes(data) {
  if (typeof data === 'string') return Buffer.byteLength(data, 'utf8');
  if (Buffer.isBuffer(data)) return data.length;
  if (data && typeof data === 'object' && typeof data.body === 'string') {
    return Buffer.byteLength(data.body, 'utf8');
  }
  try {
    return Buffer.byteLength(JSON.stringify(data) || '', 'utf8');
  } catch (_) {
    return 0;
  }
}

function _getExternalCache(key, ttlMs) {
  const entry = _externalCache.get(key);
  if (!entry) return null;
  if ((Date.now() - entry.ts) > ttlMs) {
    _externalCache.delete(key);
    _externalCacheBytes = Math.max(0, _externalCacheBytes - (entry.bytes || 0));
    return null;
  }
  _externalCache.delete(key);
  _externalCache.set(key, entry);
  return entry.data;
}
function _setExternalCache(key, data) {
  const prev = _externalCache.get(key);
  if (prev) {
    _externalCache.delete(key);
    _externalCacheBytes = Math.max(0, _externalCacheBytes - (prev.bytes || 0));
  }
  const bytes = _externalCacheEntryBytes(data);
  if (bytes > EXTERNAL_CACHE_MAX_BYTES) return;
  _externalCache.set(key, { data, ts: Date.now(), bytes });
  _externalCacheBytes += bytes;
  while (
    _externalCache.size > EXTERNAL_CACHE_MAX_ENTRIES ||
    _externalCacheBytes > EXTERNAL_CACHE_MAX_BYTES
  ) {
    const oldest = _externalCache.keys().next().value;
    if (oldest === undefined) break;
    const evicted = _externalCache.get(oldest);
    _externalCache.delete(oldest);
    if (evicted) _externalCacheBytes = Math.max(0, _externalCacheBytes - (evicted.bytes || 0));
  }
}

const _rateBuckets = new Map();
const RATE_LIMIT_MAX_BUCKETS = 2000;
const RATE_LIMIT_PRUNE = 200;

function _pruneRateBuckets(now) {
  for (const [k, b] of _rateBuckets) {
    if ((now - b.start) >= b.windowMs) _rateBuckets.delete(k);
  }
  if (_rateBuckets.size <= RATE_LIMIT_MAX_BUCKETS) return;
  const keys = _rateBuckets.keys();
  for (let i = 0; i < RATE_LIMIT_PRUNE; i++) {
    const k = keys.next().value;
    if (k === undefined) break;
    _rateBuckets.delete(k);
  }
}

function rateLimitHit(key, limit, windowMs, now = Date.now()) {
  let bucket = _rateBuckets.get(key);
  if (!bucket || (now - bucket.start) >= windowMs) {
    bucket = { start: now, windowMs, count: 0 };
    _rateBuckets.delete(key);
    _rateBuckets.set(key, bucket);
    if (_rateBuckets.size > RATE_LIMIT_MAX_BUCKETS) _pruneRateBuckets(now);
  }
  bucket.count += 1;
  return bucket.count > limit;
}

function clientIp(req) {
  const fwd = String(req.get('X-Forwarded-For') || req.headers['x-forwarded-for'] || '');
  const hops = fwd.split(',').map((hop) => hop.trim()).filter(Boolean);
  const host = String(req.get('Host') || req.headers.host || '').toLowerCase();
  const directCloudFn =
    host.endsWith('.cloudfunctions.net') || host.endsWith('.a.run.app');
  const client = directCloudFn
    ? (hops.at(-1) || req.ip)
    : (hops.length >= 2 ? hops.at(-2) : req.ip);
  if (net.isIP(client || '')) return client;
  return net.isIP(req.ip || '') ? req.ip : 'unknown';
}

function enforceRateLimit(req, res, { endpoint, limit, windowMs, uid = '' }) {
  const key = uid ? `${endpoint}:u:${uid}` : `${endpoint}:ip:${clientIp(req)}`;
  if (rateLimitHit(key, limit, windowMs)) {
    res.set('Retry-After', String(Math.max(1, Math.ceil(windowMs / 1000))));
    res.status(429).json({ error: 'Too many requests — please slow down.' });
    return true;
  }
  return false;
}

const PHT_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * The calendar day the couple lives in. Manila has no DST, so the offset is
 * constant; a UTC day would change over at 8 AM for Clair.
 */
function phtDayKey(date = new Date()) {
  return new Date(date.getTime() + PHT_OFFSET_MS).toISOString().slice(0, 10);
}

function _todayDayKey(now = new Date()) {
  return phtDayKey(now);
}

const _dailyCapFailureStreaks = new Map();
const DAILY_CAP_FAILURE_LIMIT = 5;
const DAILY_CAP_STREAK_MAX_KEYS = 256;

async function checkDailyCap(uid, endpoint, dailyLimit) {
  const day = _todayDayKey();
  try {
    const database = getDb();
    const ref = database.collection('api_usage').doc(uid).collection('days').doc(day);
    const result = await database.runTransaction(async (transaction) => {
      const snap = await transaction.get(ref);
      const previousCount = Number(snap.data()?.[endpoint] || 0);
      const count = previousCount + 1;
      transaction.set(ref, {
        [endpoint]: count,
        updatedAt: getAdmin().firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      return { allowed: count <= dailyLimit, count };
    });
    _dailyCapFailureStreaks.delete(`${uid}:${endpoint}`);
    return result;
  } catch (e) {
    const key = `${uid}:${endpoint}`;
    const streak = (_dailyCapFailureStreaks.get(key) || 0) + 1;
    if (_dailyCapFailureStreaks.size < DAILY_CAP_STREAK_MAX_KEYS || _dailyCapFailureStreaks.has(key)) {
      _dailyCapFailureStreaks.set(key, streak);
    }
    if (streak >= DAILY_CAP_FAILURE_LIMIT) {
      console.error(`[usage] daily cap circuit breaker open after ${streak} consecutive failures; denying ${endpoint}:`, e.message);
      return { allowed: false, count: 0 };
    }
    console.warn('[usage] daily cap check failed (fail-open):', e.message);
    return { allowed: true, count: 0 };
  }
}

function allowedCorsOrigin(req) {
  const origin = String(req?.get?.('Origin') || req?.headers?.origin || '').trim();
  if (!origin) return 'https://everglow-1c6db.web.app';
  if (
    origin === 'https://everglow-1c6db.web.app' ||
    origin === 'https://everglow-1c6db.firebaseapp.com' ||
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)
  ) {
    return origin;
  }
  return 'https://everglow-1c6db.web.app';
}

function applyCors(req, res, methods, headers = 'Content-Type, Authorization') {
  res.set('Access-Control-Allow-Origin', allowedCorsOrigin(req));
  res.set('Vary', 'Origin');
  res.set('Access-Control-Allow-Methods', methods);
  res.set('Access-Control-Allow-Headers', headers);
  res.set('Access-Control-Max-Age', '86400');
}

function isSafeDocId(id) {
  if (typeof id !== 'string' || id.length === 0 || id.length > 128) return false;
  if (id === '.' || id === '..' || id.includes('/') || /^__.*__$/.test(id)) return false;
  for (let i = 0; i < id.length; i++) {
    const code = id.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

function isAbortError(error) {
  return error?.name === 'TimeoutError' || error?.name === 'AbortError';
}

async function readJsonOrAbort(resp) {
  try {
    return await resp.json();
  } catch (error) {
    if (isAbortError(error)) return null;
    throw error;
  }
}

// Bounded JSON read for tool/search callers: byte cap + idle deadline via
// readLimitedText, so a slow-but-valid body completes instead of being
// discarded by a body-spanning AbortSignal.timeout, and an oversized body
// never buffers whole. Null on abort/timeout/size failure, matching
// readJsonOrAbort; a malformed-JSON SyntaxError still throws (parse errors
// are a caller-visible bug, not upstream slowness).
async function readBoundedJson(resp, maxBytes = 2 * 1024 * 1024) {
  // No readable body stream (e.g. a stubbed fetch response whose payload is
  // only reachable via resp.json(), or a null-body 204): fall back to
  // resp.json(), matching readJsonOrAbort. Real fetch responses always
  // carry a web ReadableStream body and take the bounded path.
  if (!resp.body || typeof resp.body.getReader !== 'function') {
    return readJsonOrAbort(resp);
  }
  try {
    return JSON.parse(await readLimitedText(resp.body, maxBytes));
  } catch (error) {
    if (isAbortError(error) || /idle timeout|size limit/i.test(String(error?.message || error))) return null;
    throw error;
  }
}

/**
 * Fetch + JSON with split budgets: `timeoutMs` bounds time-to-headers
 * (ttfbSignal, cleared once fetch resolves), and the body read is bounded
 * by byte cap + idle deadline (readBoundedJson), so a slow-but-progressing
 * body completes instead of being discarded by a body-spanning
 * AbortSignal.timeout. Callers pass `timeoutMs` in options (or a timeout
 * fragment merged from it); a pre-built `signal` in options is honored as
 * an additional bound. For tool/search handlers whose contract is
 * `{ error: string }`, resolve that shape on abort or slow-body failure
 * instead of throwing a raw TimeoutError into the chat turn.
 */
async function fetchModelJson(url, options, failMessage) {
  const opts = options || {};
  const { timeoutMs, ...rest } = opts;
  const ttfb = timeoutMs != null ? ttfbSignal(timeoutMs) : null;
  if (ttfb && !rest.signal) rest.signal = ttfb.signal;
  let resp;
  try {
    resp = await fetch(url, rest);
  } catch (_) {
    if (ttfb) ttfb.clear();
    return { error: failMessage };
  }
  if (ttfb) ttfb.clear();
  if (!resp.ok) {
    await resp.body?.cancel?.().catch(() => {});
    return { error: `${failMessage} (HTTP ${resp.status})` };
  }
  let data;
  try {
    data = await readBoundedJson(resp);
  } catch (_) {
    return { error: failMessage };
  }
  if (data == null) return { error: failMessage };
  return data;
}

async function readTextOrAbort(resp) {
  try {
    return await resp.text();
  } catch (error) {
    if (isAbortError(error)) return '';
    throw error;
  }
}

const COUPLE_USERS = new Set(['khentsgdz', 'clairjassen']);

function createRouteHandler(spec, handler) {
  const {
    methods = ['GET'],
    corsHeaders = 'Content-Type, Authorization',
    headers = null,
    rateLimit = null,
    auth = 'none',
    cache = null,
    varyAuth = false,
    adminError = 'Admin access required',
    coupleError = 'Couple-only',
  } = spec || {};
  const allowed = Array.isArray(methods) ? methods : [methods];
  const corsMethods = [...new Set([...allowed, 'OPTIONS'])].join(', ');

  return async (req, res) => {
    applyCors(req, res, corsMethods, corsHeaders);
    if (cache) res.set('Cache-Control', cache);
    if (varyAuth) res.set('Vary', 'Origin, Authorization');
    if (headers) {
      for (const [k, v] of Object.entries(headers)) res.set(k, v);
    }

    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }

    if (!allowed.includes(req.method)) {
      res.status(405).json({ error: `Only ${allowed.join('/')} is accepted` });
      return;
    }

    if (rateLimit && !rateLimit.byUid && module.exports.enforceRateLimit(req, res, rateLimit)) return;

    let authContext = null;
    let username = null;
    if (auth === 'media') {
      authContext = await module.exports.authorizeMediaRequest(req, res);
      if (!authContext) return;
    } else if (auth === 'auth' || auth === 'admin' || auth === 'couple') {
      authContext = await module.exports.requireAuth(req, res);
      if (!authContext) return;
      if (auth === 'admin' || auth === 'couple') {
        try {
          username = await module.exports.getVerifiedUsername(authContext);
        } catch (e) {
          console.warn(`[httpRoute:${rateLimit?.endpoint || 'handler'}] user lookup failed:`, e?.message || e);
          username = '';
        }
        if (auth === 'admin' && username !== 'khentsgdz') {
          res.status(403).json({ error: adminError });
          return;
        }
        if (auth === 'couple' && !COUPLE_USERS.has(username)) {
          res.status(403).json({ error: coupleError });
          return;
        }
      }
    }

    if (rateLimit && rateLimit.byUid) {
      if (module.exports.enforceRateLimit(req, res, { ...rateLimit, uid: authContext.uid })) return;
    }

    try {
      await handler(req, res, { auth: authContext, username });
    } catch (e) {
      if (res.headersSent || res.destroyed) {
        if (!res.destroyed && typeof res.destroy === 'function') res.destroy(e);
        return;
      }
      console.error(`[httpRoute:${rateLimit?.endpoint || 'handler'}]`, e?.message || e);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

function httpRoute(spec, handler) {
  const { maxInstances = 30, runWith = {} } = spec || {};
  return cappedHttps(maxInstances, createRouteHandler(spec, handler), runWith);
}

function cappedHttps(maxInstances, handler, opts = {}) {
  const functions = require('firebase-functions/v1');
  return functions.runWith({ maxInstances, ...opts }).https.onRequest(handler);
}

module.exports = {
  APP_VERSION,
  getAdmin,
  getDb,
  cappedHttps,
  createRouteHandler,
  httpRoute,
  allowedCorsOrigin,
  applyCors,
  requireAuth,
  authorizeMediaRequest,
  rateLimitHit,
  enforceRateLimit,
  clientIp,
  checkDailyCap,
  phtDayKey,
  _todayDayKey,
  getVerifiedUsername,
  isPrivateIpv4,
  isPrivateIp,
  fetchPublicUrl,
  ttfbSignal,
  readLimitedText,
  readJsonOrAbort,
  readBoundedJson,
  readTextOrAbort,
  fetchModelJson,
  isAllowedBookTextUrl,
  isSafeDocId,
  _getExternalCache,
  _setExternalCache,
  _EXTERNAL_CACHE_TTLS,
};
