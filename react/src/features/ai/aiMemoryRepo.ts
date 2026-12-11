// Port of lib/features/ai/data/services/ai_memory_repo.dart.
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { auth, db } from '../../core/services/firebase';
import { Logger } from '../../core/system/logger';
import { withGetTimeout } from '../../core/utils/liveSource';
import { memoryFactFromJson, monthDayOf, parseFactStructure, type MemoryFact } from './memory';

const factsRef = () => collection(doc(db, 'ai_memories', 'shared'), 'facts');
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .trim();

export class AIMemoryRepository {
  private memories: string[] = [];
  private factList: MemoryFact[] = [];
  private loaded = false;
  private loadPromise: Promise<void> | null = null;

  get all(): string[] {
    return [...this.memories];
  }
  get facts(): MemoryFact[] {
    return [...this.factList];
  }
  get isLoaded(): boolean {
    return this.loaded;
  }

  async load(): Promise<void> {
    if (this.loaded) return;
    if (AgentMode.demo) {
      this.loaded = true;
      return;
    }
    // Share one in-flight read: concurrent Motchi callers must not each
    // issue the 150-doc query while a load is pending. A failure leaves
    // loaded=false (existing contract) so the next call after the promise
    // settles retries the read — recovery over lockout.
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      try {
        const snap = await withGetTimeout(
          getDocs(query(factsRef(), orderBy('createdAt', 'desc'), limit(150))),
          'AI memories load',
        );
        this.memories = snap.docs.map((d) => d.data().fact).filter((f): f is string => typeof f === 'string' && f !== '');
        this.factList = snap.docs.map((d) => memoryFactFromJson({ ...d.data() }, d.id)).filter((f) => f.fact !== '');
        this.loaded = true;
      } catch (e) {
        Logger.e(`Failed to load memories: ${e}`, e);
      } finally {
        this.loadPromise = null;
      }
    })();
    return this.loadPromise;
  }

  private get uid(): string {
    return auth.currentUser?.uid ?? 'unknown';
  }

  async save(fact: string, category = 'fact'): Promise<void> {
    const clean = fact.trim();
    if (clean === '') return;
    try {
      const refId = `fact_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const ref = doc(factsRef(), refId);
      const existing = await withGetTimeout(getDoc(ref), 'AI memory save dup-check');
      if (!existing.exists()) {
        await withGetTimeout(
          setDoc(ref, {
            fact: clean,
            category,
            monthDay: monthDayOf(new Date()),
            addedBy: this.uid,
            createdAt: serverTimestamp(),
            confidence: 1.0,
            accessCount: 0,
            lastAccessed: null,
          }),
          'AI memory save',
          15_000,
          true,
        );
      }
      this.memories.unshift(clean);
      this.factList.unshift(memoryFactFromJson({ fact: clean, category, source: this.uid }, ref.id));
    } catch (e) {
      Logger.e(`Failed to save memory: ${e}`, e);
      throw e;
    }
  }

  async delete(factId: string): Promise<void> {
    try {
      if (factId === '') {
        // Legacy docs can carry id:''; look the doc up by the fact text we
        // hold in memory instead of querying for fact == '' (a silent no-op
        // that left the fact in place while reporting success).
        const known = this.factList.find((f) => f.id === '');
        const lookup = known?.fact ?? '';
        if (lookup === '') {
          Logger.e('Failed to delete memory: fact has no id and no text to look up');
          throw new Error('Could not identify the memory to forget.');
        }
        const snap = await withGetTimeout(
          getDocs(query(factsRef(), where('fact', '==', lookup), limit(1))),
          'AI memory lookup',
        );
        for (const d of snap.docs) {
          await withGetTimeout(deleteDoc(d.ref), 'AI memory delete', 15_000, true);
          this.memories = this.memories.filter((m) => m !== lookup);
          this.factList = this.factList.filter((f) => f.fact !== lookup);
        }
        return;
      }
      await withGetTimeout(deleteDoc(doc(factsRef(), factId)), 'AI memory delete', 15_000, true);
      const removed = new Set(this.factList.filter((f) => f.id === factId).map((f) => f.fact));
      const index = this.memories.findIndex((m) => removed.has(m));
      if (index >= 0) this.memories.splice(index, 1);
      this.factList = this.factList.filter((f) => f.id !== factId);
    } catch (e) {
      Logger.e(`Failed to delete memory: ${e}`, e);
      throw e;
    }
  }

  async setPinned(factId: string, pinned: boolean): Promise<void> {
    if (factId === '') return;
    try {
      await withGetTimeout(updateDoc(doc(factsRef(), factId), { pinned }), 'AI memory pin', 15_000, true);
      this.factList = this.factList.map((f) => (f.id === factId ? { ...f, pinned } : f));
    } catch (e) {
      Logger.e(`Failed to pin memory: ${e}`, e);
      throw e;
    }
  }

  async saveStructured({
    fact,
    category = 'fact',
    subject,
    relation,
    object,
    occurredAt,
  }: {
    fact: string;
    category?: string;
    subject?: string | null;
    relation?: string | null;
    object?: string | null;
    occurredAt?: Date | null;
  }): Promise<void> {
    const clean = fact.trim();
    if (clean === '') return;
    try {
      const [s, r, o] = parseFactStructure(fact);
      const fields = { subject: subject ?? s, relation: relation ?? r, object: object ?? o };
      const refId = `fact_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const ref = doc(factsRef(), refId);
      const existing = await withGetTimeout(getDoc(ref), 'AI memory save dup-check');
      if (!existing.exists()) {
        await withGetTimeout(
          setDoc(ref, {
            fact: clean,
            category,
            monthDay: monthDayOf(occurredAt ?? new Date()),
            ...fields,
            ...(occurredAt ? { occurredAt: Timestamp.fromDate(occurredAt) } : {}),
            addedBy: this.uid,
            createdAt: serverTimestamp(),
            confidence: 1.0,
            accessCount: 0,
            lastAccessed: null,
            pinned: false,
            source: this.uid,
          }),
          'AI memory save',
          15_000,
          true,
        );
      }
      this.memories.unshift(clean);
      this.factList.unshift({
        ...memoryFactFromJson({ fact: clean, category, source: this.uid }, ref.id),
        ...fields,
        occurredAt: occurredAt ?? null,
      });
    } catch (e) {
      Logger.e(`Failed to save structured memory: ${e}`, e);
      throw e;
    }
  }

  isDuplicate(fact: string): boolean {
    const n = normalize(fact);
    return this.memories.some((existing) => {
      const e = normalize(existing);
      return n === e || e.includes(n) || n.includes(e);
    });
  }

  reset(): void {
    this.memories = [];
    this.factList = [];
    this.loaded = false;
    this.loadPromise = null;
  }
}
