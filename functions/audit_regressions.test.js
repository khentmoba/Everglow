'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const common = require('./common');

function fakeDb(seed = {}) {
  const records = new Map(Object.entries(seed));
  let next = 0;
  let tail = Promise.resolve();
  function ref(path) {
    return { id: path.split('/').at(-1), path,
      async get() { return { id: this.id, exists: records.has(path), data: () => records.get(path), ref: this }; },
      async set(data) { records.set(path, data); },
      async update(data) { records.set(path, { ...records.get(path), ...data }); },
    };
  }
  function query(name, filters = [], ordered) {
    return {
      doc: (id) => ref(`${name}/${id}`),
      async add(data) { const r = ref(`${name}/new${++next}`); await r.set(data); return r; },
      where: (field, op, value) => query(name, [...filters, [field, op, value]], ordered),
      orderBy: (field) => query(name, filters, field),
      limit() { return this; },
      async get() {
        const paths = [...records.keys()].filter((p) => p.startsWith(name + '/') && p.split('/').length === 2);
        const docs = [];
        for (const p of paths) {
          const data = records.get(p);
          if (ordered && !(ordered in data)) continue;
          if (!filters.every(([f, op, v]) => data[f] != null &&
              (op === '==' ? data[f] === v : op === '>=' ? data[f] >= v : data[f] < v))) continue;
          docs.push(await ref(p).get());
        }
        return { docs, empty: !docs.length, size: docs.length };
      },
    };
  }
  return { records, collection: (name) => query(name),
    runTransaction(fn) {
      const result = tail.then(() => fn({ get: (r) => r.get(), set: (r, d) => r.set(d), update: (r, d) => r.update(d) }));
      tail = result.catch(() => {});
      return result;
    },
  };
}
const admin = { firestore: { Timestamp: { fromDate: (date) => date, now: () => new Date() } } };
let db;
common.getDb = () => db;
common.getAdmin = () => admin;
const { buildContextForFeature, invalidateContextBlock } = require('./motchi_context');
const planning = require('./motchi_exec_planning');
const memory = require('./motchi_exec_memory');
const { exec_add_book_to_our_books } = require('./motchi_exec_media');

function ctx() {
  return { db, admin, callerUid: 'khentsgdz', cacheGet: () => ({ docs: [
    { key: '/works/OL123W', title: 'Demo book', author_name: ['Demo author'] },
  ] }), cacheTTLs: { books: 1 } };
}

test('Motchi trip writes use the same fields as Trip Kit and preserve concurrent places', async () => {
  db = fakeDb();
  const trip = JSON.parse(await planning.exec_add_trip(ctx(), { title: 'Demo trip', description: 'Demo notes',
    budget: 5000, start_date: '2026-11-01', end_date: '2026-11-02' }));
  const saved = db.records.get(`travel_trips/${trip.id}`);
  assert.equal(saved.notes, 'Demo notes');
  assert.equal(saved.budgetTotal, 5000);
  await planning.exec_edit_trip(ctx(), { id: trip.id, description: 'Updated notes', budget: 6000 });
  assert.equal(db.records.get(`travel_trips/${trip.id}`).notes, 'Updated notes');
  assert.equal(db.records.get(`travel_trips/${trip.id}`).budgetTotal, 6000);
  await Promise.all(['Demo cafe', 'Demo park'].map((title) =>
    planning.exec_add_trip_pin(ctx(), { trip_id: trip.id, title, lat: 10, lng: 12 })));
  const places = db.records.get(`travel_trips/${trip.id}`).places;
  assert.deepEqual(places.map((p) => p.name), ['Demo cafe', 'Demo park']);
  assert.equal(new Set(places.map((p) => p.id)).size, 2);
  assert.equal(places[0].lat, 10);
  assert.equal([...db.records.keys()].some((key) => key.startsWith('travel_pins/')), false);
});

test('Money context reads normal MoneyEntry fields at Philippine month boundaries', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-31T17:00:00Z') });
  db = fakeDb({ 'budget_transactions/demo': { createdAt: new Date('2026-10-31T16:15:00Z'),
    amount: 250, category: 'Food', type: 'expense', author: 'clairjassen', note: 'Demo meal' } });
  invalidateContextBlock();
  const result = await buildContextForFeature('assistant', 'khentsgdz', 'budget spending money');
  assert.match(result, /Food ₱250 by clairjassen — Demo meal/);
});

