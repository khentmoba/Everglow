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
  fetchKatanaDetail,
  fetchKatanaChapterPages,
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

  // Edge-proxied (or raw) MangaKatana URLs hop to us-central1 Functions on step 1,
  // rotate shards via Functions on steps 2..5, and fall back from .webp/.avif to .jpg on step 6.
  const rawAvif = 'https://i1.mangakatana.com/token/demo/cover.avif';
  assert.equal(
    katanaCdnFallback(rawAvif, 1),
    'https://us-central1-everglow-1c6db.cloudfunctions.net/proxyMangaKatana?url=' +
      encodeURIComponent('https://i1.mangakatana.com/token/demo/cover.webp'),
  );
  assert.equal(
    katanaCdnFallback(rawAvif, 2),
    'https://us-central1-everglow-1c6db.cloudfunctions.net/proxyMangaKatana?url=' +
      encodeURIComponent('https://i6.mangakatana.com/token/demo/cover.webp'),
  );
  assert.equal(
    katanaCdnFallback(rawAvif, 6),
    'https://us-central1-everglow-1c6db.cloudfunctions.net/proxyMangaKatana?url=' +
      encodeURIComponent('https://i1.mangakatana.com/token/demo/cover.jpg'),
  );

  // Edge-wrapped scanlation URLs (hosts outside proxyKatanaImageUrl's allowlist) must also
  // rebase directly to us-central1 Functions preserving /proxyScanlation.
  const edgeAsura =
    'https://everglow-stream.khentplaysmoba.workers.dev/proxyScanlation?url=' +
    encodeURIComponent('https://cdn.asurascans.com/p1.webp');
  assert.equal(
    katanaCdnFallback(edgeAsura, 1),
    'https://us-central1-everglow-1c6db.cloudfunctions.net/proxyScanlation?url=' +
      encodeURIComponent('https://cdn.asurascans.com/p1.webp'),
  );
  assert.equal(
    katanaCdnFallback(edgeAsura, 2),
    'https://us-central1-everglow-1c6db.cloudfunctions.net/proxyScanlation?url=' +
      encodeURIComponent('https://cdn.asurascans.com/p1.jpg'),
  );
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

test('fetchKatanaDetail paginates MangaDex chapter feed past 100 chapters', async (t) => {
  const feedUrls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    if (u.includes('proxyMangaDex') && u.includes(encodeURIComponent('/manga/md-paged-id?'))) {
      return {
        ok: true,
        json: async () => ({
          data: {
            id: 'md-paged-id',
            attributes: { title: { en: 'Long Series' }, status: 'ongoing', tags: [] },
            relationships: [],
          },
        }),
      };
    }
    if (u.includes('proxyMangaDex') && u.includes(encodeURIComponent('/feed'))) {
      feedUrls.push(decodeURIComponent(u.split('path=')[1]));
      const m = /offset=(\d+)/.exec(decodeURIComponent(u));
      const offset = m ? Number(m[1]) : 0;
      const total = 650;
      const limit = /limit=500/.test(decodeURIComponent(u)) ? 500 : 100;
      const count = Math.max(0, Math.min(limit, total - offset));
      const data = Array.from({ length: count }, (_, i) => {
        const num = total - (offset + i);
        return {
          id: `ch-${num}`,
          attributes: { chapter: String(num), title: `Ep ${num}`, publishAt: '2026-01-01T00:00:00Z', translatedLanguage: 'en' },
          relationships: [],
        };
      });
      return { ok: true, json: async () => ({ total, data }) };
    }
    return { ok: false, status: 404 };
  });

  const detail = await fetchKatanaDetail('md-md-paged-id', { force: true });
  assert.ok(detail);
  assert.equal(detail.chapters.length, 650, `expected all 650 chapters, got ${detail.chapters.length} (calls: ${feedUrls.join(' | ')})`);
  assert.equal(detail.chapters[0].num, '650');
  assert.equal(detail.chapters[649].num, '1');
});

test('fetchKatanaDetail paginates ComicK chapters past 100', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    const decoded = decodeURIComponent(u);
    if (u.includes('proxyComick') && decoded.includes('comic/ckpaged') && !decoded.includes('/chapters')) {
      return {
        ok: true,
        json: async () => ({ comic: { hid: 'ckpaged', title: 'ComicK Long', status: 1 } }),
      };
    }
    if (u.includes('proxyComick') && decoded.includes('comic/ckpaged/chapters')) {
      const m = /page=(\d+)/.exec(decoded);
      const page = m ? Number(m[1]) : 1;
      const total = 125;
      const start = (page - 1) * 100;
      const count = Math.max(0, Math.min(100, total - start));
      const chapters = Array.from({ length: count }, (_, i) => {
        const num = total - (start + i);
        return { hid: `h${num}`, chap: String(num), title: `Ep ${num}`, lang: 'en' };
      });
      return { ok: true, json: async () => ({ total, chapters }) };
    }
    return { ok: false, status: 404 };
  });

  const detail = await fetchKatanaDetail('ck-ckpaged', { force: true });
  assert.ok(detail);
  assert.equal(detail.chapters.length, 125, `expected all 125 ComicK chapters, got ${detail.chapters.length}`);
});

