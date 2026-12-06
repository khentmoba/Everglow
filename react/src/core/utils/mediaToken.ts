// Sync-cached Firebase ID token for media-proxy <img> URLs, which cannot set
// an Authorization header. AuthService keeps this fresh (onIdTokenChanged);
// the functions accept it as ?t= and verify it like the header token.
let cachedToken: string | null = null;

export function setCachedMediaToken(token: string | null): void {
  cachedToken = token && token.length > 0 ? token : null;
}

export function cachedMediaToken(): string | null {
  return cachedToken;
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
