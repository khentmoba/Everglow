#!/usr/bin/env node
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const PAGE_SIZE = 100;

const MONTHS = new Map([
  ['jan', 1], ['january', 1],
  ['feb', 2], ['february', 2],
  ['mar', 3], ['march', 3],
  ['apr', 4], ['april', 4],
  ['may', 5],
  ['jun', 6], ['june', 6],
  ['jul', 7], ['july', 7],
  ['aug', 8], ['august', 8],
  ['sep', 9], ['sept', 9], ['september', 9],
  ['oct', 10], ['october', 10],
  ['nov', 11], ['november', 11],
  ['dec', 12], ['december', 12],
]);

const WEEKDAY_PREFIX = /^(?:mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\.?,?\s+/i;

function validDate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function parseDiaryDateTitle(rawTitle) {
  if (typeof rawTitle !== 'string') return null;
  const cleaned = rawTitle.trim().replace(/\s+/g, ' ').replace(WEEKDAY_PREFIX, '');
  if (!cleaned) return null;

  let m = cleaned.match(/^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,|\s)\s*(\d{4})$/i);
  if (m) {
    const month = MONTHS.get(m[1].toLowerCase());
    if (!month) return null;
    return validDate(Number(m[3]), month, Number(m[2]));
  }

  m = cleaned.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\.?(?:,|\s)\s*(\d{4})$/i);
  if (m) {
    const month = MONTHS.get(m[2].toLowerCase());
    if (!month) return null;
    return validDate(Number(m[3]), month, Number(m[1]));
  }

  m = cleaned.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) {
    return validDate(Number(m[1]), Number(m[2]), Number(m[3]));
  }

  m = cleaned.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (m) {
    return validDate(Number(m[3]), Number(m[1]), Number(m[2]));
  }

  return null;
}

function parseCreatedAt(value) {
  if (value && typeof value.toDate === 'function') {
    const d = value.toDate();
    return d instanceof Date && !Number.isNaN(d.getTime()) ? d : null;
  }
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'number' || typeof value === 'string') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function toManilaParts(date) {
  const shifted = new Date(date.getTime() + MANILA_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hours: shifted.getUTCHours(),
    minutes: shifted.getUTCMinutes(),
    seconds: shifted.getUTCSeconds(),
    ms: shifted.getUTCMilliseconds(),
  };
}

function fromManilaParts({ year, month, day, hours = 12, minutes = 0, seconds = 0, ms = 0 }) {
  return new Date(Date.UTC(year, month - 1, day, hours, minutes, seconds, ms) - MANILA_OFFSET_MS);
}

function formatMonthDay({ month, day }) {
  return `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function formatIsoDay({ year, month, day }) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export async function migrateJournalDates(
  db,
  { apply = false, log = console.log, now = () => new Date(), toTimestamp = (d) => d } = {},
) {
  let cursor = null;
  const counts = { updated: 0, skipped: 0, unmatched: 0 };

  do {
    let query = db.collection('journal_entries').orderBy('__name__').limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor);
    const page = await query.get();

    for (const entry of page.docs) {
      const data = entry.data();
      if (!parseDiaryDateTitle(data.title)) {
        counts.unmatched++;
        continue;
      }

      const ref = db.collection('journal_entries').doc(entry.id);
      const outcome = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return { status: 'unmatched' };
        const current = snap.data();
        const target = parseDiaryDateTitle(current.title);
        if (!target) return { status: 'unmatched' };

        const expectedMonthDay = formatMonthDay(target);
        const existingDate = parseCreatedAt(current.createdAt);
        const existingParts = existingDate ? toManilaParts(existingDate) : null;

        if (
          existingParts &&
          existingParts.year === target.year &&
          existingParts.month === target.month &&
          existingParts.day === target.day &&
          current.monthDay === expectedMonthDay
        ) {
          return { status: 'skipped' };
        }

        const nextCreatedAt = fromManilaParts({
          ...target,
          hours: existingParts ? existingParts.hours : 12,
          minutes: existingParts ? existingParts.minutes : 0,
          seconds: existingParts ? existingParts.seconds : 0,
          ms: existingParts ? existingParts.ms : 0,
        });

        if (apply) {
          tx.update(ref, {
            createdAt: toTimestamp(nextCreatedAt),
            monthDay: expectedMonthDay,
            updatedAt: toTimestamp(now()),
          });
        }

        return {
          status: 'updated',
          title: current.title,
          from: existingParts ? formatIsoDay(existingParts) : 'missing',
          to: formatIsoDay(target),
        };
      });

      counts[outcome.status]++;
      if (outcome.status === 'updated') {
        log(`${apply ? 'UPDATED' : 'DRY RUN'} ${entry.id}: "${outcome.title}" (${outcome.from} -> ${outcome.to})`);
      }
    }

    cursor = page.docs.length === PAGE_SIZE ? page.docs.at(-1) : null;
  } while (cursor);

  log(`${apply ? 'APPLIED' : 'DRY RUN'} ${JSON.stringify(counts)}; ${apply ? 'dates updated.' : 'pass --apply to write.'}`);
  return counts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const project = process.argv.find((arg) => arg.startsWith('--project='))?.slice('--project='.length);
  if (!project) throw new Error('Pass --project=PROJECT_ID; dry run unless --apply is also supplied.');
  const require = createRequire(new URL('../functions/package.json', import.meta.url));
  const { initializeApp } = require('firebase-admin/app');
  const { getFirestore, Timestamp } = require('firebase-admin/firestore');
  initializeApp({ projectId: project });
  await migrateJournalDates(getFirestore(), {
    apply: process.argv.includes('--apply'),
    toTimestamp: (d) => Timestamp.fromDate(d),
  });
}
