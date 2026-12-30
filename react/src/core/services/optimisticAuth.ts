// Reactive flag for the PR #954 optimistic-auth boot window: true only while
// a remembered session is rendering the shell before Firebase Auth has
// finished restoring `auth.currentUser`. Live Firestore hooks and one-shot
// authenticated fetches defer until this flips false so they never fire
// unauthenticated and die permanently on `permission-denied` / 401.
import { useSyncExternalStore } from 'react';

let optimisticAuthPending = false;
const listeners = new Set<() => void>();

export function isOptimisticAuthPending(): boolean {
  return optimisticAuthPending;
}

export function setOptimisticAuthPending(pending: boolean): void {
  if (pending === optimisticAuthPending) return;
  optimisticAuthPending = pending;
  for (const listener of listeners) listener();
}

export function subscribeOptimisticAuthPending(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOptimisticAuthPending(): boolean {
  return useSyncExternalStore(subscribeOptimisticAuthPending, isOptimisticAuthPending, () => false);
}
