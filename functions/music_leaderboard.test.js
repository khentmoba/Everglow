'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  toManilaDateParts,
  recordSpotifyPlays,
  syncAllCoupleSpotifyHistories,
  syncSpotifyListeningHistory,
} = require('./music_leaderboard');
const indexExports = require('./index');

const INC_TAG = Symbol('increment');
const FakeFieldValue = {
  increment: (n) => ({ [INC_TAG]: n }),
  serverTimestamp: () => 'SERVER_TS',
};

function applyMerge(prev, patch) {
  const next = { ...(prev || {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && INC_TAG in v) {
      next[k] = (Number(next[k]) || 0) + v[INC_TAG];
    } else {
      next[k] = v;
    }
  }
  return next;
}

function createFakeDb() {
  const store = new Map();
  const keyOf = (path) => path.join('/');
  const makeDocRef = (path) => ({
    id: path[path.length - 1],
    _path: path,
    async get() {
      const val = store.get(keyOf(path));
      return { exists: val !== undefined, id: path[path.length - 1], data: () => val, ref: makeDocRef(path) };
    },
    async set(data, opts) {
      const k = keyOf(path);
      store.set(k, opts?.merge ? applyMerge(store.get(k), data) : applyMerge(null, data));
    },
    collection(sub) {
      return makeColRef([...path, sub]);
    },
  });
  const makeColRef = (path) => ({
    doc(id) {
      return makeDocRef([...path, id]);
    },
    async get() {
      const prefix = `${keyOf(path)}/`;
      const docs = [];
      for (const [k, v] of store.entries()) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (rest.includes('/')) continue;
        docs.push({ id: rest, exists: true, data: () => v, ref: makeDocRef([...path, rest]) });
      }
      return { docs };
    },
    orderBy(field, dir) {
      return {
        limit(n) {
          return {
            async get() {
              const all = await makeColRef(path).get();
              all.docs.sort((a, b) => {
                const av = Number(a.data()?.[field] || 0);
                const bv = Number(b.data()?.[field] || 0);
                return dir === 'desc' ? bv - av : av - bv;
              });
              return { docs: all.docs.slice(0, n) };
            },
          };
        },
      };
    },
  });
  return {
    _store: store,
    collection(name) {
      return makeColRef([name]);
    },
    async getAll(...refs) {
      return Promise.all(refs.map((r) => r.get()));
    },
    batch() {
      const ops = [];
      return {
        set(ref, data, opts) {
          ops.push(() => ref.set(data, opts));
        },
        async commit() {
          for (const fn of ops) await fn();
        },
      };
    },
  };
}

function mkPlay(id, name, artist, playedAt) {
  return {
    played_at: playedAt,
    track: {
      id,
      name,
      artists: [{ name: artist }],
      album: { name: `${name} Album`, images: [{ url: `https://i.scdn.co/image/${id}` }] },
      external_urls: { spotify: `https://open.spotify.com/track/${id}` },
      duration_ms: 210000,
    },
  };
}

test('toManilaDateParts uses UTC+8 so Dec 31 16:30Z counts as 2027-01-01', () => {
  const parts = toManilaDateParts(Date.parse('2026-12-31T16:30:00.000Z'));
  assert.deepEqual(parts, { year: 2027, monthDay: '01-01' });
});

test('recordSpotifyPlays deduplicates plays, splits 2026/2027/all scopes, and ranks topTracks', async () => {
  const db = createFakeDb();
  const batch1 = [
    mkPlay('t1', 'American Teenager', 'Ethel Cain', '2026-12-31T15:00:00.000Z'), // 2026-12-31 23:00 Manila
    mkPlay('t2', 'Pink + White', 'Frank Ocean', '2026-12-31T16:30:00.000Z'), // 2027-01-01 00:30 Manila
    mkPlay('t2', 'Pink + White', 'Frank Ocean', '2027-01-01T02:00:00.000Z'), // 2027-01-01 10:00 Manila
  ];

  const first = await recordSpotifyPlays(db, 'khentsgdz', batch1, { FieldValue: FakeFieldValue });
  assert.equal(first.recorded, 3);
  assert.deepEqual(first.scopes.sort(), ['2026', '2027', 'all']);

  // Re-submitting the exact same plays must be a no-op (no double counting).
  const second = await recordSpotifyPlays(db, 'khentsgdz', batch1, { FieldValue: FakeFieldValue });
  assert.equal(second.recorded, 0);

  const lb2026 = db._store.get('music_leaderboards/khentsgdz_2026');
  const lb2027 = db._store.get('music_leaderboards/khentsgdz_2027');
  const lbAll = db._store.get('music_leaderboards/khentsgdz_all');

  assert.equal(lb2026.totalPlays, 1);
  assert.equal(lb2026.topTracks[0].trackName, 'American Teenager');
  assert.equal(lb2027.totalPlays, 2);
  assert.equal(lb2027.topTracks[0].trackName, 'Pink + White');
  assert.equal(lb2027.topTracks[0].playCount, 2);
  assert.equal(lbAll.totalPlays, 3);
  assert.equal(lbAll.topTracks[0].trackName, 'Pink + White');
  assert.equal(lbAll.topTracks[0].playCount, 2);
});

test('syncAllCoupleSpotifyHistories resolves username from users doc, records plays, and updates idle music_status', async (t) => {
  const db = createFakeDb();
  await db.collection('users').doc('uid-clair').set({ username: 'clairjassen' });
  await db.collection('spotify_tokens').doc('uid-clair').set({
    access_token: 'valid-token',
    expires_at: Date.now() + 3600_000,
  });

  t.mock.method(globalThis, 'fetch', async () =>
    new Response(
      JSON.stringify({
        items: [mkPlay('sp9', 'Glue Song', 'beabadoobee', '2027-01-02T05:00:00.000Z')],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ),
  );

  const summary = await syncAllCoupleSpotifyHistories(db, { FieldValue: FakeFieldValue });
  assert.equal(summary.length, 1);
  assert.equal(summary[0].username, 'clairjassen');
  assert.equal(summary[0].recorded, 1);
  assert.equal(db._store.get('spotify_tokens/uid-clair').username, 'clairjassen');
  assert.equal(db._store.get('music_status/clairjassen').trackName, 'Glue Song');
  assert.equal(db._store.get('music_leaderboards/clairjassen_2027').totalPlays, 1);
});

test('index exports syncSpotifyListeningHistory', () => {
  assert.equal(typeof syncSpotifyListeningHistory, 'function');
  assert.equal(indexExports.syncSpotifyListeningHistory, syncSpotifyListeningHistory);
});
