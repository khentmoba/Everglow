// Port of lib/features/bucket_list/data/services/bucket_list_service.dart + bucket_item.dart + bucket_ui.dart.
import type { DocumentData, DocumentSnapshot, QuerySnapshot, Timestamp } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { AgentFixtures, type BucketItemFixture } from '../../core/agent/fixtures';
import { loadFirestore } from '../../core/services/firebaseApp';
import { just, lazySource, snapshots, withFirestoreTimeout, withGetTimeout, type Source } from '../../core/utils/liveSource';

export type BucketStatus = 'wish' | 'planned' | 'completed';
export type BucketPriority = 'low' | 'medium' | 'high' | 'urgent';
export type BucketCategory = 'travel' | 'experience' | 'food' | 'adventure' | 'milestone' | 'other';

export type BucketItem = Omit<BucketItemFixture, 'priority'> & {
  priority: BucketPriority;
  notes?: string;
  assignedTo?: string;
  dueDate?: Date;
  calendarEventId?: string;
  imageUrl?: string;
};

export function isBucketOverdue(item: BucketItem): boolean {
  if (!item.dueDate || item.status === 'completed') return false;
  const endOfDue = new Date(item.dueDate.getFullYear(), item.dueDate.getMonth(), item.dueDate.getDate(), 23, 59, 59);
  return Date.now() > endOfDue.getTime();
}

export function isBucketDueSoon(item: BucketItem): boolean {
  if (!item.dueDate || item.status === 'completed') return false;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const due = new Date(item.dueDate.getFullYear(), item.dueDate.getMonth(), item.dueDate.getDate()).getTime();
  const diff = Math.round((due - today) / 86_400_000);
  return diff >= 0 && diff <= 2;
}

function parseTs(v: unknown): Date | undefined {
  if (v && typeof (v as Timestamp).toDate === 'function') return (v as Timestamp).toDate();
  return undefined;
}

function mapDocs(s: QuerySnapshot<DocumentData>): BucketItem[] {
  return s.docs.map(mapItem);
}

function mapItem(d: DocumentSnapshot<DocumentData>): BucketItem {
  {
    const data = d.data() ?? {};
    const status: BucketStatus = data.status === 'planned' || data.status === 'completed' ? data.status : 'wish';
    const priority: BucketPriority =
      data.priority === 'low' || data.priority === 'high' || data.priority === 'urgent' ? data.priority : 'medium';
    return {
      id: d.id,
      calendarEventId: typeof data.calendarEventId === 'string' ? data.calendarEventId : undefined,
      title: String(data.title ?? ''),
      description: String(data.description ?? ''),
      category: String(data.category ?? 'other'),
      status,
      createdBy: String(data.createdBy ?? ''),
      createdAt: parseTs(data.createdAt) ?? new Date(),
      completedAt: parseTs(data.completedAt),
      completedBy: typeof data.completedBy === 'string' ? data.completedBy : undefined,
      imageUrl: typeof data.imageUrl === 'string' ? data.imageUrl : undefined,
      notes: typeof data.notes === 'string' ? data.notes : '',
      priority,
      assignedTo: typeof data.assignedTo === 'string' ? data.assignedTo : undefined,
      dueDate: parseTs(data.dueDate),
    };
  }
}

class BucketListService {
  watchItem(id: string): Source<BucketItem | null> {
    if (AgentMode.isActive.value) return just(AgentFixtures.demoBucketList().find((i) => i.id === id) ?? null);
    return lazySource(async () => {
      const { db, fs } = await loadFirestore();
      return withFirestoreTimeout(
        snapshots<DocumentSnapshot<DocumentData>, BucketItem | null>(
          (next, error) => fs.onSnapshot(fs.doc(db, 'bucket_list', id), next, error),
          (d) => (d.exists() ? mapItem(d) : null),
        ),
        { label: 'bucket-item' },
      );
    });
  }

  watchPreview(max = 12): Source<BucketItem[]> {
    if (AgentMode.demo) return just(AgentFixtures.demoBucketList());
    return lazySource(async () => {
      const { db, fs } = await loadFirestore();
      const q = fs.query(fs.collection(db, 'bucket_list'), fs.orderBy('createdAt', 'desc'), fs.limit(max));
      return withFirestoreTimeout(
        snapshots<QuerySnapshot<DocumentData>, BucketItem[]>((next, error) => fs.onSnapshot(q, next, error), mapDocs),
        // Rarely changes; a 90s idle window would guaranteed re-attach churn.
        { label: 'bucket-list-preview', idleMs: 240_000 },
      );
    });
  }

  watchAll(): Source<BucketItem[]> {
    if (AgentMode.demo) return just(AgentFixtures.demoBucketList());
    return lazySource(async () => {
      const { db, fs } = await loadFirestore();
      const q = fs.query(fs.collection(db, 'bucket_list'), fs.orderBy('createdAt', 'desc'), fs.limit(100));
      return withFirestoreTimeout(
        snapshots<QuerySnapshot<DocumentData>, BucketItem[]>((next, error) => fs.onSnapshot(q, next, error), mapDocs),
        { label: 'bucket-list-all', idleMs: 240_000 },
      );
    });
  }