test('subscription context agrees with the tool after Philippine midnight', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-19T17:00:00Z') });
  db = fakeDb({ 'subscriptions/demo': { createdAt: new Date(), name: 'Demo subscription', price: 100,
    renewalDate: { toDate: () => new Date('2026-10-19T16:00:00Z') }, cycle: 'monthly' } });
  invalidateContextBlock();
  const result = await buildContextForFeature('assistant', 'khentsgdz', 'subscriptions renewal');
  assert.match(result, /Demo subscription.*renews today/);
});

test('sealed journal body and tags stay out of context, lists and search until confirmed', async () => {
  db = fakeDb({ 'journal_entries/sealed': { title: 'Demo sealed title', content: 'SECRET_BODY', tags: ['SECRET_TAG'],
    isLocked: true, createdAt: new Date() } });
  invalidateContextBlock();
  const context = await buildContextForFeature('assistant', 'khentsgdz', 'journal entries');
  assert.ok(!context.includes('SECRET_BODY'));
  const listed = await memory.exec_get_journal_entries(ctx(), {});
  assert.ok(!listed.includes('SECRET_BODY'));
  const searched = await memory.exec_search_journal_entries(ctx(), { query: 'Demo' });
  assert.ok(!searched.includes('SECRET_BODY') && !searched.includes('SECRET_TAG'));
  assert.equal(JSON.parse(await memory.exec_search_journal_entries(ctx(), { query: 'SECRET_BODY' })).count, 0);
  assert.equal(JSON.parse(await memory.exec_search_journal_entries(ctx(), { tag: 'SECRET_TAG' })).count, 0);
  const first = JSON.parse(await memory.exec_read_journal_entry(ctx(), { id: 'sealed' }));
  assert.equal(first.needs_confirmation, true);
  assert.equal(first.content, undefined);
  const opened = JSON.parse(await memory.exec_read_journal_entry(ctx(), { id: 'sealed', confirm: true }));
  assert.equal(opened.content, 'SECRET_BODY');
});

test('journal search reports the Philippine date, not the UTC date', async () => {
  db = fakeDb({ 'journal_entries/early': { title: 'Early morning entry', content: 'demo body',
    createdAt: { toDate: () => new Date('2026-01-01T20:00:00Z') } } });
  const result = JSON.parse(await memory.exec_search_journal_entries(ctx(), { query: 'Early' }));
  assert.equal(result.count, 1);
  assert.equal(result.entries[0].date, '2026-01-02');
});

test('journal search degrades a malformed timestamp to null instead of throwing', async () => {
  db = fakeDb({ 'journal_entries/bad': { title: 'Malformed demo entry', content: 'demo body',
    createdAt: { toDate: () => new Date(NaN) } } });
  const result = JSON.parse(await memory.exec_search_journal_entries(ctx(), { query: 'Malformed' }));
  assert.equal(result.count, 1);
  assert.equal(result.entries[0].date, null);
});

test('book creation shares the client SHA-256 id and preserves reading flags', async () => {
  db = fakeDb();
  await Promise.all([exec_add_book_to_our_books(ctx(), { query: 'Demo book' }),
    exec_add_book_to_our_books(ctx(), { query: 'Demo book' })]);
  const id = createHash('sha256').update('/works/OL123W').digest('hex');
  assert.equal(id, '48da23763e038af20b0d295f141fce2b65c71e2d21180caf005f0e5c3216da72');
  assert.equal(db.records.size, 1);
  const saved = db.records.get(`our_books/${id}`);
  saved.clairReadAt = new Date('2026-10-01');
  await exec_add_book_to_our_books(ctx(), { query: 'Demo book' });
  assert.equal(db.records.size, 1);
  assert.equal(saved.clairReadAt.toISOString(), '2026-10-01T00:00:00.000Z');
});

test('Motchi social tools validate activity and note bounds', async () => {
  const social = require('./motchi_exec_social');
  db = fakeDb();
  const emptyAct = JSON.parse(await social.exec_log_activity(ctx(), {}));
  assert.equal(emptyAct.error, 'No activity provided');
  assert.equal(db.records.size, 0);

  const longNote = JSON.parse(await social.exec_send_note_to_partner(ctx(), { note: 'x'.repeat(2001) }));
  assert.equal(longNote.error, 'Note too long (max 2000)');
  assert.equal(db.records.size, 0);
});

