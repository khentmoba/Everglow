// Port of lib/features/money/data/models/money_entry.dart and
// lib/features/money/data/services/money_service.dart.
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit as qLimit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  type DocumentData,
} from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { db } from '../../core/services/firebase';
import { Logger } from '../../core/system/logger';
import { just, parseTimestamp, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';

export type MoneyType = 'expense' | 'income';

export const MoneyCategories = {
  expense: ['Food', 'Transport', 'Shopping', 'Bills', 'Dates', 'Fun', 'Health', 'Other'],
  income: ['Allowance', 'Salary', 'Gift', 'Other'],
  emoji: {
    Food: '🍽️',
    Transport: '🛵',
    Shopping: '🛍️',
    Bills: '🧾',
    Dates: '💕',
    Fun: '🎮',
    Health: '💊',
    Allowance: '💌',
    Salary: '💼',
    Gift: '🎁',
    Other: '✨',
  } as Record<string, string>,
  iconFor(category: string): string {
    return this.emoji[category] ?? '✨';
  },
};

const pesoFormat = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 0 });
export const formatPeso = (amount: number) => `₱${pesoFormat.format(amount)}`;

export type MoneyEntry = {
  id: string;
  type: MoneyType;
  amount: number;
  category: string;
  note: string;
  author: string;
  createdAt: Date;
};

export type BudgetLimit = { category: string; amount: number };

export type MonthlyTotal = { income: number; expense: number; balance: number };

function parseAmount(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return Number.parseFloat(v) || 0;
  return 0;
}

function entryFromMap(data: DocumentData, id: string): MoneyEntry {
  return {
    id,
    type: String(data.type ?? '').toLowerCase() === 'income' ? 'income' : 'expense',
    amount: parseAmount(data.amount),
    category: data.category != null ? String(data.category) : 'Other',
    note: data.note != null ? String(data.note) : '',
    author: data.author != null ? String(data.author) : '',
    createdAt: parseTimestamp(data.createdAt),
  };
}

const sameMonth = (d: Date, month: Date) => d.getFullYear() === month.getFullYear() && d.getMonth() === month.getMonth();

export function summarizeMonth(entries: MoneyEntry[], month: Date): MonthlyTotal {
  let income = 0;
  let expense = 0;
  for (const e of entries) {
    if (!sameMonth(e.createdAt, month)) continue;
    if (e.type === 'income') income += e.amount;
    else expense += e.amount;
  }
  return { income, expense, balance: income - expense };
}

export function spentByCategory(entries: MoneyEntry[], month: Date): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of entries) {
    if (e.type !== 'expense' || !sameMonth(e.createdAt, month)) continue;
    out[e.category] = (out[e.category] ?? 0) + e.amount;
  }
  return out;
}

/** Live window for a month. Past this many transactions the newest-first
 * list and its totals cover only part of the month — the page says so. */
export const MONEY_MONTH_LIMIT = 400;

const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

function demoMoney(month: Date): MoneyEntry[] {
  return [
    {
      id: 'demo_income',
      type: 'income',
      amount: 2000,
      category: 'Allowance',
      note: '',
      author: 'khentsgdz',
      createdAt: new Date(month.getFullYear(), month.getMonth(), 1),
    },
    {
      id: 'demo_expense',
      type: 'expense',
      amount: 250,
      category: 'Dates',
      note: 'Fictional coffee date',
      author: 'clairjassen',
      createdAt: new Date(month.getFullYear(), month.getMonth(), 2),
    },
  ];
}

const demoBudgets: BudgetLimit[] = [{ category: 'Dates', amount: 1000 }];

