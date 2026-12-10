'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');

const { _getExternalCache, _setExternalCache, readLimitedText, ttfbSignal } = require('./common.js');
const { resolveRasterImageStream, streamMediaBody } = require('./stream_media_body.js');

test('ttfbSignal bounds headers only; body read survives past the budget', async () => {
  const server = http.createServer(async (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"ok":');
    await new Promise((resolve) => setTimeout(resolve, 350));
    res.write('true}');
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const ttfb = ttfbSignal(150);
    const resp = await fetch(`http://127.0.0.1:${port}/`, { signal: ttfb.signal });
    ttfb.clear();
    const body = await readLimitedText(resp.body, 1024 * 1024);
    assert.equal(body, '{"ok":true}');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('readLimitedText rejects on idle body stall', async () => {
  const server = http.createServer(async (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.write('partial');
    await new Promise((resolve) => setTimeout(resolve, 600));
    res.end(' rest');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/`);
    await assert.rejects(() => readLimitedText(resp.body, 1024 * 1024, 200), /idle timeout/);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('_setExternalCache bounds retained bytes', () => {
  const big = 'x'.repeat(2 * 1024 * 1024);
  for (let i = 0; i < 20; i++) _setExternalCache(`audit:big:${i}`, { body: big });
  let retained = 0;
  for (let i = 0; i < 20; i++) {
    const hit = _getExternalCache(`audit:big:${i}`, 60 * 1000);
    if (hit) retained += Buffer.byteLength(hit.body, 'utf8');
  }
  assert.ok(retained <= 32 * 1024 * 1024, `retained ${retained} bytes exceeds the 32MB ceiling`);
  assert.ok(retained > 0, 'newest entries must survive eviction');
});

test('media proxies use ttfbSignal instead of total-deadline timeouts', () => {
  const files = [
    'media_proxy_gallery.js',
    'media_proxy_anime.js',
    'media_proxy_music.js',
    'media_proxy_manga.js',
    'media_proxy_html.js',
    'media_proxy_catalog.js',
  ];
  for (const file of files) {
    const src = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert.match(src, /ttfbSignal\(/, `${file} must use ttfbSignal`);
    assert.doesNotMatch(src, /AbortSignal\.timeout\(/, `${file} must not pass a total deadline to the body stream`);
  }
});

test('raster sniff rejects a stalled generic body instead of hanging', async () => {
  let cancelled = false;
  const hangingBody = {
    getReader: () => ({
      read: () => new Promise(() => {}),
      cancel: async () => {
        cancelled = true;
      },
      releaseLock: () => {},
    }),
  };
  const upstream = {
    headers: { get: () => 'application/octet-stream' },
    body: hangingBody,
  };
  const originalSetTimeout = global.setTimeout;
  global.setTimeout = (fn, ms, ...args) => originalSetTimeout(fn, 50, ...args);
  try {
    await assert.rejects(() => resolveRasterImageStream(upstream), /idle timeout/);
  } finally {
    global.setTimeout = originalSetTimeout;
  }
  assert.equal(cancelled, true);
});

test('pull stall cancels the upstream reader instead of leaking it', async () => {
  const { Writable } = require('node:stream');
  let cancelled = false;
  let released = false;
  let reads = 0;
  const reader = {
    read: () => {
      reads += 1;
      if (reads === 1) return Promise.resolve({ done: false, value: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]) });
      return new Promise(() => {});
    },
    cancel: async () => {
      cancelled = true;
    },
    releaseLock: () => {
      released = true;
    },
  };
  const upstream = {
    headers: { get: () => 'application/octet-stream' },
    body: { getReader: () => reader },
  };
  const originalSetTimeout = global.setTimeout;
  global.setTimeout = (fn, ms, ...args) => originalSetTimeout(fn, 50, ...args);
  try {
    const resolved = await resolveRasterImageStream(upstream);
    assert.equal(resolved.contentType, 'image/jpeg');
    const sink = new Writable({ write: (_chunk, _enc, cb) => cb() });
    await assert.rejects(() => streamMediaBody(resolved.body, sink), /idle timeout/);
  } finally {
    global.setTimeout = originalSetTimeout;
  }
  assert.equal(cancelled, true);
  assert.equal(released, true);
});

test('flagged motchi body reads use the abort-safe helpers', () => {
  const insights = fs.readFileSync(path.join(__dirname, 'motchi_exec_insights.js'), 'utf8');
  assert.doesNotMatch(insights, /await (?:r\.json|res\.json|res\.text)\(/);
  const context = fs.readFileSync(path.join(__dirname, 'motchi_context.js'), 'utf8');
  assert.doesNotMatch(context, /await res\.json\(/);
  const chat = fs.readFileSync(path.join(__dirname, 'motchi_chat.js'), 'utf8');
  assert.doesNotMatch(chat, /repairResp\.json\(\)/);
});