test('exec_search_everglow cancels non-OK bodies and skips cacheSet on partial failure', async (t) => {
  const insights = require('./motchi_exec_insights');
  let cachedWrites = 0;
  let cancelledCount = 0;
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: false,
    status: 503,
    body: {
      async cancel() {
        cancelledCount += 1;
      },
    },
  }));
  const searchCtx = {
    callerUid: 'khentsgdz',
    cacheGet: () => null,
    cacheSet: () => {
      cachedWrites += 1;
    },
    cacheTTLs: { tmdb: 60_000 },
    getTmdbKey: () => 'demo-key',
    getSpotifyAppToken: async () => 'demo-token',
  };
  const out = JSON.parse(await insights.exec_search_everglow(searchCtx, { query: 'spirited away' }));
  assert.deepEqual(out.movies, []);
  assert.deepEqual(out.books, []);
  assert.deepEqual(out.tracks, []);
  assert.equal(cachedWrites, 0);
  assert.ok(cancelledCount >= 3);
});

test('exec_add_to_watchlist picks exact title match over results[0], writes to watch_list, and dedupes repeats', async (t) => {
  const media = require('./motchi_exec_media');
  const rows = [];
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({
    results: [
      { id: 999, title: 'Dune: Part Two', media_type: 'movie', poster_path: '/p2.jpg' },
      { id: 438631, title: 'Dune', media_type: 'movie', poster_path: '/p1.jpg' },
    ],
  }), { status: 200 }));
  const makeWhereChain = (filters = []) => ({
    where: (field, _op, value) => makeWhereChain([...filters, [field, value]]),
    limit: () => ({
      get: async () => ({
        docs: rows
          .filter((r) => filters.every(([f, v]) => r.data[f] === v))
          .map((r) => ({
            id: r.id,
            data: () => r.data,
            ref: {
              update: async (patch) => {
                Object.assign(r.data, patch);
              },
            },
          })),
      }),
    }),
  });
  const ctx = {
    callerUid: 'clairjassen',
    cacheGet: () => null,
    cacheSet: () => {},
    cacheTTLs: { tmdb: 60_000 },
    getTmdbKey: () => 'demo-key',
    admin: { firestore: { FieldValue: { serverTimestamp: () => 'TS' } } },
    db: {
      collection: (name) => {
        assert.equal(name, 'watch_list');
        return {
          ...makeWhereChain(),
          add: async (doc) => {
            const entry = { id: `wl-${rows.length + 1}`, data: { ...doc } };
            rows.push(entry);
            return { id: entry.id };
          },
        };
      },
    },
  };
  const first = JSON.parse(await media.exec_add_to_watchlist(ctx, { title: 'Dune', media_type: 'movie' }));
  assert.equal(first.success, true);
  assert.equal(first.tmdbId, 438631);
  assert.equal(first.title, 'Dune');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].data.userName, 'clairjassen');
  assert.equal(rows[0].data.status, 'to-watch');
  assert.equal(rows[0].data.posterUrl, 'https://image.tmdb.org/t/p/w500/p1.jpg');

  const second = JSON.parse(await media.exec_add_to_watchlist(ctx, { title: 'Dune', media_type: 'movie' }));
  assert.equal(second.success, true);
  assert.equal(second.already_in_watchlist, true);
  assert.equal(rows.length, 1);
});

test('mark_watched and remove_from_watchlist prefer exact title matches before substring fallback', async () => {
  const media = require('./motchi_exec_media');
  const docs = [
    { id: '1', data: () => ({ title: 'Dune', userName: 'clairjassen' }), ref: { id: '1' } },
    { id: '2', data: () => ({ title: 'Dune: Part Two', userName: 'clairjassen' }), ref: { id: '2' } },
  ];
  const updated = [];
  const deleted = [];
  const ctx = {
    callerUid: 'clairjassen',
    admin: { firestore: { FieldValue: { serverTimestamp: () => 'TS' } } },
    db: {
      collection: () => ({
        where: () => ({ limit: () => ({ get: async () => ({ docs }) }) }),
      }),
      batch: () => ({
        update: (ref) => updated.push(ref.id),
        delete: (ref) => deleted.push(ref.id),
        commit: async () => {},
      }),
    },
  };
  const watched = JSON.parse(await media.exec_mark_watchlist_item_watched(ctx, { title: 'Dune' }));
  assert.equal(watched.updated, 1);
  assert.deepEqual(updated, ['1']);

  const preview = JSON.parse(await media.exec_remove_from_watchlist(ctx, { title: 'Dune' }));
  assert.equal(preview.needs_confirmation, true);
  assert.deepEqual(preview.preview, ['Dune']);
  assert.equal(preview.count, 1);

  const removed = JSON.parse(await media.exec_remove_from_watchlist(ctx, { title: 'Dune', confirm: true }));
  assert.equal(removed.count, 1);
  assert.deepEqual(deleted, ['1']);
});