test('fetchKatanaDetail parses MangaKatana source, latestChapter, chapterCount, and updateAt, and never caches a degraded fallback', async (t) => {
  let mode = 'fallback';
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    if (u.includes('proxyFetchHtml')) {
      if (mode === 'fallback') return { ok: false, status: 502 };
      return {
        ok: true,
        status: 200,
        text: async () => `
          <html>
            <head><link rel="canonical" href="https://mangakatana.com/manga/test-series.99" /></head>
            <body>
              <div data-id="99"></div>
              <h1 class="heading">Test Series</h1>
              <div class="d-cell-small value status ongoing">ongoing</div>
              <table>
                <tr data-jump="0"><td><div class="chapter"><a href="https://mangakatana.com/manga/test-series.99/c200">Chapter 200</a></div></td><td><div class="update_time">Dec-18-2026</div></td></tr>
                <tr data-jump="0"><td><div class="chapter"><a href="https://mangakatana.com/manga/test-series.99/c1">Chapter 1</a></div></td><td><div class="update_time">Jan-01-2022</div></td></tr>
              </table>
            </body>
          </html>`,
      };
    }
    if (u.includes('proxyMangaDex') && decodeURIComponent(u).includes('/manga?')) {
      return {
        ok: true,
        json: async () => ({
          data: [{ id: 'fallback-md', attributes: { title: { en: 'Test Series' }, status: 'ongoing', tags: [] }, relationships: [] }],
        }),
      };
    }
    if (u.includes('proxyMangaDex') && u.includes('/feed')) {
      return { ok: true, json: async () => ({ total: 1, data: [{ id: 'c1', attributes: { chapter: '1', translatedLanguage: 'en' }, relationships: [] }] }) };
    }
    return { ok: false, status: 404 };
  });

  const degraded = await fetchKatanaDetail('test-series.99');
  assert.ok(degraded);
  assert.equal(degraded.source, 'mangadex');
  assert.equal(getCachedKatanaDetail('test-series.99'), null, 'must not cache degraded MangaDex fallback under a MangaKatana slug');

  mode = 'katana';
  const fresh = await fetchKatanaDetail('test-series.99');
  assert.ok(fresh);
  assert.equal(fresh.source, 'mangakatana');
  assert.equal(fresh.chapters.length, 2);
  assert.equal(fresh.latestChapter?.num, '200');
  assert.equal(fresh.chapterCount, 200);
  assert.ok(fresh.chapters[0].updateAt instanceof Date);
});

test('searchMangaDexCatalog prefers English altTitles for romaji manhwa/manhua and keeps romaji in altNames', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({
      total: 1,
      data: [
        {
          id: '32d76d19-8a05-4db0-9fc2-e0b0648fe9d0',
          attributes: {
            title: { 'ko-ro': 'Na Honjaman Level-Up' },
            altTitles: [{ en: 'Solo Leveling' }, { ko: '나 혼자만 레벨업' }],
            status: 'completed',
            tags: [],
          },
          relationships: [],
        },
      ],
    }),
  }));

  const res = await searchMangaDexCatalog({ query: 'solo-en-alt-probe', page: 1, force: true });
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].title, 'Solo Leveling');
  assert.ok(res.items[0].altNames.includes('Na Honjaman Level-Up'));
});

