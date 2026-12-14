// Safari < 17.4 (and older iOS WebViews) lack the native timeout signal, so
// every fetch passing that signal throws synchronously before it ever
// reaches the network. Installing this one method here keeps all 60+ call
// sites working on older iPhones/iPads without touching each one.
import { Logger } from '../system/logger';
type TimeoutSignalFactory = (ms: number) => AbortSignal & { reason?: unknown };

function timeoutSignalFallback(ms: number): AbortSignal {
  const controller = new AbortController();
  const timer = window.setTimeout(() => {
    try {
      controller.abort(new DOMException('TimeoutError', 'TimeoutError'));
    } catch {
      controller.abort();
    }
  }, Math.max(0, ms));
  // The timeout only matters while the fetch runs; keep the page from
  // holding the timer if the signal is never awaited (matches native).
  const timerAny = timer as unknown as { unref?: () => void };
  if (typeof timerAny.unref === 'function') timerAny.unref();
  return controller.signal;
}

if (typeof window !== 'undefined' && typeof AbortSignal !== 'undefined') {
  const ctor = AbortSignal as unknown as { timeout?: TimeoutSignalFactory };
  if (typeof ctor.timeout !== 'function') {
    ctor.timeout = timeoutSignalFallback as TimeoutSignalFactory;
  }
}

/** Timeout signal safe on every browser the app supports. */
export function timeoutSignal(ms: number): AbortSignal {
  const ctor = AbortSignal as unknown as { timeout?: TimeoutSignalFactory };
  if (typeof ctor.timeout === 'function') return ctor.timeout(ms);
  return timeoutSignalFallback(ms);
}

/**
 * Bounded ID-token fetch: a hung token refresh (classic on flaky mobile
 * data) must not hold the caller open forever before its own fetch — with
 * its own timeout — can even start. Races `getIdToken()` against `ms` and
 * resolves `null` on timeout or rejection, so callers keep their existing
 * "not signed in" / continue-unsigned paths instead of hanging.
 */
export async function getIdTokenBounded(
  user: { getIdToken: () => Promise<string> } | null | undefined,
  ms = 3000,
): Promise<string | null> {
  if (!user) return null;
  let timer = 0;
  try {
    return await Promise.race([
      user.getIdToken(),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(() => reject(new Error('token-timeout')), ms);
      }),
    ]);
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * fetch() with split header/body budgets. `AbortSignal.timeout()` spans the
 * body stream too, so a response whose headers arrive fast but whose body
 * trickles in on flaky mobile data gets thrown away mid-body even though the
 * server was fine. This bounds time-to-headers by `timeoutMs`, then wraps the
 * body in an idle-timeout reader: a stall longer than `idleMs` (default =
 * `timeoutMs`) aborts the read, while a slow-but-progressing body completes.
 * Mirrors the server's ttfbSignal pattern (functions/common.js) and the
 * earlier hand-rolled version in shared/utils/catalogProxy.ts.
 */
const timeoutError = () => new DOMException('TimeoutError', 'TimeoutError');

export async function fetchBounded(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
  idleMs: number = timeoutMs,
): Promise<Response> {
  const controller = new AbortController();
  const callerSignal = init?.signal;
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  // Detached only once the wrapped body settles (done/error/cancel), not when
  // headers land: a caller abort mid-body must still stop the download.
  const detachCallerListener = () => callerSignal?.removeEventListener('abort', onCallerAbort);
  if (callerSignal) {
    if (callerSignal.aborted) controller.abort(callerSignal.reason);
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
  }
  const headerTimer = setTimeout(() => controller.abort(timeoutError()), timeoutMs);
  try {
    const resp = await fetch(url, { ...init, signal: controller.signal });
    clearTimeout(headerTimer);
    const wrapped = wrapIdleTimeoutBody(resp, controller, idleMs, { onSettle: detachCallerListener });
    if (wrapped === resp) detachCallerListener();
    return wrapped;
  } finally {
    clearTimeout(headerTimer);
    // Not detachCallerListener(): on the wrapped-stream path the listener
    // must survive here and detach when the body settles (see above).
  }
}

/**
 * Wraps a Response body with an idle deadline: each chunk resets the timer,
 * and a stall longer than `idleMs` aborts `controller` with TimeoutError.
 */
export function wrapIdleTimeoutBody(
  resp: Response,
  controller: AbortController,
  idleMs: number,
  opts?: { onIdleAfterRead?: () => void; onSettle?: () => void },
): Response {
  if (
    !resp.body ||
    typeof resp.body.getReader !== 'function' ||
    resp.status === 204 ||
    resp.status === 205 ||
    resp.status === 304
  ) {
    return resp;
  }
  const reader = resp.body.getReader();
  let idleTimer = 0;
  let settled = false;
  let readAttempted = false;
  const finish = () => {
    settled = true;
    clearTimeout(idleTimer);
    opts?.onSettle?.();
  };
  const armIdle = () => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (settled) return;
      if (readAttempted) opts?.onIdleAfterRead?.();
      controller.abort(timeoutError());
    }, idleMs);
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
          finish();
          ctrl.close();
          return;
        }
        armIdle();
        if (value) ctrl.enqueue(value);
      } catch (e) {
        if (settled) return;
        finish();
        ctrl.error(e);
      }
    },
    cancel: async (reason) => {
      finish();
      await reader.cancel(reason).catch(() => undefined);
    },
  });
  return new Response(stream, resp);
}

/**
 * fetchBounded + JSON parse. Returns null on any failure (network, non-2xx,
 * timeout, malformed JSON) so callers keep their "no data" path instead of
 * an unhandled TimeoutError from a slow body.
 */
export async function fetchJsonBounded<T = unknown>(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
  idleMs?: number,
): Promise<T | null> {
  try {
    const resp = await fetchBounded(url, init, timeoutMs, idleMs);
    if (!resp.ok) {
      Logger.w(`fetchJsonBounded ${url} failed with HTTP ${resp.status}`);
      return null;
    }
    return (await resp.json()) as T;
  } catch (e) {
    Logger.w(`fetchJsonBounded ${url} failed: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}
