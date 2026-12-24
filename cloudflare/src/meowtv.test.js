import assert from 'node:assert/strict';
import test from 'node:test';

import {
  MEOWTV_API,
  MEOWTV_DECRYPT_API,
  MEOWTV_ORIGIN,
  extractMeowtvStreams,
  meowtvCandidates,
  resolveMeowtv,
} from './meowtv.js';

test('meowtvCandidates ranks preferred/English first, derives Origin from Referer, and rejects unsafe URLs', () => {
  const streams = [
    { language: 'Hindi', url: 'https://cdn.meow.test/hindi.m3u8', headers: {} },
    { language: 'Hindi', url: '7', headers: { Referer: 'https://ref.meow.test/' } },
    { language: 'English', url: 'https://decoy.invalid/fake/playlist.m3u8', headers: {} },
    { language: 'English', url: 'http://cdn.meow.test/insecure.m3u8', headers: {} },
    { language: 'English', url: 'https://cdn.meow.test/movie.mp4', headers: {} },
    {
      language: 'English',
      url: 'https://cdn.meow.test/en.m3u8',
      headers: { Referer: 'https://ref.meow.test/watch' },
    },
    { language: 'Spanish', url: 'https://cdn.meow.test/es.m3u8', headers: {} },
  ];
  assert.deepEqual(meowtvCandidates(streams, 4, 'es'), [
    { url: 'https://cdn.meow.test/es.m3u8', direct: false, headers: null },
    {
      url: 'https://cdn.meow.test/en.m3u8',
      direct: true,
      headers: { Referer: 'https://ref.meow.test/watch', Origin: 'https://ref.meow.test' },
    },
    { url: 'https://cdn.meow.test/hindi.m3u8', direct: false, headers: null },
  ]);
  assert.deepEqual(extractMeowtvStreams({ url: 'https://cdn.meow.test/single.m3u8', language: 'English' }), [
    { url: 'https://cdn.meow.test/single.m3u8', language: 'English', headers: null },
  ]);
});

test('resolveMeowtv fetches a single-use ticket, decrypts payloads, and cancels error bodies', async () => {
  const realFetch = globalThis.fetch;
  let ticketCount = 0;
  let cancelledErrorBody = false;
  try {
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u === `${MEOWTV_API}/streams/ticket`) {
        ticketCount += 1;
        assert.equal(init.method, 'POST');
        assert.equal(init.headers?.Origin, MEOWTV_ORIGIN);
        return new Response(JSON.stringify({ ticket: `tok-${ticketCount}` }), { status: 200 });
      }
      if (u === `${MEOWTV_API}/streams/movie/603?s=acme&list=1`) {
        assert.ok(init.headers?.['X-Stream-Ticket']);
        return new Response(JSON.stringify({ n: 'nonce-1', d: 'cipher-1' }), { status: 200 });
      }
      if (u === `${MEOWTV_API}/streams/movie/603?s=english`) {
        return {
          ok: false,
          status: 404,
          body: {
            cancel: async () => {
              cancelledErrorBody = true;
            },
          },
        };
      }
      if (u === MEOWTV_DECRYPT_API) {
        const body = JSON.parse(init.body);
        assert.deepEqual(body, { data: { n: 'nonce-1', d: 'cipher-1' } });
        return new Response(
          JSON.stringify({
            status: 200,
            result: {
              streams: [
                { language: 'Hindi', url: 'https://cdn.meow.test/hi.m3u8', headers: {} },
                { language: 'English', url: 'https://cdn.meow.test/en.m3u8', headers: {} },
              ],
            },
          }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected fetch ${u}`);
    };
    const res = await resolveMeowtv('movie', 603, 1, 1);
    assert.equal(res.provider, 'meowtv');
    assert.equal(res.candidates[0].url, 'https://cdn.meow.test/en.m3u8');
    assert.equal(res.candidates[1].url, 'https://cdn.meow.test/hi.m3u8');
    assert.equal(ticketCount, 2);
    assert.equal(cancelledErrorBody, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('resolveMeowtv returns as soon as one server resolves and aborts a hanging sibling', async () => {
  const realFetch = globalThis.fetch;
  let siblingAborted = false;
  try {
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (u === `${MEOWTV_API}/streams/ticket`) {
        return new Response(JSON.stringify({ ticket: 'tok-fast' }), { status: 200 });
      }
      if (u === `${MEOWTV_API}/streams/movie/603?s=acme&list=1`) {
        return new Response(
          JSON.stringify({ streams: [{ language: 'English', url: 'https://cdn.meow.test/fast.m3u8' }] }),
          { status: 200 },
        );
      }
      if (u === `${MEOWTV_API}/streams/movie/603?s=english`) {
        return new Promise((_, reject) => {
          init.signal?.addEventListener('abort', () => {
            siblingAborted = true;
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      throw new Error(`unexpected fetch ${u}`);
    };
    const res = await resolveMeowtv('movie', 603, 1, 1);
    assert.equal(res.candidates[0].url, 'https://cdn.meow.test/fast.m3u8');
    assert.equal(siblingAborted, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});
