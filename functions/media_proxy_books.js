'use strict';

const common = require('./common.js');
const { httpRoute, isAllowedBookTextUrl } = common;
const { safeUrlPath } = require('./media_proxy_core.js');
const { readWithIdle } = require('./stream_media_body.js');
const { MAX_BOOK_TEXT_BYTES, bindVaultKey, readBookFromVault, saveBookToVault } = require('./book_vault.js');

const MAX_URLS = 10;
const MAX_TEXT_CHUNK_CHARS = 2 * 1024 * 1024;
const MAX_EPUB_BYTES = 7 * 1024 * 1024;
const OVERALL_BUDGET_MS = 40_000;

function sendBookText(res, text, usedUrl, offset, extra = {}) {
  const start = Number.isInteger(offset) && offset > 0 ? offset : 0;
  const chunk = text.slice(start, start + MAX_TEXT_CHUNK_CHARS);
  const nextOffset = start + chunk.length;
  res.json({
    text: chunk,
    usedUrl,
    attempted: extra.attempted || [],
    ...(extra.vault ? { vault: true } : {}),
    ...(extra.stored ? { stored: true } : {}),
    ...(nextOffset < text.length ? { nextOffset, length: text.length } : {}),
  });
}

async function readStreamCapped(body, maxBytes, idleTimeoutMs = 15000) {
  if (!body || typeof body.getReader !== 'function') return null;
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      // Idle deadline re-armed per chunk: a slow-dripping but valid download
      // must not be aborted mid-body by the headers timer, while a stalled
      // body still fails fast instead of hanging (mirrors common.readLimitedText).
      const { value, done } = await readWithIdle(reader, idleTimeoutMs);
      if (done) break;
      if (!value) continue;
      total += value.length;
      if (total > maxBytes) return null;
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function createBookProxy({
  endpoint, headers, accept, timeoutMs, handleResponse, failField, failLabel, useVault = false,
}) {
  return httpRoute(
    {
      maxInstances: 10,
      methods: ['POST'],
      headers,
      cache: 'private, no-store',
      varyAuth: true,
      auth: 'auth',
      rateLimit: { endpoint, limit: 30, windowMs: 60000, byUid: true },
    },
    async (req, res) => {
      const { urls } = req.body && typeof req.body === 'object' ? req.body : {};
      if (!Array.isArray(urls) || urls.length === 0) {
        res.status(400).json({ error: 'Provide a non-empty urls array' });
        return;
      }

      const candidates = urls.slice(0, MAX_URLS);
      const offset = Number.isInteger(req.body?.offset) && req.body.offset > 0 ? req.body.offset : 0;
      const allowedCandidates = candidates.filter((url) => typeof url === 'string' && isAllowedBookTextUrl(url));
      const vaultKey = useVault
        ? bindVaultKey(typeof req.body?.key === 'string' ? req.body.key.trim().slice(0, 300) : '', allowedCandidates)
        : '';
      const deadline = Date.now() + OVERALL_BUDGET_MS;
      if (useVault) {
        const stored = await readBookFromVault(allowedCandidates, vaultKey);
        if (stored) {
          sendBookText(res, stored.text, stored.usedUrl, offset, { vault: true });
          return;
        }
      }
      for (let i = 0; i < candidates.length; i++) {
        const remaining = deadline - Date.now();
        if (remaining <= 1000) break;
        const url = candidates[i];
        if (typeof url !== 'string' || !isAllowedBookTextUrl(url)) {
          console.warn(`${endpoint} rejected URL ${safeUrlPath(url)}`);
          continue;
        }
        const controller = new AbortController();
        // Bounds time-to-headers only: clear as soon as fetch resolves so a
        // slow-but-valid body is governed by the per-chunk idle deadline in
        // readStreamCapped instead of being aborted mid-body by this timer.
        // (The 40s budget is only checked between candidates below; a single
        // slow body is bounded by the idle deadline + platform timeout.)
        const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, remaining));
        try {
          const response = await common.fetchPublicUrl(url, {
            headers: { 'Accept': accept },
            signal: controller.signal,
            httpsOnly: true,
            isAllowedUrl: (u) => isAllowedBookTextUrl(u.toString()),
          });
          clearTimeout(timer);
          if (await handleResponse(req, res, response, url, candidates.slice(0, i + 1), { vaultKey, offset })) return;
        } catch (e) {
          console.warn(`${endpoint} attempt ${i} failed (${safeUrlPath(url)}):`, e.message);
        } finally {
          clearTimeout(timer);
        }
      }

      res.json({
        [failField]: '',
        usedUrl: '',
        attempted: candidates,
        error: `Tried ${candidates.length} source(s); none responded with ${failLabel}.`,
      });
    },
  );
}

const proxyBookText = createBookProxy({
  endpoint: 'proxyBookText',
  accept: 'text/plain',
  timeoutMs: 12000,
  failField: 'text',
  failLabel: 'readable text',
  useVault: true,
  async handleResponse(_req, res, response, url, attempted, { vaultKey, offset } = {}) {
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok || !contentType.toLowerCase().includes('text/plain')) {
      await response.body?.cancel().catch(() => {});
      return false;
    }
    const buf = await readStreamCapped(response.body, MAX_BOOK_TEXT_BYTES);
    if (!buf) return false;
    const text = buf.toString('utf8');
    const trimmedStart = text.trimStart().toLowerCase();
    const looksLikeHtml =
      trimmedStart.startsWith('<!doctype') ||
      trimmedStart.startsWith('<html') ||
      (trimmedStart.startsWith('<') && text.trim().length < 4096);
    if (text.trim().length > 0 && !looksLikeHtml) {
      const stored = await saveBookToVault(vaultKey, url, text);
      sendBookText(res, text, url, offset, { attempted, ...(stored ? { stored: true } : {}) });
      return true;
    }
    return false;
  },
});

const proxyBookFile = createBookProxy({
  endpoint: 'proxyBookFile',
  headers: { 'Access-Control-Expose-Headers': 'X-Book-Source' },
  accept: 'application/epub+zip, application/octet-stream, */*',
  timeoutMs: 20000,
  failField: 'base64',
  failLabel: 'a readable EPUB',
  async handleResponse(req, res, response, url, attempted) {
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return false;
    }
    const contentType = (response.headers.get('content-type') || '').toLowerCase();
    const looksEpub =
      contentType.includes('epub') ||
      contentType.includes('octet-stream') ||
      contentType.includes('zip') ||
      new URL(url).pathname.toLowerCase().endsWith('.epub');
    if (!looksEpub) {
      await response.body?.cancel().catch(() => {});
      return false;
    }
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > MAX_EPUB_BYTES) {
      console.warn(`proxyBookFile skipped oversize file ${safeUrlPath(url)} (${declared} bytes)`);
      await response.body?.cancel().catch(() => {});
      return false;
    }
    const buf = await readStreamCapped(response.body, MAX_EPUB_BYTES);
    if (!buf || buf.length === 0 || buf.length > MAX_EPUB_BYTES) return false;
    if (buf[0] !== 0x50 || buf[1] !== 0x4b) return false;
    if (String(req.get('Accept') || '').includes('application/epub+zip')) {
      res.set('Content-Type', 'application/epub+zip');
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Content-Security-Policy', "default-src 'none'; sandbox");
      res.set('X-Book-Source', encodeURIComponent(url));
      res.send(buf);
    } else {
      res.json({ base64: buf.toString('base64'), usedUrl: url, attempted });
    }
    return true;
  },
});

module.exports = { proxyBookText, proxyBookFile };
