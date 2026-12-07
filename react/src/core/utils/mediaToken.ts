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

/** Canonical cache/identity key with ephemeral auth/retry query params stripped. */
export function stripMediaToken(url: string): string {
  if (!url) return '';
  if (!url.includes('t=') && !url.includes('_r=')) return url;
  try {
    const parsed = new URL(url, typeof window !== 'undefined' ? window.location.href : 'https://everglow-1c6db.web.app');
    parsed.searchParams.delete('t');
    parsed.searchParams.delete('_r');
    return parsed.toString();
  } catch {
    return url;
  }
}
