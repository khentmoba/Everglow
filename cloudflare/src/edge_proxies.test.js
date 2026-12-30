import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTmdbUpstream,
  resolveCatalogUpstream,
  handleEdgeProxy,
} from './edge_proxies.js';

function makeDeps(overrides = {}) {
  const store = new Map();
  const edgeCache = {
    async match(req) {
      const hit = store.get(req.url);
      return hit ? hit.clone() : undefined;
    },
    async put(req, res) {
      store.set(req.url, res.clone());
    },
  };
  return {
    store,
    deps: {
      verifyWorkerToken: async (t) => t === 'valid-token',
      corsHeaders: () => ({ 'Access-Control-Allow-Origin': 'https://everglow-1c6db.web.app' }),
      jsonResponse: (body, status) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'Content-Type': 'application/json' },
        }),
      getEdgeCache: () => edgeCache,
      cachePut: (_ctx, cache, key, res) => {
        void cache.put(key, res);
      },
      isAllowedOriginUrl: (origin) => origin === 'https://everglow-1c6db.web.app',
      ...overrides,
    },
  };
}

test('buildTmdbUpstream blocks traversal and strips injected credentials', () => {
  assert.throws(() => buildTmdbUpstream('../secret', new URLSearchParams(), 'k'));
  const u = buildTmdbUpstream('movie/550', new URLSearchParams('language=en-US&api_key=evil&t=tok'), 'real-key');
  assert.equal(u.pathname, '/3/movie/550');
  assert.equal(u.searchParams.get('api_key'), 'real-key');
  assert.equal(u.searchParams.get('t'), null);
  assert.equal(u.searchParams.get('language'), 'en-US');
});

test('resolveCatalogUpstream validates base and blocks path traversal', () => {
  assert.throws(() => resolveCatalogUpstream('evil', 'foo'));
  assert.throws(() => resolveCatalogUpstream('jikan', '../secret'));
  const u = resolveCatalogUpstream('jikan', 'top/anime?page=1&api_key=bad');
  assert.equal(u.origin, 'https://api.jikan.moe');
  assert.equal(u.pathname, '/v4/top/anime');
  assert.equal(u.searchParams.get('page'), '1');
  assert.equal(u.searchParams.get('api_key'), null);
});

test('handleEdgeProxy requires valid Firebase token', async () => {
  const { deps } = makeDeps();
  const req = new Request('https://worker.test/proxyTmdb?path=movie/550');
  const res = await handleEdgeProxy(req, { TMDB_API_KEY: 'k' }, {}, deps);
  assert.equal(res.status, 401);
});

test('handleEdgeProxy caches /proxyTmdb across users without keying on auth token', async () => {
  const origFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls++;
    return new Response(JSON.stringify({ id: 550 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    const { deps, store } = makeDeps();
    const r1 = await handleEdgeProxy(
      new Request('https://worker.test/proxyTmdb?path=movie/550&language=en-US&t=valid-token'),
      { TMDB_API_KEY: 'secret-tmdb' },
      {},
      deps,
    );
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('X-Edge-Cache'), 'MISS');
    assert.equal(fetchCalls, 1);
    const cacheKeys = [...store.keys()];
    assert.equal(cacheKeys.length, 1);
    assert.ok(!cacheKeys[0].includes('secret-tmdb'), 'cache key must not leak api_key');
    assert.ok(!cacheKeys[0].includes('valid-token'), 'cache key must not include auth token');

    const r2 = await handleEdgeProxy(
      new Request('https://worker.test/proxyTmdb?path=movie/550&language=en-US', {
        headers: { Authorization: 'Bearer valid-token' },
      }),
      { TMDB_API_KEY: 'secret-tmdb' },
      {},
      deps,
    );
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get('X-Edge-Cache'), 'HIT');
    assert.equal(fetchCalls, 1, 'second request served from edge cache');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('handleEdgeProxy rejects disallowed hosts and non-raster responses on /proxyMangaImage', async () => {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response('<html>blocked</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8' },
    });
  try {
    const { deps, store } = makeDeps();
    const badHost = await handleEdgeProxy(
      new Request('https://worker.test/proxyMangaImage?url=https%3A%2F%2Fevil.example%2Fa.jpg&t=valid-token'),
      {},
      {},
      deps,
    );
    assert.equal(badHost.status, 400);

    const htmlRes = await handleEdgeProxy(
      new Request('https://worker.test/proxyMangaImage?url=https%3A%2F%2Fuploads.mangadex.org%2Fdata%2F1.jpg&t=valid-token'),
      {},
      {},
      deps,
    );
    assert.equal(htmlRes.status, 415);
    assert.equal(store.size, 0, 'HTML error must never be cached');
  } finally {
    globalThis.fetch = origFetch;
  }
});
