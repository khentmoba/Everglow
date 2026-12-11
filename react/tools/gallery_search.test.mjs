import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

const mockLoader = `
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'react') return { url: 'mock:react', shortCircuit: true };
  if (specifier.endsWith('/agent/agentMode')) return { url: 'mock:agentMode', shortCircuit: true };
  if (specifier.endsWith('/system/logger')) return { url: 'mock:logger', shortCircuit: true };
  if (specifier.endsWith('/services/firebaseApp')) return { url: 'mock:firebaseApp', shortCircuit: true };
  if (specifier.endsWith('/utils/mediaToken')) return { url: 'mock:mediaToken', shortCircuit: true };
  if (specifier.endsWith('/agent/fixtures')) return { url: 'mock:fixtures', shortCircuit: true };
  if (specifier.endsWith('/utils/liveSource')) return { url: 'mock:liveSource', shortCircuit: true };
  if (specifier.endsWith('/utils/abortTimeout')) return { url: 'mock:abortTimeout', shortCircuit: true };
  if (specifier.endsWith('/galleryStampBackfill')) return { url: 'mock:stampBackfill', shortCircuit: true };
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === 'mock:stampBackfill') {
    return { format: 'module', shortCircuit: true, source: 'export function stampFlags() { return {}; } export async function backfillGallerySearchStamps() {} export function galleryStampsBackfilled() { return true; }' };
  }
  if (url === 'mock:react') {
    return { format: 'module', shortCircuit: true, source: 'export function useEffect() {} export function useState(v) { return [v, () => {}]; }' };
  }
  if (url === 'mock:agentMode') {
    return { format: 'module', shortCircuit: true, source: 'export const AgentMode = { demo: false, isActive: { value: false } };' };
  }
  if (url === 'mock:logger') {
    return { format: 'module', shortCircuit: true, source: 'export const Logger = { e() {}, w() {}, i() {} };' };
  }
  if (url === 'mock:firebaseApp') {
    return {
      format: 'module',
      shortCircuit: true,
      source: 'export const auth = { currentUser: null }; export async function loadFirestore() { return { db: {}, fs: globalThis.__galleryFs }; } export async function loadStorage() { return null; }',
    };
  }
  if (url === 'mock:fixtures') {
    return {
      format: 'module',
      shortCircuit: true,
      source: 'export const AgentFixtures = { demoPhotos: () => [] };',
    };
  }
  if (url === 'mock:liveSource') {
    return {
      format: 'module',
      shortCircuit: true,
      source: [
        'export class Changes { constructor(read) { this.read = read; } emit() {} source = () => () => {}; }',
        'export function just(v) { return (l) => { l.data(v); return () => {}; }; }',
        'export function lazySource() { return () => () => {}; }',
        'export function snapshots() { return () => () => {}; }',
        'export function withFirestoreTimeout(s) { return s; }',
        'export function withGetTimeout(p) { return p; }',
        'export function withInstantCache(k, s) { return s; }',
        'export function readInstantSnapshot(k, fallback) { return fallback; }',
        'export function writeInstantSnapshot() {}',
      ].join('\\n'),
    };
  }
  if (url === 'mock:mediaToken') {
    return {
      format: 'module',
      shortCircuit: true,
      source: 'export function setCachedMediaToken() {} export function cachedMediaToken() { return null; } export function withMediaToken(url) { return url; }',
    };
  }
  if (url === 'mock:abortTimeout') {
    return {
      format: 'module',
      shortCircuit: true,
      source: 'export function timeoutSignal(ms) { const c = new AbortController(); setTimeout(() => c.abort(), ms); return c.signal; } export async function getIdTokenBounded(user) { if (!user) return null; try { return await user.getIdToken(); } catch { return null; } } export async function fetchBounded(url, init) { return fetch(url, init); } export async function fetchJsonBounded(url, init) { try { const r = await fetch(url, init); return r.ok ? await r.json() : null; } catch { return null; } }',
    };
  }
  return nextLoad(url, context);
}
`;

register(`data:text/javascript,${encodeURIComponent(mockLoader)}`, import.meta.url);

const allDocs = Array.from({ length: 260 }, (_, i) => ({
  id: `p${i}`,
  data: () => ({
    caption: `photo ${i}`,
    tags: [],
    imageUrl: 'https://example.invalid/photo.jpg',
    uploadedAt: { toDate: () => new Date(1700000000000 - i * 1000) },
  }),
}));

let liveDocs = allDocs;
let getDocsCalls = 0;
globalThis.__galleryFs = {
  collection: () => ({}),
  orderBy: () => ({ part: 'orderBy' }),
  startAfter: (cursor) => ({ part: 'startAfter', cursor }),
  limit: (n) => ({ part: 'limit', n }),
  query: (...parts) => parts,
  getDocs: async (parts) => {
    getDocsCalls++;
    const limitPart = parts.find((p) => p && p.part === 'limit');
    const afterPart = parts.find((p) => p && p.part === 'startAfter');
    const start = afterPart ? liveDocs.indexOf(afterPart.cursor) + 1 : 0;
    const size = limitPart ? limitPart.n : liveDocs.length;
    return { docs: liveDocs.slice(start, start + size) };
  },
};

const { galleryService } = await import('../src/features/gallery/galleryService.ts');

test('readAllPhotos paginates past the first 250-doc page', async () => {
  const { photos, complete } = await galleryService.readAllPhotos();
  assert.equal(photos.length, 260);
  assert.equal(photos[0].id, 'p0');
  assert.equal(photos[259].id, 'p259');
  assert.equal(complete, true);
  assert.ok(getDocsCalls >= 2, `expected at least two getDocs pages, got ${getDocsCalls}`);
});

test('readAllPhotos is complete when the scan ends exactly on the last allowed page', async () => {
  // 2000 photos = exactly 8 pages x 250. The last page comes back short of a
  // full page only when the collection ends there; either way the scan must
  // report complete (cursor exhausted), not incomplete.
  const savedDocs = liveDocs;
  try {
    liveDocs = Array.from({ length: 2000 }, (_, i) => ({
      id: `q${i}`,
      data: () => ({
        caption: `cap ${i}`,
        tags: [],
        imageUrl: 'https://example.invalid/photo.jpg',
        uploadedAt: { toDate: () => new Date(1700000000000 - i * 1000) },
      }),
    }));
    const { photos, complete } = await galleryService.readAllPhotos();
    assert.equal(photos.length, 2000);
    assert.equal(complete, true);
  } finally {
    liveDocs = savedDocs;
  }
});
