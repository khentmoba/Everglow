// Port of lib/features/calendar/data/services/calendar_service.dart, calendar_poll_service.dart,
// data/models/date_poll.dart, domain/models/calendar_event.dart and widgets/calendar_event_style.dart.
import type { DocumentData, DocumentSnapshot, QuerySnapshot } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { AgentFixtures, type CalendarEventFixture, type CalendarEventType } from '../../core/agent/fixtures';
import { loadFirestore } from '../../core/services/firebaseApp';
import { AppColors } from '../../core/theme/colors';
import { Logger } from '../../core/system/logger';
import { Changes, just, lazySource, parseTimestamp as parseTs, snapshots, withFirestoreTimeout, withGetTimeout, type Listener, type Source } from '../../core/utils/liveSource';

export type { CalendarEventType };

export type CalendarEvent = CalendarEventFixture & {
  endDate?: Date;
  location?: string;
  attendees?: string[];
  isAllDay?: boolean;
  bucketItemId?: string;
  color?: string | null;
};

export type PollOption = { id: string; date: Date; label: string };

export type DatePoll = {
  id: string;
  title: string;
  description: string;
  createdBy: string;
  createdAt: Date;
  status: 'open' | 'closed';
  options: PollOption[];
  votes: Record<string, string>;
  decidedOptionId?: string;
};

export const CALENDAR_EVENT_TYPES: CalendarEventType[] = ['dateNight', 'anniversary', 'reminder', 'custom'];

export function calendarEventHue(type: CalendarEventType): string {
  switch (type) {
    case 'dateNight':
      return AppColors.auroraRose;
    case 'anniversary':
      return AppColors.blushGold;
    case 'reminder':
      return AppColors.auroraLilac;
    case 'custom':
      return AppColors.softLavender;
  }
}

/** calendarEventTypeInfo. */
export const CALENDAR_TYPE_INFO: Record<CalendarEventType, { emoji: string; label: string }> = {
  dateNight: { emoji: '💑', label: 'Date Night' },
  anniversary: { emoji: '💍', label: 'Anniversary' },
  reminder: { emoji: '⏰', label: 'Reminder' },
  custom: { emoji: '📌', label: 'Custom' },
};

export const CALENDAR_TYPE_EMOJI: Record<CalendarEventType, string> = {
  dateNight: '💕',
  anniversary: '🎉',
  reminder: '🔔',
  custom: '📌',
};

/** DatePoll.tally. */
export function pollTally(poll: DatePoll): Record<string, number> {
  const m: Record<string, number> = {};
  for (const v of Object.values(poll.votes)) m[v] = (m[v] ?? 0) + 1;
  return m;
}

/** DatePoll.winningOptionId: the most votes, the later entry on a tie (Dart's reduce with >=). */
export function pollWinningOptionId(poll: DatePoll): string | undefined {
  const entries = Object.entries(pollTally(poll));
  if (entries.length === 0) return undefined;
  return entries.reduce((a, b) => (a[1] >= b[1] ? a : b))[0];
}

function parseType(v: unknown): CalendarEventType {
  if (v === 'dateNight' || v === 'anniversary' || v === 'reminder' || v === 'custom') return v;
  return 'custom';
}

/** CalendarEvent.occurrencesBetween: a repeat lands on the same day, clamped to the month's last day. */
export function occurrencesBetween(ev: CalendarEvent, start: Date, end: Date): CalendarEvent[] {
  if (end <= start) return [];
  if (ev.recurring !== 'monthly' && ev.recurring !== 'yearly') {
    return ev.date >= start && ev.date < end ? [ev] : [];
  }
  const date = ev.date;
  const out: CalendarEvent[] = [];
  let year = start.getFullYear() < date.getFullYear() ? date.getFullYear() : start.getFullYear();
  let month = ev.recurring === 'yearly' ? date.getMonth() : start < date ? date.getMonth() : start.getMonth();
  while (new Date(year, month, 1) < end) {
    const lastDay = new Date(year, month + 1, 0).getDate();
    const occ = new Date(
      year,
      month,
      Math.min(date.getDate(), lastDay),
      date.getHours(),
      date.getMinutes(),
      date.getSeconds(),
      date.getMilliseconds(),
    );
    if (occ >= date && occ >= start && occ < end) {
      out.push({
        ...ev,
        date: occ,
        endDate: ev.endDate ? new Date(occ.getTime() + (ev.endDate.getTime() - date.getTime())) : undefined,
      });
    }
    if (ev.recurring === 'yearly') year++;
    else if (month === 11) {
      month = 0;
      year++;
    } else month++;
  }
  return out;
}

