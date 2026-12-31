// Pure helpers behind the Memory Capsule week picker, year default, and partner labels.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  capsuleAuthorKey,
  capsuleAuthorLabel,
  dateOfIsoWeek,
  formatIsoDateInput,
  formatIsoWeekRange,
  isoWeekKey,
  isoWeeksInYear,
  parseIsoDateInput,
  resolveCapsuleYear,
  shiftIsoWeekKey,
} from '../src/features/capsule/capsuleTypes.ts';

test('resolveCapsuleYear defaults to the current year instead of 2027', () => {
  assert.equal(resolveCapsuleYear(null, new Date(2026, 11, 31)), 2026);
  assert.equal(resolveCapsuleYear(null, new Date(2027, 0, 1)), 2027);
  assert.equal(resolveCapsuleYear('2027', new Date(2026, 11, 31)), 2027);
  assert.equal(resolveCapsuleYear('2026', new Date(2027, 0, 1)), 2026);
  assert.equal(resolveCapsuleYear('2025', new Date(2026, 5, 1)), 2026);
  assert.equal(resolveCapsuleYear('2026abc', new Date(2027, 0, 1)), 2027);
  assert.equal(resolveCapsuleYear('2026.5', new Date(2027, 0, 1)), 2027);
  assert.equal(resolveCapsuleYear('2026-01', new Date(2027, 0, 1)), 2027);
  assert.equal(resolveCapsuleYear(null, new Date(2025, 0, 1)), 2026);
  assert.equal(resolveCapsuleYear(null, new Date(2028, 0, 1)), 2027);
});

test('dateOfIsoWeek maps week keys to Mondays and rejects invalid weeks', () => {
  const w12 = dateOfIsoWeek('2026-W12');
  assert.ok(w12);
  assert.equal(formatIsoDateInput(w12), '2026-03-16');
  assert.equal(isoWeekKey(w12), '2026-W12');

  const w53 = dateOfIsoWeek('2026-W53');
  assert.ok(w53);
  assert.equal(formatIsoDateInput(w53), '2026-12-28');
  assert.equal(isoWeeksInYear(2026), 53);

  assert.equal(dateOfIsoWeek('2026-W54'), null);
  assert.equal(dateOfIsoWeek('2026-W00'), null);
  assert.equal(dateOfIsoWeek('not-a-week'), null);
  assert.equal(shiftIsoWeekKey('2026-W12', 1), '2026-W13');
  assert.equal(shiftIsoWeekKey('2026-W12', -1), '2026-W11');
  assert.equal(shiftIsoWeekKey('2026-W01', -1), '2025-W52');
});

test('date input parsing round-trips valid weeks and rejects invalid dates', () => {
  assert.equal(formatIsoWeekRange('2026-W12'), 'Mar 16 – Mar 22');
  assert.equal(formatIsoWeekRange('2026-W53'), 'Dec 28 – Jan 3');
  assert.equal(formatIsoWeekRange('legacy text'), 'legacy text');

  assert.equal(formatIsoDateInput(parseIsoDateInput('2026-03-16')), '2026-03-16');
  assert.equal(parseIsoDateInput('2026-02-30'), null);
  assert.equal(parseIsoDateInput('2026-13-01'), null);
  assert.equal(parseIsoDateInput(''), null);
});

test('author helpers label both partners from usernames and agent ids', () => {
  assert.equal(capsuleAuthorKey('agent_khentsgdz'), 'khentsgdz');
  assert.equal(capsuleAuthorKey('clairjassen'), 'clairjassen');
  assert.equal(capsuleAuthorLabel('clairjassen'), 'Clair');
  assert.equal(capsuleAuthorLabel('agent_khentsgdz'), 'Khent');
});
