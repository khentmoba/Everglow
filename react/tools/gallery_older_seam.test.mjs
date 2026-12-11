import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// B4/B8 regression: GalleryPage.loadOlder must never drop the freshly fetched
// page while advancing olderCursorRef past it (that opened a permanent gap in
// the scroll), and must cap retained rows lower without content-visibility.
// The seam logic lives inline in the component, so assert on the source shape:
// the tail-keeping slice, the Safari-aware cap, and the feature check.
const src = readFileSync(new URL('../src/features/gallery/GalleryPage.tsx', import.meta.url), 'utf8');

test('Gallery loadOlder keeps the fresh tail instead of dropping it (B4)', () => {
  assert.match(
    src,
    /o\.slice\(Math\.max\(0, o\.length - \(MAX_OLDER - fresh\.length\)\)\), \.\.\.fresh/,
    'over-cap must trim the older set from the seam, keeping the fresh page',
  );
  assert.doesNotMatch(src, /merged\.slice\(0, MAX_OLDER\)/, 'must not drop the freshly fetched page');
});

test('Gallery caps retained older rows lower without overflow-anchor (B8)', () => {
  assert.match(src, /const MAX_OLDER = supportsOverflowAnchor \? 400 : 200;/);
  assert.match(src, /CSS\.supports\('overflow-anchor', 'auto'\)/);
});

test('Gallery still advances the cursor only over a retained page', () => {
  const loadOlder = src.slice(src.indexOf('const loadOlder'), src.indexOf('const openKeepOffline'));
  assert.ok(loadOlder.length > 0, 'loadOlder block found');
  const sliceAt = loadOlder.indexOf('MAX_OLDER - fresh.length');
  const cursorAt = loadOlder.indexOf('olderCursorRef.current = page.nextCursor');
  assert.ok(sliceAt >= 0 && cursorAt > sliceAt, 'cursor advance follows the seam slice');
});
