import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';

// Regression tests for the 2026 audit sweep (bugs/perf/reliability). The
// canvas-cap, offline-photo counting and global-chat dedupe cases exercise
// the real service modules behind mocked Firebase; the TT/calendar/Motchi/
// error-report cases pin the source invariants (private state, unexported
// helpers) the same way bug_sweep_regressions does.

const root = resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');

const gcState = { docExists: false, setDocCalls: [] };
register('./audit_fixes_loader.mjs', import.meta.url);


globalThis.__gc = gcState;

const { capStrokePoints, MAX_STROKE_POINTS } = await import('../src/features/canvas/canvasService.ts');
const { OfflinePhotos } = await import('../src/features/gallery/offlinePhotos.ts');
const { sendGlobalChatMessage } = await import('../src/features/global_chat/globalChatService.ts');

test('canvas: a long scribble is decimated to the Firestore-safe cap, endpoints kept', () => {
  const points = Array.from({ length: 5000 }, (_, i) => ({ x: i / 5000, y: (i % 7) / 7 }));
  const capped = capStrokePoints(points);
  assert.ok(capped.length <= MAX_STROKE_POINTS, `expected <= ${MAX_STROKE_POINTS}, got ${capped.length}`);
  assert.deepEqual(capped[0], points[0]);
  assert.deepEqual(capped[capped.length - 1], points[points.length - 1]);
  const short = [{ x: 0, y: 0 }, { x: 0.5, y: 0.5 }];
  assert.equal(capStrokePoints(short), short, 'short strokes pass through untouched');
});

test('offline photos: non-HTTP URLs are not counted as saved', async () => {
  const putCalls = [];
  globalThis.caches = {
    open: async () => ({
      put: async (key) => { putCalls.push(key); },
      keys: async () => putCalls.map((k) => ({ url: k })),
    }),
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('unreachable')) throw new Error('offline');
    return { ok: true, status: 200 };
  };
  try {
    const saved = await OfflinePhotos.save([
      'https://cdn.example/a.jpg',
      'assets/legacy.jpg',
      'https://cdn.example/unreachable.jpg',
    ]);
    assert.equal(saved, 1, 'only the fetched+cached photo counts as saved');
    assert.deepEqual(putCalls, ['https://cdn.example/a.jpg']);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('global chat: retry with the same clientId does not duplicate', async () => {
  gcState.docExists = false;
  gcState.setDocCalls.length = 0;
  await sendGlobalChatMessage({ senderUid: 'u1', senderName: 'khentsgdz', text: 'hi', clientId: 'u1_123' });
  assert.equal(gcState.setDocCalls.length, 1);
  assert.equal(gcState.setDocCalls[0].ref.id, 'u1_123', 'deterministic doc id');
  // Ambiguous failure: the first write landed but the client saw a timeout
  // and retried with the same clientId. The dup-check must skip the write.
  await sendGlobalChatMessage({ senderUid: 'u1', senderName: 'khentsgdz', text: 'hi', clientId: 'u1_123' });
  assert.equal(gcState.setDocCalls.length, 1, 'retry must not write a second time');
});

test('TT bridge backs off exponentially after write failures', () => {
  const src = read('src/features/play_zone/table_tennis/ttService.ts');
  assert.match(src, /writeFailures/, 'failure counter exists');
  assert.match(src, /nextWriteAt/, 'backoff window exists');
  assert.match(src, /2 \*\* \(this\.writeFailures - 1\)/, 'exponential backoff');
  assert.match(src, /Date\.now\(\) < this\.nextWriteAt/, 'ticks inside the window are skipped');
});

test('calendar recurring arm pages past the first 100', () => {
  const src = read('src/features/calendar/calendarService.ts');
  assert.match(src, /recurringPageQuery/, 'page-2 query factory');
  assert.match(src, /startAfter\(cursor\)/, 'page 2 starts after page 1 tail');
  assert.match(src, /unsubRecurringPage2/, 'page-2 listener is torn down');
});

test('Motchi Today only scans legacy facts when the stamped leg is not full', () => {
  const src = read('src/features/ai/motchiTodayService.ts');
  assert.match(src, /stamped\.docs\.length >= 10/, 'legacy 300-doc scan gated on a full stamped page');
});

test('gallery stamped exhaustion falls through to the fallback scan', () => {
  const src = read('src/features/gallery/galleryService.ts');
  assert.match(src, /if \(located\.length >= max\) return located\.slice\(0, max\);/, 'only a full Map short-circuits');
  assert.ok(!src.includes('located.length >= max || cursor == null'), 'exhausted stamped set must not skip the scan');
  assert.match(src, /const byId = new Map/, 'scan results merged with stamped pins, deduped by id');
  assert.ok(!src.includes('docSnap'), 'caption edits do not gate on an unguarded pre-read');
});

test('calendar page 2 resubscribes only when the page-1 tail moved', () => {
  const src = read('src/features/calendar/calendarService.ts');
  assert.match(src, /page2CursorId === cursor\.id/, 'tail-identity guard on the page-2 listener');
  assert.match(src, /page2CursorId = ''/, 'page-2 error handler resets liveness so resubscription is not blocked');
});

test('clientIds are payload-bound and collision-resistant', () => {
  assert.match(read('src/features/global_chat/GlobalChatPage.tsx'), /pendingClientId\.current\.key !== text/, 'global chat remints on edit');
  assert.match(read('src/features/money/MoneyDialogs.tsx'), /pendingId\.current\.key !== key/, 'money dialog remints on edit');
  assert.match(read('src/features/starlight_jar/StarlightJarWidget.tsx'), /pendingStarId\.current \?\?=/, 'starlight holds its id until success');
});

test('money and starlight adds use deterministic ids with an exists-check', () => {
  assert.match(read('src/features/money/moneyService.ts'), /money add dup-check/);
  assert.match(read('src/features/starlight_jar/starlightService.ts'), /starlight add dup-check/);
});

test('error reports waiting for auth do not burn their attempt budget', () => {
  const src = read('src/core/system/errorReporting.ts');
  assert.match(src, /Waiting for auth is not a failed attempt/, 'signed-out wait is not an attempt');
  const start = src.indexOf('!user || user.isAnonymous');
  const signedOut = src.slice(start, src.indexOf('loadFirestore', start));
  assert.ok(signedOut.length > 0, 'branch slice must be non-empty (guards the vacuous-pass trap)');
  assert.ok(!signedOut.includes('item.attempts++'), 'signed-out branch must not increment attempts');
});

test('gallery stamps hasLocation at upload and queries it server-side', () => {
  const src = read('src/features/gallery/galleryService.ts');
  assert.match(src, /hasLocation: opts\.latitude != null && opts\.longitude != null/, 'upload writes the stamp');
  assert.match(src, /where\('hasLocation', '==', true\)/, 'Map query filters on the stamp');
});
