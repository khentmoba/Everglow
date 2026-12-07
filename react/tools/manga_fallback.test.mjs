import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('./ai_chat_ts_loader.mjs', import.meta.url);

const { fetchFallbackChapterPages } = await import('../src/features/manga/mangaFallbackProviders.ts');
const {
  katanaCdnFallback,
  filterHomeCatalogByType,
  formatKatanaTime,
  searchMangaDexCatalog,
  getCachedMangaDexCatalog,
  getCachedKatanaDetail,
} = await import('../src/features/manga/katanaService.ts');

test('katanaCdnFallback unwraps proxied MangaKatana cover URLs, rotates shards, and falls back from webp to jpg', () => {
  const proxied =
    'https://us-central1-everglow-1c6db.cloudfunctions.net/proxyMangaKatana?url=' +
    encodeURIComponent('https://i1.mangakatana.com/token/demo/cover.webp');
  const step1 = katanaCdnFallback(proxied, 1);
  assert.equal(step1, 'https://i6.mangakatana.com/token/demo/cover.webp');
  const step4 = katanaCdnFallback(proxied, 4);
  assert.equal(step4, 'https://i2.mangakatana.com/token/demo/cover.webp');
  const step5 = katanaCdnFallback(proxied, 5);
  assert.equal(step5, 'https://i1.mangakatana.com/token/demo/cover.jpg');
});

test('filterHomeCatalogByType separates manga, manhwa, and manhua instantly from home catalog', () => {
  const make = (slug, genres) => ({
    slug,
    id: slug,
    title: slug,
    coverUrl: '',
    status: 'ongoing',
    updateText: '',
    summary: '',
    genres: genres.map((g) => ({ slug: g, name: g, count: 0, description: '' })),
    recentChapters: [],
    altNames: [],
    authors: [],
    artists: [],
    chapters: [],
  });
  const home = {
    hotUpdates: [],
    hot: [],
    genres: [],
    latest: [
      make('jp-series', ['action', 'fantasy']),
      make('kr-series', ['manhwa', 'action']),
      make('cn-series', ['manhua', 'fantasy']),
    ],
  };
  assert.deepEqual(filterHomeCatalogByType(home, 'manga').map((m) => m.slug), ['jp-series']);
  assert.deepEqual(filterHomeCatalogByType(home, 'manhwa').map((m) => m.slug), ['kr-series']);
  assert.deepEqual(filterHomeCatalogByType(home, 'manhua').map((m) => m.slug), ['cn-series']);
});

test('ComicK fallback routes meo.comick.pictures images through proxyScanlation', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    if (u.includes('proxyMangaDex')) {
      return { ok: true, json: async () => ({ data: [] }) };
    }
    if (u.includes('proxyComick') && u.includes('search')) {
      return { ok: true, json: async () => [{ hid: 'comic-hid' }] };
    }
    if (u.includes('proxyComick') && u.includes('chapters')) {
      return { ok: true, json: async () => ({ chapters: [{ hid: 'ch-hid' }] }) };
    }
    if (u.includes('proxyComick') && u.includes('ch-hid')) {
      return {
        ok: true,
        json: async () => ({
          chapter: { md_images: [{ b2key: 'p1.jpg' }, { b2key: 'p2.jpg' }] },
        }),
      };
    }
    return { ok: false, status: 404 };
  });

  const res = await fetchFallbackChapterPages('solo-leveling', 'c1');
  assert.equal(res.source, 'ComicK');
  assert.equal(res.pages.length, 2);
  assert.ok(res.pages[0].includes('/proxyScanlation?'), `expected proxyScanlation, got ${res.pages[0]}`);
  assert.ok(!res.pages[0].includes('/proxyMangaImage?'), `must not route comick.pictures to proxyMangaImage`);
  assert.ok(res.pages[0].includes(encodeURIComponent('https://meo.comick.pictures/p1.jpg')));
});

