import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

// Auto-login restores the persisted profile name from localStorage and the
// Firebase session from IndexedDB independently. A lingering anonymous session
// cannot call proxyTmdb (401 "A signed-in profile is required"), so the startup
// guard must reject it for every profile — not only Khent/Clair.
register('./cinema_auto_login_loader.mjs', import.meta.url);

function storage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
  };
}

async function restoredSession(username) {
  const store = storage();
  store.setItem('flutter.current_user_name', JSON.stringify(username));
  globalThis.localStorage = store;
  globalThis.window = {
    location: { hostname: 'localhost', origin: 'http://localhost', pathname: '/' },
    addEventListener() {},
    dispatchEvent() {},
    setTimeout,
    clearTimeout,
  };
  globalThis.__authRestore = {
    username,
    user: {
      uid: 'anon-uid',
      isAnonymous: true,
      getIdToken: async () => 'anon-token',
      getIdTokenResult: async () => ({ claims: {}, signInProvider: 'anonymous' }),
    },
    authCallbacks: [],
    tokenCallbacks: [],
    signOutCalls: 0,
  };
  const { authService } = await import(`../src/core/services/auth.ts?case=${username}`);
  // Wait for ensureFirebaseAuth()'s authStateReady + onAuthStateChanged cleanup.
  await new Promise((r) => setTimeout(r, 30));
  return authService;
}

test('auto-login rejects a restored anonymous session for a cinema account', async () => {
  const auth = await restoredSession('sora_99');
  assert.equal(auth.isCinemaOnlyUser, true);
  assert.equal(auth.hasActiveSession, false, 'cinema auto-login must not accept an anonymous Firebase user');
  assert.equal(auth.isReady, false);
  assert.ok(globalThis.__authRestore.signOutCalls > 0, 'stale anonymous session must be signed out');
});

test('auto-login rejects a restored anonymous session for a couple account', async () => {
  const auth = await restoredSession('khentsgdz');
  assert.equal(auth.isCoupleUser, true);
  assert.equal(auth.hasActiveSession, false);
  assert.equal(auth.isReady, false);
  assert.ok(globalThis.__authRestore.signOutCalls > 0);
});