class MoneyService {
  watchMonth(month: Date): Source<MoneyEntry[]> {
    if (AgentMode.demo) return just(demoMoney(month));
    const subscribe: Source<MoneyEntry[]> = (l) => {
      const MAX_MONTH_LIMIT = MONEY_MONTH_LIMIT;
      let active = true;
      let capLogged = false;
      let unsub = () => {};
      // The previous snapshot's mapped entries by id. Firestore only ships
      // the changed docs over the wire, but snap.docs is the full window —
      // reusing the mapped entry for unchanged docs means one edit remaps
      // one entry instead of the whole window, and the emitted array keeps
      // identity for untouched rows.
      let mappedById = new Map<string, MoneyEntry>();
      const listen = () => {
        if (!active) return;
        const q = query(
          collection(db, 'budget_transactions'),
          where('createdAt', '>=', Timestamp.fromDate(new Date(month.getFullYear(), month.getMonth()))),
          where('createdAt', '<', Timestamp.fromDate(new Date(month.getFullYear(), month.getMonth() + 1))),
          orderBy('createdAt', 'desc'),
          qLimit(MAX_MONTH_LIMIT),
        );
        unsub = onSnapshot(
          q,
          (snap) => {
            if (!active) return;
            // One listener at the cap: Firestore bills the docs returned, not
            // the limit, so starting small and doubling only re-billed every
            // snapshot on months with >200 transactions (canvas precedent).
            if (snap.docs.length === MAX_MONTH_LIMIT && !capLogged) {
              capLogged = true;
              Logger.w(`Money: month view capped at ${MAX_MONTH_LIMIT} transactions; totals may be incomplete`);
            }
            const changed = new Set<string>();
            for (const change of snap.docChanges()) {
              if (change.type !== 'removed') changed.add(change.doc.id);
            }
            const out: MoneyEntry[] = [];
            const nextMapped = new Map<string, MoneyEntry>();
            for (const d of snap.docs) {
              const prev = mappedById.get(d.id);
              if (prev && !changed.has(d.id)) {
                out.push(prev);
                nextMapped.set(d.id, prev);
                continue;
              }
              try {
                const entry = entryFromMap(d.data(), d.id);
                out.push(entry);
                nextMapped.set(d.id, entry);
              } catch (e) {
                Logger.e(`Money: skipping malformed entry ${d.id}`, e);
              }
            }
            mappedById = nextMapped;
            l.data(out);
          },
          (e) => {
            if (active) l.error?.(e);
          },
        );
      };
      listen();
      return () => {
        active = false;
        unsub();
      };
    };
    return withFirestoreTimeout(subscribe, { label: 'money-recent', idleMs: 240_000, maxAttempts: 3, resubscribe: () => subscribe });
  }

  watchLimits(): Source<BudgetLimit[]> {
    if (AgentMode.demo) return just(demoBudgets);
    const src: Source<BudgetLimit[]> = (l) =>
      onSnapshot(
        query(collection(db, 'budget_limits'), qLimit(30)),
        (snap) =>
          l.data(
            snap.docs.map((d) => {
              const data = d.data();
              const amount = data.amount;
              return {
                category: data.category != null ? String(data.category) : d.id,
                amount: typeof amount === 'number' ? amount : Number.parseFloat(String(amount ?? '')) || 0,
              };
            }),
          ),
        (e) => l.error?.(e),
      );
    return withFirestoreTimeout(src, { label: 'money-limits', idleMs: 240_000 });
  }

  async add(entry: Omit<MoneyEntry, 'id' | 'createdAt'>, clientId?: string): Promise<void> {
    if (AgentMode.demo) return;
    try {
      const payload = {
        type: entry.type,
        amount: entry.amount,
        category: entry.category,
        note: entry.note,
        author: entry.author.toLowerCase(),
        createdAt: serverTimestamp(),
        monthKey: monthKey(new Date()),
      };
      // Deterministic id + exists-check (global-chat pattern): a 25s timeout
      // after a slow-but-landing write surfaces as failure, and a retry must
      // not double-post the entry. Rules allow create/update/delete alike.
      if (clientId) {
        const ref = doc(db, 'budget_transactions', clientId);
        const existing = await withGetTimeout(getDoc(ref), 'money add dup-check');
        if (!existing.exists()) await withGetTimeout(setDoc(ref, payload), 'money add');
      } else {
        await withGetTimeout(setDoc(doc(db, 'budget_transactions', `money_${Date.now()}`), payload), 'money add');
      }
      Logger.i(`Money added: ${entry.type} ${entry.amount}`);
    } catch (e) {
      Logger.e('Error adding money entry', e);
      throw e;
    }
  }

  async delete(id: string): Promise<void> {
    if (AgentMode.demo) return;
    try {
      await withGetTimeout(deleteDoc(doc(db, 'budget_transactions', id)), 'money delete');
      Logger.i(`Money deleted: ${id}`);
    } catch (e) {
      Logger.e('Error deleting money entry', e);
      throw e;
    }
  }

  async setLimit(category: string, amount: number): Promise<void> {
    if (AgentMode.demo) return;
    try {
      await withGetTimeout(
        setDoc(doc(db, 'budget_limits', category), { category, amount, updatedAt: serverTimestamp() }),
        'money set limit',
      );
      Logger.i(`Money budget set: ${category} -> ${amount}`);
    } catch (e) {
      Logger.e('Error setting budget limit', e);
      throw e;
    }
  }

  async removeLimit(category: string): Promise<void> {
    if (AgentMode.demo) return;
    try {
      await withGetTimeout(deleteDoc(doc(db, 'budget_limits', category)), 'money remove limit');
      Logger.i(`Money budget removed: ${category}`);
    } catch (e) {
      Logger.e('Error removing budget limit', e);
      throw e;
    }
  }
}

export const moneyService = new MoneyService();