function mapEvent(d: DocumentSnapshot<DocumentData>): CalendarEvent {
  const data = d.data() ?? {};
  return {
    id: d.id,
    bucketItemId: typeof data.bucketItemId === 'string' ? data.bucketItemId : undefined,
    title: String(data.title ?? ''),
    description: String(data.description ?? ''),
    date: parseTs(data.date),
    endDate: data.endDate != null ? parseTs(data.endDate) : undefined,
    type: parseType(data.type),
    createdBy: String(data.createdBy ?? ''),
    color: typeof data.color === 'string' ? data.color : null,
    recurring: typeof data.recurring === 'string' ? data.recurring : 'none',
    location: typeof data.location === 'string' ? data.location : undefined,
    attendees: Array.isArray(data.attendees) ? data.attendees.map(String) : [],
    isAllDay: data.isAllDay === true,
  };
}

/** CalendarEvent.toFirestore. */
function eventPayload(ev: Omit<CalendarEvent, 'id'>, fromDate: (d: Date) => unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (ev.bucketItemId != null) out.bucketItemId = ev.bucketItemId;
  out.title = ev.title;
  out.description = ev.description;
  out.date = fromDate(ev.date);
  if (ev.endDate) out.endDate = fromDate(ev.endDate);
  out.type = ev.type;
  out.createdBy = ev.createdBy;
  out.color = ev.color ?? null;
  out.recurring = ev.recurring ?? 'none';
  if (ev.location) out.location = ev.location;
  out.attendees = ev.attendees ?? [];
  out.isAllDay = ev.isAllDay ?? false;
  return out;
}

function expandDocs(docs: DocumentSnapshot<DocumentData>[], start: Date, end: Date): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  for (const d of docs) out.push(...occurrencesBetween(mapEvent(d), start, end));
  return out.sort((a, b) => a.date.getTime() - b.date.getTime());
}

/**
 * Two bounded streams merged (mirrors functions/calendar_core.js): a single
 * OR query ordered by date with limit(100) returned the earliest 100 docs,
 * so every old recurring event silently crowded out the target month's
 * events once the collection grew past ~100 docs.
 */
