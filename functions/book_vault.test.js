'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const dns = require('node:dns').promises;
const https = require('node:https');
const { getAdmin } = require('./common');
const { proxyBookText } = require('./media_proxy_books');
const { vaultPathForKey, vaultPathForUrl } = require('./book_vault');

function mockHttpsResponse(statusCode, headers, body) {
  const stream = Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(body)]);
  stream.statusCode = statusCode;
  stream.headers = headers;
  return stream;
}

function fakeResponse() {
  return {
    headers: {},
    set(k, v) { this.headers[k] = v; return this; },
    status(code) { this.code = code; return this; },
    send(body) { this.body = body; },
    json(body) { this.body = body; },
  };
}

function fakeBucket(initial = new Map()) {
  const files = new Map(initial);
  return {
    files,
    file(path) {
      return {
        async download() {
          if (!files.has(path)) {
            const err = new Error('No such object');
            err.code = 404;
            throw err;
          }
          return [Buffer.from(files.get(path))];
        },
        async save(buf) {
          files.set(path, Buffer.from(buf));
        },
      };
    },
  };
}

function fakeRequest(body) {
  return {
    method: 'POST',
    body,
    headers: {},
    get(name) {
      return name === 'Authorization' ? 'Bearer synthetic' : '';
    },
  };
}

async function withVaultEnv(t, bucket) {
  const prevConfig = process.env.FIREBASE_CONFIG;
  process.env.FIREBASE_CONFIG = JSON.stringify({
    projectId: 'demo-everglow-vault',
    storageBucket: 'demo-everglow-vault.appspot.com',
  });
  t.after(() => {
    if (prevConfig === undefined) delete process.env.FIREBASE_CONFIG;
    else process.env.FIREBASE_CONFIG = prevConfig;
  });
  t.mock.method(getAdmin(), 'storage', () => ({ bucket: () => bucket }));
  t.mock.method(getAdmin().auth(), 'verifyIdToken', async () => ({
    uid: 'synthetic-books-vault', username: 'clairjassen', firebase: { sign_in_provider: 'custom' },
  }));
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }]);
}

test('proxyBookText saves public-domain text to the private vault and reuses it', async (t) => {
  const bucket = fakeBucket();
  await withVaultEnv(t, bucket);
  let upstreamRequests = 0;
  const text = 'CHAPTER I\n\nIt was the best of times.';
  const url = 'https://www.gutenberg.org/cache/epub/84/pg84.txt';
  t.mock.method(https, 'request', (_url, _opts, cb) => {
    upstreamRequests++;
    const req = new EventEmitter();
    req.end = () => cb(mockHttpsResponse(200, { 'content-type': 'text/plain; charset=utf-8' }, text));
    return req;
  });

  const first = fakeResponse();
  await proxyBookText(fakeRequest({ urls: [url], key: 'pg:84' }), first);
  assert.equal(first.body.text, text);
  assert.equal(first.body.stored, true);
  assert.equal(upstreamRequests, 1);
  assert.equal(bucket.files.get(vaultPathForKey('pg:84')).toString('utf8'), text);

  const second = fakeResponse();
  await proxyBookText(fakeRequest({ urls: [url], key: 'pg:84' }), second);
  assert.equal(second.body.text, text);
  assert.equal(second.body.vault, true);
  assert.equal(upstreamRequests, 1, 'second read must come from the vault');
});

test('proxyBookText keeps a URL-hash vault path for callers without a work key', async (t) => {
  const bucket = fakeBucket();
  await withVaultEnv(t, bucket);
  let upstreamRequests = 0;
  const text = 'A book stored by source URL.';
  const url = 'https://www.gutenberg.org/files/1/1-0.txt';
  t.mock.method(https, 'request', (_url, _opts, cb) => {
    upstreamRequests++;
    const req = new EventEmitter();
    req.end = () => cb(mockHttpsResponse(200, { 'content-type': 'text/plain' }, text));
    return req;
  });

  const first = fakeResponse();
  await proxyBookText(fakeRequest({ urls: [url] }), first);
  assert.equal(first.body.stored, true);
  assert.equal(bucket.files.get(vaultPathForUrl(url)).toString('utf8'), text);

  const second = fakeResponse();
  await proxyBookText(fakeRequest({ urls: [url] }), second);
  assert.equal(second.body.vault, true);
  assert.equal(second.body.usedUrl, url);
  assert.equal(upstreamRequests, 1);
});

