// Port of lib/features/daily_bloom/data/models/plant_type.dart + garden_stats.dart
// and garden_provider.dart.
import type { DocumentData, DocumentSnapshot } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { AgentFixtures, type GardenStatsFixture } from '../../core/agent/fixtures';
import { auth, loadFirestore } from '../../core/services/firebaseApp';
import { ValueNotifier } from '../../core/system/store';
import { Logger } from '../../core/system/logger';
import { logoutEpochNow } from '../../core/utils/boundedCache';
import { lazySource, parseTimestamp, readInstantSnapshot, snapshots, withFirestoreTimeout, writeInstantSnapshot } from '../../core/utils/liveSource';
import { awardDaily, type XpAward } from '../xp/xpService';

export type GardenStats = GardenStatsFixture;

export type PlantType = {
  id: string;
  displayName: string;
  emoji: string;
  stageDescriptions: string[];
  seasonalBonusMonth?: number;
  seasonalBonusName?: string;
};

export const PLANT_TYPES: PlantType[] = [
  {
    id: 'lily',
    displayName: 'Lily',
    emoji: '🌸',
    stageDescriptions: ['Empty pot', 'A tiny sprout', 'Growing bud', 'Opening bloom', 'Half bloom', 'Full bloom'],
  },
  {
    id: 'rose',
    displayName: 'Rose',
    emoji: '🌹',
    stageDescriptions: ['Empty pot', 'A tiny sprout', 'Thorny stem', 'Rose bud', 'Opening rose', 'Full rose'],
    seasonalBonusMonth: 2,
    seasonalBonusName: "Valentine's Bloom",
  },
  {
    id: 'sunflower',
    displayName: 'Sunflower',
    emoji: '🌻',
    stageDescriptions: ['Empty pot', 'A tiny sprout', 'Tall stem', 'Budding head', 'Opening petals', 'Full sunflower'],
    seasonalBonusMonth: 7,
    seasonalBonusName: 'Summer Radiance',
  },
  {
    id: 'tulip',
    displayName: 'Tulip',
    emoji: '🌷',
    stageDescriptions: ['Empty pot', 'A tiny sprout', 'Slender stem', 'Tulip bud', 'Opening tulip', 'Full tulip'],
    seasonalBonusMonth: 4,
    seasonalBonusName: 'Spring Awakening',
  },
  {
    id: 'sakura',
    displayName: 'Sakura',
    emoji: '🌸',
    stageDescriptions: ['Empty pot', 'A tiny sprout', 'Branching tree', 'Cherry buds', 'Opening blossoms', 'Full sakura'],
    seasonalBonusMonth: 3,
    seasonalBonusName: 'Hanami Season',
  },
];

export function plantFromId(id: string): PlantType {
  return PLANT_TYPES.find((p) => p.id === id) ?? PLANT_TYPES[0];
}

export function effectiveStage(p: PlantType, baseStage: number): number {
  const month = new Date().getMonth() + 1;
  if (p.seasonalBonusMonth === month) return Math.min(5, Math.max(0, baseStage + 1));
  return baseStage;
}

export function isPlantInSeason(p: PlantType): boolean {
  return p.seasonalBonusMonth != null && p.seasonalBonusMonth === new Date().getMonth() + 1;
}

const toInt = (v: unknown) => (typeof v === 'number' ? Math.trunc(v) : 0);

/** `GardenStats.fromMap`. */
function fromMap(data: Record<string, unknown>): GardenStats {
  return {
    currentStage: toInt(data.currentStage),
    lastVisit: parseTimestamp(data.lastVisit),
    streakCount: toInt(data.streakCount),
    totalInteractions: toInt(data.totalInteractions),
    plantType: typeof data.plantType === 'string' ? data.plantType : 'lily',
  };
}

/** `GardenStats.initial()`. */
const initialStats = (): GardenStats => ({
  currentStage: 0,
  lastVisit: new Date(),
  streakCount: 0,
  totalInteractions: 0,
  plantType: 'lily',
});

const toFirestore = (s: GardenStats, fromDate: (d: Date) => unknown) => ({
  currentStage: s.currentStage,
  lastVisit: fromDate(s.lastVisit),
  streakCount: s.streakCount,
  totalInteractions: s.totalInteractions,
  plantType: s.plantType,
});

