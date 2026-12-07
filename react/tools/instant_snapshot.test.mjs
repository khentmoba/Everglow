import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

register('./ai_chat_ts_loader.mjs', import.meta.url);

function installMockStorage(initialEntries = []) {
  const store = new Map(initialEntries);
  const prevStorage = globalThis.localStorage;
  const prevWindow = globalThis.window;
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    },
    get length() {
      return store.size;
    },
    key: (i) => [...store.keys()][i] ?? null,
  };
  globalThis.window = {
    addEventListener() {},
    removeEventListener() {},
    location: { search: '', hostname: 'everglow-1c6db.web.app', pathname: '/dashboard' },
  };
  return {
    store,
    restore() {
      if (prevStorage === undefined) delete globalThis.localStorage;
      else globalThis.localStorage = prevStorage;
      if (prevWindow === undefined) delete globalThis.window;
      else globalThis.window = prevWindow;
    },
  };
}

test('instant snapshots round-trip nested Date instances across reloads and purge legacy v1 entries', async () => {
  const env = installMockStorage([
    ['everglow:snap:v1:dash:letterbox:10', '[{"id":"old","unlockDate":"2026-12-04T00:00:00.000Z","isRead":false}]'],
    ['unrelated_key', 'keep-me'],
  ]);
  try {
    const liveSource = await import('../src/core/utils/liveSource.ts');

    assert.equal(env.store.has('everglow:snap:v1:dash:letterbox:10'), false, 'legacy v1 snapshot should be purged on load');
    assert.equal(env.store.get('unrelated_key'), 'keep-me');

    const unlockDate = new Date('2026-12-04T06:30:00.000Z');
    const eventDate = new Date('2026-12-25T00:00:00.000Z');
    liveSource.writeInstantSnapshot('dash:letterbox:10', [
      { id: '1', title: 'Hello', unlockDate, isRead: false, meta: { createdAt: eventDate } },
    ]);
    liveSource.writeInstantSnapshot('dash:root-date', unlockDate);
    liveSource.writeInstantSnapshot('dash:invalid-date', { when: new Date(NaN) });
    // Snapshots persist off the render path, so ask for the write explicitly here.
    liveSource.flushInstantSnapshots();

    const persistedEntries = [...env.store.entries()];
    const rawLetters = env.store.get('everglow:snap:v2:dash:letterbox:10');
    assert.ok(rawLetters && rawLetters.includes('__egDate'), `expected __egDate marker in stored JSON, got: ${rawLetters}`);

    // Simulate a cold page reload: empty in-memory cache while preserving localStorage.
    liveSource.clearInstantSnapshots();
    for (const [k, v] of persistedEntries) env.store.set(k, v);

    const letters = liveSource.readInstantSnapshot('dash:letterbox:10', []);
    assert.equal(letters.length, 1);
    assert.ok(letters[0].unlockDate instanceof Date, 'unlockDate must be revived as a Date instance');
    assert.equal(letters[0].unlockDate.getTime(), unlockDate.getTime());
    assert.ok(letters[0].meta.createdAt instanceof Date, 'nested Date must be revived as a Date instance');
    assert.equal(letters[0].meta.createdAt.getTime(), eventDate.getTime());

    const rootDate = liveSource.readInstantSnapshot('dash:root-date', null);
    assert.ok(rootDate instanceof Date, 'root Date must be revived as a Date instance');
    assert.equal(rootDate.getTime(), unlockDate.getTime());

    const invalidDateSnap = liveSource.readInstantSnapshot('dash:invalid-date', null);
    assert.deepEqual(invalidDateSnap, { when: null });

    liveSource.clearInstantSnapshots();
    assert.equal(env.store.has('everglow:snap:v2:dash:letterbox:10'), false);
    assert.equal(env.store.get('unrelated_key'), 'keep-me');
  } finally {
    env.restore();
  }
});

test('snapshots stay readable from memory immediately but persist off the write path', async () => {
  const env = installMockStorage();
  try {
    const liveSource = await import('../src/core/utils/liveSource.ts');

    liveSource.writeInstantSnapshot('dash:gallery:6', [{ id: 'a' }, { id: 'b' }]);

    // Frame 0 and every later reader get the value without touching localStorage.
    assert.deepEqual(liveSource.readInstantSnapshot('dash:gallery:6', []), [{ id: 'a' }, { id: 'b' }]);
    assert.equal(env.store.has('everglow:snap:v2:dash:gallery:6'), false, 'write must not block the emitting frame');

    liveSource.flushInstantSnapshots();
    assert.ok(env.store.get('everglow:snap:v2:dash:gallery:6')?.includes('"a"'), 'flush must persist the queued value');

    // Coalescing: repeated emissions collapse into one queued write.
    liveSource.writeInstantSnapshot('dash:gallery:6', [{ id: 'c' }]);
    liveSource.writeInstantSnapshot('dash:gallery:6', [{ id: 'd' }]);
    liveSource.flushInstantSnapshots();
    assert.equal(env.store.get('everglow:snap:v2:dash:gallery:6'), '[{"id":"d"}]');
  } finally {
    env.restore();
  }
});
