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

test('offline photos: already-cached URLs skip network fetch on incremental resync', async () => {
  const cached = new Set(['https://cdn.example/photo1.jpg', 'https://cdn.example/photo2.jpg']);
  const fetched = [];
  globalThis.caches = {
    open: async () => ({
      put: async (key) => { cached.add(key); },
      keys: async () => [...cached].map((url) => ({ url })),
    }),
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    fetched.push(String(url));
    return { ok: true, status: 200 };
  };
  try {
    let progressCalls = 0;
    const saved = await OfflinePhotos.save(
      [
        'https://cdn.example/photo1.jpg',
        'https://cdn.example/photo2.jpg',
        'https://cdn.example/photo3.jpg',
      ],
      () => { progressCalls += 1; },
    );
    assert.equal(saved, 3, 'all 3 photos (2 cached + 1 new) count as saved');
    assert.equal(progressCalls, 3, 'progress fires for cached and newly fetched photos');
    assert.deepEqual(fetched, ['https://cdn.example/photo3.jpg'], 'only the uncached photo is fetched');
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
  // Page-2 listener lifecycle lives in the extracted helper module.
  const page2 = read('src/features/calendar/calendarPage2.ts');
  assert.match(page2, /unsubRecurring/, 'page-2 listener is torn down');
  assert.match(page2, /dispose/, 'page-2 teardown on unsubscribe');
});

test('Motchi Today only scans legacy facts when the stamped leg is not full', () => {
  const src = read('src/features/ai/motchiTodayService.ts');
  assert.match(src, /stamped\.docs\.length >= 10/, 'legacy 300-doc scan gated on a full stamped page');
});

test('gallery this-week and on-this-day keep the newest matches (orderBy before limit)', () => {
  const src = read('src/features/gallery/galleryService.ts');
  assert.match(
    src,
    /where\('monthDay', 'in', windowMonthDays\), fs\.orderBy\('uploadedAt', 'desc'\), fs\.limit\(200\)/,
    'this-week window query orders newest-first before limiting',
  );
  assert.match(
    src,
    /where\('monthDay', '==', monthDay\(now\)\), fs\.orderBy\('uploadedAt', 'desc'\), fs\.limit\(100\)/,
    'on-this-day query orders newest-first before limiting',
  );
});

test('auth user-doc sync discards stale completions after every await', () => {
  const src = read('src/core/services/auth.ts');
  assert.match(src, /const capturedUid = me\.uid;/, 'syncUserDoc captures identity like resolvePartnerInfo');
  assert.match(src, /const isStale = \(\) => this\.user\?\.\uid !== capturedUid \|\| this\.currentUser !== username;/);
  const afterToken = src.indexOf("if (isStale()) return;\n      if (identity.signInProvider");
  assert.ok(afterToken >= 0, 'stale check runs right after the token read');
  const afterWrite = src.indexOf("if (isStale()) return;\n      this.hasSyncedUserDoc = true;");
  assert.ok(afterWrite >= 0, 'stale check runs before the sync flag is set');
  const beforeSignOut = src.indexOf("if (auth.currentUser?.uid !== capturedUid) return;\n        await signOut(auth);");
  assert.ok(beforeSignOut >= 0, 'password-reject branch guards signOut on the captured Firebase uid (isStale() would be dead after the branch nulls identity)');
  const inCatch = src.indexOf("if (isStale()) return;\n      let repaired = false;");
  assert.ok(inCatch >= 0, 'catch path discards stale completions before old-identity repair');
});

test('gallery stamped exhaustion falls through to the fallback scan', () => {
  const src = read('src/features/gallery/galleryService.ts');
  // One capped stamped query; short-circuit requires a full Map OR an
  // exhausted stamped query with converged stamps. Anything else merges
  // legacy pins from the cached index, warming it in the background on cold.
  assert.match(src, /fs\.where\('hasLocation', '==', true\), fs\.orderBy\('uploadedAt', 'desc'\), fs\.limit\(max\)/, 'single capped stamped query, newest first');
  assert.match(src, /if \(located\.length >= max \|\| \(stampedExhausted && galleryStampsBackfilled\(\)\)\) return located\.slice\(0, max\);/, 'a full Map or exhausted+converged stamps short-circuit');
  assert.match(src, /const stampedExhausted = snap\.docs\.length < max;/, 'exhaustion only on a short stamped page');
  assert.ok(!src.includes('located.length >= max || cursor == null'), 'exhausted stamped set must not skip the scan before stamps converge');
  const locSlice = src.slice(src.indexOf('getPhotosWithLocation'), src.indexOf('getPhotosFromThisWeek'));
  assert.ok(locSlice.includes('const index = this.searchIndex;'), 'location path reads the cached index first, warming it in the background on cold');
  assert.ok(locSlice.includes('const warm = (this.searchIndex ??= this.readAllPhotos());'), 'background warm captures its own promise');
  assert.ok(locSlice.includes('if (this.searchIndex === warm) { this.searchIndex = null; this.partialIndexAt = 0; }'), 'failed warm evicts identity-checked so retry rescans');
  assert.ok(locSlice.includes('if (located.length === 0) throw new Error('), 'cold empty Map open surfaces failure instead of pinning an empty result');
  assert.ok(locSlice.includes('this.searchIndex ??= this.readAllPhotos()'), 'cold open warms the index in the background so legacy stamps converge');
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

// --- 2026-12 audit sweep (bugs/perf/reliability) ---

const { fetchBounded } = await import('../src/core/utils/abortTimeout.ts');

test('fetchBounded: a slow-but-progressing body completes (header budget does not kill the body)', async () => {
  const chunks = [new TextEncoder().encode('{"hel'), new TextEncoder().encode('lo":1}')];
  let i = 0;
  let signal = null;
  // Model a browser fetch body: each pending read resolves with the next
  // chunk, but if the fetch signal aborts while a read is pending, that read
  // rejects with the abort reason — exactly what fetchBounded must survive
  // while the body is still progressing.
  const stream = new ReadableStream({
    pull(ctrl) {
      return new Promise((resolve) => {
        const onAbort = () => {
          ctrl.error(signal?.reason);
          resolve();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        setTimeout(() => {
          signal?.removeEventListener('abort', onAbort);
          if (i < chunks.length) ctrl.enqueue(chunks[i++]);
          else ctrl.close();
          resolve();
        }, 5);
      });
    },
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    signal = init?.signal ?? null;
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    // Header budget 50ms; body idle budget comfortably larger — the point is
    // that exceeding the *header* budget while the body is still arriving
    // does not discard the response (the header timer is cleared on headers,
    // and each chunk resets the idle timer).
    const resp = await fetchBounded('https://example.test/slow-body', undefined, 50, 5000);
    assert.equal(resp.ok, true);
    const json = await resp.json();
    assert.deepEqual(json, { hello: 1 });
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('fetchBounded: a stalled body aborts after the idle deadline', async () => {
  let signal = null;
  // Same browser-body model as above, but pull() never enqueues: the body
  // stalls until the fetch signal aborts, which errors the pending read.
  const stream = new ReadableStream({
    pull(ctrl) {
      return new Promise(() => {
        signal?.addEventListener('abort', () => ctrl.error(signal.reason), { once: true });
      });
    },
  });
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    signal = init?.signal ?? null;
    return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const resp = await fetchBounded('https://example.test/stall', undefined, 1000, 60);
    await assert.rejects(resp.json());
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('error reporting: writes are time-bounded, queue capped, cleared on logout', () => {
  const src = read('src/core/system/errorReporting.ts');
  assert.match(src, /WRITE_TIMEOUT_MS/, 'write timeout constant');
  assert.match(src, /error-report write timeout/, 'write race rejects on timeout');
  assert.match(src, /MAX_QUEUED/, 'queue cap constant');
  assert.match(src, /queue\.length > MAX_QUEUED/, 'oldest dropped past the cap');
  assert.match(src, /everglow:logout/, 'logout listener registered');
  assert.match(src, /queue\.length = 0/, 'queue cleared on logout');
  assert.match(src, /reportTimes\.length = 0/, 'throttle state cleared on logout');
  assert.match(src, /document\.hidden/, 'retry deferred while hidden');
});

test('video sources: a failed read does not pin defaults for the session', () => {
  const src = read('src/features/cinema/playerServices.ts');
  assert.match(src, /PROVIDERS_RETRY_BACKOFF_MS/, 'retry backoff exists');
  assert.match(src, /loadedProviders === null/, 'retry guard on the unpinned state');
  assert.match(src, /Leave loadedProviders null so the getter retries/, 'catch leaves the list unpinned');
  const catchStart = src.indexOf('} catch (e) {', src.indexOf('PROVIDERS_RETRY_BACKOFF_MS'));
  const catchBlock = src.slice(catchStart, src.indexOf('loadedProviders ??=', catchStart));
  assert.ok(!catchBlock.includes('loadedProviders ??= hardcodedDefaults'), 'failure path must not pin defaults');
});

test('offline photos: body gets an idle deadline so a stalled put cannot wedge the batch', () => {
  const src = read('src/features/gallery/offlinePhotos.ts');
  assert.match(src, /BODY_IDLE_MS/, 'idle deadline constant');
  assert.match(src, /boundedBody\(res, controller\)/, 'put wraps the body');
  assert.match(src, /controller\.abort\(new DOMException\('TimeoutError'/, 'idle stall aborts the fetch');
  assert.match(src, /armIdle\(\)/, 'each chunk resets the idle timer');
});

test('worker: missing seal key fails closed instead of embedding the raw token', () => {
  const src = readFileSync(resolve(root, '..', 'cloudflare', 'src', 'worker.js'), 'utf8');
  assert.match(src, /refusing to embed the raw ID token in picker URLs/, 'missing-key 503 path');
  assert.match(src, /isLocalDevOrigin/, 'raw-token fallback is local-dev only');
  assert.match(src, /pickerSeal \|\| workerToken/, 'fallback token expression still exists for local dev');
  // The fallback must be unreachable for non-local origins: the 503 return
  // comes before the pickerSeal assignment.
  const failClosed = src.indexOf('refusing to embed the raw ID token');
  const sealAssign = src.indexOf('const pickerSeal');
  assert.ok(failClosed > 0 && sealAssign > failClosed, 'fail-closed return precedes seal/url building');
});

test('firestore rules: member usernames mirror the server charset + reserved list', () => {
  const src = readFileSync(resolve(root, '..', 'firestore.rules'), 'utf8');
  assert.match(src, /matches\('\^\[a-zA-Z0-9_-\]\{3,24\}\$'\)/, 'charset mirrors USERNAME_RE');
  assert.match(src, /khentsgdz\|clairjassen\|breyan\|octagram\|khent\|clair\|admin\|system\|everglow\|moderator\|mod/, 'reserved list mirrors auth_core');
  assert.match(src, /\(\?i\)\^/, 'reserved check is case-insensitive');
});
