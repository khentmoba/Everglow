'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const dns = require('node:dns').promises;
const https = require('node:https');
const { getAdmin } = require('./common');
const { proxyBookFile, proxyBookText } = require('./media_proxy_books');

function mockHttpsResponse(statusCode, headers, body) {
  const stream = Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(body)]);
  stream.statusCode = statusCode;
  stream.headers = headers;
  return stream;
}

test('EPUB proxy supports binary responses and older JSON clients', async (t) => {
  t.mock.method(getAdmin().auth(), 'verifyIdToken', async () => ({
    uid: 'synthetic-books', username: 'clairjassen', firebase: { sign_in_provider: 'custom' },
  }));
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0]);
  t.mock.method(https, 'request', (_url, _opts, cb) => {
    const req = new EventEmitter();
    req.end = () => cb(mockHttpsResponse(200, { 'content-type': 'application/epub+zip' }, bytes));
    return req;
  });
  const url = 'https://www.gutenberg.org/ebooks/1.epub.noimages';
  for (const binary of [true, false]) {
    const response = { headers: {}, set(k, v) { this.headers[k] = v; return this; },
      status(code) { this.code = code; return this; },
      send(body) { this.body = body; }, json(body) { this.body = body; },
    };
    await proxyBookFile({ method: 'POST', body: { urls: [url] }, headers: {},
      get(name) {
        if (name === 'Authorization') return 'Bearer synthetic';
        if (name === 'Accept') return binary ? 'application/epub+zip' : 'application/json';
        return '';
      },
    }, response);
    if (binary) {
      assert.deepEqual(response.body, bytes);
      assert.equal(decodeURIComponent(response.headers['X-Book-Source']), url);
      assert.equal(response.headers['Content-Type'], 'application/epub+zip');
    } else {
      assert.equal(response.body.base64, bytes.toString('base64'));
      assert.equal(response.body.usedUrl, url);
    }
  }
});

test('book text proxy survives a slow-dripping body past the headers timeout', async (t) => {
  t.mock.method(getAdmin().auth(), 'verifyIdToken', async () => ({
    uid: 'synthetic-books-slow', username: 'clairjassen', firebase: { sign_in_provider: 'custom' },
  }));
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  // Fake clock: headers are instant; the body drips 1 chunk per virtual
  // second for 14 virtual seconds (past the old 12s absolute timer, but
  // every gap is well under the 15s idle deadline). Before the fix the
  // headers timer stayed armed through the body read and aborted it;
  // after the fix the timer clears on headers and the body completes.
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let now = 0;
  let seq = 0;
  const timers = new Map();
  globalThis.setTimeout = (fn, ms = 0, ...args) => {
    const id = ++seq;
    timers.set(id, { at: now + ms, fn, args });
    return id;
  };
  globalThis.clearTimeout = (id) => { timers.delete(id); };
  const tickTo = (target) => {
    for (;;) {
      let nextId = null;
      let nextAt = Infinity;
      for (const [id, t] of timers) {
        if (t.at < nextAt) { nextAt = t.at; nextId = id; }
      }
      if (nextId == null || nextAt > target) break;
      const t = timers.get(nextId);
      timers.delete(nextId);
      now = t.at;
      t.fn(...t.args);
    }
    now = target;
  };
  const text = 'slow drip book text ';
  t.mock.method(https, 'request', (_url, opts, cb) => {
    const req = new EventEmitter();
    req.end = () => {
      const stream = new Readable({ read() {} });
      stream.statusCode = 200;
      stream.headers = { 'content-type': 'text/plain; charset=utf-8' };
      cb(stream);
      // The proxy attaches its reader synchronously-ish after headers; drip
      // chunks on the virtual clock (later ticks are driven below).
      for (let i = 1; i <= 14; i++) {
        timers.set(1000 + i, { at: i * 1000, fn: () => stream.push(Buffer.from(text)), args: [] });
      }
      timers.set(2000, { at: 15000, fn: () => stream.push(null), args: [] });
      if (opts && opts.signal) {
        const onAbort = () => stream.destroy(new Error('aborted'));
        if (opts.signal.aborted) onAbort();
        else opts.signal.addEventListener('abort', onAbort, { once: true });
      }
    };
    return req;
  });
  const url = 'https://www.gutenberg.org/ebooks/slow';
  const response = { headers: {}, set(k, v) { this.headers[k] = v; return this; },
    status(code) { this.code = code; return this; },
    send(body) { this.body = body; }, json(body) { this.body = body; },
  };
  let settled = false;
  const run = proxyBookText({
    method: 'POST', body: { urls: [url] }, headers: {},
    get(name) { return name === 'Authorization' ? 'Bearer synthetic' : ''; },
  }, response).then(() => { settled = true; });
  // Advance virtual time in steps, letting real microtasks flush between.
  for (let step = 0; step < 20 && !settled; step++) {
    tickTo(now + 2000);
    await new Promise((r) => realSetTimeout(r, 0));
  }
  globalThis.setTimeout = realSetTimeout;
  globalThis.clearTimeout = realClearTimeout;
  await run;
  assert.equal(response.body.text, text.repeat(14));
  assert.equal(response.body.usedUrl, url);
});

