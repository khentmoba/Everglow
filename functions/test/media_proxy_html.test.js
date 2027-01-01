'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { Writable } = require('node:stream');
const common = require('../common.js');
const html = require('../media_proxy_html.js');
const video = require('../media_proxy_video.js');
const index = require('../index.js');
const triggers = require('../triggers.js');

test('scanlation images stream without buffering the whole response', async (t) => {
  t.mock.method(common.getAdmin(), 'auth', () => ({
    verifyIdToken: async () => ({
      uid: 'u-scanlation',
      username: 'clairjassen',
      firebase: { sign_in_provider: 'custom' },
    }),
  }));
  const chunks = [];
  const response = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
  response.set = () => response;
  response.status = () => response;
  response.send = () => response;
  response.json = () => assert.fail('must not try JSON after streaming');
  t.mock.method(common, 'fetchPublicUrl', async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'image/jpeg' }),
    body: new ReadableStream({ start(controller) {
      controller.enqueue(Buffer.from('first'));
      controller.enqueue(Buffer.from('second'));
      controller.close();
    } }),
    arrayBuffer() { assert.fail('must not buffer image body'); },
  }));
  await html.proxyScanlation({ method: 'GET', headers: { authorization: 'Bearer test-token' }, get: () => '',
    ip: '8.8.8.8', query: { url: 'https://demo.blogspot.com/synthetic.jpg' },
  }, response);
  assert.equal(Buffer.concat(chunks).toString(), 'firstsecond');
  assert.equal(response.writableFinished, true);
});

test('proxyFetchHtml rejects lookalike suffix bypass hosts', async (t) => {
  t.mock.method(common, 'requireAuth', async () => ({
    uid: 'u1',
    username: 'khentsgdz',
    firebase: { sign_in_provider: 'custom' },
  }));
  const send = async (url) => {
    const res = {
      code: 200,
      headers: {},
      set(k, v) { this.headers[k] = v; return this; },
      status(n) { this.code = n; return this; },
      json(b) { this.body = b; },
      send(b) { this.body = b; },
    };
    await html.proxyFetchHtml(
      { method: 'GET', headers: { authorization: 'Bearer ok' }, get: (k) => (k === 'Authorization' ? 'Bearer ok' : ''), ip: '8.8.8.8', query: { url } },
      res,
    );
    return res;
  };
  assert.equal((await send('https://evileverglow-1c6db.web.app/')).code, 400);
  assert.equal((await send('https://verglow-1c6db.web.app/')).code, 400);
  assert.equal((await send('https://notnovelfull.net/return-of-the-mount-hua-sect.html')).code, 400);
  assert.equal((await send('https://novelfull.net.evil.example/return-of-the-mount-hua-sect.html')).code, 400);
});

test('proxyFetchHtml fetches novel source pages', async (t) => {
  t.mock.method(common, 'requireAuth', async () => ({
    uid: 'u-novel',
    username: 'khentsgdz',
    firebase: { sign_in_provider: 'custom' },
  }));
  t.mock.method(common, 'fetchPublicUrl', async (url) => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from(`<html><body data-source="${url}">novel</body></html>`));
        controller.close();
      },
    }),
  }));
  const fetchPage = async (url) => {
    const res = {
      code: 200,
      headers: {},
      set(k, v) { this.headers[k] = v; return this; },
      status(n) { this.code = n; return this; },
      json(b) { this.body = b; },
      send(b) { this.body = b; },
    };
    await html.proxyFetchHtml(
      {
        method: 'GET',
        headers: { authorization: 'Bearer ok' },
        get: (k) => (k === 'Authorization' ? 'Bearer ok' : ''),
        ip: '8.8.8.8',
        query: { url },
      },
      res,
    );
    return res;
  };
  for (const url of [
    'https://novelfull.net/return-of-the-mount-hua-sect.html?test=1',
    'https://freewebnovel.com/novel/return-of-the-mount-hua-sect-novel',
  ]) {
    const res = await fetchPage(url);
    assert.equal(res.code, 200, `${url} should be allow-listed`);
    assert.match(String(res.body), new RegExp(url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('only active HTML scraping and watch stream proxies are exported', () => {
  assert.equal(typeof html.proxyScanlation, 'function');
  assert.equal(typeof html.proxyFetchHtml, 'function');
  assert.equal('proxyEmbed' in html, false);
  assert.equal(typeof video.proxyWatchStream, 'function');
  assert.equal('proxyVideoStream' in video, false);
  assert.equal('proxyEmbed' in index, false);
  assert.equal('proxyVideoStream' in index, false);
  assert.equal('onWatchPartyInvite' in index, false);
  assert.equal('onWatchPartyInvite' in triggers, false);
});

test('proxyFetchHtml returns text/plain with sandbox CSP and readLimitedText enforces byte cap', async (t) => {
  t.mock.method(common, 'requireAuth', async () => ({
    uid: 'u1',
    username: 'khentsgdz',
    firebase: { sign_in_provider: 'custom' },
  }));
  t.mock.method(common, 'fetchPublicUrl', async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'text/html' }),
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from('<html><script>alert(1)</script></html>'));
        controller.close();
      },
    }),
  }));
  const res = {
    code: 200,
    headers: {},
    set(k, v) { this.headers[k] = v; return this; },
    status(n) { this.code = n; return this; },
    json(b) { this.body = b; },
    send(b) { this.body = b; },
  };
  await html.proxyFetchHtml(
    {
      method: 'GET',
      headers: { origin: 'https://everglow-1c6db.web.app', authorization: 'Bearer ok' },
      get: (k) => (k === 'Authorization' ? 'Bearer ok' : ''),
      ip: '8.8.8.8',
      query: { url: 'https://mangakatana.com/test' },
    },
    res,
  );
  assert.equal(res.code, 200);
  assert.equal(res.headers['Content-Type'], 'text/plain; charset=utf-8');
  assert.equal(res.headers['Content-Security-Policy'], "default-src 'none'; sandbox");
  assert.equal(res.headers['X-Content-Type-Options'], 'nosniff');

  const oversized = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.alloc(1024, 65));
      controller.close();
    },
  });
  await assert.rejects(() => common.readLimitedText(oversized, 512), /size limit/i);
});

