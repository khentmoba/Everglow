'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { exec_browse_web } = require('./motchi_exec_insights.js');

function browseCtx() {
  return {
    signal: undefined,
    cacheGet: () => null,
    cacheSet: () => {},
    cacheTTLs: { web_page: 60 },
  };
}

const browseArgs = { url: 'https://example.com/page', goal: 'summarize the page' };

test('browse_web reports a retryable timeout when the queue body stalls', async (t) => {
  process.env.TINYFISH_API_KEY = 'test-key';
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
    delete process.env.TINYFISH_API_KEY;
  });

  // The queue request returns headers fast but the body never arrives.
  // The production 10s AbortSignal.timeout covers the body too, so the
  // sorry-path must degrade to the retryable timeout message instead of
  // "failed to start: unknown", which invites a duplicate queue.
  const abortError = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  global.fetch = async () => ({
    ok: true,
    status: 200,
    body: { cancel: async () => {} },
    json: async () => { throw abortError; },
  });

  const out = JSON.parse(await exec_browse_web(browseCtx(), browseArgs));
  assert.equal(out.error, 'Browsing timed out while starting — try again in a moment.');
  assert.equal(out.status, undefined);
});

test('browse_web returns RUNNING with the run_id when the poll body stalls', async (t) => {
  process.env.TINYFISH_API_KEY = 'test-key';
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
    delete process.env.TINYFISH_API_KEY;
  });

  const abortError = new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  global.fetch = async (url) => {
    if (String(url).includes('/run-async')) {
      return {
        ok: true,
        status: 200,
        body: { cancel: async () => {} },
        json: async () => ({ run_id: 'run-456' }),
      };
    }
    return {
      ok: true,
      status: 200,
      body: { cancel: async () => {} },
      json: async () => { throw abortError; },
    };
  };

  const out = JSON.parse(await exec_browse_web(browseCtx(), browseArgs));
  assert.equal(out.status, 'RUNNING');
  assert.equal(out.run_id, 'run-456');
});

test('browse_web still surfaces a queued run_id from a parsed queue body', async (t) => {
  process.env.TINYFISH_API_KEY = 'test-key';
  const originalFetch = global.fetch;
  t.after(() => {
    global.fetch = originalFetch;
    delete process.env.TINYFISH_API_KEY;
  });

  let calls = 0;
  global.fetch = async (url) => {
    calls += 1;
    if (String(url).includes('/run-async')) {
      return {
        ok: true,
        status: 200,
        body: { cancel: async () => {} },
        json: async () => ({ run_id: 'run-123' }),
      };
    }
    return {
      ok: true,
      status: 200,
      body: { cancel: async () => {} },
      json: async () => ({ status: 'COMPLETED', result: { title: 'Example', text: 'hello' } }),
    };
  };

  const out = JSON.parse(await exec_browse_web(browseCtx(), browseArgs));
  assert.equal(out.status, 'COMPLETED');
  assert.equal(out.run_id, 'run-123');
  assert.equal(calls >= 2, true);
});
