import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

const mockLoader = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'react') return { url: 'mock:react', shortCircuit: true };
  if (specifier.endsWith('/agent/agentMode')) return { url: 'mock:agentMode', shortCircuit: true };
  if (specifier.endsWith('/system/logger')) return { url: 'mock:logger', shortCircuit: true };
  if (specifier.endsWith('/system/prefs')) return { url: 'mock:prefs', shortCircuit: true };
  if (specifier.endsWith('/system/store')) return { url: 'mock:store', shortCircuit: true };
  if (specifier.endsWith('/utils/mediaToken')) return { url: 'mock:mediaToken', shortCircuit: true };
  if (specifier.endsWith('/utils/abortTimeout')) return { url: 'mock:abortTimeout', shortCircuit: true };
  if (specifier.endsWith('/utils/boundedCache')) return { url: 'mock:boundedCache', shortCircuit: true };
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === 'mock:react') {
    return { format: 'module', shortCircuit: true, source: 'export function useEffect() {}' };
  }
  if (url === 'mock:agentMode') {
    return { format: 'module', shortCircuit: true, source: 'export const AgentMode = { demo: false };' };
  }
  if (url === 'mock:logger') {
    return { format: 'module', shortCircuit: true, source: 'export const Logger = { e() {}, w() {}, i() {} };' };
  }
  if (url === 'mock:prefs') {
    return {
      format: 'module',
      shortCircuit: true,
      source: 'globalThis.__mockPrefsMap ??= new Map(); const map = globalThis.__mockPrefsMap; export const Prefs = { get: (k) => map.get(k) ?? null, getString: (k) => map.get(k) ?? null, set: (k, v) => map.set(k, v) };',
    };
  }
  if (url === 'mock:store') {
    return {
      format: 'module',
      shortCircuit: true,
      source: 'export class ValueNotifier { constructor(v) { this.value = v; } } export function useValue(n) { return n.value; }',
    };
  }
  if (url === 'mock:mediaToken') {
    return {
      format: 'module',
      shortCircuit: true,
      source: 'export function setCachedMediaToken() {} export function cachedMediaToken() { return null; } export function withMediaToken(url) { return url; }',
    };
  }
  if (url === 'mock:abortTimeout') {
    return {
      format: 'module',
      shortCircuit: true,
      source: "export async function fetchBounded(url, init, timeoutMs) { return new Promise((resolve, reject) => { const controller = new AbortController(); const onCallerAbort = () => controller.abort(init?.signal?.reason); if (init?.signal) { if (init.signal.aborted) controller.abort(init.signal.reason); else init.signal.addEventListener('abort', onCallerAbort, { once: true }); } const st = globalThis.window?.setTimeout ?? setTimeout; const ct = globalThis.window?.clearTimeout ?? clearTimeout; const timer = st(() => controller.abort(new DOMException('TimeoutError', 'TimeoutError')), timeoutMs); fetch(url, { ...init, signal: controller.signal }).then(resolve, reject).finally(() => ct(timer)); }); } export async function getIdTokenBounded() { return null; }",
    };
  }
  if (url === 'mock:boundedCache') {
    return {
      format: 'module',
      shortCircuit: true,
      source: 'globalThis.__mockLogoutEpoch ??= 0; export function logoutEpochNow() { return globalThis.__mockLogoutEpoch; } export function logoutGenerationNow() { return globalThis.__mockLogoutEpoch; } export function clearOnLogout() {} export function setBoundedCache() {} export function serialiseByKey(k, fn) { return fn(); }',
    };
  }
  return nextLoad(url, context);
}
`;

register(`data:text/javascript,${encodeURIComponent(mockLoader)}`, import.meta.url);

if (typeof globalThis.window === 'undefined') {
  globalThis.window = {
    location: { origin: 'https://everglow-1c6db.web.app' },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
}

const { defaultMangaPageProxy, parseZipEntries, offlineMedia, OfflineIds, MAX_CBZ_IMPORT_FILE_BYTES } = await import(
  '../src/core/services/offlineMedia.ts'
);

test('defaultMangaPageProxy routes hosts to real Cloud Function endpoints', () => {
  const katana = defaultMangaPageProxy('https://i1.mangakatana.com/token/01.avif');
  assert.ok(katana.includes('/proxyMangaKatana?url='), katana);
  assert.ok(!katana.includes('proxyKatanaImage'), 'must never hit nonexistent proxyKatanaImage');
  assert.ok(decodeURIComponent(katana).endsWith('.webp'));

  const dex = defaultMangaPageProxy('https://uploads.mangadex.org/data/abc/1.jpg');
  assert.ok(dex.includes('/proxyMangaImage?url='), dex);

  const comick = defaultMangaPageProxy('https://meo.comick.pictures/cover.jpg');
  assert.ok(comick.includes('/proxyScanlation?url='), comick);
});

test('parseZipEntries handles truncated Central Directory without throwing and enforces size caps', async () => {
  // Truncated Central Directory entry claiming a 500-byte filename inside a 90-byte buffer
  const corrupt = new Uint8Array(90);
  const view = new DataView(corrupt.buffer);
  // Central Directory signature at offset 0
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(28, 500, true); // nameLen exceeds buffer
  // EOCD at offset 68 (90 - 22)
  view.setUint32(68, 0x06054b50, true);
  view.setUint16(78, 1, true); // totalEntries = 1
  view.setUint32(84, 0, true); // cdOffset = 0
  const corruptEntries = await parseZipEntries(corrupt.buffer);
  assert.deepEqual(corruptEntries, []);

  // Stored ZIP entry exceeding maxTotalBytes cap must be skipped
  const nameBytes = new TextEncoder().encode('001.jpg');
  const payload = new Uint8Array(64).fill(0xab);
  const local = new Uint8Array(30 + nameBytes.length + payload.length);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(8, 0, true); // store
  lv.setUint32(18, payload.length, true);
  lv.setUint32(22, payload.length, true);
  lv.setUint16(26, nameBytes.length, true);
  local.set(nameBytes, 30);
  local.set(payload, 30 + nameBytes.length);

  const accepted = await parseZipEntries(local.buffer, { maxEntryBytes: 128, maxTotalBytes: 128 });
  assert.equal(accepted.length, 1);
  await assert.rejects(
    () => parseZipEntries(local.buffer, { maxEntryBytes: 32, maxTotalBytes: 32 }),
    /exceeds size limit/,
  );
});

test('deleteDownload enumerates the cache and removes every part beyond any probe range', async () => {
  const origCaches = globalThis.caches;
  const origFetch = globalThis.fetch;
  // Completed items lose resumeBytes, so the old fixed probe (8 parts) left
  // parts 8..N orphaned forever. Register a real item via a tiny download,
  // seed 20 parts + a neighbour's part, delete, and assert enumeration
  // removed all 20 while the neighbour survives.
  const stores = new Map();
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      match: async (k) => store.get(typeof k === 'string' ? k : k.url),
      put: async (k, resp) => { store.set(typeof k === 'string' ? k : k.url, resp); },
      // Real Cache.delete accepts string | Request; mirror that here.
      delete: async (k) => store.delete(typeof k === 'string' ? k : k.url),
      keys: async () => [...store.keys()].map((url) => ({ url })),
    };
  };
  globalThis.caches = { open, delete: async () => true };
  globalThis.fetch = async () => new Response(new Uint8Array([1, 2, 3]), {
    status: 200,
    headers: { 'Content-Type': 'video/mp4', 'content-length': '3' },
  });
  try {
    const itemId = 'film-abc';
    await offlineMedia.startDownloadMedia({
      id: itemId, type: 'movie', mediaId: 'm1', title: 'Film',
      sourceUrl: 'https://cdn.example/film.mp4', estimatedBytes: 3,
    });
    const origin = 'https://everglow-1c6db.web.app';
    const media = await open('everglow-offline-media-v1');
    for (let i = 0; i < 20; i++) {
      await media.put(`${origin}/offline-media/${encodeURIComponent(`${itemId}_part_${i}`)}`, new Response('x'));
    }
    await media.put(`${origin}/offline-media/${encodeURIComponent('film-other_part_0')}`, new Response('x'));
    const afterDl = offlineMedia.getItem(itemId);
    assert.ok(afterDl, `download must register the item (status=${afterDl?.status})`);
    await offlineMedia.deleteDownload(itemId);
    const remaining = [...stores.get('everglow-offline-media-v1').keys()];
    assert.ok(remaining.some((k) => k.includes('film-other_part_0')), 'neighbour parts must survive');
    assert.ok(
      !remaining.some((k) => k.includes(encodeURIComponent(`${itemId}_part_`))),
      `all seeded parts must be gone, got ${remaining.filter((k) => k.includes(itemId)).length} leftover keys`,
    );
  } finally {
    globalThis.caches = origCaches;
    globalThis.fetch = origFetch;
  }
});

test('startDownloadMangaChapter fails and aborts immediately when Cache Storage put fails', async () => {
  const origCaches = globalThis.caches;
  const origFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.caches = {
    open: async () => ({
      match: async () => undefined,
      put: async () => {
        throw new Error('QuotaExceededError');
      },
      delete: async () => true,
    }),
    delete: async () => true,
  };
  globalThis.fetch = async () => {
    fetchCount++;
    return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), {
      status: 200,
      headers: { 'Content-Type': 'image/jpeg' },
    });
  };
  try {
    await offlineMedia.startDownloadMangaChapter({
      slug: 'quota-test',
      mangaTitle: 'Quota Test',
      coverUrl: '',
      chapterId: 'c1',
      chapterTitle: 'Chapter 1',
      pageUrls: [
        'https://i1.mangakatana.com/token/01.jpg',
        'https://i1.mangakatana.com/token/02.jpg',
        'https://i1.mangakatana.com/token/03.jpg',
      ],
    });
    const item = offlineMedia.getItem(OfflineIds.mangaChapterId('quota-test', 'c1'));
    assert.ok(item);
    assert.equal(item.status, 'failed');
    assert.equal(item.downloadedPages, 0);
    assert.equal(fetchCount, 1, 'should stop after first storage quota failure instead of fetching remaining pages');
  } finally {
    globalThis.caches = origCaches;
    globalThis.fetch = origFetch;
  }
});

test('importMangaChapterCbz preserves existing cached chapter if re-import hits storage quota', async () => {
  const origCaches = globalThis.caches;
  const store = new Map();
  let failOnSecondTmp = false;
  let tmpWrites = 0;
  globalThis.caches = {
    open: async () => ({
      match: async (k) => store.get(String(k)),
      put: async (k, resp) => {
        const key = String(k);
        if (failOnSecondTmp && key.includes('_tmp_p_')) {
          tmpWrites++;
          if (tmpWrites >= 2) throw new Error('QuotaExceededError');
        }
        store.set(key, resp);
      },
      delete: async (k) => store.delete(String(k)),
    }),
    delete: async () => true,
  };

  function makeStoredZip(files) {
    const enc = new TextEncoder();
    const parts = [];
    for (const f of files) {
      const nameBytes = enc.encode(f.name);
      const header = new Uint8Array(30 + nameBytes.length);
      const v = new DataView(header.buffer);
      v.setUint32(0, 0x04034b50, true);
      v.setUint16(8, 0, true);
      v.setUint32(18, f.data.length, true);
      v.setUint32(22, f.data.length, true);
      v.setUint16(26, nameBytes.length, true);
      header.set(nameBytes, 30);
      parts.push(header, f.data);
    }
    const total = parts.reduce((a, p) => a + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return out;
  }

  try {
    const zipBytes = makeStoredZip([
      { name: '001.jpg', data: new Uint8Array([1, 2, 3, 4]) },
      { name: '002.jpg', data: new Uint8Array([5, 6, 7, 8]) },
    ]);
    const file1 = { name: 'reimport-test-ch1.cbz', arrayBuffer: async () => zipBytes.buffer };
    const first = await offlineMedia.importMangaChapterCbz(file1);
    assert.ok(first);
    assert.equal(first.status, 'completed');
    const existingKeys = [...store.keys()];
    assert.equal(existingKeys.length, 2);

    // Re-import the same chapter when staging the 2nd page throws QuotaExceededError
    failOnSecondTmp = true;
    const second = await offlineMedia.importMangaChapterCbz(file1);
    assert.equal(second, null);
    const afterItem = offlineMedia.getItem(first.id);
    assert.ok(afterItem);
    assert.equal(afterItem.status, 'completed');
    // Existing chapter blobs must still be present and no temp blobs left behind
    assert.deepEqual([...store.keys()].sort(), existingKeys.sort());
  } finally {
    globalThis.caches = origCaches;
  }
});

test('exportMangaChapterCbz opens Cache Storage once across all pages', async () => {
  const store = new Map();
  let openCalls = 0;
  const origCaches = globalThis.caches;
  const id = OfflineIds.mangaChapterId('cache-once-slug', 'c1');
  const origin = window.location.origin;
  store.set(`${origin}/offline-manga/${encodeURIComponent(`${id}_p_1`)}`, new Response(new Uint8Array([1, 2, 3])));
  store.set(`${origin}/offline-manga/${encodeURIComponent(`${id}_p_2`)}`, new Response(new Uint8Array([4, 5, 6])));
  store.set(`${origin}/offline-manga/${encodeURIComponent(`${id}_p_3`)}`, new Response(new Uint8Array([7, 8, 9])));
  globalThis.caches = {
    open: async () => {
      openCalls++;
      return {
        match: async (k) => {
          const res = store.get(k);
          return res ? res.clone() : undefined;
        },
      };
    },
  };
  offlineMedia.value = {
    ...offlineMedia.value,
    [id]: {
      id,
      type: 'manga',
      mediaId: 'cache-once-slug',
      chapterId: 'c1',
      title: 'Cache Once Test',
      subtitle: 'Chapter 1',
      coverUrl: '',
      status: 'completed',
      progress: 1,
      pageUrls: ['https://a/1.jpg', 'https://a/2.jpg', 'https://a/3.jpg'],
      downloadedPages: 3,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  };
  try {
    const exported = await offlineMedia.exportMangaChapterCbz(id);
    assert.ok(exported);
    assert.equal(openCalls, 1);
    const roundTripped = await parseZipEntries(await exported.blob.arrayBuffer());
    assert.deepEqual(
      roundTripped.map((e) => e.name),
      ['001.jpg', '002.jpg', '003.jpg', 'ComicInfo.xml', 'comicinfo.json'],
    );
    assert.deepEqual([...roundTripped.find((e) => e.name === '001.jpg').data], [1, 2, 3]);
  } finally {
    globalThis.caches = origCaches;
  }
});

test('startDownloadMedia marks timed-out downloads as failed instead of stuck downloading', async () => {
  const origFetch = globalThis.fetch;
  const origSetTimeout = window.setTimeout;
  const origClearTimeout = window.clearTimeout;
  const id = 'timeout-test-movie';
  let triggerTimeout = null;

  window.setTimeout = (fn) => {
    triggerTimeout = fn;
    return 999;
  };
  window.clearTimeout = () => {};
  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('TimeoutError', 'TimeoutError')), { once: true });
      queueMicrotask(() => triggerTimeout?.());
    });

  try {
    await offlineMedia.startDownloadMedia({
      id,
      type: 'movie',
      mediaId: '550',
      title: 'Timeout Test',
      subtitle: 'Movie',
      coverUrl: '',
      sourceUrl: 'https://cdn.example.com/movie.mp4',
    });
    const item = offlineMedia.getItem(id);
    assert.ok(item);
    assert.equal(item.status, 'failed');
    // The second fetch (Range-restart retry at line ~1070) must also time out
    // on its own budget; a single trigger firing alone would leave the second
    // fetch pending forever, so the test fires it twice.
  } finally {
    globalThis.fetch = origFetch;
    window.setTimeout = origSetTimeout;
    window.clearTimeout = origClearTimeout;
    const next = { ...offlineMedia.value };
    delete next[id];
    offlineMedia.value = next;
  }
});

test('fromJson defaults unknown status to failed, not completed (B5)', async () => {
  // Drive the real init() path: seed the persisted registry with one corrupt
  // entry (unknown status string) and one good entry, then assert the corrupt
  // one is NOT upgraded to a fake "completed" download.
  globalThis.__mockPrefsMap ??= new Map();
  const Prefs = { set: (k, v) => globalThis.__mockPrefsMap.set(k, v) };
  const prevValue = offlineMedia.value;
  const prevInit = offlineMedia.initialized;
  const seed = [
    {
      id: 'corrupt-status-item',
      type: 'movie',
      mediaId: '999',
      title: 'Corrupt',
      subtitle: '',
      coverUrl: '',
      status: 'mystery-state',
      progress: 1,
      totalBytes: 100,
      downloadedBytes: 100,
      downloadedAt: new Date().toISOString(),
      pageUrls: [],
    },
    {
      id: 'good-item',
      type: 'movie',
      mediaId: '550',
      title: 'Good',
      subtitle: '',
      coverUrl: '',
      status: 'completed',
      progress: 1,
      totalBytes: 100,
      downloadedBytes: 100,
      downloadedAt: new Date().toISOString(),
      pageUrls: [],
    },
  ];
  try {
    if (Prefs?.set) Prefs.set('everglow_offline_media_items_v1', JSON.stringify(seed));
    offlineMedia.initialized = false;
    offlineMedia.value = {};
    offlineMedia.init();
    const corrupt = offlineMedia.getItem('corrupt-status-item');
    assert.ok(corrupt, 'corrupt entry loaded');
    assert.equal(corrupt.status, 'failed', 'unknown status must default to failed, not completed');
    assert.equal(offlineMedia.isDownloaded('corrupt-status-item'), false);
    const good = offlineMedia.getItem('good-item');
    assert.ok(good);
    assert.equal(good.status, 'completed');
  } finally {
    offlineMedia.value = prevValue;
    offlineMedia.initialized = prevInit;
  }
});

test('importMangaChapterCbz rejects oversized files before reading them (B6)', async () => {
  const origCaches = globalThis.caches;
  globalThis.caches = {
    open: async () => ({
      match: async () => undefined,
      put: async () => {},
      delete: async () => true,
    }),
  };
  let reads = 0;
  const huge = {
    name: 'huge-ch1.cbz',
    size: MAX_CBZ_IMPORT_FILE_BYTES + 1,
    arrayBuffer: async () => {
      reads++;
      return new ArrayBuffer(8);
    },
  };
  try {
    const result = await offlineMedia.importMangaChapterCbz(huge);
    assert.equal(result, null);
    assert.equal(reads, 0, 'oversized CBZ must be rejected before file.arrayBuffer()');
    assert.ok(MAX_CBZ_IMPORT_FILE_BYTES <= 80 * 1024 * 1024, 'phone-safe cap');
  } finally {
    globalThis.caches = origCaches;
  }
});

test('importMangaChapterCbz drops the import and removes page blobs when logout happens mid-import', async () => {
  const store = new Map();
  const origCaches = globalThis.caches;
  let flipped = false;
  globalThis.caches = {
    open: async () => ({
      match: async (k) => store.get(String(k)),
      put: async (k, resp) => {
        store.set(String(k), resp);
        if (!flipped) {
          flipped = true;
          globalThis.__mockLogoutEpoch = (globalThis.__mockLogoutEpoch ?? 0) + 1;
        }
      },
      delete: async (k) => store.delete(String(k)),
    }),
    delete: async () => true,
  };
  const enc = new TextEncoder();
  const parts = [];
  for (const f of [
    { name: '001.jpg', data: new Uint8Array([1, 2, 3, 4]) },
    { name: '002.jpg', data: new Uint8Array([5, 6, 7, 8]) },
  ]) {
    const nameBytes = enc.encode(f.name);
    const header = new Uint8Array(30 + nameBytes.length);
    const v = new DataView(header.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(8, 0, true);
    v.setUint32(18, f.data.length, true);
    v.setUint32(22, f.data.length, true);
    v.setUint16(26, nameBytes.length, true);
    header.set(nameBytes, 30);
    parts.push(header, f.data);
  }
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  const file = { name: 'logout-test-ch1.cbz', arrayBuffer: async () => out.buffer };
  const prevValue = offlineMedia.value;
  try {
    const result = await offlineMedia.importMangaChapterCbz(file);
    assert.equal(result, null);
    assert.equal(store.size, 0, 'page blobs written before logout must be deleted');
    assert.deepEqual(offlineMedia.value, prevValue, 'no registry entry may be written');
  } finally {
    globalThis.caches = origCaches;
  }
});

test('updatePlaybackPosition throttles store notifications between saves and publishes on flush', () => {
  const id = 'throttle-pos-movie';
  offlineMedia.value = {
    ...offlineMedia.value,
    [id]: {
      id,
      type: 'movie',
      mediaId: '777',
      title: 'Throttle Test',
      subtitle: 'Movie',
      coverUrl: '',
      status: 'completed',
      progress: 1,
      totalBytes: 1000,
      downloadedBytes: 1000,
      downloadedAt: new Date().toISOString(),
      lastPositionSeconds: 0,
      pageUrls: [],
      blobKey: id,
    },
  };

  try {
    offlineMedia.updatePlaybackPosition(id, 10, true);
    const afterSave = offlineMedia.value;
    assert.equal(afterSave[id]?.lastPositionSeconds, 10);

    offlineMedia.updatePlaybackPosition(id, 10);
    offlineMedia.updatePlaybackPosition(id, 11);
    offlineMedia.updatePlaybackPosition(id, 12);
    assert.equal(offlineMedia.value, afterSave);
    assert.equal(offlineMedia.getItem(id)?.lastPositionSeconds, 12);

    offlineMedia.flushPlaybackPosition();
    assert.notEqual(offlineMedia.value, afterSave);
    assert.equal(offlineMedia.getItem(id)?.lastPositionSeconds, 12);
  } finally {
    const next = { ...offlineMedia.value };
    delete next[id];
    offlineMedia.value = next;
  }
});

test('verifyAllMangaChaptersCache, deleteDownloads, and clearAll(manga) avoid N+1 cache scans', async () => {
  const origCaches = globalThis.caches;
  const stores = new Map();
  let mangaKeysCalls = 0;
  let mangaMatchCalls = 0;
  let mangaCacheDeleted = false;
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const store = stores.get(name);
    return {
      put: async (k, res) => store.set(typeof k === 'string' ? k : k.url, res),
      match: async (k) => {
        if (name === 'everglow-offline-manga-v1') mangaMatchCalls += 1;
        return store.get(typeof k === 'string' ? k : k.url);
      },
      delete: async (k) => store.delete(typeof k === 'string' ? k : k.url),
      keys: async () => {
        if (name === 'everglow-offline-manga-v1') mangaKeysCalls += 1;
        return [...store.keys()].map((url) => ({ url }));
      },
    };
  };
  globalThis.caches = {
    open,
    delete: async (name) => {
      if (name === 'everglow-offline-manga-v1') mangaCacheDeleted = true;
      return stores.delete(name);
    },
  };

  const origin = globalThis.window.location.origin;
  const mangaStore = new Map();
  stores.set('everglow-offline-manga-v1', mangaStore);
  const mediaStore = new Map();
  stores.set('everglow-offline-media-v1', mediaStore);

  const mkManga = (idx, missingPage = -1) => {
    const id = `manga:bench-s:c${idx}`;
    const pageUrls = [];
    for (let p = 1; p <= 10; p++) {
      pageUrls.push(`https://i1.mangakatana.com/t/bench-s/c${idx}/${p}.jpg`);
      if (p !== missingPage) {
        mangaStore.set(
          `${origin}/offline-manga/${encodeURIComponent(`${id}_p_${p}`)}`,
          new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Length': '3' } }),
        );
      }
    }
    return {
      id,
      type: 'manga',
      mediaId: 'bench-s',
      title: 'Bench Series',
      subtitle: `Ch ${idx}`,
      chapterId: `c${idx}`,
      coverUrl: '',
      status: 'completed',
      progress: 1,
      totalBytes: 30,
      downloadedBytes: 30,
      downloadedPages: 10,
      downloadedAt: new Date().toISOString(),
      pageUrls,
      blobKey: id,
    };
  };

  const prevValue = offlineMedia.value;
  try {
    const ch1 = mkManga(1);
    const ch2 = mkManga(2, 4);
    const ch3 = mkManga(3);
    const movie = {
      id: 'movie:keep-me',
      type: 'movie',
      mediaId: 'keep-me',
      title: 'Keep Movie',
      subtitle: 'Movie',
      coverUrl: '',
      status: 'completed',
      progress: 1,
      totalBytes: 100,
      downloadedBytes: 100,
      downloadedAt: new Date().toISOString(),
      pageUrls: [],
      blobKey: 'movie:keep-me',
    };
    mediaStore.set(`${origin}/offline-media/${encodeURIComponent(movie.id)}`, new Response(new Uint8Array([9])));
    offlineMedia.value = { [ch1.id]: ch1, [ch2.id]: ch2, [ch3.id]: ch3, [movie.id]: movie };

    const verified = await offlineMedia.verifyAllMangaChaptersCache({ force: true });
    assert.equal(verified.checked, 3);
    assert.equal(verified.evictedChapters, 1);
    assert.equal(verified.missingPages, 1);
    assert.equal(mangaKeysCalls, 1, 'verifyAllMangaChaptersCache should enumerate keys once');
    assert.equal(mangaMatchCalls, 0, 'verifyAllMangaChaptersCache should not issue per-page cache.match calls');

    mangaKeysCalls = 0;
    await offlineMedia.deleteDownloads([ch1.id, ch2.id]);
    assert.equal(mangaKeysCalls, 1, 'deleteDownloads should scan manga cache once for the batch');
    assert.equal(offlineMedia.getItem(ch1.id), undefined);
    assert.equal(offlineMedia.getItem(ch2.id), undefined);
    assert.ok(offlineMedia.getItem(ch3.id), 'unselected chapter survives deleteDownloads');
    assert.equal(mangaStore.size, 10, 'only ch3 pages remain in manga cache');

    mangaKeysCalls = 0;
    await offlineMedia.clearAll('manga');
    assert.equal(mangaCacheDeleted, true, 'clearAll(manga) drops the manga cache directly');
    assert.equal(mangaKeysCalls, 0, 'clearAll(manga) avoids scanning manga cache keys');
    assert.ok(offlineMedia.getItem(movie.id), 'non-manga download survives clearAll(manga)');
    assert.equal(mediaStore.size, 1, 'movie blob survives clearAll(manga)');
  } finally {
    offlineMedia.value = prevValue;
    globalThis.caches = origCaches;
  }
});
