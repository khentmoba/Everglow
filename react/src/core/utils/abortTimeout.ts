// Safari < 17.4 (and older iOS WebViews) lack the native timeout signal, so
// every fetch passing that signal throws synchronously before it ever
// reaches the network. Installing this one method here keeps all 60+ call
// sites working on older iPhones/iPads without touching each one.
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