function mergedEventsSource(
  db: import('firebase/firestore').Firestore,
  fs: typeof import('firebase/firestore'),
  start: Date,
  end: Date,
  transform: (events: CalendarEvent[]) => CalendarEvent[],
): Source<CalendarEvent[]> {
  const datedQuery = fs.query(
    fs.collection(db, 'calendar_events'),
    fs.where('date', '>=', fs.Timestamp.fromDate(start)),
    fs.where('date', '<', fs.Timestamp.fromDate(end)),
    fs.orderBy('date'),
    fs.limit(100),
  );
  const recurringQuery = fs.query(
    fs.collection(db, 'calendar_events'),
    fs.where('recurring', 'in', ['monthly', 'yearly']),
    fs.limit(100),
  );
  const recurringPageQuery = (cursor: DocumentSnapshot<DocumentData>) =>
    fs.query(
      fs.collection(db, 'calendar_events'),
      fs.where('recurring', 'in', ['monthly', 'yearly']),
      fs.startAfter(cursor),
      fs.limit(100),
    );
  // Dated page 2: the dated arm is ascending by date, so hitting its 100 cap
  // silently dropped the LATEST dates (end-of-month events vanished). Page 2
  // starts after page 1's tail, bounded by the same [start,end) window.
  const datedPage2Query = (cursor: DocumentSnapshot<DocumentData>) =>
    fs.query(
      fs.collection(db, 'calendar_events'),
      fs.where('date', '>=', fs.Timestamp.fromDate(start)),
      fs.where('date', '<', fs.Timestamp.fromDate(end)),
      fs.orderBy('date'),
      fs.startAfter(cursor),
      fs.limit(100),
    );
  return (listener: Listener<CalendarEvent[]>) => {
    let live = true;
    let datedDocs: DocumentSnapshot<DocumentData>[] = [];
    let recurringDocs: DocumentSnapshot<DocumentData>[] = [];
    let datedReady = false;
    let recurringReady = false;
    let recurringCapLogged = false;
    let page2CapLogged = false;
    let recurringPage2Docs: DocumentSnapshot<DocumentData>[] = [];
    let page2Live = false;
    let page2CursorId = '';
    let datedPage2Docs: DocumentSnapshot<DocumentData>[] = [];
    let datedPage2Live = false;
    let datedPage2CursorId = '';
    let datedCapLogged = false;
    let datedPage2CapLogged = false;
    let unsubDated: (() => void) | null = null;
    let unsubRecurring: (() => void) | null = null;
    let unsubRecurringPage2: (() => void) | null = null;
    let unsubDatedPage2: (() => void) | null = null;
    let datedRetryTimer = 0;
    let recurringRetryTimer = 0;
    let datedFailures = 0;
    let recurringFailures = 0;
    const emit = () => {
      if (!live || !datedReady || !recurringReady) return;
      const byId = new Map<string, DocumentSnapshot<DocumentData>>();
      for (const d of [...datedDocs, ...datedPage2Docs, ...recurringDocs, ...recurringPage2Docs]) byId.set(d.id, d);
      listener.data(transform(expandDocs([...byId.values()], start, end)));
    };
    // An onSnapshot error is terminal for that listener: without resubscribing
    // one arm's blip (transient network, index building) silently drops that
    // side's events until the 90s idle watchdog fires. Keep the healthy side
    // emitting meanwhile and retry just the failed arm with backoff (same
    // pattern as watchlistService's progress arm). Both arms failing before
    // either has data still fails the whole source.
    const scheduleRetry = (isDated: boolean) => {
      const failures = isDated ? ++datedFailures : ++recurringFailures;
      if (failures === 6) {
        Logger.w(
          isDated
            ? 'Calendar: dated arm still failing after 5 retries; will keep retrying at 30s'
            : 'Calendar: recurring arm still failing after 5 retries; will keep retrying at 30s',
        );
      }
      const timer = window.setTimeout(() => {
        if (isDated) subscribeDated();
        else subscribeRecurring();
      }, Math.min(30_000, 2_000 * 2 ** (failures - 1)));
      if (isDated) datedRetryTimer = timer;
      else recurringRetryTimer = timer;
    };
    const onError = (isDated: boolean) => (e: unknown) => {
      if (!live) return;
      Logger.e(
        isDated
          ? 'Calendar: dated query stream failed; retrying that arm, recurring side stays live'
          : 'Calendar: recurring query stream failed; retrying that arm, dated side stays live',
        e,
      );
      if (isDated) {
        unsubDated?.();
        unsubDated = null;
      } else {
        unsubRecurring?.();
        unsubRecurring = null;
      }
      const otherReady = isDated ? recurringReady : datedReady;
      if (otherReady) {
        // Mark the failed side emit-ready so the healthy side keeps rendering.
        if (isDated) datedReady = true;
        else recurringReady = true;
        emit();
      } else if (datedReady || recurringReady) {
        emit();
      } else {
        // Neither side has data yet: fail the whole source and let
        // withFirestoreTimeout retry it (whole-source reattach). Per-arm
        // retry below only applies once a side has data — before that,
        // listener.error triggers the wrapper's cancelSub, which would
        // clear any arm timer we scheduled here anyway.
        listener.error?.(e);
        return;
      }
      scheduleRetry(isDated);
    };
    const subscribeDated = () => {
      if (!live) return;
      unsubDated?.();
      unsubDated = fs.onSnapshot(datedQuery, (snap) => {
        datedFailures = 0;
        datedDocs = snap.docs;
        datedReady = true;
        // At the 100 cap the ascending query silently drops the latest dates
        // (end-of-month events). Page 2 (below) covers 101-200; log past 200.
        if (snap.docs.length >= 100 && !datedCapLogged) {
          datedCapLogged = true;
          Logger.w('Calendar: dated query filled its first page; listening for a second page');
        }
        emit();
        if (snap.docs.length >= 100) {
          const cursor = snap.docs[snap.docs.length - 1];
          if (datedPage2Live && datedPage2CursorId === cursor.id) return;
          if (datedPage2Live) {
            unsubDatedPage2?.();
            unsubDatedPage2 = null;
            datedPage2Live = false;
            datedPage2Docs = [];
            emit();
          }
          datedPage2CursorId = cursor.id;
          datedPage2Live = true;
          unsubDatedPage2 = fs.onSnapshot(datedPage2Query(cursor), (page2) => {
            if (!live) return;
            datedPage2Docs = page2.docs;
            if (page2.docs.length >= 100 && !datedPage2CapLogged) {
              datedPage2CapLogged = true;
              Logger.w('Calendar: dated query hit its 200-event cap; events past 200 may be missing');
            }
            emit();
          }, (e) => {
            if (!live) return;
            Logger.e('Calendar: dated page-2 stream failed; page 1 still live', e);
            unsubDatedPage2?.();
            unsubDatedPage2 = null;
            datedPage2Live = false;
            datedPage2CursorId = '';
            datedPage2Docs = [];
            emit();
          });
        } else if (datedPage2Live) {
          unsubDatedPage2?.();
          unsubDatedPage2 = null;
          datedPage2Live = false;
          datedPage2CursorId = '';
          datedPage2Docs = [];
          emit();
        }
      }, onError(true));
    };
    const subscribeRecurring = () => {
      if (!live) return;
      unsubRecurring?.();
      unsubRecurring = fs.onSnapshot(recurringQuery, (snap) => {
        recurringFailures = 0;
        recurringDocs = snap.docs;
        // At the limit the query silently drops the rest; page 2 (below)
        // covers 101-200. Past 200, name the remainder in the log (once per
        // subscription) rather than letting events vanish silently.
        if (snap.docs.length >= 100 && !recurringCapLogged) {
          recurringCapLogged = true;
          Logger.w('Calendar: recurring query filled its first page; listening for a second page');
        }
        recurringReady = true;
        emit();
        if (snap.docs.length >= 100) {
          const cursor = snap.docs[snap.docs.length - 1];
          // Only resubscribe when the page-1 tail actually moved: most
          // snapshots keep the same tail, and re-creating the page-2
          // listener re-bills its docs and flickers page 2 through empty.
          if (page2Live && page2CursorId === cursor.id) return;
          if (page2Live) {
            unsubRecurringPage2?.();
            unsubRecurringPage2 = null;
            page2Live = false;
            recurringPage2Docs = [];
            emit();
          }
          page2CursorId = cursor.id;
          page2Live = true;
          unsubRecurringPage2 = fs.onSnapshot(recurringPageQuery(cursor), (page2) => {
            if (!live) return;
            recurringPage2Docs = page2.docs;
            if (page2.docs.length >= 100 && !page2CapLogged) {
              page2CapLogged = true;
              Logger.w('Calendar: recurring query hit its 200-event cap; events past 200 may be missing');
            }
            emit();
          }, (e) => {
            if (!live) return;
            Logger.e('Calendar: recurring page-2 stream failed; page 1 still live', e);
            // Clear liveness so the tail guard does not block resubscription
            // on the next page-1 snapshot with the same tail.
            unsubRecurringPage2?.();
            unsubRecurringPage2 = null;
            page2Live = false;
            page2CursorId = '';
            recurringPage2Docs = [];
            emit();
          });
        } else if (page2Live) {
          unsubRecurringPage2?.();
          unsubRecurringPage2 = null;
          page2Live = false;
          page2CursorId = '';
          recurringPage2Docs = [];
          emit();
        }
      }, onError(false));
    };
    subscribeDated();
    subscribeRecurring();
    return () => {
      live = false;
      window.clearTimeout(datedRetryTimer);
      window.clearTimeout(recurringRetryTimer);
      unsubDated?.();
      unsubRecurring?.();
      unsubRecurringPage2?.();
      unsubDatedPage2?.();
    };
  };
}