test('Scanlation fallback deduplicates repeated page image URLs', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    if (u.includes('proxyMangaDex') || u.includes('proxyComick')) {
      return { ok: false, status: 404 };
    }
    if (u.includes('proxyFetchHtml') && u.includes('bato.to')) {
      return { ok: false, status: 404 };
    }
    if (u.includes('proxyFetchHtml') && u.includes('asurascans.com') && !u.includes('chapter-1')) {
      return {
        ok: true,
        text: async () => '<a href="https://asurascans.com/solo-leveling-chapter-1/">Ch 1</a>',
      };
    }
    if (u.includes('proxyFetchHtml') && u.includes('chapter-1')) {
      return {
        ok: true,
        text: async () => [
          '<img src="https://cdn.asurascans.com/p1.jpg">',
          '<img src="https://cdn.asurascans.com/p1.jpg">',
          '<img src="https://cdn.asurascans.com/p2.jpg">',
          '<img src="https://cdn.asurascans.com/p3.jpg">',
          '<img src="https://cdn.asurascans.com/p2.jpg">',
        ].join(''),
      };
    }
    return { ok: false, status: 404 };
  });

  const res = await fetchFallbackChapterPages('solo-leveling', 'c1');
  assert.equal(res.source, 'Scanlation');
  assert.equal(res.pages.length, 3);
  assert.equal(new Set(res.pages).size, 3);
});

test('katanaCdnFallback strips .256.jpg and .512.jpg thumbnails on uploads.mangadex.org covers', () => {
  const proxied256 =
    'https://us-central1-everglow-1c6db.cloudfunctions.net/proxyMangaImage?url=' +
    encodeURIComponent('https://uploads.mangadex.org/covers/32d76d19-8a05-4db0-9fc2-e0b0648fe9d0/cover.jpg.256.jpg');
  assert.equal(
    katanaCdnFallback(proxied256, 1),
    'https://uploads.mangadex.org/covers/32d76d19-8a05-4db0-9fc2-e0b0648fe9d0/cover.jpg',
  );
  const proxied512 =
    'https://us-central1-everglow-1c6db.cloudfunctions.net/proxyMangaImage?url=' +
    encodeURIComponent('https://uploads.mangadex.org/covers/32d76d19-8a05-4db0-9fc2-e0b0648fe9d0/cover.png.512.jpg');
  assert.equal(
    katanaCdnFallback(proxied512, 1),
    'https://uploads.mangadex.org/covers/32d76d19-8a05-4db0-9fc2-e0b0648fe9d0/cover.png',
  );
});

test('fetchFallbackChapterPages uses direct MangaDex UUID without title search for md- slugs', async (t) => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    urls.push(u);
    if (u.includes('feed')) {
      return { ok: true, json: async () => ({ data: [{ id: 'ch-uuid-1' }] }) };
    }
    if (u.includes('at-home')) {
      return {
        ok: true,
        json: async () => ({
          baseUrl: 'https://uploads.mangadex.org',
          chapter: { hash: 'h1', data: ['1.jpg', '2.jpg'] },
        }),
      };
    }
    return { ok: false, status: 404 };
  });
  const res = await fetchFallbackChapterPages('md-32d76d19-8a05-4db0-9fc2-e0b0648fe9d0', 'c12');
  assert.equal(res.source, 'MangaDex');
  assert.equal(res.pages.length, 2);
  assert.ok(!urls.some((u) => u.includes('title%3D')), 'must not run title search when md- UUID is known');
});

test('searchMangaDexCatalog caches browse results and serves synchronous cache hits with .256.jpg covers', async (t) => {
  let fetches = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    fetches += 1;
    return {
      ok: true,
      json: async () => ({
        total: 1,
        data: [
          {
            id: '32d76d19-8a05-4db0-9fc2-e0b0648fe9d0',
            attributes: { title: { en: 'Solo Leveling' }, status: 'completed', tags: [] },
            relationships: [{ type: 'cover_art', attributes: { fileName: 'cover.jpg' } }],
          },
        ],
      }),
    };
  });
  const opts = { query: 'solo-cache-probe', page: 1, orderBy: 'popular' };
  assert.equal(getCachedMangaDexCatalog(opts), null);
  const first = await searchMangaDexCatalog(opts);
  assert.equal(fetches, 1);
  assert.equal(first.items.length, 1);
  assert.ok(first.items[0].coverUrl.includes('.256.jpg'), `expected .256.jpg thumbnail, got ${first.items[0].coverUrl}`);

  const syncHit = getCachedMangaDexCatalog(opts);
  assert.ok(syncHit);
  assert.equal(syncHit.items[0].slug, 'md-32d76d19-8a05-4db0-9fc2-e0b0648fe9d0');

  const second = await searchMangaDexCatalog(opts);
  assert.equal(fetches, 1, 'second call should hit in-memory cache');
  assert.equal(second.items[0].title, 'Solo Leveling');
});

