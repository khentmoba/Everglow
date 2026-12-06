'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createRouteHandler } = require('./common.js');

function makeRes() {
  const headers = new Map();
  let statusCode = 200;
  let body = null;
  let headersSent = false;
  let destroyedWith = null;
  return {
    headers,
    get statusCode() { return statusCode; },
    get body() { return body; },
    get headersSent() { return headersSent; },
    get destroyedWith() { return destroyedWith; },
    set(k, v) { headers.set(k.toLowerCase(), v); return this; },
    status(code) { statusCode = code; return this; },
    send(payload) { headersSent = true; body = payload; return this; },
    json(payload) { headersSent = true; body = payload; return this; },
    destroy(err) { destroyedWith = err; },
  };
}

test('createRouteHandler handles OPTIONS, method guard, cache/vary headers, and unexpected errors in order', async () => {
  let called = 0;
  const handler = createRouteHandler(
    {
      methods: ['POST'],
      cache: 'private, no-store',
      varyAuth: true,
    },
    async (_req, res) => {
      called++;
      res.status(200).json({ ok: true });
    },
  );

  // OPTIONS short-circuits with 204 + CORS + cache/vary
  const optRes = makeRes();
  await handler({ method: 'OPTIONS', headers: { origin: 'https://everglow-1c6db.web.app' } }, optRes);
  assert.equal(optRes.statusCode, 204);
  assert.equal(optRes.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
  assert.equal(optRes.headers.get('cache-control'), 'private, no-store');
  assert.equal(optRes.headers.get('vary'), 'Origin, Authorization');
  assert.equal(called, 0);

  // Wrong method returns 405 before invoking handler
  const getRes = makeRes();
  await handler({ method: 'GET', headers: {} }, getRes);
  assert.equal(getRes.statusCode, 405);
  assert.equal(called, 0);

  // Allowed method invokes handler
  const postRes = makeRes();
  await handler({ method: 'POST', headers: {} }, postRes);
  assert.equal(postRes.statusCode, 200);
  assert.deepEqual(postRes.body, { ok: true });
  assert.equal(called, 1);
});

test('createRouteHandler destroys stream when handler throws after headersSent', async () => {
  const handler = createRouteHandler({ methods: ['GET'] }, async (_req, res) => {
    res.send('partial');
    throw new Error('stream broke');
  });
  const res = makeRes();
  await handler({ method: 'GET', headers: {} }, res);
  assert.equal(res.destroyedWith?.message, 'stream broke');
});
