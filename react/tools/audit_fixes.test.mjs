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

const mockLoader = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'firebase/firestore') return { url: 'mock:firestore', shortCircuit: true };
  if (specifier.endsWith('/agent/agentMode')) return { url: 'mock:agentMode', shortCircuit: true };
  if (specifier.endsWith('/services/firebase')) return { url: 'mock:firebase', shortCircuit: true };
  if (specifier.endsWith('/system/logger')) return { url: 'mock:logger', shortCircuit: true };
  if (specifier.endsWith('/utils/liveSource')) return { url: 'mock:liveSource', shortCircuit: true };
  if (specifier.endsWith('/utils/mediaToken')) return { url: 'mock:mediaToken', shortCircuit: true };
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (!url.startsWith('mock:')) return { ...(await nextLoad(url, context)), shortCircuit: true };
  if (url === 'mock:firestore') {
    return {
      format: 'module',
      source: [
        'export const addDoc = async () => ({ id: "added" });',
        'export const collection = () => ({});',
        'export const deleteDoc = async () => {};',
        'export const doc = (db, col, id) => ({ col, id: id ?? null });',
        'export const getDoc = async (ref) => ({ exists: () => globalThis.__gc.docExists, ref });',
        'export const getDocs = async () => ({ docs: [], empty: true });',
        'export const limit = (n) => ({ part: "limit", n });',
        'export const onSnapshot = () => () => {};',
        'export const orderBy = () => ({ part: "orderBy" });',
        'export const query = (...p) => p;',
        'export const serverTimestamp = () => ({ server: true });',
        'export const setDoc = async (ref, payload) => { globalThis.__gc.setDocCalls.push({ ref, payload }); globalThis.__gc.docExists = true; };',
        'export const Timestamp = { fromDate: (d) => d, now: () => new Date() };',
        'export const writeBatch = () => ({ delete() {}, commit: async () => {} });',
      ].join('\\n'),
    };
  }
  if (url === 'mock:agentMode') {
    return { format: 'module', source: 'export const AgentMode = { demo: false, isActive: { value: false } };' };
  }
  if (url === 'mock:firebase') {
    return { format: 'module', source: 'export const db = {}; export const auth = { currentUser: null };' };
  }
  if (url === 'mock:logger') {
    return { format: 'module', source: 'export const Logger = { e() {}, w() {}, i() {} };' };
  }
  if (url === 'mock:liveSource') {
    return {
      format: 'module',
      source: [
        'export class Changes { constructor(read) { this.read = read; } emit() {} source = () => () => {}; }',
        'export function just(v) { return (l) => { l.data(v); return () => {}; }; }',
        'export function snapshots() { return () => () => {}; }',
        'export function withFirestoreTimeout(s) { return s; }',
        'export function withGetTimeout(p) { return p; }',
      ].join('\\n'),
    };
  }
  if (url === 'mock:mediaToken') {
    return { format: 'module', source: 'export function stripMediaToken(u) { return u; }' };
  }
  throw new Error(url);
}
`;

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

test('Motchi Today only scans legacy facts when the stamped leg is empty', () => {
  const src = read('src/features/ai/motchiTodayService.ts');
  assert.match(src, /stamped\.docs\.length > 0/, 'legacy 300-doc scan gated on stamped emptiness');
});

test('error reports waiting for auth do not burn their attempt budget', () => {
  const src = read('src/core/system/errorReporting.ts');
  assert.match(src, /Waiting for auth is not a failed attempt/, 'signed-out wait is not an attempt');
  const signedOut = src.slice(src.indexOf('!user || user.isAnonymous'), src.indexOf('loadFirestore'));
  assert.ok(!signedOut.includes('item.attempts++'), 'signed-out branch must not increment attempts');
});

test('gallery stamps hasLocation at upload and queries it server-side', () => {
  const src = read('src/features/gallery/galleryService.ts');
  assert.match(src, /hasLocation: opts\.latitude != null && opts\.longitude != null/, 'upload writes the stamp');
  assert.match(src, /where\('hasLocation', '==', true\)/, 'Map query filters on the stamp');
});