test('fetchFallbackChapterPages resolves ComicK ck- chapter HID directly without chap= lookup', async (t) => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    urls.push(u);
    if (u.includes('proxyComick') && u.includes(encodeURIComponent('/chapter/abcXYZ'))) {
      return {
        ok: true,
        json: async () => ({
          chapter: { md_images: [{ b2key: 'ck1.jpg' }] },
        }),
      };
    }
    return { ok: false, status: 404 };
  });
  const res = await fetchFallbackChapterPages('ck-series-hid', 'ck-abcXYZ');
  assert.equal(res.source, 'ComicK');
  assert.equal(res.pages.length, 1);
  assert.ok(!urls.some((u) => u.includes('search') || u.includes('chapters')), 'must fetch /chapter/<hid> directly');
});

test('fetchFallbackChapterPages resolves Bato bt- series ID directly without title search', async (t) => {
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    urls.push(u);
    if (u.includes('proxyFetchHtml') && u.includes(encodeURIComponent('https://bato.to/series/98765'))) {
      return {
        ok: true,
        text: async () => '<a href="/chapter/55555">Chapter 7</a>',
      };
    }
    if (u.includes('proxyFetchHtml') && u.includes(encodeURIComponent('https://bato.to/chapter/55555'))) {
      return {
        ok: true,
        text: async () => 'const imgHttps = ["https://img.bato.to/p1.webp", "https://img.bato.to/p2.webp"];',
      };
    }
    return { ok: false, status: 404 };
  });
  const res = await fetchFallbackChapterPages('bt-98765', 'c7');
  assert.equal(res.source, 'Bato');
  assert.equal(res.pages.length, 2);
  assert.ok(!urls.some((u) => u.includes('bato.to%2Fsearch')), 'must not search Bato by numeric ID');
});

test('persisted catalog and detail caches revive ISO date strings back into Date instances', () => {
  const store = new Map();
  const prevLocal = globalThis.localStorage;
  globalThis.localStorage = {
    get length() { return store.size; },
    key(i) { return [...store.keys()][i] ?? null; },
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
    clear() { store.clear(); },
  };
  try {
    const iso = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
    store.set(
      'eg_kdetail_v1:date-revive-test',
      JSON.stringify({
        savedAt: Date.now(),
        value: {
          slug: 'date-revive-test',
          id: '1',
          title: 'Date Revive Test',
          coverUrl: '',
          status: 'ongoing',
          updateText: '',
          summary: '',
          genres: [],
          updateAt: iso,
          latestChapter: { id: 'c10', num: '10', title: 'Ch 10', updateAt: iso },
          recentChapters: [{ id: 'c10', num: '10', title: 'Ch 10', updateAt: iso }],
          altNames: [],
          authors: [],
          artists: [],
          chapters: [{ id: 'c10', num: '10', title: 'Ch 10', updateAt: iso }],
        },
      }),
    );
    const detail = getCachedKatanaDetail('date-revive-test');
    assert.ok(detail);
    assert.ok(detail.updateAt instanceof Date);
    assert.ok(detail.latestChapter?.updateAt instanceof Date);
    assert.ok(detail.chapters[0]?.updateAt instanceof Date);
    assert.match(formatKatanaTime(detail.latestChapter?.updateAt), /\d+ hours? ago|Just now|Today/);
  } finally {
    globalThis.localStorage = prevLocal;
  }
});