test('book proxies block redirects to private IPs and cap candidate urls at 10', async (t) => {
  t.mock.method(getAdmin().auth(), 'verifyIdToken', async () => ({
    uid: 'synthetic-books-ssrf', username: 'clairjassen', firebase: { sign_in_provider: 'custom' },
  }));
  t.mock.method(dns, 'lookup', async (host) => [
    { address: host.endsWith('gutenberg.org') ? '8.8.8.8' : '169.254.169.254', family: 4 },
  ]);
  let requests = 0;
  t.mock.method(https, 'request', (_url, _opts, cb) => {
    requests++;
    const req = new EventEmitter();
    req.end = () => cb(mockHttpsResponse(302, { location: 'https://metadata.internal/latest' }, ''));
    return req;
  });
  const urls = Array.from({ length: 15 }, (_, i) => `https://www.gutenberg.org/files/${i}/book.txt`);
  const response = { headers: {}, set(k, v) { this.headers[k] = v; return this; },
    status(code) { this.code = code; return this; },
    send(body) { this.body = body; }, json(body) { this.body = body; },
  };
  await proxyBookText({
    method: 'POST',
    body: { urls },
    headers: {},
    get(name) { return name === 'Authorization' ? 'Bearer synthetic' : ''; },
  }, response);
  assert.equal(requests, 10);
  assert.equal(response.body.text, '');
  assert.equal(response.body.attempted.length, 10);
});

test('book text proxy chunks large texts and honors the requested offset', async (t) => {
  t.mock.method(getAdmin().auth(), 'verifyIdToken', async () => ({
    uid: 'synthetic-books-chunks', username: 'clairjassen', firebase: { sign_in_provider: 'custom' },
  }));
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
  const text = 'a'.repeat(2.5 * 1024 * 1024);
  const url = 'https://www.gutenberg.org/cache/epub/999/pg999.txt';
  let requests = 0;
  t.mock.method(https, 'request', (_url, _opts, cb) => {
    requests++;
    const req = new EventEmitter();
    req.end = () => cb(mockHttpsResponse(200, { 'content-type': 'text/plain' }, text));
    return req;
  });
  const makeResponse = () => ({
    headers: {}, set(k, v) { this.headers[k] = v; return this; },
    status(code) { this.code = code; return this; },
    send(body) { this.body = body; }, json(body) { this.body = body; },
  });
  const makeRequest = (offset) => ({
    method: 'POST', body: { urls: [url], ...(offset ? { offset } : {}) }, headers: {},
    get(name) { return name === 'Authorization' ? 'Bearer synthetic' : ''; },
  });

  const first = makeResponse();
  await proxyBookText(makeRequest(0), first);
  assert.equal(first.body.text.length, 2 * 1024 * 1024);
  assert.equal(first.body.nextOffset, 2 * 1024 * 1024);
  assert.equal(first.body.length, text.length);

  const second = makeResponse();
  await proxyBookText(makeRequest(first.body.nextOffset), second);
  assert.equal(second.body.text.length, 0.5 * 1024 * 1024);
  assert.equal(second.body.nextOffset, undefined);
  assert.equal(first.body.text + second.body.text, text);
  assert.equal(requests, 2);
});
