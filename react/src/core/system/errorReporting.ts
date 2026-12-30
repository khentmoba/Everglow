// Production error reporting: global handlers plus a throttled FIFO queue
// that persists sanitized errors to the create-only `error_reports`
// collection. Console logging stays in `Logger`; this module only moves
// crashes (route boundary calls `reportError` too) somewhere Khent can see.

import { auth, loadFirestoreLite } from '../services/firebaseApp';

const MAX_REPORTS_PER_HOUR = 20;
const REPORT_WINDOW_MS = 60 * 60_000;
const MAX_MESSAGE_CHARS = 500;
const MAX_STACK_CHARS = 2000;
let reportSeq = 0;
let installed = false;
let reporting = false;
const reportTimes: number[] = [];

/** Strips URLs, query strings and token/search params before anything is persisted. */
export function sanitizeErrorText(input: string): string {
  return input
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/[?&#][^\s'"]+/g, '')
    .replace(/\b(token|access_token|refresh_token|api[-_]?key|password|secret|signature|sig|jwt|authorization)\b[^\s'"]*/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_MESSAGE_CHARS);
}

function sanitizeStack(stack: string): string {
  return stack
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/[?&#][^\s'"]+/g, '')
    .replace(/\b(token|access_token|refresh_token|api[-_]?key|password|secret|signature|sig|jwt|authorization)\b[^\s'"]*/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_STACK_CHARS);
}

function itemIdSuffix(): string {
  try {
    const c = globalThis.crypto;
    if (c?.randomUUID) return c.randomUUID().slice(0, 8);
  } catch {
    // fall through
  }
  return Math.random().toString(36).slice(2, 10);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return String(error ?? '');
  } catch {
    return '';
  }
}

type QueuedReport = { source: string; message: string; stack: string; attempts: number; uid: string | null; id: string };
const queue: QueuedReport[] = [];
const MAX_ATTEMPTS = 3;
const RETRY_DELAY_MS = 5_000;
const WRITE_TIMEOUT_MS = 10_000;
const MAX_QUEUED = 20;
let retryScheduled = false;

function scheduleRetry(): void {
  if (retryScheduled) return;
  retryScheduled = true;
  const wait = () =>
    setTimeout(() => {
      retryScheduled = false;
      void drainQueue();
    }, RETRY_DELAY_MS);
  // A hidden tab should not wake every few seconds just to retry a report;
  // defer until the tab is visible again (and wake immediately if it already is).
  if (typeof document !== 'undefined' && document.hidden) {
    const onVisible = () => {
      if (document.hidden) return;
      document.removeEventListener('visibilitychange', onVisible);
      retryScheduled = false;
      void drainQueue();
    };
    document.addEventListener('visibilitychange', onVisible);
  } else {
    wait();
  }
}

/** Queues one sanitized report. Bound: at most 20/hour (sliding window), one write in flight. */
export function reportError(source: string, error: unknown): void {
  try {
    if (!installed) return;
    const now = Date.now();
    while (reportTimes.length > 0 && now - reportTimes[0] > REPORT_WINDOW_MS) reportTimes.shift();
    if (reportTimes.length >= MAX_REPORTS_PER_HOUR) return;
    reportTimes.push(now);
    const stack = error instanceof Error && error.stack ? sanitizeStack(error.stack) : '';
    // Stamp the uid now: an account switch before the write must not
    // re-attribute this report to the next user (drainQueue drops mismatches).
    queue.push({
      source: sanitizeErrorText(source).slice(0, 80),
      message: sanitizeErrorText(errorMessage(error) || 'Unknown error'),
      stack,
      attempts: 0,
      uid: auth.currentUser?.isAnonymous ? null : (auth.currentUser?.uid ?? null),
      id: `r${++reportSeq}-${itemIdSuffix()}`,
    });
    // Bound the queue: a crash loop must not grow it without limit.
    while (queue.length > MAX_QUEUED) queue.shift();
    void drainQueue();
  } catch {
    // Reporting must never throw into the crash path.
  }
}

async function drainQueue(): Promise<void> {
  if (reporting || retryScheduled) return;
  reporting = true;
  try {
    while (queue.length > 0) {
      const item = queue[0];
      const user = auth.currentUser;
      if (item.uid != null && user != null && user.uid !== item.uid) {
        // Queued under a different account (switch without a logout event):
        // drop it rather than file it under the new user's uid.
        queue.shift();
        continue;
      }
      if (!user || user.isAnonymous) {
        // Waiting for auth is not a failed attempt: a crash during a slow
        // cold-start sign-in (>15s on a phone) used to burn its retries
        // here and vanish before sign-in completed — exactly the reports
        // worth keeping. Only real write failures below count.
        scheduleRetry();
        break;
      }
      try {
        const { db, fs: mod } = await loadFirestoreLite();
        // Bound the write itself: one hung write on flaky network must not
        // wedge reporting=true forever and silence every later report.
        // setDoc with a client-generated id (the same id on every retry)
        // makes a timed-out-then-successful write idempotent — the retry
        // overwrites the same doc instead of filing a duplicate report.
        await Promise.race([
          mod.setDoc(mod.doc(db, 'error_reports', item.id), {
            uid: user.uid,
            source: item.source,
            message: item.message,
            stack: item.stack,
            createdAt: mod.serverTimestamp(),
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('error-report write timeout')), WRITE_TIMEOUT_MS)),
        ]);
        queue.shift();
      } catch {
        item.attempts++;
        if (item.attempts >= MAX_ATTEMPTS) {
          // Last trace before the report is gone: log the source only. Never
          // throw into the crash path, and never let logging break draining.
          try {
            console.warn('[everglow] error report dropped after retries:', item.source);
          } catch {}
          queue.shift();
        } else {
          // Network blip: stop draining, retry the head in a few seconds
          // instead of silently losing the report.
          scheduleRetry();
          break;
        }
      }
    }
  } finally {
    reporting = false;
  }
}

/** Registers `error` and `unhandledrejection` handlers. Idempotent. */
export function installErrorReporting(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  // Clear queued reports + throttle state on sign-out: drainQueue stamps the
  // *current* uid at write time, so a report queued under one profile would
  // otherwise be written under the next profile's uid after an account switch.
  window.addEventListener('everglow:logout', () => {
    queue.length = 0;
    reportTimes.length = 0;
  });
  window.addEventListener('error', (event) => {
    if (event.error) reportError('window.onerror', event.error);
    else if (event.message) reportError('window.onerror', event.message);
  });
  window.addEventListener('unhandledrejection', (event) => {
    reportError('unhandledrejection', event.reason);
  });
}