class CalendarService {
  cachedUpcoming: CalendarEvent[] | null = null;
  // Flutter's agent mode streams the fixtures and ignores writes; React keeps writes in memory so demos react.
  private demoEvents: CalendarEvent[] | null = null;
  private demoChanges = new Changes(() => [...this.ensureDemo()]);

  private ensureDemo(): CalendarEvent[] {
    if (!this.demoEvents) this.demoEvents = AgentFixtures.demoEvents().map((e) => ({ ...e }));
    return this.demoEvents;
  }

  watchEvent(id: string): Source<CalendarEvent | null> {
    if (AgentMode.isActive.value) return just(this.ensureDemo().find((e) => e.id === id) ?? null);
    return lazySource(async () => {
      const { db, fs } = await loadFirestore();
      return withFirestoreTimeout(
        snapshots<DocumentSnapshot<DocumentData>, CalendarEvent | null>(
          (next, error) => fs.onSnapshot(fs.doc(db, 'calendar_events', id), next, error),
          (d) => (d.exists() ? mapEvent(d) : null),
        ),
        { label: 'calendar-event' },
      );
    });
  }

  getEventsForMonth(month: Date): Source<CalendarEvent[]> {
    if (AgentMode.demo) return this.demoChanges.source;
    const start = new Date(month.getFullYear(), month.getMonth(), 1);
    const end = new Date(month.getFullYear(), month.getMonth() + 1, 1);
    return lazySource(async () => {
      const { db, fs } = await loadFirestore();
      return withFirestoreTimeout(
        mergedEventsSource(db, fs, start, end, (events) => events),
        { label: 'calendar-month' },
      );
    });
  }

