// Second Cinema resolver: direct vidnest endpoints used by the Framextv
// frontend's Vexa provider. Independent of the Framextv API so a contract
// change there still leaves a fallback that can return HLS.

import {
  base64UrlToBytes as base64UrlBytes,
  bytesToBase64Url,
  hasCustomHeaders,
  headerValue,
  httpsUrlValue as httpsRootUrl,
} from './helpers.js';

const VIDNEST_ORIGIN = 'https://promox.vidnest.fun';
const VIDNEST_KEY = 'K3p8vQ2mX9rL5wZ0fN7bG1sH4tJ6dC9_y8S3wM1nQ5pL2';
const VIDNEST_PROXY = 'https://api.framextv.tech/api/proxy';
const VIDNEST_PROXY_ORIGIN = 'https://framextv.app';
const VIDNEST_DIRECT_TIMEOUT_MS = 1800;
const VIDNEST_TIMEOUT_MS = 4500;
const VIDNEST_SOURCE_LIMIT = 4;
const VIDNEST_BATCH_SIZE = 3;
const VIDNEST_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const VIDNEST_PROVIDERS = [
  { key: 'filxer', slug: 'rogflix' },
  { key: 'sigma', slug: 'hollymoviehd' },
  { key: 'beta', slug: 'flixhq' },
  { key: 'gama', slug: 'vidzee' },
  { key: 'lamda', slug: 'ophim' },
  { key: 'delta', slug: 'allmovies' },
  { key: 'prime', slug: 'rpmvid' },
  { key: 'catflix', slug: 'yflix' },
  { key: 'ophim', slug: 'klikxxi' },
];

function vidnestNonce() {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
}

async function decryptVidnestPayload(text, key = VIDNEST_KEY) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('vidnest: empty response');
  let envelope;
  try {
    envelope = JSON.parse(raw);
  } catch {
    envelope = null;
  }
  if (!envelope || typeof envelope !== 'object') throw new Error('vidnest: invalid response');
  if (envelope.v !== 2 || typeof envelope.d !== 'string') {
    if (typeof envelope.url === 'string' || Array.isArray(envelope.sources) || Array.isArray(envelope.streams)) {
      return raw;
    }
    throw new Error('vidnest: not a secureDecrypt v2 envelope');
  }
  const nonce = typeof envelope.n === 'string' ? envelope.n : '';
  const bytes = base64UrlBytes(envelope.d);
  if (bytes.length < 28) throw new Error('vidnest: ciphertext too short');
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${nonce}|${key}`),
  );
  const aesKey = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: bytes.subarray(0, 12) },
    aesKey,
    bytes.subarray(12),
  );
  return new TextDecoder('utf-8').decode(plain);
}

function sourceHeaders(headers) {
  if (!headers || typeof headers !== 'object') return null;
  const referer = httpsRootUrl(headerValue(headers, 'Referer', 'referer'));
  const origin = httpsRootUrl(headerValue(headers, 'Origin', 'origin'));
  if (!referer || !origin) return null;
  if (origin.pathname !== '/' || origin.search || origin.hash) return null;
  return { Referer: referer.href, Origin: origin.origin };
}

function isBlockedStreamHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h) return true;
  return ['youtube.com', 'youtu.be', 'youtube-nocookie.com', 'vimeo.com', 'dailymotion.com', 'imdb.com'].some(
    (blocked) => h === blocked || h.endsWith(`.${blocked}`),
  );
}

function extractVidnestStreams(plainText) {
  let payload;
  try {
    payload = JSON.parse(plainText);
  } catch {
    return [];
  }
  if (!payload || typeof payload !== 'object') return [];
  const raw = [];
  const push = (item) => {
    if (!item || typeof item !== 'object' || typeof item.url !== 'string' || !item.url.trim()) return;
    raw.push({
      url: item.url.trim(),
      type: String(item.type || '').trim().toLowerCase(),
      headers: item.headers && typeof item.headers === 'object' ? item.headers : null,
    });
  };
  if (Array.isArray(payload.streams)) payload.streams.forEach(push);
  if (Array.isArray(payload.sources)) payload.sources.forEach(push);
  if (typeof payload.url === 'string') push(payload);
  return raw;
}

function vidnestCandidates(streams, limit = VIDNEST_SOURCE_LIMIT) {
  const out = [];
  const seen = new Set();
  for (const s of Array.isArray(streams) ? streams : []) {
    if (!s || typeof s.url !== 'string') continue;
    const type = String(s.type || '').toLowerCase();
    const rawUrl = s.url.trim();
    const absRaw = rawUrl.startsWith('/') ? `${VIDNEST_ORIGIN}${rawUrl}` : rawUrl;
    const u = httpsRootUrl(absRaw);
    if (!u || isBlockedStreamHost(u.hostname)) continue;
    const looksHls =
      type === 'hls' || /\.m3u8(\?|#|$)/i.test(u.pathname + u.search) || /master\.txt(\?|#|$)/i.test(u.pathname);
    if (!looksHls) continue;
    if (type === 'mp4' || type === 'dash') continue;
    let candidate;
    if (hasCustomHeaders(s.headers)) {
      const headers = sourceHeaders(s.headers);
      if (!headers) continue;
      candidate = { url: u.href, direct: true, headers };
    } else {
      candidate = { url: u.href, direct: false, headers: null };
    }
    const key = `${candidate.url}|${candidate.headers?.Referer || ''}|${candidate.headers?.Origin || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
    if (out.length >= limit) break;
  }
  return out;
}

