// Minimal tree-shakeable Firebase Auth entry loaded on demand by AuthService.
export { onAuthStateChanged, onIdTokenChanged, signInWithCustomToken, signOut } from 'firebase/auth';
export { auth } from './firebaseApp';
