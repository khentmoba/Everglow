import test from 'node:test';
import assert from 'node:assert/strict';
import { migrateJournalDates, parseDiaryDateTitle } from './migrate_journal_dates.mjs';

test('parseDiaryDateTitle parses common full-date diary titles and rejects non-dates', () => {
  assert.deepEqual(parseDiaryDateTitle('May 16, 2026'), { year: 2026, month: 5, day: 16 });
  assert.deepEqual(parseDiaryDateTitle('May 16th, 2026'), { year: 2026, month: 5, day: 16 });
  assert.deepEqual(parseDiaryDateTitle('Saturday, May 16, 2026'), { year: 2026, month: 5, day: 16 });
  assert.deepEqual(parseDiaryDateTitle('Sept. 5, 2026'), { year: 2026, month: 9, day: 5 });
  assert.deepEqual(parseDiaryDateTitle('16 May 2026'), { year: 2026, month: 5, day: 16 });
  assert.deepEqual(parseDiaryDateTitle('2026-05-16'), { year: 2026, month: 5, day: 16 });
  assert.deepEqual(parseDiaryDateTitle('05/16/2026'), { year: 2026, month: 5, day: 16 });

  assert.equal(parseDiaryDateTitle('February 30, 2026'), null);
  assert.equal(parseDiaryDateTitle('May 2026'), null);
  assert.equal(parseDiaryDateTitle('May 16, 2026 - Beach trip'), null);
  assert.equal(parseDiaryDateTitle('Our first roadtrip'), null);
  assert.equal(parseDiaryDateTitle(''), null);
  assert.equal(parseDiaryDateTitle(null), null);
});

test('migrateJournalDates is dry-run by default, updates date + monthDay in Manila time, and is idempotent', async () => {
  const fixedNow = new Date('2026-12-04T02:00:00.000Z');
  const store = new Map([
    [
      'entry-1',
      {
        title: 'May 16, 2026',
        content: 'Private diary text',
        createdAt: { toDate: () => new Date('2026-12-01T14:30:00.000Z') }, // 22:30 Manila
        monthDay: '12-01',
      },
    ],
    [
      'entry-2',
      {
        title: 'May 17, 2026',
        content: 'Already matched',
        createdAt: { toDate: () => new Date('2026-05-17T04:00:00.000Z') }, // 12:00 Manila
        monthDay: '05-17',
      },
    ],
    [
      'entry-3',
      {
        title: 'Our first roadtrip',
        content: 'Not a date title',
        createdAt: { toDate: () => new Date('2026-11-01T04:00:00.000Z') },
        monthDay: '11-01',
      },
    ],
  ]);

  let writes = 0;
  const logs = [];
  const db = {
    collection: (name) => {
      assert.equal(name, 'journal_entries');
      return {
        orderBy() { return this; },
        limit() { return this; },
        startAfter() { return this; },
        get: async () => ({
          docs: [...store.entries()].map(([id, data]) => ({ id, data: () => ({ ...data }) })),
        }),
        doc: (id) => ({ id }),
      };
    },
    runTransaction: (fn) =>
      fn({
        get: async (ref) => ({ exists: store.has(ref.id), data: () => ({ ...store.get(ref.id) }) }),
        update: (ref, patch) => {
          writes++;
          store.set(ref.id, { ...store.get(ref.id), ...patch });
        },
      }),
  };

  const dry = await migrateJournalDates(db, { log: (m) => logs.push(m), now: () => fixedNow });
  assert.deepEqual(dry, { updated: 1, skipped: 1, unmatched: 1 });
  assert.equal(writes, 0);
  assert.ok(logs.every((line) => !line.includes('Private diary text')));

  const applied = await migrateJournalDates(db, {
    apply: true,
    log: () => {},
    now: () => fixedNow,
    toTimestamp: (d) => ({ toDate: () => d }),
  });
  assert.deepEqual(applied, { updated: 1, skipped: 1, unmatched: 1 });
  assert.equal(writes, 1);

  const updated = store.get('entry-1');
  assert.equal(updated.createdAt.toDate().toISOString(), '2026-05-16T14:30:00.000Z');
  assert.equal(updated.monthDay, '05-16');
  assert.equal(updated.updatedAt.toDate().toISOString(), fixedNow.toISOString());
  assert.equal(updated.content, 'Private diary text');

  const rerun = await migrateJournalDates(db, {
    apply: true,
    log: () => {},
    now: () => fixedNow,
    toTimestamp: (d) => ({ toDate: () => d }),
  });
  assert.deepEqual(rerun, { updated: 0, skipped: 2, unmatched: 1 });
  assert.equal(writes, 1);
});

test('migrateJournalDates paginates past 100 entries and handles missing createdAt', async () => {
  const docs = Array.from({ length: 105 }, (_, i) => {
    const id = `doc-${String(i).padStart(3, '0')}`;
    const isLast = i === 104;
    return [
      id,
      {
        title: isLast ? 'May 20, 2026' : `Memory #${i}`,
        createdAt: isLast ? null : { toDate: () => new Date('2026-10-01T04:00:00.000Z') },
        monthDay: isLast ? '' : '10-01',
      },
    ];
  });
  const store = new Map(docs);
  const orderedIds = docs.map(([id]) => id);
  let pagesRead = 0;

  const db = {
    collection: () => {
      let afterId = null;
      let pageLimit = 100;
      const query = {
        orderBy() { return query; },
        limit(n) { pageLimit = n; return query; },
        startAfter(doc) { afterId = doc.id; return query; },
        get: async () => {
          pagesRead++;
          const start = afterId ? orderedIds.indexOf(afterId) + 1 : 0;
          const slice = orderedIds.slice(start, start + pageLimit);
          return { docs: slice.map((id) => ({ id, data: () => ({ ...store.get(id) }) })) };
        },
        doc: (id) => ({ id }),
      };
      return query;
    },
    runTransaction: (fn) =>
      fn({
        get: async (ref) => ({ exists: store.has(ref.id), data: () => ({ ...store.get(ref.id) }) }),
        update: (ref, patch) => store.set(ref.id, { ...store.get(ref.id), ...patch }),
      }),
  };

  const res = await migrateJournalDates(db, {
    apply: true,
    log: () => {},
    toTimestamp: (d) => ({ toDate: () => d }),
  });
  assert.equal(pagesRead, 2);
  assert.deepEqual(res, { updated: 1, skipped: 0, unmatched: 104 });
  assert.equal(store.get('doc-104').createdAt.toDate().toISOString(), '2026-05-20T04:00:00.000Z');
  assert.equal(store.get('doc-104').monthDay, '05-20');
});
