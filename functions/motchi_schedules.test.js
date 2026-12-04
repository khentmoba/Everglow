'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const schedules = require('./motchi_schedules');
const indexExports = require('./index');
const { getAdmin } = require('./common');

test('failed reminders stay pending and retry only the recipient that failed', async (t) => {
  const admin = getAdmin();
  const data = { createdBy: 'khentsgdz', title: 'Demo reminder', fired: false,
    remindAtTs: admin.firestore.Timestamp.fromDate(new Date(0)), notifiedUsers: [] };
  const sends = [];
  let failClair = true;
  const ref = { update: async (patch) => {
    if (patch.notifiedUsers) data.notifiedUsers.push(...patch.notifiedUsers);
    else Object.assign(data, patch);
  } };
  const query = { where() { return this; }, limit() { return this; },
    get: async () => ({ empty: data.fired, size: 1,
      docs: data.fired ? [] : [{ id: 'demo-reminder', data: () => data, ref }] }) };
  t.mock.method(admin.firestore.FieldValue, 'arrayUnion', (value) => [value]);
  t.mock.method(admin, 'firestore', () => ({ collection: (name) => name === 'reminders' ? query : {
    doc: (username) => ({ collection: () => ({ limit() { return this; }, get: async () => ({ docs: [
      { data: () => ({ token: username }) },
    ] }) }) }),
  } }));
  t.mock.method(admin, 'messaging', () => ({ send: async ({ token }) => {
    sends.push(token);
    if (token === 'clairjassen' && failClair) throw new Error('temporary outage');
  } }));
  await schedules.motchiReminderChecker.run();
  assert.equal(data.fired, false);
  assert.deepEqual(data.notifiedUsers, ['khentsgdz']);
  failClair = false;
  await schedules.motchiReminderChecker.run();
  assert.equal(data.fired, true);
  assert.deepEqual(sends, ['khentsgdz', 'clairjassen', 'clairjassen']);
});


const NAMES = [
  'motchiDailyDigest',
  'motchiNightRecap',
  'motchiMoodCheckIn',
  'motchiSmartNudge',
  'motchiWeeklyRecap',
  'motchiSpecialDayNudge',
  'motchiReminderChecker',
  'motchiMemorySweep',
];

test('motchi schedules group exposes eight timers', () => {
  for (const name of NAMES) {
    assert.equal(typeof schedules[name], 'function', `missing: ${name}`);
  }
});

test('couple-facing nudges fire at PHT wall times', () => {
  const src = fs.readFileSync(path.join(__dirname, 'motchi_schedules.js'), 'utf8');
  for (const cron of ['0 8 * * *', '11 23 * * *', '0 20 * * *', '0 9 * * *']) {
    assert.ok(src.includes(`schedule: '${cron}'`), `missing cron ${cron}`);
  }
  assert.ok(!src.includes('PHT = '), 'no stale UTC-equivalent comments');
});

test('index re-exports the schedules group without renaming', () => {
  for (const name of NAMES) {
    assert.equal(indexExports[name], schedules[name], `mismatch: ${name}`);
  }
});

function fakeDb(canned) {
  const makeQuery = (docs) => {
    const q = {
      docs: docs.map((data) => ({ data: () => data })),
      get empty() { return this.docs.length === 0; },
    };
    q.where = () => q;
    q.orderBy = () => q;
    q.limit = () => q;
    q.get = async () => ({ docs: q.docs, empty: q.docs.length === 0 });
    return q;
  };
  return {
    collection: (name) => makeQuery(canned[name] || []),
  };
}

test('collectRecapData maps snapshots with generous fallbacks', async () => {
  const db = fakeDb({
    moods: [{ uid: 'khentsgdz', mood: 'happy' }, { username: 'clairjassen', moodLabel: 'calm' }, { username: 'khentsgdz', moodScore: 4, moodEmoji: '😊' }, {}],
    recent_activity: [{ activity: 'Movie night' }, { description: 'Cooked dinner' }, {}],
    starlight_jar: [{ content: 'I love our mornings' }, {}],
    watch_list: [{ title: 'Interstellar' }, {}],
    ai_memories: [],
  });
  const factsQuery = (() => {
    const docs = [{ fact: 'Khent prefers black coffee' }, {}].map((data) => ({ data: () => data }));
    return { orderBy: () => ({ limit: () => ({ get: async () => ({ docs, empty: false }) }) }) };
  })();
  const origCollection = db.collection;
  db.collection = (name) => (name === 'ai_memories'
    ? { doc: () => ({ collection: () => factsQuery }) }
    : origCollection(name));

  const { recapData, snaps } = await schedules.collectRecapData(db, {
    dateLabel: '2026-09-16',
    moodsQuery: db.collection('moods').where('date', '==', '2026-09-16'),
  });
  assert.equal(recapData.dateLabel, '2026-09-16');
  assert.deepEqual(recapData.moods[0], { uid: 'khentsgdz', mood: 'happy' });
  assert.deepEqual(recapData.moods[1], { uid: 'clairjassen', mood: 'calm' });
  assert.deepEqual(recapData.moods[2], { uid: 'khentsgdz', mood: '😊' });
  assert.deepEqual(recapData.moods[3], { uid: 'someone', mood: 'okay' });
  assert.deepEqual(recapData.activities, ['Movie night', 'Cooked dinner']);
  assert.deepEqual(recapData.starlight, ['I love our mornings']);
  assert.deepEqual(recapData.watchlist, ['Interstellar']);
  assert.equal(recapData.memories[0].fact, 'Khent prefers black coffee');
  assert.ok(snaps.moodsSnap && snaps.activitySnap && snaps.starSnap);
});

