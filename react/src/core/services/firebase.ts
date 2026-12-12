// Same Firebase project and web settings as lib/firebase_options.dart.
// The JS SDK shares its saved sign-in with the Flutter build on the same site.
import {
  clearIndexedDbPersistence,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  terminate,
  type Firestore,
} from 'firebase/firestore';
import { app, auth, loadStorage } from './firebaseApp';

export { app, auth, loadStorage };

function initDb(): Firestore {
  try {
    return initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } catch {
    return getFirestore(app);
  }
}

export const db = initDb();

export async function clearFirestoreCache(): Promise<void> {
  try {
    await terminate(db);
  } catch {
    // Already terminated or unavailable.
  }
  try {
    await clearIndexedDbPersistence(db);
  } catch {
    // Another tab may still hold the lock or persistence may be disabled.
  }
}
