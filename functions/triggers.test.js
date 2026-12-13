'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { getAdmin } = require('./common.js');
const triggers = require('./triggers.js');

test('temporary push failures return false so reminders can retry', async (t) => {
  const admin = getAdmin();
  t.mock.method(admin, 'firestore', () => ({ collection: () => ({ doc: () => ({
    collection: () => ({ limit() { return this; }, get: async () => ({ docs: [
      { data: () => ({ token: 'fake-device' }) },
    ] }) }),
  }) }) }));
  t.mock.method(admin, 'messaging', () => ({ send: async () => {
    const error = new Error('temporary outage');
    error.code = 'messaging/server-unavailable';
    throw error;
  } }));
  assert.equal(await triggers.sendFCMToUser('clairjassen', {
    title: 'Demo only', data: { type: 'reminder' },
  }), false);
});

test('push registration read failures also remain retryable', async (t) => {
  t.mock.method(getAdmin(), 'firestore', () => { throw new Error('database unavailable'); });
  assert.equal(await triggers.sendFCMToUser('clairjassen', {
    title: 'Demo only', data: { type: 'reminder' },
  }), false);
});


test('partner triggers use app collection paths, authors, and navigation types', async (t) => {
  const previousProject = process.env.GCLOUD_PROJECT;
  process.env.GCLOUD_PROJECT = 'demo-everglow';
  t.after(() => {
    if (previousProject === undefined) delete process.env.GCLOUD_PROJECT;
    else process.env.GCLOUD_PROJECT = previousProject;
  });
  const sent = [];
  const recipients = [];
  const admin = getAdmin();
  t.mock.method(admin, 'firestore', () => ({ collection: () => ({ doc: (name) => {
    recipients.push(name);
    return { collection: () => ({ limit() { return this; }, get: async () => ({ docs: [
      { data: () => ({ token: 'demo-token' }), ref: { delete: async () => {} } },
    ] }) }) };
  } }) }));
  t.mock.method(admin, 'messaging', () => ({ send: async (message) => sent.push(message) }));
  const cases = [
    ['onNewMood', 'moods/{moodId}', { username: 'Khentsgdz', moodEmoji: 'happy' }, 'mood_update'],
    ['onNewStarDrop', 'starlight_jar/{noteId}', { author: 'khentsgdz', content: 'Demo gratitude' }, 'starlight_drop'],
    ['onNewWatchlistItem', 'watch_list/{itemId}', { userName: 'khentsgdz', title: 'Demo movie' }, 'watchlist_update'],
    ['onNewGalleryPhoto', 'gallery/{photoId}', { uploadedBy: 'khentsgdz', caption: 'Demo photo' }, 'gallery_photo'],
  ];
  for (const [name, path, data, type] of cases) {
    assert.ok(triggers[name].__trigger.eventTrigger.resource.endsWith(path));
    await triggers[name].run({ data: () => data });
    assert.equal(recipients.at(-1), 'clairjassen');
    assert.equal(sent.at(-1).data.type, type);
  }
  const before = sent.length;
  await triggers.onNewWatchlistItem.run({ data: () => ({ userName: 'breyan', title: 'Guest movie' }) });
  assert.equal(sent.length, before, 'cinema guests must not notify the couple');
});

test('new Motchi device gets default scheduled pushes without a preferences parent', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-11T04:00:00Z') });
  const previousProject = process.env.GCLOUD_PROJECT;
  process.env.GCLOUD_PROJECT = 'demo-everglow';
  t.after(() => {
    if (previousProject === undefined) delete process.env.GCLOUD_PROJECT;
    else process.env.GCLOUD_PROJECT = previousProject;
  });
  let parent;
  const sent = [];
  const admin = getAdmin();
  t.mock.method(admin, 'firestore', () => ({
    collection: () => ({ doc: () => ({
      collection: () => ({ limit() { return this; }, get: async () => ({ docs: [
        { data: () => ({ token: 'new-device-token' }), ref: { delete: async () => {} } },
      ] }) }),
    }) }),
    runTransaction: async (work) => work({
      get: async () => ({ exists: false }),
      set: (_ref, value) => { parent = value; },
    }),
  }));
  t.mock.method(admin, 'messaging', () => ({ send: async (message) => sent.push(message) }));

  await triggers.sendFCMToUser('clairjassen', {
    title: 'Demo digest', body: 'Demo only', motchi: true,
    data: { type: 'daily_digest' },
  });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].token, 'new-device-token');
  assert.ok(parent.motchi.lastDigests.daily_digest);
});