/** `GardenStats.calculateStage`. */
export function calculateStage(interactions: number): number {
  if (interactions >= 30) return 5;
  if (interactions >= 20) return 4;
  if (interactions >= 10) return 3;
  if (interactions >= 5) return 2;
  if (interactions >= 1) return 1;
  return 0;
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

const gardenAward: XpAward = { amount: 10, dailyCap: 1 };

/** `GardenService.watchStats` / `watchPartnerStats`: a missing doc reads as the initial stats. */
function watchStats(uid: string, label: string) {
  return lazySource(async () => {
    const { db, fs } = await loadFirestore();
    const ref = fs.doc(db, 'users', uid, 'garden_stats', 'stats');
    return withFirestoreTimeout(
      snapshots<DocumentSnapshot<DocumentData>, GardenStats>(
        (next, error) => fs.onSnapshot(ref, next, error),
        (s) => (s.exists() ? fromMap(s.data()) : initialStats()),
      ),
      { label },
    );
  });
}

/** `GardenProvider` + `GardenService`. */
class GardenStore {
  stats = new ValueNotifier<GardenStats | null>(null);
  partnerStats = new ValueNotifier<GardenStats | null>(null);
  hasError = new ValueNotifier(false);
  hasPartnerError = new ValueNotifier(false);
  private uid: string | null = null;
  private partnerUid: string | null = null;
  private unsub: (() => void) | null = null;
  private partnerUnsub: (() => void) | null = null;

  updateUserId(uid: string | null) {
    if (this.uid === uid && (this.unsub || this.stats.value) && !this.hasError.value) return;
    if (this.uid === uid && !this.unsub && !this.stats.value && !this.hasError.value) return;
    this.unsub?.();
    this.unsub = null;
    this.hasError.value = false;
    this.uid = uid;
    if (!uid) {
      this.stats.value = null;
      return;
    }
    if (AgentMode.demo) {
      const isKhent = AgentMode.activeProfile.value === 'khentsgdz';
      this.stats.value = AgentFixtures.demoGardenStats(isKhent ? 'rose' : 'lily');
      return;
    }
    const cached = readInstantSnapshot<GardenStats | null>(`dash:garden:${uid}`, null);
    if (cached) this.stats.value = cached;
    this.unsub = watchStats(uid, 'garden-stats')({
      data: (v) => {
        writeInstantSnapshot(`dash:garden:${uid}`, v);
        this.stats.value = v;
        this.hasError.value = false;
      },
      error: () => {
        this.hasError.value = true;
      },
    });
  }

  watchPartner(partnerUid: string | null) {
    if (this.partnerUid === partnerUid && (this.partnerUnsub || this.partnerStats.value) && !this.hasPartnerError.value) return;
    if (this.partnerUid === partnerUid && !this.partnerUnsub && !this.partnerStats.value && !this.hasPartnerError.value) return;
    this.partnerUnsub?.();
    this.partnerUnsub = null;
    this.hasPartnerError.value = false;
    this.partnerUid = partnerUid;
    if (!partnerUid) {
      this.partnerStats.value = null;
      return;
    }
    if (AgentMode.demo) {
      const isKhent = AgentMode.activeProfile.value === 'khentsgdz';
      this.partnerStats.value = AgentFixtures.demoGardenStats(isKhent ? 'lily' : 'rose');
      return;
    }
    const cached = readInstantSnapshot<GardenStats | null>(`dash:garden:${partnerUid}`, null);
    if (cached) this.partnerStats.value = cached;
    this.partnerUnsub = watchStats(partnerUid, 'garden-partner-stats')({
      data: (v) => {
        writeInstantSnapshot(`dash:garden:${partnerUid}`, v);
        this.partnerStats.value = v;
        this.hasPartnerError.value = false;
      },
      error: () => {
        this.hasPartnerError.value = true;
      },
    });
  }

  stopOwn() {
    this.unsub?.();
    this.unsub = null;
    this.uid = null;
    this.hasError.value = false;
    this.stats.value = null;
  }

  stopWatchingPartner() {
    this.partnerUnsub?.();
    this.partnerUnsub = null;
    this.partnerUid = null;
    this.hasPartnerError.value = false;
    this.partnerStats.value = null;
  }

  /** Tear down both doc listeners and clear state (logout). */
  stopAll() {
    this.stopOwn();
    this.stopWatchingPartner();
  }

  /** `GardenProvider.recordInteraction`: the daily visit that grows the plant. */
  async recordInteraction() {
    // The dashboard records the daily visit even when the deferred garden
    // card has not mounted yet, so fall back to the signed-in uid instead of
    // requiring updateUserId() to have started the stats listener.
    const uid = this.uid ?? auth.currentUser?.uid ?? null;
    if (!uid) return;
    // Owner guard (tmdbService.watchGuard pattern): capture the logout epoch
    // + signed-in UID before the transaction, re-check after every await
    // before touching this.stats or awarding XP — a sign-out / account
    // switch mid-transaction must not merge the previous user's totals onto
    // the next user's stats object.
    const epoch = logoutEpochNow();
    const stillOwner = () => epoch === logoutEpochNow() && (auth.currentUser?.uid ?? '') === uid;
    const previous = this.stats.value;
    // One counted visit per day: remounts and letter opens the same day must
    // not advance the plant, matching the "count today's visit" intent.
    if (previous && !sameDay(previous.lastVisit, new Date())) {
      const total = previous.totalInteractions + 1;
      this.stats.value = { ...previous, totalInteractions: total, currentStage: calculateStage(total), lastVisit: new Date() };
    }
    if (AgentMode.demo) return;
    try {
      const { db, fs } = await loadFirestore();
      if (!stillOwner()) return;
      await fs.runTransaction(db, async (txn) => {
        const ref = fs.doc(db, 'users', uid, 'garden_stats', 'stats');
        const snap = await txn.get(ref);
        const now = new Date();
        if (!snap.exists()) {
          txn.set(ref, toFirestore({ currentStage: 1, lastVisit: now, streakCount: 1, totalInteractions: 1, plantType: 'lily' }, fs.Timestamp.fromDate));
          return;
        }
        const current = fromMap(snap.data());
        let streak = current.streakCount;
        const visitedToday = sameDay(current.lastVisit, now);
        const yesterday = new Date(now.getTime() - 86400000);
        if (sameDay(current.lastVisit, yesterday)) streak += 1;
        else if (!visitedToday) streak = 1;
        const total = visitedToday ? current.totalInteractions : current.totalInteractions + 1;
        txn.update(ref, {
          currentStage: calculateStage(total),
          lastVisit: fs.Timestamp.fromDate(now),
          streakCount: streak,
          totalInteractions: total,
        });
      });
      if (!stillOwner()) return;
      try {
        await awardDaily(uid, 'garden', gardenAward);
      } catch (e) {
        Logger.e('Garden: XP award failed', e);
      }
    } catch (e) {
      // A sign-out / account switch during the awaits must not let the
      // rollback below merge the previous user's totals onto the new
      // user's stats object.
      if (!stillOwner()) return;
      Logger.e('Optimistic action failed', e);
      // Merge only the optimistic fields back onto the current value: a
      // listener snapshot may have landed during the transaction, and
      // restoring the captured object wholesale would regress it.
      const current = this.stats.value;
      if (current && previous) {
        this.stats.value = {
          ...current,
          totalInteractions: previous.totalInteractions,
          currentStage: previous.currentStage,
          lastVisit: previous.lastVisit,
        };
      } else if (previous) {
        this.stats.value = previous;
      }
      // previous null + current non-null: a listener snapshot landed during
      // the failed transaction — leave it alone instead of wiping to null.
    }
  }

  /** `GardenProvider.setPlantType`. */
  async setPlantType(typeId: string) {
    const uid = this.uid;
    if (!uid) return;
    // Same owner guard as recordInteraction (see note there).
    const epoch = logoutEpochNow();
    const stillOwner = () => epoch === logoutEpochNow() && (auth.currentUser?.uid ?? '') === uid;
    const previous = this.stats.value;
    if (previous) this.stats.value = { ...previous, plantType: typeId };
    if (AgentMode.demo) return;
    try {
      const { db, fs } = await loadFirestore();
      if (!stillOwner()) return;
      await fs.runTransaction(db, async (txn) => {
        const ref = fs.doc(db, 'users', uid, 'garden_stats', 'stats');
        const snap = await txn.get(ref);
        if (snap.exists()) txn.update(ref, { plantType: typeId });
        else txn.set(ref, toFirestore({ ...initialStats(), plantType: typeId }, fs.Timestamp.fromDate));
      });
      Logger.i(`Plant type set to ${typeId} for user ${uid}`);
    } catch (e) {
      if (!stillOwner()) return;
      Logger.e('Optimistic action failed', e);
      const current = this.stats.value;
      if (current && previous) {
        this.stats.value = { ...current, plantType: previous.plantType };
      } else if (previous) {
        this.stats.value = previous;
      }
    }
  }
}

export const gardenStore = new GardenStore();
if (typeof window !== 'undefined') {
  // Logout clears every instant snapshot (liveSource) and then awaits token
  // revocation; a garden emission landing in that window would re-persist
  // couple stats into localStorage after the clear. Tear both listeners
  // down on logout so no write can land after the clear (mirrors
  // galleryService's everglow:logout handler).
  window.addEventListener('everglow:logout', () => {
    gardenStore.stopAll();
  });
}