test('collectRecapData skips the watchlist when asked', async () => {
  const db = fakeDb({});
  db.collection = (name) => {
    if (name === 'ai_memories') {
      return { doc: () => ({ collection: () => ({ orderBy: () => ({ limit: () => ({ get: async () => ({ docs: [], empty: true }) }) }) }) }) };
    }
    const q = { docs: [], empty: true };
    q.where = () => q;
    q.orderBy = () => q;
    q.limit = () => q;
    q.get = async () => ({ docs: [], empty: true });
    return q;
  };
  const { recapData, snaps } = await schedules.collectRecapData(db, {
    dateLabel: 'tonight',
    moodsQuery: db.collection('moods'),
    includeWatchlist: false,
  });
  assert.deepEqual(recapData.watchlist, []);
  assert.equal(snaps.watchSnap, null);
  assert.deepEqual(recapData.moods, []);
});

test('isNegativeMoodDoc matches app moodScore <= 2 and legacy mood labels', () => {
  assert.equal(schedules.isNegativeMoodDoc({ moodScore: 1, moodEmoji: '💜' }), true);
  assert.equal(schedules.isNegativeMoodDoc({ moodScore: 2, moodEmoji: '☁️' }), true);
  assert.equal(schedules.isNegativeMoodDoc({ moodScore: 3, moodEmoji: '🌸' }), false);
  assert.equal(schedules.isNegativeMoodDoc({ moodScore: 5, moodEmoji: '✨' }), false);
  assert.equal(schedules.isNegativeMoodDoc({ moodScore: 0 }), false);
  assert.equal(schedules.isNegativeMoodDoc({ mood: 'sad' }), true);
  assert.equal(schedules.isNegativeMoodDoc({ moodLabel: 'heavy' }), true);
  assert.equal(schedules.isNegativeMoodDoc({}), false);
});

test('motchiMoodCheckIn sends mood_trend_nudge when app logs 3+ low moodScore docs', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-04T12:00:00Z') });
  const admin = getAdmin();
  const sent = [];
  const lowMoodDocs = [
    { username: 'clairjassen', uid: 'clairjassen', moodScore: 1, moodEmoji: '💜' },
    { username: 'clairjassen', uid: 'clairjassen', moodScore: 2, moodEmoji: '☁️' },
    { username: 'clairjassen', uid: 'clairjassen', moodScore: 1, moodEmoji: '💜' },
    { username: 'khentsgdz', uid: 'khentsgdz', moodScore: 4, moodEmoji: '💖' },
  ];
  const makeQuery = (docs) => {
    const q = {
      where() { return q; },
      orderBy() { return q; },
      limit() { return q; },
      get: async () => ({
        empty: docs.length === 0,
        docs: docs.map((d) => ({ data: () => d })),
        forEach(fn) { docs.forEach((d) => fn({ data: () => d })); },
      }),
    };
    return q;
  };
  t.mock.method(admin, 'firestore', () => ({
    runTransaction: async (fn) => fn({
      get: async () => ({ exists: false, data: () => ({}) }),
      set: () => {},
    }),
    collection: (name) => {
      if (name === 'moods') return makeQuery(lowMoodDocs);
      if (name === 'sanctuary_messages') return makeQuery([]);
      return {
        doc: (username) => ({
          collection: () => ({
            limit() { return this; },
            get: async () => ({ docs: [{ data: () => ({ token: `tok_${username}` }) }] }),
          }),
        }),
      };
    },
  }));
  t.mock.method(admin, 'messaging', () => ({
    send: async (msg) => {
      sent.push(msg);
      return 'ok';
    },
  }));

  await schedules.motchiMoodCheckIn.run();
  assert.ok(
    sent.some((m) => m.token === 'tok_clairjassen' && m.data?.type === 'mood_trend_nudge'),
    'expected mood_trend_nudge for clairjassen',
  );
  assert.ok(
    !sent.some((m) => m.token === 'tok_khentsgdz' && m.data?.type === 'mood_trend_nudge'),
    'did not expect mood_trend_nudge for khentsgdz',
  );
});