  async add(item: Omit<BucketItem, 'id'>, clientId?: string): Promise<void> {
    if (AgentMode.isActive.value) return;
    const { db, fs } = await loadFirestore();
    const payload: Record<string, unknown> = {
      title: item.title,
      description: item.description,
      category: item.category,
      status: item.status,
      createdBy: item.createdBy,
      createdAt: fs.Timestamp.fromDate(item.createdAt),
      notes: item.notes ?? '',
      priority: item.priority,
    };
    if (item.assignedTo) payload.assignedTo = item.assignedTo;
    if (item.dueDate) payload.dueDate = fs.Timestamp.fromDate(item.dueDate);
    // Deterministic doc id + deadline: a retry after an ambiguous landing
    // must not plant the same dream twice, and offline must not spin forever.
    if (clientId) {
      const ref = fs.doc(db, 'bucket_list', clientId);
      const existing = await withGetTimeout(fs.getDoc(ref), 'bucket add dup-check');
      if (!existing.exists()) await withGetTimeout(fs.setDoc(ref, payload), 'bucket add');
    } else {
      await withGetTimeout(fs.addDoc(fs.collection(db, 'bucket_list'), payload), 'bucket add');
    }
  }

  async update(id: string, patch: Partial<BucketItem>): Promise<void> {
    if (AgentMode.isActive.value) return;
    const { db, fs } = await loadFirestore();
    const payload: Record<string, unknown> = { ...patch };
    if (patch.dueDate instanceof Date) payload.dueDate = fs.Timestamp.fromDate(patch.dueDate);
    if (patch.completedAt instanceof Date) payload.completedAt = fs.Timestamp.fromDate(patch.completedAt);
    // Deadline (creator pattern): an unbounded await left optimistic toggles
    // stuck offline with no rollback; withGetTimeout fires the caller's
    // catch instead. The write may still land — deterministic-id semantics
    // in callers keep retries safe.
    await withGetTimeout(fs.updateDoc(fs.doc(db, 'bucket_list', id), payload), 'bucket update', 15_000, true);
  }

  async delete(id: string): Promise<void> {
    if (AgentMode.isActive.value) return;
    const { db, fs } = await loadFirestore();
    await withGetTimeout(fs.deleteDoc(fs.doc(db, 'bucket_list', id)), 'bucket delete', 15_000, true);
  }

  async markComplete(id: string, completedBy: string): Promise<void> {
    if (AgentMode.isActive.value) return;
    const { db, fs } = await loadFirestore();
    await withGetTimeout(
      fs.updateDoc(fs.doc(db, 'bucket_list', id), {
        status: 'completed',
        completedAt: fs.Timestamp.now(),
        completedBy,
      }),
      'bucket complete',
      15_000,
      true,
    );
  }

  async markUncomplete(id: string): Promise<void> {
    if (AgentMode.isActive.value) return;
    const { db, fs } = await loadFirestore();
    await withGetTimeout(
      fs.updateDoc(fs.doc(db, 'bucket_list', id), {
        status: 'wish',
        completedAt: fs.deleteField(),
        completedBy: fs.deleteField(),
      }),
      'bucket uncomplete',
      15_000,
      true,
    );
  }

  async moveStatus(id: string, status: BucketStatus, completedBy?: string): Promise<void> {
    if (AgentMode.isActive.value) return;
    const { db, fs } = await loadFirestore();
    const data: Record<string, unknown> = { status };
    if (status === 'completed') {
      data.completedAt = fs.Timestamp.now();
      if (completedBy) data.completedBy = completedBy;
    } else {
      data.completedAt = fs.deleteField();
      data.completedBy = fs.deleteField();
    }
    await withGetTimeout(fs.updateDoc(fs.doc(db, 'bucket_list', id), data), 'bucket move status', 15_000, true);
  }

  async assign(id: string, username?: string): Promise<void> {
    if (AgentMode.isActive.value) return;
    const { db, fs } = await loadFirestore();
    await withGetTimeout(
      fs.updateDoc(fs.doc(db, 'bucket_list', id), {
        assignedTo: username ?? fs.deleteField(),
      }),
      'bucket assign',
      15_000,
      true,
    );
  }

  async setPriority(id: string, priority: BucketPriority): Promise<void> {
    if (AgentMode.isActive.value) return;
    const { db, fs } = await loadFirestore();
    await withGetTimeout(fs.updateDoc(fs.doc(db, 'bucket_list', id), { priority }), 'bucket priority', 15_000, true);
  }

  async setDueDate(id: string, dueDate?: Date): Promise<void> {
    if (AgentMode.isActive.value) return;
    const { db, fs } = await loadFirestore();
    await withGetTimeout(
      fs.updateDoc(fs.doc(db, 'bucket_list', id), {
        dueDate: dueDate ? fs.Timestamp.fromDate(dueDate) : fs.deleteField(),
      }),
      'bucket due date',
      15_000,
      true,
    );
  }
}

export const bucketListService = new BucketListService();
