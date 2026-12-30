// Core Firebase app + auth initialization, kept separate from Firestore so
// lightweight entry routes (like Gateway) do not have to download the Firestore SDK.
import { initializeApp } from 'firebase/app';
import { browserLocalPersistence, indexedDBLocalPersistence, initializeAuth } from 'firebase/auth';

export const app = initializeApp({
  apiKey: 'AIzaSyBMk0z4e-k_SAYzaLypYKJn3euwfx0fW5c',
  appId: '1:220334592353:web:6b31555509529613647520',
  messagingSenderId: '220334592353',
  projectId: 'everglow-1c6db',
  authDomain: 'everglow-1c6db.firebaseapp.com',
  storageBucket: 'everglow-1c6db.firebasestorage.app',
});

// initializeAuth without browserPopupRedirectResolver tree-shakes OAuth popup/redirect
// code while keeping the exact same IndexedDB/localStorage session persistence as getAuth.
export const auth = initializeAuth(app, {
  persistence: [indexedDBLocalPersistence, browserLocalPersistence],
});

let firestorePromise: Promise<{
  db: import('firebase/firestore').Firestore;
  fs: typeof import('firebase/firestore');
}> | null = null;

export function loadFirestore() {
  if (!firestorePromise) {
    firestorePromise = Promise.all([import('./firebase'), import('firebase/firestore')])
      .then(([{ db }, fs]) => ({ db, fs }))
      .catch((e: unknown) => {
        firestorePromise = null;
        throw e;
      });
  }
  return firestorePromise;
}

let firestoreLitePromise: Promise<{
  db: import('firebase/firestore/lite').Firestore;
  fs: typeof import('firebase/firestore/lite');
}> | null = null;

export function loadFirestoreLite() {
  if (!firestoreLitePromise) {
    firestoreLitePromise = import('firebase/firestore/lite')
      .then((fs) => ({ db: fs.getFirestore(app), fs }))
      .catch((e: unknown) => {
        firestoreLitePromise = null;
        throw e;
      });
  }
  return firestoreLitePromise;
}

let storagePromise: Promise<{
  storage: import('firebase/storage').FirebaseStorage;
  mod: typeof import('firebase/storage');
}> | null = null;

export function loadStorage() {
  if (!storagePromise) {
    storagePromise = import('firebase/storage')
      .then((mod) => ({ storage: mod.getStorage(app), mod }))
      .catch((e: unknown) => {
        storagePromise = null;
        throw e;
      });
  }
  return storagePromise;
}