  getUpcomingEvents(days = 30): Source<CalendarEvent[]> {
    if (AgentMode.demo) return this.demoChanges.source;
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const end = new Date(now.getTime() + days * 86_400_000);
    return lazySource(async () => {
      const { db, fs } = await loadFirestore();
      return withFirestoreTimeout(
        mergedEventsSource(db, fs, start, end, (events) => {
          const list = events
            .filter((e) => e.isAllDay || e.date >= now)
            .slice(0, 20);
          this.cachedUpcoming = list;
          return list;
        }),
        { label: 'calendar-upcoming', maxAttempts: 3 },
      );
    });
  }

  /** A wish plan gets the id `bucket_<wishId>` and marks the wish planned in the same transaction. */
  async addEvent(ev: Omit<CalendarEvent, 'id'>): Promise<void> {
    if (AgentMode.demo) {
      this.demoEvents = [...this.ensureDemo(), { ...ev, id: `demo_ev_${Date.now()}` }];
      this.demoChanges.emit();
      return;
    }
    try {
      const { db, fs } = await loadFirestore();
      if (ev.bucketItemId == null) {
        await withGetTimeout(fs.addDoc(fs.collection(db, 'calendar_events'), eventPayload(ev, fs.Timestamp.fromDate)), 'calendar event add', 15_000, true);
      } else {
        const bucket = fs.doc(db, 'bucket_list', ev.bucketItemId);
        const eventRef = fs.doc(db, 'calendar_events', `bucket_${ev.bucketItemId}`);
        await withGetTimeout(fs.runTransaction(db, async (tx) => {
          const wish = await tx.get(bucket);
          const existing = await tx.get(eventRef);
          if (!wish.exists()) throw new Error('This wish no longer exists');
          if (existing.exists()) throw new Error('This wish already has a calendar plan');
          tx.set(eventRef, eventPayload(ev, fs.Timestamp.fromDate));
          tx.update(bucket, { calendarEventId: eventRef.id, status: 'planned', dueDate: fs.Timestamp.fromDate(ev.date) });
        }), 'calendar wish plan add', 15_000, true);
      }
    } catch (e) {
      Logger.e('Error adding calendar event', e);
      throw e;
    }
  }