test('fetchKatanaDetail enriches incomplete or externalUrl-only md- entries with MangaKatana chapters and routes reader pages to the mirror', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    const decoded = decodeURIComponent(u);
    if (u.includes('proxyMangaDex') && decoded.includes('/manga/orv-md-uuid?')) {
      return {
        ok: true,
        json: async () => ({
          data: {
            id: 'orv-md-uuid',
            attributes: {
              title: { 'ko-ro': 'Jeonjijeok Dokja Sijeom' },
              altTitles: [{ en: "Omniscient Reader's Viewpoint" }],
              status: 'ongoing',
              tags: [],
            },
            relationships: [],
          },
        }),
      };
    }
    if (u.includes('proxyMangaDex') && decoded.includes('/feed')) {
      return {
        ok: true,
        json: async () => ({
          total: 2,
          data: [
            {
              id: 'ext-1',
              attributes: {
                chapter: '15',
                title: 'External Only',
                externalUrl: 'https://www.webtoons.com/example',
                pages: 0,
                translatedLanguage: 'en',
              },
              relationships: [],
            },
            {
              id: 'ext-2',
              attributes: {
                chapter: '14',
                title: 'Readable',
                pages: 20,
                translatedLanguage: 'en',
              },
              relationships: [],
            },
          ],
        }),
      };
    }
    if (u.includes('proxyFetchHtml') && decoded.includes('search=')) {
      return {
        ok: true,
        status: 200,
        text: async () => `
          <html>
            <head><link rel="canonical" href="https://mangakatana.com/manga/omniscient-readers-viewpoint.24674" /></head>
            <body>
              <div data-id="24674"></div>
              <h1 class="heading">Omniscient Reader&#39;s Viewpoint</h1>
              <div class="d-cell-small value status ongoing">ongoing</div>
              <table>
                <tr data-jump="0"><td><div class="chapter"><a href="https://mangakatana.com/manga/omniscient-readers-viewpoint.24674/c321">Chapter 321</a></div></td><td><div class="update_time">Dec-18-2026</div></td></tr>
                <tr data-jump="0"><td><div class="chapter"><a href="https://mangakatana.com/manga/omniscient-readers-viewpoint.24674/c150">Chapter 150</a></div></td><td><div class="update_time">Jan-01-2024</div></td></tr>
                <tr data-jump="0"><td><div class="chapter"><a href="https://mangakatana.com/manga/omniscient-readers-viewpoint.24674/c1">Chapter 1</a></div></td><td><div class="update_time">Jan-01-2021</div></td></tr>
              </table>
            </body>
          </html>`,
      };
    }
    if (u.includes('proxyFetchHtml') && decoded.includes('/manga/omniscient-readers-viewpoint.24674/c150')) {
      return {
        ok: true,
        status: 200,
        text: async () => "<html><script>var thzq=['https://i1.mangakatana.com/orv/150/1.jpg','https://i1.mangakatana.com/orv/150/2.jpg'];</script></html>",
      };
    }
    return { ok: false, status: 404 };
  });

  const detail = await fetchKatanaDetail('md-orv-md-uuid', { force: true });
  assert.ok(detail);
  assert.equal(detail.slug, 'md-orv-md-uuid');
  assert.equal(detail.title, "Omniscient Reader's Viewpoint");
  assert.equal(detail.katanaSlug, 'omniscient-readers-viewpoint.24674');
  assert.equal(detail.chapters.length, 3);
  assert.equal(detail.latestChapter?.num, '321');

  const pages = await fetchKatanaChapterPages('md-orv-md-uuid', 'c150');
  assert.deepEqual(pages, [
    'https://i1.mangakatana.com/orv/150/1.jpg',
    'https://i1.mangakatana.com/orv/150/2.jpg',
  ]);
});

test('fetchKatanaDetail does not downgrade an md- entry when MangaDex has more readable chapters than MangaKatana', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    const decoded = decodeURIComponent(u);
    if (u.includes('proxyMangaDex') && decoded.includes('/manga/md-more-chapters?')) {
      return {
        ok: true,
        json: async () => ({
          data: {
            id: 'md-more-chapters',
            attributes: { title: { en: 'Unique Indie Manga' }, status: 'ongoing', tags: [] },
            relationships: [],
          },
        }),
      };
    }
    if (u.includes('proxyMangaDex') && decoded.includes('/feed')) {
      return {
        ok: true,
        json: async () => ({
          total: 3,
          data: [
            { id: 'c3', attributes: { chapter: '3', pages: 18, translatedLanguage: 'en' }, relationships: [] },
            { id: 'c2', attributes: { chapter: '2', pages: 18, translatedLanguage: 'en' }, relationships: [] },
            { id: 'c1', attributes: { chapter: '1', pages: 18, translatedLanguage: 'en' }, relationships: [] },
          ],
        }),
      };
    }
    if (u.includes('proxyFetchHtml') && decoded.includes('search=')) {
      return {
        ok: true,
        status: 200,
        text: async () => `
          <html>
            <head><link rel="canonical" href="https://mangakatana.com/manga/unique-indie-manga.1" /></head>
            <body>
              <div data-id="1"></div>
              <h1 class="heading">Unique Indie Manga</h1>
              <table>
                <tr data-jump="0"><td><div class="chapter"><a href="https://mangakatana.com/manga/unique-indie-manga.1/c1">Chapter 1</a></div></td><td><div class="update_time">Jan-01-2025</div></td></tr>
              </table>
            </body>
          </html>`,
      };
    }
    return { ok: false, status: 404 };
  });

  const detail = await fetchKatanaDetail('md-md-more-chapters', { force: true });
  assert.ok(detail);
  assert.equal(detail.chapters.length, 3);
  assert.equal(detail.katanaSlug, undefined);
});

test('fetchKatanaDetail retries once when MangaKatana returns HTTP 200 with an empty body', async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    const u = String(url);
    if (u.includes('proxyFetchHtml') && decodeURIComponent(u).includes('/manga/retry-series.77')) {
      attempts += 1;
      if (attempts === 1) {
        return { ok: true, status: 200, text: async () => '' };
      }
      return {
        ok: true,
        status: 200,
        text: async () => `
          <html>
            <body>
              <div data-id="77"></div>
              <h1 class="heading">Retry Series</h1>
              <table>
                <tr data-jump="0"><td><div class="chapter"><a href="https://mangakatana.com/manga/retry-series.77/c50">Chapter 50</a></div></td><td><div class="update_time">Dec-18-2026</div></td></tr>
              </table>
            </body>
          </html>`,
      };
    }
    return { ok: false, status: 404 };
  });

  const detail = await fetchKatanaDetail('retry-series.77', { force: true });
  assert.ok(detail);
  assert.equal(attempts, 2);
  assert.equal(detail.source, 'mangakatana');
  assert.equal(detail.chapters.length, 1);
  assert.equal(detail.latestChapter?.num, '50');
});
