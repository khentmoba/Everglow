import { fetchBounded } from '../utils/abortTimeout';

export const EDGE_WORKER_BASE = 'https://everglow-stream.khentplaysmoba.workers.dev';
export const FUNCTIONS_FALLBACK_BASE = 'https://us-central1-everglow-1c6db.cloudfunctions.net';

const EDGE_CIRCUIT_MS = 60_000;
const edgeDownUntil = new Map<string, number>();

export function buildEdgeTmdbUrl(normalizedPath: string): string {
  const qIdx = normalizedPath.indexOf('?');
  const pathOnly = (qIdx >= 0 ? normalizedPath.slice(0, qIdx) : normalizedPath).replace(/^\/+/, '');
  const params = new URLSearchParams(qIdx >= 0 ? normalizedPath.slice(qIdx + 1) : '');
  params.set('path', pathOnly);
  return `${EDGE_WORKER_BASE}/proxyTmdb?${params.toString()}`;
}

export async function fetchEdgeWithFallback(
  endpointKey: string,
  edgeUrl: string,
  fallbackUrl: string,
  init: RequestInit = {},
  timeoutMs = 12_000,
): Promise<Response> {
  const now = Date.now();
  const downUntil = edgeDownUntil.get(endpointKey) ?? 0;
  if (now < downUntil) {
    return fetchBounded(fallbackUrl, init, timeoutMs);
  }
  try {
    const resp = await fetchBounded(edgeUrl, init, timeoutMs);
    if (
      resp.ok ||
      (resp.status >= 400 &&
        resp.status < 500 &&
        resp.status !== 401 &&
        resp.status !== 403 &&
        resp.status !== 404 &&
        resp.status !== 429)
    ) {
      return resp;
    }
    void resp.body?.cancel?.().catch(() => undefined);
    if (resp.status === 401 || resp.status === 404 || resp.status >= 500) {
      edgeDownUntil.set(endpointKey, Date.now() + EDGE_CIRCUIT_MS);
    }
  } catch {
    edgeDownUntil.set(endpointKey, Date.now() + EDGE_CIRCUIT_MS);
  }
  return fetchBounded(fallbackUrl, init, timeoutMs);
}