  async updateEvent(id: string, data: Record<string, unknown>): Promise<void> {
    if (AgentMode.demo) {
      this.demoEvents = this.ensureDemo().map((e) => (e.id === id ? { ...e, ...data } : e));
      this.demoChanges.emit();
      return;
    }
    try {
      const { db, fs } = await loadFirestore();
      await withGetTimeout(fs.updateDoc(fs.doc(db, 'calendar_events', id), data), 'calendar event update', 15_000, true);
    } catch (e) {
      Logger.e('Error updating calendar event', e);
      throw e;
    }
  }

  async deleteEvent(id: string): Promise<void> {
    if (AgentMode.demo) {
      this.demoEvents = this.ensureDemo().filter((e) => e.id !== id);
      this.demoChanges.emit();
      return;
    }
    try {
      const { db, fs } = await loadFirestore();
      await withGetTimeout(fs.deleteDoc(fs.doc(db, 'calendar_events', id)), 'calendar event delete', 15_000, true);
    } catch (e) {
      Logger.e('Error deleting calendar event', e);
      throw e;
    }
  }
}

function mapPoll(d: DocumentSnapshot<DocumentData>): DatePoll {
  const data = d.data() ?? {};
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const votes: Record<string, string> = {};
  if (data.votes && typeof data.votes === 'object') {
    for (const [k, v] of Object.entries(data.votes as Record<string, unknown>)) if (typeof v === 'string') votes[k] = v;
  }
  const rawOpts: unknown[] = Array.isArray(data.options) ? data.options : [];
  return {
    id: d.id,
    title: str(data.title),
    description: str(data.description),
    createdBy: str(data.createdBy),
    createdAt: parseTs(data.createdAt),
    status: data.status === 'closed' ? 'closed' : 'open',
    options: rawOpts
      .filter((o): o is Record<string, unknown> => !!o && typeof o === 'object')
      .map((o) => ({ id: str(o.id), date: parseTs(o.date), label: str(o.label) })),
    votes,
    decidedOptionId: typeof data.decidedOptionId === 'string' ? data.decidedOptionId : undefined,
  };
}

const POLLS = 'calendar_polls';

class CalendarPollService {
  // Flutter has no agent-mode polls (it queries Firestore and shows the error state); React shows one demo poll.
  private demoPolls: DatePoll[] = [
    {
      id: 'demo_poll_1',
      title: 'Weekend Anniversary Dinner',
      description: 'Which evening works best for both of us?',
      createdBy: 'khentsgdz',
      createdAt: new Date(Date.now() - 86_400_000),
      status: 'open',
      options: [
        { id: 'opt_1', date: new Date(Date.now() + 3 * 86_400_000), label: 'Friday 7:30 PM' },
        { id: 'opt_2', date: new Date(Date.now() + 4 * 86_400_000), label: 'Saturday 7:00 PM' },
      ],
      votes: { khentsgdz: 'opt_2' },
    },
  ];
  private demoChanges = new Changes(() => [...this.demoPolls]);

  private demoUpdate(id: string, fn: (p: DatePoll) => DatePoll) {
    this.demoPolls = this.demoPolls.map((p) => (p.id === id ? fn(p) : p));
    this.demoChanges.emit();
  }

  watchAll(): Source<DatePoll[]> {
    if (AgentMode.demo) return this.demoChanges.source;
    return lazySource(async () => {
      const { db, fs } = await loadFirestore();
      const q = fs.query(fs.collection(db, POLLS), fs.orderBy('createdAt', 'desc'), fs.limit(50));
      return withFirestoreTimeout(
        snapshots<QuerySnapshot<DocumentData>, DatePoll[]>(
          (next, error) => fs.onSnapshot(q, next, error),
          (s) => s.docs.map(mapPoll),
        ),
        { label: 'polls-all', idleMs: 240_000 },
      );
    });
  }

