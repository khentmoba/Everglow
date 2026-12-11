// Page-2 stream helpers for the merged calendar source, moved out of
// calendarService.ts (already near the 700-line lint limit) so the retry
// logic stays in one small module. Page-2 listeners retry with the same
// backoff as page 1 (no give-up cap; reset on first snapshot): a terminal
// onSnapshot error used to leave page 2 dead until the page-1 tail moved,
// with page 1's emits resetting the outer idle watchdog so nothing
// re-created it — events 101-200 vanished silently for the session.
import type { DocumentData, DocumentSnapshot, Query } from 'firebase/firestore';
import { Logger } from '../../core/system/logger';

export type CalendarPage2Deps = {
  live: () => boolean;
  emit: () => void;
  onDatedPage2: (docs: DocumentSnapshot<DocumentData>[]) => void;
  onRecurringPage2: (docs: DocumentSnapshot<DocumentData>[]) => void;
  datedPage2Query: (cursor: DocumentSnapshot<DocumentData>) => unknown;
  recurringPageQuery: (cursor: DocumentSnapshot<DocumentData>) => unknown;
  fs: typeof import('firebase/firestore');
};

export type CalendarPage2Handle = {
  subscribeDated: (cursor: DocumentSnapshot<DocumentData>) => void;
  subscribeRecurring: (cursor: DocumentSnapshot<DocumentData>) => void;
  clearDatedRetry: () => void;
  clearRecurringRetry: () => void;
  dispose: () => void;
};

export function createCalendarPage2(deps: CalendarPage2Deps): CalendarPage2Handle {
  const { fs } = deps;
  let unsubDated: (() => void) | null = null;
  let unsubRecurring: (() => void) | null = null;
  let datedFailures = 0;
  let datedRetryTimer = 0;
  let datedDeferred = false;
  let datedCursor: DocumentSnapshot<DocumentData> | null = null;
  let datedCapLogged = false;
  let recurringFailures = 0;
  let recurringRetryTimer = 0;
  let recurringDeferred = false;
  let recurringCursor: DocumentSnapshot<DocumentData> | null = null;
  let recurringCapLogged = false;

  const subscribeDated = (cursor: DocumentSnapshot<DocumentData>) => {
    if (!deps.live()) return;
    datedCursor = cursor;
    unsubDated?.();
    unsubDated = fs.onSnapshot(
      deps.datedPage2Query(cursor) as Query<DocumentData>,
      (page2) => {
        if (!deps.live()) return;
        datedFailures = 0;
        deps.onDatedPage2(page2.docs);
        if (page2.docs.length >= 100 && !datedCapLogged) {
          datedCapLogged = true;
          Logger.w('Calendar: dated query hit its 200-event cap; events past 200 may be missing');
        }
        deps.emit();
      },
      (e) => {
        if (!deps.live()) return;
        Logger.e('Calendar: dated page-2 stream failed; page 1 still live', e);
        unsubDated?.();
        unsubDated = null;
        deps.onDatedPage2([]);
        deps.emit();
        datedFailures += 1;
        const backoff = Math.min(30_000, 2_000 * 2 ** (datedFailures - 1));
        window.clearTimeout(datedRetryTimer);
        datedRetryTimer = window.setTimeout(() => {
          if (document.hidden) {
            datedDeferred = true;
            return;
          }
          if (datedCursor) subscribeDated(datedCursor);
        }, backoff);
      },
    );
  };

  const subscribeRecurring = (cursor: DocumentSnapshot<DocumentData>) => {
    if (!deps.live()) return;
    recurringCursor = cursor;
    unsubRecurring?.();
    unsubRecurring = fs.onSnapshot(
      deps.recurringPageQuery(cursor) as Query<DocumentData>,
      (page2) => {
        if (!deps.live()) return;
        recurringFailures = 0;
        deps.onRecurringPage2(page2.docs);
        if (page2.docs.length >= 100 && !recurringCapLogged) {
          recurringCapLogged = true;
          Logger.w('Calendar: recurring query hit its 200-event cap; events past 200 may be missing');
        }
        deps.emit();
      },
      (e) => {
        if (!deps.live()) return;
        Logger.e('Calendar: recurring page-2 stream failed; page 1 still live', e);
        unsubRecurring?.();
        unsubRecurring = null;
        deps.onRecurringPage2([]);
        deps.emit();
        recurringFailures += 1;
        const backoff = Math.min(30_000, 2_000 * 2 ** (recurringFailures - 1));
        window.clearTimeout(recurringRetryTimer);
        recurringRetryTimer = window.setTimeout(() => {
          if (document.hidden) {
            recurringDeferred = true;
            return;
          }
          if (recurringCursor) subscribeRecurring(recurringCursor);
        }, backoff);
      },
    );
  };

  const onVisible = () => {
    if (!document.hidden) {
      if (datedDeferred && datedCursor) {
        datedDeferred = false;
        subscribeDated(datedCursor);
      }
      if (recurringDeferred && recurringCursor) {
        recurringDeferred = false;
        subscribeRecurring(recurringCursor);
      }
    }
  };
  document.addEventListener('visibilitychange', onVisible);

  return {
    subscribeDated,
    subscribeRecurring,
    clearDatedRetry: () => {
      window.clearTimeout(datedRetryTimer);
      datedDeferred = false;
    },
    clearRecurringRetry: () => {
      window.clearTimeout(recurringRetryTimer);
      recurringDeferred = false;
    },
    dispose: () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.clearTimeout(datedRetryTimer);
      window.clearTimeout(recurringRetryTimer);
      unsubDated?.();
      unsubRecurring?.();
      unsubDated = null;
      unsubRecurring = null;
    },
  };
}