test('exec_set_mood aligns with Heartbeat labels/scores and whole-word matching, and recap reads moodEmoji', async () => {
  const social = require('./motchi_exec_social');
  const insights = require('./motchi_exec_insights');
  let saved = null;
  const ctx = {
    callerUid: 'clairjassen',
    phtDateString: () => '2026-12-03',
    admin: { firestore: { FieldValue: { serverTimestamp: () => 'TS' } } },
    db: {
      collection: () => ({
        doc: () => ({
          set: async (data) => { saved = data; },
        }),
      }),
    },
  };
  await social.exec_set_mood(ctx, { mood: 'low' });
  assert.equal(saved.moodEmoji, '☁️');
  assert.equal(saved.moodScore, 2);

  await social.exec_set_mood(ctx, { mood: 'heavy' });
  assert.equal(saved.moodEmoji, '💜');
  assert.equal(saved.moodScore, 1);

  await social.exec_set_mood(ctx, { mood: 'loved' });
  assert.equal(saved.moodEmoji, '💖');
  assert.equal(saved.moodScore, 4);

  await social.exec_set_mood(ctx, { mood: 'radiant' });
  assert.equal(saved.moodEmoji, '✨');
  assert.equal(saved.moodScore, 5);

  await social.exec_set_mood(ctx, { mood: 'slow morning' });
  assert.equal(saved.moodScore, 3);

  const recapCtx = {
    phtDateString: () => '2026-12-03',
    db: {
      collection: (name) => {
        if (name === 'moods') {
          return {
            where: () => ({
              limit: () => ({
                get: async () => ({
                  docs: [{ data: () => ({ username: 'clairjassen', moodEmoji: '☁️', moodScore: 2 }) }],
                }),
              }),
            }),
          };
        }
        if (name === 'ai_memories') {
          return {
            doc: () => ({
              collection: () => ({
                orderBy: () => ({ limit: () => ({ get: async () => ({ docs: [] }) }) }),
              }),
            }),
          };
        }
        const empty = { get: async () => ({ docs: [] }) };
        return {
          where: () => ({ limit: () => empty }),
          orderBy: () => ({ limit: () => empty }),
          limit: () => empty,
        };
      },
    },
  };
  const recap = JSON.parse(await insights.exec_get_today_recap(recapCtx, {}));
  assert.match(recap.recap, /☁️/);
});

test('exec_get_garden reads users/{uid}/garden_stats/stats and exec_get_canvas reads canvas_strokes', async () => {
  const social = require('./motchi_exec_social');
  const ctx = {
    callerUid: 'clairjassen',
    authUid: 'uid-clair',
    db: {
      collection: (name) => {
        if (name === 'users') {
          return {
            where: () => ({
              get: async () => ({ docs: [{ id: 'uid-khent', data: () => ({ username: 'khentsgdz' }) }] }),
            }),
            doc: (uid) => ({
              collection: (sub) => {
                assert.equal(sub, 'garden_stats');
                return {
                  doc: (docId) => {
                    assert.equal(docId, 'stats');
                    return {
                      get: async () => ({
                        exists: true,
                        data: () => ({
                          plantType: uid === 'uid-clair' ? 'rose' : 'lily',
                          currentStage: 4,
                          streakCount: 7,
                          totalInteractions: 22,
                        }),
                      }),
                    };
                  },
                };
              },
            }),
          };
        }
        if (name === 'canvas_strokes') {
          return {
            orderBy: () => ({
              limit: () => ({
                get: async () => ({
                  empty: false,
                  docs: [
                    { data: () => ({ userId: 'clairjassen', text: 'miss u', createdAt: { toDate: () => new Date('2026-12-03T00:00:00Z') } }) },
                    { data: () => ({ userId: 'clairjassen', createdAt: { toDate: () => new Date('2026-12-03T00:00:00Z') } }) },
                  ],
                }),
              }),
            }),
          };
        }
        throw new Error(`unexpected collection ${name}`);
      },
    },
  };
  const garden = JSON.parse(await social.exec_get_garden(ctx, {}));
  assert.equal(garden.count, 2);
  assert.equal(garden.plants.find((p) => p.owner === 'clairjassen').plantType, 'rose');

  const canvas = JSON.parse(await social.exec_get_canvas(ctx, {}));
  assert.equal(canvas.strokeCount, 2);
  assert.equal(canvas.textNotes.length, 1);
  assert.equal(canvas.textNotes[0].text, 'miss u');
});
