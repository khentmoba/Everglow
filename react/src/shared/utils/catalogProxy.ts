// Port of lib/shared/utils/catalog_proxy_client.dart: keyless public catalogs
// (ani.zip, torrentio, Jikan, ...) go through our proxyCatalog helper, with the
// login token when signed in.
import { ConnectivityService } from '../../core/network/connectivity';
import { NetworkQualityService } from '../../core/network/networkQuality';
import { auth } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';

export const CATALOG_PROXY_BASE = 'https://us-central1-everglow-1c6db.cloudfunctions.net/proxyCatalog';

export async function catalogProxyGet(
  base: string,
  path: string,
  opts: { query?: Record<string, string>; timeoutMs?: number } = {},
): Promise<Response> {
  if (!ConnectivityService.isOnline) {
    throw new Error('Offline');
  }
  const q = opts.query && Object.keys(opts.query).length ? `?${new URLSearchParams(opts.query).toString()}` : '';
  const url = `${CATALOG_PROXY_BASE}?${new URLSearchParams({ base, path: `${path}${q}` }).toString()}`;
  let token: string | undefined;
  try {
    // Bound token acquisition too: a hung refresh on flaky mobile data must
    // not delay the fetch (and its timeout) forever — catalogs go anonymous.
    token =
      (await Promise.race([
        auth.currentUser?.getIdToken() ?? Promise.resolve(undefined),
        new Promise<undefined>((r) => setTimeout(() => r(undefined), 3000)),
      ])) ?? undefined;
  } catch {
    // Not signed in yet: continue anonymously.
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const timeout = NetworkQualityService.timeoutMs(opts.timeoutMs ?? 12000);
  // Bound the wait for headers only: aborting at `timeout` would also kill
  // body streaming (AbortSignal.timeout does both), discarding slow-but-valid
  // responses on flaky mobile data. Upstream bodies are already size- and
  // idle-capped server-side (functions/catalog.js), so once headers arrive
  // the body is left to finish. Mirrors the server's ttfbSignal pattern.
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(new DOMException('TimeoutError', 'TimeoutError')), timeout);
  try {
    const resp = await fetch(url, { headers, signal: controller.signal });
    // Bound the body too: the header timer is cleared once headers arrive,
    // but a slow-drip body could hang a caller awaiting resp.json()
    // forever. Wrap the body in an idle-timeout reader so a stall longer
    // than `timeout` aborts the read (each chunk resets the timer), while
    // a slow-but-progressing body still completes.
    if (!resp.body || typeof resp.body.getReader !== 'function') {
      window.clearTimeout(timer);
      return resp;
    }
    const reader = resp.body.getReader();
    let idleTimer = 0;
    let settled = false;
    // Only log the stall once a read was actually attempted: callers that
    // return early on !resp.ok leave the body unread by design, and an
    // "idle timeout" warning for a response nobody waited on is noise.
    let readAttempted = false;
    const armIdle = () => {
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => {
        if (settled) return;
        if (readAttempted) {
          Logger.w(`Catalog proxy body idle timeout (${base}): no chunk for ${timeout}ms`);
        }
        controller.abort(new DOMException('TimeoutError', 'TimeoutError'));
      }, timeout);
    };
    armIdle();
    const stream = new ReadableStream<Uint8Array>({
      pull: async (ctrl) => {
        if (settled) return;
        readAttempted = true;
        try {
          const { done, value } = await reader.read();
          if (settled) return;
          if (done) {
            settled = true;
            window.clearTimeout(idleTimer);
            ctrl.close();
            return;
          }
          armIdle();
          if (value) ctrl.enqueue(value);
        } catch (e) {
          if (settled) return;
          settled = true;
          window.clearTimeout(idleTimer);
          ctrl.error(e);
        }
      },
      cancel: async (reason) => {
        settled = true;
        window.clearTimeout(idleTimer);
        await reader.cancel(reason).catch(() => undefined);
      },
    });
    return new Response(stream, resp);
  } catch (e) {
    Logger.w(`Catalog proxy fetch failed (${base}): ${String(e)}`);
    throw e;
  } finally {
    window.clearTimeout(timer);
  }
}

/** AniZipService.fetchMappings / fetchMappingsByAnilist. */
export async function fetchAniZipMappings(opts: { malId?: number; anilistId?: number }): Promise<Record<string, unknown> | null> {
  const query: Record<string, string> | null =
    opts.anilistId && opts.anilistId > 0
      ? { anilist_id: `${opts.anilistId}` }
      : opts.malId && opts.malId > 0
        ? { mal_id: `${opts.malId}` }
        : null;
  if (!query) return null;
  try {
    const resp = await catalogProxyGet('anizip', 'mappings', { query, timeoutMs: 15000 });
    if (!resp.ok) return null;
    const json = (await resp.json()) as unknown;
    return json && typeof json === 'object' ? (json as Record<string, unknown>) : null;
  } catch (e) {
    Logger.w(`AniZip mappings failed: ${String(e)}`);
    return null;
  }
}

/** AniZipService.fetchTmdbId. */
export async function fetchAniZipTmdbId(malId: number): Promise<number | null> {
  const data = await fetchAniZipMappings({ malId });
  const raw = (data?.mappings as Record<string, unknown> | undefined)?.themoviedb_id;
  if (typeof raw === 'string' && raw) return Number.parseInt(raw, 10) || null;
  if (typeof raw === 'number') return Math.trunc(raw);
  return null;
}