test('a vault failure never blocks reading from the upstream source', async (t) => {
  const bucket = {
    file() {
      return {
        async download() { throw new Error('storage offline'); },
        async save() { throw new Error('storage offline'); },
      };
    },
  };
  await withVaultEnv(t, bucket);
  const text = 'Fallback text still loads.';
  const url = 'https://www.gutenberg.org/cache/epub/84/pg84.txt';
  t.mock.method(https, 'request', (_url, _opts, cb) => {
    const req = new EventEmitter();
    req.end = () => cb(mockHttpsResponse(200, { 'content-type': 'text/plain' }, text));
    return req;
  });

  const response = fakeResponse();
  await proxyBookText(fakeRequest({ urls: [url], key: 'pg:84' }), response);
  assert.equal(response.body.text, text);
  assert.equal(response.body.stored, undefined);
});

test('proxyBookText chunks a >5 MiB book and serves later chunks from the vault', async (t) => {
  const bucket = fakeBucket();
  await withVaultEnv(t, bucket);
  let upstreamRequests = 0;
  const text = 'a'.repeat(6 * 1024 * 1024);
  const url = 'https://www.gutenberg.org/cache/epub/999/pg999.txt';
  t.mock.method(https, 'request', (_url, _opts, cb) => {
    upstreamRequests++;
    const req = new EventEmitter();
    req.end = () => cb(mockHttpsResponse(200, { 'content-type': 'text/plain' }, text));
    return req;
  });

  const parts = [];
  let offset = 0;
  for (let i = 0; i < 5; i++) {
    const response = fakeResponse();
    await proxyBookText(fakeRequest({ urls: [url], key: 'pg:999', ...(offset ? { offset } : {}) }), response);
    parts.push(response.body.text);
    if (i === 0) {
      assert.equal(response.body.stored, true);
      assert.equal(response.body.nextOffset, 2 * 1024 * 1024);
    } else {
      assert.equal(response.body.vault, true);
    }
    if (!response.body.nextOffset) break;
    offset = response.body.nextOffset;
  }
  assert.equal(parts.join(''), text);
  assert.equal(upstreamRequests, 1, 'chunks after the first must come from the vault');
  assert.equal(bucket.files.get(vaultPathForKey('pg:999')).length, 6 * 1024 * 1024);
});

test('a mismatched work key cannot poison another book in the vault', async (t) => {
  const bucket = fakeBucket();
  await withVaultEnv(t, bucket);
  const prideUrl = 'https://www.gutenberg.org/cache/epub/1342/pg1342.txt';
  const frankUrl = 'https://www.gutenberg.org/cache/epub/84/pg84.txt';
  t.mock.method(https, 'request', (urlObj, _opts, cb) => {
    const href = String(urlObj?.href || urlObj);
    const text = href.includes('1342') ? 'PRIDE AND PREJUDICE' : 'FRANKENSTEIN';
    const req = new EventEmitter();
    req.end = () => cb(mockHttpsResponse(200, { 'content-type': 'text/plain' }, text));
    return req;
  });

  const mismatched = fakeResponse();
  await proxyBookText(fakeRequest({ urls: [prideUrl], key: 'pg:84' }), mismatched);
  assert.equal(mismatched.body.text, 'PRIDE AND PREJUDICE');
  assert.equal(bucket.files.has(vaultPathForKey('pg:84')), false);
  assert.equal(bucket.files.get(vaultPathForUrl(prideUrl)).toString('utf8'), 'PRIDE AND PREJUDICE');

  const matched = fakeResponse();
  await proxyBookText(fakeRequest({ urls: [frankUrl], key: 'pg:84' }), matched);
  assert.equal(matched.body.text, 'FRANKENSTEIN');
  assert.equal(bucket.files.get(vaultPathForKey('pg:84')).toString('utf8'), 'FRANKENSTEIN');
});

test('a matching key is not used when a different candidate URL served the text', async (t) => {
  const bucket = fakeBucket();
  await withVaultEnv(t, bucket);
  const prideUrl = 'https://www.gutenberg.org/cache/epub/1342/pg1342.txt';
  const frankUrl = 'https://www.gutenberg.org/cache/epub/84/pg84.txt';
  t.mock.method(https, 'request', (_url, _opts, cb) => {
    const req = new EventEmitter();
    req.end = () => cb(mockHttpsResponse(200, { 'content-type': 'text/plain' }, 'PRIDE AND PREJUDICE'));
    return req;
  });

  const response = fakeResponse();
  await proxyBookText(fakeRequest({ urls: [prideUrl, frankUrl], key: 'pg:84' }), response);
  assert.equal(response.body.text, 'PRIDE AND PREJUDICE');
  assert.equal(bucket.files.has(vaultPathForKey('pg:84')), false);
  assert.equal(bucket.files.get(vaultPathForUrl(prideUrl)).toString('utf8'), 'PRIDE AND PREJUDICE');
});
