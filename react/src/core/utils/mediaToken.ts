// Sync-cached Firebase ID token for media-proxy <img> URLs, which cannot set
// an Authorization header. AuthService keeps this fresh (onIdTokenChanged);
// the functions accept it as ?t= and verify it like the header token.
import { useSyncExternalStore } from 'react';

let cachedToken: string | null = null;
const listeners = new Set<() => void>();

export function setCachedMediaToken(token: string | null): void {
  const next = token && token.length > 0 ? token : null;
  if (next === cachedToken) return;
  cachedToken = next;
  for (const listener of listeners) listener();
}

export function cachedMediaToken(): string | null {
  return cachedToken;
}

export function subscribeMediaToken(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMediaToken(): string | null {
  return useSyncExternalStore(subscribeMediaToken, cachedMediaToken, () => null);
}

export function withMediaToken(url: string): string {
  if (!cachedToken || !url) return url;
  try {
    const parsed = new URL(url, window.location.href);
    parsed.searchParams.set('t', cachedToken);
    return parsed.toString();
  } catch {
    return url;
  }
}