async function fetchText(url, headers, timeoutMs, signal, gate) {
  if (gate) await gate(signal);
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers, signal: ctrl.signal });
    if (!res.ok) {
      try {
        await res.body?.cancel?.();
      } catch {}
      return { ok: false, status: res.status, text: '' };
    }
    return { ok: true, status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

async function fetchVidnestProvider(config, mediaType, tmdbId, season, ep, signal, gate) {
  const isTv = mediaType === 'tv';
  const path = isTv
    ? `/${config.slug}/tv/${encodeURIComponent(tmdbId)}/${season}/${ep}`
    : `/${config.slug}/movie/${encodeURIComponent(tmdbId)}`;
  const url = `${VIDNEST_ORIGIN}${path}?_n=${encodeURIComponent(vidnestNonce())}`;
  let text = '';
  let status = 0;
  let viaProxy = false;
  try {
    const direct = await fetchText(
      url,
      { Accept: 'application/json, text/plain, */*', 'User-Agent': VIDNEST_UA },
      VIDNEST_DIRECT_TIMEOUT_MS,
      signal,
      gate,
    );
    status = direct.status;
    if (direct.ok) text = direct.text;
  } catch (e) {
    if (signal?.aborted) throw new Error('vidnest: aborted');
    if (e?.message?.startsWith('cinema: subrequest')) throw e;
  }
  if (!text) {
    // Cloudflare Workers egress IPs are rate-limited by promox directly; the
    // Framextv proxy reaches it from a different address and returns the same
    // encrypted payload.
    const proxied =
      `${VIDNEST_PROXY}?url=${encodeURIComponent(url)}` +
      `&ref=${encodeURIComponent(`${VIDNEST_PROXY_ORIGIN}/`)}` +
      `&origin=${encodeURIComponent(VIDNEST_PROXY_ORIGIN)}`;
    const viaProxyRes = await fetchText(
      proxied,
      {
        Accept: 'application/json',
        'User-Agent': VIDNEST_UA,
        Origin: 'https://framextv.fun',
        Referer: 'https://framextv.fun/',
        'Sec-Fetch-Dest': 'empty',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Site': 'same-origin',
      },
      VIDNEST_TIMEOUT_MS,
      signal,
      gate,
    );
    if (!viaProxyRes.ok) throw new Error(`vidnest ${config.slug} ${viaProxyRes.status || status}`);
    text = viaProxyRes.text;
    viaProxy = true;
  }
  const plain = await decryptVidnestPayload(text);
  return { streams: extractVidnestStreams(plain), viaProxy };
}

async function resolveVidnest(mediaType, tmdbId, season, ep, signal, opts = {}) {
  const limit = opts.candidateLimit || VIDNEST_SOURCE_LIMIT;
  const gate = opts.gate;
  const local = new AbortController();
  const onAbort = () => local.abort();
  if (signal) {
    if (signal.aborted) local.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    let lastError = null;
    for (let i = 0; i < VIDNEST_PROVIDERS.length; i += VIDNEST_BATCH_SIZE) {
      if (local.signal.aborted) throw new Error('vidnest: aborted');
      const batch = VIDNEST_PROVIDERS.slice(i, i + VIDNEST_BATCH_SIZE);
      try {
        return await Promise.any(
          batch.map(async (config) => {
            const { streams, viaProxy } = await fetchVidnestProvider(
              config,
              mediaType,
              tmdbId,
              season,
              ep,
              local.signal,
              gate,
            );
            const rawCandidates = vidnestCandidates(streams, limit);
            if (!rawCandidates.length) throw new Error(`vidnest ${config.key}: no hls source`);
            const candidates = viaProxy
              ? rawCandidates.map((candidate) => {
                  const params = new URLSearchParams({ url: candidate.url });
                  if (candidate.headers?.Referer) params.set('ref', candidate.headers.Referer);
                  if (candidate.headers?.Origin) params.set('origin', candidate.headers.Origin);
                  return { url: `${VIDNEST_PROXY}?${params.toString()}`, direct: false, headers: null };
                })
              : rawCandidates;
            return {
              key: 'vidnest',
              provider: viaProxy ? 'framextv' : 'vidnest',
              candidates,
              subtitles: [],
              baseOrigin: VIDNEST_ORIGIN,
            };
          }),
        );
      } catch (e) {
        lastError = e;
        if (signal?.aborted) throw new Error('vidnest: aborted');
        const budgetErr = Array.isArray(e?.errors)
          ? e.errors.find((err) => err?.message?.startsWith('cinema: subrequest'))
          : null;
        if (budgetErr) throw budgetErr;
      }
    }
    throw lastError || new Error('vidnest: no playable source');
  } catch (e) {
    if (signal?.aborted) throw new Error('vidnest: aborted');
    if (e?.message?.startsWith('cinema: subrequest')) throw e;
    const budgetErr = Array.isArray(e?.errors)
      ? e.errors.find((err) => err?.message?.startsWith('cinema: subrequest'))
      : null;
    if (budgetErr) throw budgetErr;
    throw new Error('vidnest: no playable source', { cause: e });
  } finally {
    local.abort();
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

export {
  VIDNEST_ORIGIN,
  VIDNEST_KEY,
  VIDNEST_PROXY,
  VIDNEST_PROVIDERS,
  VIDNEST_SOURCE_LIMIT,
  vidnestNonce,
  decryptVidnestPayload,
  extractVidnestStreams,
  vidnestCandidates,
  resolveVidnest,
};
