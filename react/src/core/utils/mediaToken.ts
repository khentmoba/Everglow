// Sync-cached Firebase ID token for media-proxy <img> URLs, which cannot set
// an Authorization header. AuthService keeps this fresh (onIdTokenChanged);
// the functions accept it as ?t= and verify it like the header token.
import { useSyncExternalStore } from 'react';

let cachedToken: string | null = null;
const listeners = new Set<() => void>();

// Clear on logout even if signOut fails: auth.ts logs and continues, and
// onIdTokenChanged may never fire — the cached token would otherwise keep
// attaching to media-proxy URLs until the forced reload.
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => setCachedMediaToken(null));
}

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

const MEDIA_TOKEN_HOSTS = new Set([
  'us-central1-everglow-1c6db.cloudfunctions.net',
  'everglow-stream.khentplaysmoba.workers.dev',
]);

export function withMediaToken(url: string): string {
  if (!cachedToken || !url) return url;
  try {
    const parsed = new URL(url, window.location.href);
    // Only ever attach the ID token to our own media proxies. A substring
    // check ("url includes proxyMangaImage") would leak it to a hostile
    // provider URL like https://evil.example/proxyMangaImage/x.jpg.
    const host = parsed.hostname.toLowerCase();
    const isSameOriginApi = host === 'everglow-1c6db.web.app' && parsed.pathname.startsWith('/api/');
    if (!MEDIA_TOKEN_HOSTS.has(host) && !isSameOriginApi) return url;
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