test('proxyScanlation rejects non-raster HTML/SVG content types', async (t) => {
  t.mock.method(common.getAdmin(), 'auth', () => ({
    verifyIdToken: async () => ({
      uid: 'u-scanlation',
      username: 'clairjassen',
      firebase: { sign_in_provider: 'custom' },
    }),
  }));
  t.mock.method(common, 'fetchPublicUrl', async () => ({
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
    body: new ReadableStream({ start(c) { c.enqueue(Buffer.from('<script>alert(1)</script>')); c.close(); } }),
  }));
  const res = {
    code: 200,
    headers: {},
    set(k, v) { this.headers[k] = v; return this; },
    status(n) { this.code = n; return this; },
    json(b) { this.body = b; },
  };
  await html.proxyScanlation(
    { method: 'GET', headers: { authorization: 'Bearer test-token' }, get: () => '', ip: '8.8.8.8', query: { url: 'https://demo.blogspot.com/xss.html' } },
    res,
  );
  assert.equal(res.code, 415);
});

test('proxyFetchHtml caches cookie-less 200 responses in memory', async (t) => {
  t.mock.method(common, 'requireAuth', async () => ({
    uid: 'u-cache',
    username: 'clairjassen',
    firebase: { sign_in_provider: 'custom' },
  }));
  let fetches = 0;
  t.mock.method(common, 'fetchPublicUrl', async () => {
    fetches += 1;
    return {
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/html' }),
      body: new ReadableStream({
        start(c) { c.enqueue(Buffer.from('<html><body>catalog</body></html>')); c.close(); },
      }),
    };
  });
  const url = `https://mangakatana.com/manga?filter=1&include=manhwa&t=${Date.now()}`;
  const makeReq = () => ({
    method: 'GET',
    headers: { authorization: 'Bearer ok' },
    get: (k) => (k === 'Authorization' ? 'Bearer ok' : ''),
    ip: '8.8.8.8',
    query: { url },
  });
  const makeRes = () => ({
    code: 200,
    headers: {},
    set(k, v) { this.headers[k] = v; return this; },
    status(n) { this.code = n; return this; },
    json(b) { this.body = b; },
    send(b) { this.body = b; },
  });
  const res1 = makeRes();
  await html.proxyFetchHtml(makeReq(), res1);
  assert.equal(res1.code, 200);
  assert.equal(res1.headers['X-Cache'], 'MISS');
  assert.equal(fetches, 1);

  const res2 = makeRes();
  await html.proxyFetchHtml(makeReq(), res2);
  assert.equal(res2.code, 200);
  assert.equal(res2.headers['X-Cache'], 'HIT');
  assert.equal(res2.body, res1.body);
  assert.equal(fetches, 1);
});

test('proxyFetchHtml handles upstream rejection during in-flight coalescing without unhandledRejection', async (t) => {
  t.mock.method(common, 'requireAuth', async () => ({
    uid: 'u-reject',
    username: 'clairjassen',
    firebase: { sign_in_provider: 'custom' },
  }));
  let unhandled = null;
  const onUnhandled = (err) => { unhandled = err; };
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));

  t.mock.method(common, 'fetchPublicUrl', async () => {
    throw new Error('upstream boom');
  });
  const url = `https://mangakatana.com/manga/reject-test-${Date.now()}`;
  const req = {
    method: 'GET',
    headers: { authorization: 'Bearer ok' },
    get: (k) => (k === 'Authorization' ? 'Bearer ok' : ''),
    ip: '8.8.8.8',
    query: { url },
  };
  const res = {
    code: 200,
    headers: {},
    set(k, v) { this.headers[k] = v; return this; },
    status(n) { this.code = n; return this; },
    json(b) { this.body = b; },
    send(b) { this.body = b; },
  };
  await html.proxyFetchHtml(req, res);
  await new Promise((r) => setImmediate(r));
  assert.equal(res.code, 502);
  assert.equal(unhandled, null);
});