test('push reservations preserve sibling digest and nudge throttle entries', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-11T04:00:00Z') });
  const previousProject = process.env.GCLOUD_PROJECT;
  process.env.GCLOUD_PROJECT = 'demo-everglow';
  t.after(() => {
    if (previousProject === undefined) delete process.env.GCLOUD_PROJECT;
    else process.env.GCLOUD_PROJECT = previousProject;
  });
  const oldNudge = Date.parse('2026-10-08T04:00:00Z');
  let current = {
    preferences: { nudges: 'daily', digests: true, quietStart: 22, quietEnd: 8 },
    feedback: [{ title: 'Demo kept', reason: 'seen', at: 1 }],
    lastNudgeAt: oldNudge,
    lastNudges: { habit_streak: oldNudge, journal_nudge: oldNudge },
    lastDigests: { night_recap: '2026-10-10' },
  };
  const sent = [];
  const admin = getAdmin();
  t.mock.method(admin, 'firestore', () => ({
    collection: () => ({ doc: () => ({
      collection: () => ({ limit() { return this; }, get: async () => ({ docs: [
        { data: () => ({ token: 'demo-token' }), ref: { delete: async () => {} } },
      ] }) }),
    }) }),
    runTransaction: async (work) => work({
      get: async () => ({ exists: true, data: () => ({ motchi: current }) }),
      set: (_ref, value) => { current = value.motchi; },
    }),
  }));
  t.mock.method(admin, 'messaging', () => ({ send: async (message) => sent.push(message) }));

  await triggers.sendFCMToUser('clairjassen', {
    title: 'Demo digest', body: 'Demo only', motchi: true,
    data: { type: 'daily_digest' },
  });
  assert.ok(current.lastDigests.daily_digest, 'digest reservation recorded');
  assert.equal(current.lastDigests.night_recap, '2026-10-10', 'sibling digest entry survives');
  assert.equal(current.lastNudges.habit_streak, oldNudge, 'nudge entries survive a digest reservation');
  assert.equal(current.lastNudges.journal_nudge, oldNudge, 'sibling nudge entry survives a digest reservation');
  assert.deepEqual(current.preferences, { nudges: 'daily', digests: true, quietStart: 22, quietEnd: 8 });
  assert.equal(current.feedback.length, 1, 'feedback survives a digest reservation');

  await triggers.sendFCMToUser('clairjassen', {
    title: 'Demo nudge', body: 'Demo only', motchi: true,
    data: { type: 'habit_streak' },
  });
  assert.equal(current.lastNudges.habit_streak, Date.parse('2026-10-11T04:00:00Z'), 'nudge reservation recorded');
  assert.equal(current.lastNudges.journal_nudge, oldNudge, 'sibling nudge entry survives a nudge reservation');
  assert.ok(current.lastDigests.daily_digest, 'digest entries survive a nudge reservation');
  assert.equal(current.lastDigests.night_recap, '2026-10-10');
  assert.equal(sent.length, 2);
});

test('push goes to every registered device, ignores legacy tokens, and removes dead registrations', async (t) => {
  const previousProject = process.env.GCLOUD_PROJECT;
  process.env.GCLOUD_PROJECT = 'demo-everglow';
  t.after(() => {
    if (previousProject === undefined) delete process.env.GCLOUD_PROJECT;
    else process.env.GCLOUD_PROJECT = previousProject;
  });
  const sent = [];
  const deleted = [];
  let legacyReads = 0;
  const devices = ['phone-token', 'tablet-token', 'dead-token'].map((token) => ({
    data: () => ({ token }),
    ref: { delete: async () => deleted.push(token) },
  }));
  const admin = getAdmin();
  t.mock.method(admin, 'firestore', () => ({ collection: () => ({ doc: () => ({
    get: async () => {
      legacyReads++;
      return { exists: true, data: () => ({ token: 'stale-legacy-token' }) };
    },
    collection: () => ({ limit() { return this; }, get: async () => ({ docs: devices }) }),
  }) }) }));
  t.mock.method(admin, 'messaging', () => ({ send: async ({ token }) => {
    sent.push(token);
    if (token === 'dead-token') {
      throw Object.assign(new Error('not registered'), {
        code: 'messaging/registration-token-not-registered',
      });
    }
  } }));

  await triggers.sendFCMToUser('clairjassen', {
    title: 'Private demo', body: 'Demo only', data: { type: 'chat_message' },
  });

  assert.deepEqual(sent.sort(), ['dead-token', 'phone-token', 'tablet-token']);
  assert.deepEqual(deleted, ['dead-token']);
  assert.equal(legacyReads, 0, 'a stale top-level token is never delivered');
});

test('push previews never carry private message, photo, or title text', async (t) => {
  const previousProject = process.env.GCLOUD_PROJECT;
  process.env.GCLOUD_PROJECT = 'demo-everglow';
  t.after(() => {
    if (previousProject === undefined) delete process.env.GCLOUD_PROJECT;
    else process.env.GCLOUD_PROJECT = previousProject;
  });
  const sent = [];
  const admin = getAdmin();
  t.mock.method(admin, 'firestore', () => ({
    collection: () => ({
      doc: () => ({
        collection: () => ({
          limit() { return this; },
          get: async () => ({ docs: [
            { data: () => ({ token: 'demo-token' }), ref: { delete: async () => {} } },
          ] }),
        }),
      }),
    }),
  }));
  t.mock.method(admin, 'messaging', () => ({ send: async (message) => sent.push(message) }));

  await triggers.onNewChatMessage.run({ data: () => ({
    sender: 'khentsgdz', senderUid: 'khentsgdz', text: 'Meet me at midnight ok?',
  }) });
  assert.equal(sent.at(-1).notification.body, 'Open Everglow to read it');
  assert.deepEqual(sent.at(-1).data, { type: 'chat_message', sender: 'khentsgdz' });

  await triggers.onNewGalleryPhoto.run({ data: () => ({
    uploadedBy: 'khentsgdz', caption: 'Secret caption text',
  }) });
  assert.equal(sent.at(-1).notification.body, 'A new memory was added to the gallery');

  await triggers.onNewWatchlistItem.run({ data: () => ({
    userName: 'khentsgdz', title: 'Secret movie title',
  }) });
  assert.equal(sent.at(-1).notification.body, 'Something new to watch together');

  await triggers.onNewMilestone.run({ data: () => ({ title: 'Secret milestone title' }) });
  assert.equal(sent.at(-1).notification.body, 'Open Everglow to celebrate');

  await triggers.onNewMood.run({ data: () => ({ username: 'khentsgdz', moodEmoji: '💖' }) });
  assert.equal(sent.at(-1).notification.body, 'Feeling 💖 today');

  await triggers.onNewMood.run({ data: () => ({ username: 'khentsgdz', moodEmoji: 'Meet me soon ok?' }) });
  assert.equal(sent.at(-1).notification.body, 'Feeling 💭 today');
});