  async create(poll: Omit<DatePoll, 'id'>): Promise<void> {
    if (AgentMode.demo) {
      this.demoPolls = [{ ...poll, id: `demo_poll_${Date.now()}` }, ...this.demoPolls];
      this.demoChanges.emit();
      return;
    }
    try {
      const { db, fs } = await loadFirestore();
      const payload: Record<string, unknown> = {
        title: poll.title,
        description: poll.description,
        createdBy: poll.createdBy,
        createdAt: fs.Timestamp.fromDate(poll.createdAt),
        options: poll.options.map((o) => ({ id: o.id, date: fs.Timestamp.fromDate(o.date), label: o.label })),
        votes: poll.votes,
        status: poll.status,
      };
      if (poll.decidedOptionId != null) payload.decidedOptionId = poll.decidedOptionId;
      await withGetTimeout(fs.addDoc(fs.collection(db, POLLS), payload), 'calendar poll create', 15_000, true);
    } catch (e) {
      Logger.e('Error creating poll', e);
      throw e;
    }
  }

  async vote(pollId: string, username: string, optionId: string): Promise<void> {
    if (AgentMode.demo) return this.demoUpdate(pollId, (p) => ({ ...p, votes: { ...p.votes, [username]: optionId } }));
    try {
      const { db, fs } = await loadFirestore();
      await withGetTimeout(fs.updateDoc(fs.doc(db, POLLS, pollId), { [`votes.${username}`]: optionId }), 'calendar poll vote', 15_000, true);
    } catch (e) {
      Logger.e('Error voting', e);
      throw e;
    }
  }

  /** Closes the poll and writes the plan as `poll_<pollId>` in one batch. */
  async finalize(pollId: string, winning: string, event: Omit<CalendarEvent, 'id'>): Promise<void> {
    if (AgentMode.demo) {
      this.demoUpdate(pollId, (p) => ({ ...p, status: 'closed', decidedOptionId: winning }));
      await calendarService.addEvent(event);
      return;
    }
    try {
      const { db, fs } = await loadFirestore();
      const batch = fs.writeBatch(db);
      batch.set(fs.doc(db, 'calendar_events', `poll_${pollId}`), eventPayload(event, fs.Timestamp.fromDate));
      batch.update(fs.doc(db, POLLS, pollId), { status: 'closed', decidedOptionId: winning });
      await withGetTimeout(batch.commit(), 'calendar poll finalize', 15_000, true);
    } catch (e) {
      Logger.e('Error finalizing calendar poll', e);
      throw e;
    }
  }

  async reopen(pollId: string): Promise<void> {
    if (AgentMode.demo) return this.demoUpdate(pollId, (p) => ({ ...p, status: 'open', decidedOptionId: undefined }));
    try {
      const { db, fs } = await loadFirestore();
      await withGetTimeout(fs.updateDoc(fs.doc(db, POLLS, pollId), { status: 'open', decidedOptionId: fs.deleteField() }), 'calendar poll reopen', 15_000, true);
    } catch (e) {
      Logger.e('Error reopening poll', e);
      throw e;
    }
  }

  async delete(pollId: string): Promise<void> {
    if (AgentMode.demo) {
      this.demoPolls = this.demoPolls.filter((p) => p.id !== pollId);
      this.demoChanges.emit();
      return;
    }
    try {
      const { db, fs } = await loadFirestore();
      await withGetTimeout(fs.deleteDoc(fs.doc(db, POLLS, pollId)), 'calendar poll delete', 15_000, true);
    } catch (e) {
      Logger.e('Error deleting poll', e);
      throw e;
    }
  }
}

export const calendarService = new CalendarService();
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    calendarService.cachedUpcoming = null;
  });
}
export const calendarPollService = new CalendarPollService();
export { just };
