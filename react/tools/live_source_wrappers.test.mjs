import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// B2 regression: the four memory-connection sources (watchEntry/watchItem/
// watchEvent/watchPhotosByIds) must go through withFirestoreTimeout like every
// other live source, so a hung Firestore load recovers instead of leaving
// journal links stuck on "no longer available".
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

function block(src, start, end) {
  const a = src.indexOf(start);
  const b = src.indexOf(end, a);
  assert.ok(a >= 0 && b > a, `block ${start}..${end} found`);
  return src.slice(a, b);
}

test('watchEntry is wrapped in withFirestoreTimeout (B2)', () => {
  const src = read('../src/features/journal/journalService.ts');
  const b = block(src, 'watchEntry(initial', 'async memoryForSource');
  assert.match(b, /withFirestoreTimeout\(/);
  assert.match(b, /label: 'journal-entry'/);
});

test('watchItem is wrapped in withFirestoreTimeout (B2)', () => {
  const src = read('../src/features/bucket_list/bucketListService.ts');
  const b = block(src, 'watchItem(id', 'watchPreview');
  assert.match(b, /withFirestoreTimeout\(/);
  assert.match(b, /label: 'bucket-item'/);
});

test('watchEvent is wrapped in withFirestoreTimeout (B2)', () => {
  const src = read('../src/features/calendar/calendarService.ts');
  const b = block(src, 'watchEvent(id', 'getEventsForMonth');
  assert.match(b, /withFirestoreTimeout\(/);
  assert.match(b, /label: 'calendar-event'/);
});

test('watchPhotosByIds is wrapped with a resubscribable factory (B2)', () => {
  const src = read('../src/features/gallery/galleryService.ts');
  const b = block(src, 'watchPhotosByIds(ids', 'getPhotosStream');
  assert.match(b, /const subscribe: Source<MemoryPhoto\[\]> = \(l\) => \{/);
  assert.match(b, /withFirestoreTimeout\(subscribe, \{ label: 'gallery-by-ids', resubscribe: \(\) => subscribe \}\)/);
});

test('XpProgressSection does not stack its own retry on the wrapper (B7)', () => {
  const src = read('../src/features/xp/XpProgressSection.tsx');
  assert.doesNotMatch(src, /retries < 3/);
  assert.doesNotMatch(src, /retryTimer/);
  assert.match(src, /setHasError\(true\)/);
});
