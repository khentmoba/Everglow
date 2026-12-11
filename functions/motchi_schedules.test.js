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

test('scheduled push bodies never carry private note, habit, or reminder text', () => {
  const src = fs.readFileSync(path.join(__dirname, 'motchi_schedules.js'), 'utf8');
  assert.ok(src.includes("body: 'Open Everglow to read your morning digest'"));
  assert.ok(src.includes("body: 'Open Everglow to read your night recap'"));
  assert.ok(src.includes("body: 'Open Everglow to read your weekly recap'"));
  assert.ok(src.includes("body: 'Log it today? Motchi is cheering you on!'"));
  assert.ok(src.includes("body: 'Open Everglow to see your reminder'"));
  assert.ok(src.includes("title: 'A bucket dream is due soon!'"));
  assert.ok(src.includes("title: 'You have plans tomorrow'"));
  assert.ok(!src.includes('digest.slice'), 'digest text must not reach the lock screen');
  assert.ok(!src.includes('recap.slice'), 'recap text must not reach the lock screen');
  assert.ok(!src.includes('data.title'), 'reminder title must not reach the lock screen');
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
