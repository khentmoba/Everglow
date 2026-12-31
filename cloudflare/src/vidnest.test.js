import assert from 'node:assert/strict';
import test from 'node:test';

import {
  VIDNEST_KEY,
  VIDNEST_ORIGIN,
  decryptVidnestPayload,
  extractVidnestStreams,
  resolveVidnest,
  vidnestCandidates,
} from './vidnest.js';

function b64url(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

async function encryptEnvelope(payload, nonce = 'test-nonce') {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${nonce}|${VIDNEST_KEY}`),
  );
  const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = new Uint8Array(12).fill(7);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes));
  const combined = new Uint8Array(iv.length + ct.length);
  combined.set(iv, 0);
  combined.set(ct, iv.length);
  return JSON.stringify({ v: 2, n: nonce, d: b64url(combined) });
}

test('vidnest decrypts secureDecrypt v2 envelopes and passes plain JSON through', async () => {
  const envelope = await encryptEnvelope({ streams: [{ url: 'https://cdn.vidnest.test/a.m3u8', type: 'hls' }] });
  const plain = await decryptVidnestPayload(envelope);
  assert.deepEqual(extractVidnestStreams(plain), [
    { url: 'https://cdn.vidnest.test/a.m3u8', type: 'hls', headers: null },
  ]);
  assert.equal(
    await decryptVidnestPayload('{"url":"https://cdn.vidnest.test/plain.m3u8","type":"hls"}'),
    '{"url":"https://cdn.vidnest.test/plain.m3u8","type":"hls"}',
  );
  await assert.rejects(decryptVidnestPayload('{"v":2,"n":"x","d":"AAAA"}'), /too short|not a secureDecrypt/);
  await assert.rejects(decryptVidnestPayload('not json'), /invalid response/);
});

test('vidnestCandidates keeps HLS streams, resolves relative paths, and rejects unsafe or headerless-unsafe streams', () => {
  const streams = [
    { url: '/movie/master.m3u8', type: 'hls' },
    { url: 'https://cdn.vidnest.test/movie.mp4', type: 'mp4' },
    { url: 'http://cdn.vidnest.test/insecure.m3u8', type: 'hls' },
    { url: 'https://www.youtube.com/watch?v=1', type: 'hls' },
    {
      url: 'https://cdn.vidnest.test/with-headers.m3u8',
      type: 'hls',
      headers: { Referer: 'https://pwcloud.animanga.fun/', Origin: 'https://pwcloud.animanga.fun' },
    },
    {
      url: 'https://cdn.vidnest.test/referer-only.m3u8',
      type: 'hls',
      headers: { Referer: 'https://pwcloud.animanga.fun/' },
    },
    { url: '/movie/master.m3u8', type: 'hls' },
  ];
  assert.deepEqual(vidnestCandidates(streams, 4), [
    { url: `${VIDNEST_ORIGIN}/movie/master.m3u8`, direct: false, headers: null },
    {
      url: 'https://cdn.vidnest.test/with-headers.m3u8',
      direct: true,
      headers: { Referer: 'https://pwcloud.animanga.fun/', Origin: 'https://pwcloud.animanga.fun' },
    },
  ]);
  assert.equal(vidnestCandidates(streams, 1).length, 1);
});

test('resolveVidnest returns the first provider that answers with a playable HLS candidate', async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  try {
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      seen.push(u);
      if (u.includes('/flixhq/movie/603')) {
        return new Response(
          await encryptEnvelope({ streams: [{ url: 'https://cdn.vidnest.test/film.m3u8', type: 'hls' }] }),
          { status: 200 },
        );
      }
      return new Response('no', { status: 502 });
    };
    const out = await resolveVidnest('movie', 603, 1, 1, undefined, { candidateLimit: 4 });
    assert.equal(out.provider, 'vidnest');
    assert.equal(out.key, 'vidnest');
    assert.deepEqual(out.candidates, [
      { url: 'https://cdn.vidnest.test/film.m3u8', direct: false, headers: null },
    ]);
    assert.ok(seen.some((u) => u.startsWith(`${VIDNEST_ORIGIN}/flixhq/movie/603?_n=`)));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('resolveVidnest validates raw streams before wrapping them through the proxy', async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.startsWith('https://api.framextv.tech/api/proxy?')) {
        const target = new URL(u).searchParams.get('url') || '';
        if (target.includes('/flixhq/movie/603')) {
          return new Response(
            await encryptEnvelope({
              streams: [
                { url: 'https://cdn.vidnest.test/movie/master.txt' },
                { url: 'https://www.youtube.com/watch?v=1', type: 'hls' },
                {
                  url: 'https://cdn.vidnest.test/with.m3u8',
                  type: 'hls',
                  headers: {
                    Referer: 'https://pwcloud.animanga.fun/',
                    Origin: 'https://pwcloud.animanga.fun',
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response('no', { status: 502 });
      }
      return new Response('blocked', { status: 403 });
    };
    const out = await resolveVidnest('movie', 603, 1, 1, undefined, { candidateLimit: 4 });
    assert.equal(out.provider, 'framextv');
    assert.equal(out.candidates.length, 2, 'youtube is rejected before proxy wrapping');
    assert.equal(out.candidates[0].url, 'https://api.framextv.tech/api/proxy?url=https%3A%2F%2Fcdn.vidnest.test%2Fmovie%2Fmaster.txt');
    assert.equal(out.candidates[0].direct, false);
    assert.equal(out.candidates[0].headers, null);
    assert.match(out.candidates[1].url, /^https:\/\/api\.framextv\.tech\/api\/proxy\?url=https%3A%2F%2Fcdn\.vidnest\.test%2Fwith\.m3u8&ref=https%3A%2F%2Fpwcloud\.animanga\.fun%2F&origin=https%3A%2F%2Fpwcloud\.animanga\.fun$/);
    assert.equal(out.candidates[1].direct, false);
    assert.equal(out.candidates[1].headers, null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('resolveVidnest falls back to the Framextv proxy when direct vidnest requests are blocked', async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      seen.push(u);
      if (u.startsWith('https://api.framextv.tech/api/proxy?')) {
        const target = new URL(u).searchParams.get('url') || '';
        if (target.includes('/flixhq/movie/603')) {
          return new Response(
            await encryptEnvelope({ streams: [{ url: 'https://cdn.vidnest.test/proxied.m3u8', type: 'hls' }] }),
            { status: 200 },
          );
        }
        return new Response('no', { status: 502 });
      }
      return new Response('blocked', { status: 403 });
    };
    const out = await resolveVidnest('movie', 603, 1, 1, undefined, { candidateLimit: 4 });
    assert.equal(out.provider, 'framextv', 'proxied streams send the Framextv proxy Origin/Referer headers');
    assert.equal(out.key, 'vidnest');
    assert.match(out.candidates[0].url, /^https:\/\/api\.framextv\.tech\/api\/proxy\?url=/);
    assert.match(out.candidates[0].url, /cdn\.vidnest\.test%2Fproxied\.m3u8/);
    const proxyCall = seen.find((u) => u.startsWith('https://api.framextv.tech/api/proxy?'));
    assert.ok(proxyCall, 'the proxy path was used');
    assert.match(proxyCall, /ref=https%3A%2F%2Fframextv\.app%2F/);
    assert.match(proxyCall, /origin=https%3A%2F%2Fframextv\.app/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('resolveVidnest batches providers to avoid burning the subrequest budget in one wave', async () => {
  const realFetch = globalThis.fetch;
  const directUrls = [];
  try {
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.startsWith(`${VIDNEST_ORIGIN}/`)) directUrls.push(u);
      if (u.includes('/flixhq/movie/603')) {
        return new Response(
          await encryptEnvelope({ streams: [{ url: 'https://cdn.vidnest.test/batch1.m3u8', type: 'hls' }] }),
          { status: 200 },
        );
      }
      return new Response('no', { status: 502 });
    };
    const out = await resolveVidnest('movie', 603, 1, 1, undefined, { candidateLimit: 4 });
    assert.equal(out.provider, 'vidnest');
    assert.ok(directUrls.length <= 3, `expected at most 3 direct provider calls in batch 1, got ${directUrls.length}`);
  } finally {
    globalThis.fetch = realFetch;
  }
});
