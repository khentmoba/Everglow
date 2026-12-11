// Port of lib/features/dashboard/data/services/milestone_service.dart + Milestone.
import type { DocumentData, QuerySnapshot, Timestamp } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { AgentFixtures, type MilestoneCategory, type MilestoneFixture } from '../../core/agent/fixtures';
import { loadFirestore, loadStorage } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';
import { just, lazySource, snapshots, withFirestoreTimeout, type Source } from '../../core/utils/liveSource';
import { dedupeMilestones } from './milestonePure';

export { dedupeMilestones };
export type Milestone = MilestoneFixture;

export const MILESTONE_META: Record<MilestoneCategory, { label: string; emoji: string }> = {
  firstDate: { label: 'First Date', emoji: '☕' },
  anniversary: { label: 'Anniversary', emoji: '💍' },
  trip: { label: 'Trip', emoji: '🚗' },
  memory: { label: 'Memory', emoji: '✨' },
  other: { label: 'Milestone', emoji: '🌸' },
};

const LEGACY_ASSET_PATH_FIXES: Record<string, string> = {
  'assets/images/milestones/valentines_khent_2.png': 'assets/images/milestones/valentines_khent_2.jpg',
  'assets/images/milestones/kiss_khent_4.png': 'assets/images/milestones/kiss_khent_4.jpg',
  'assets/images/milestones/birthday_pre_khent_5.png': 'assets/images/milestones/birthday_pre_khent_5.jpg',
  'assets/images/milestones/puting_bato_khent_2.png': 'assets/images/milestones/puting_bato_khent_2.jpg',
  'assets/images/milestones/puting_bato_khent_3.png': 'assets/images/milestones/puting_bato_khent_3.jpg',
};

export function repairLegacyMilestoneImageUrl(url: string): string {
  const trimmed = url.trim();
  const repaired = LEGACY_ASSET_PATH_FIXES[trimmed] ?? trimmed;
  const prefix = 'assets/images/milestones/';
  if (!repaired.startsWith(prefix)) return repaired;
  const filename = repaired.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/i.test(filename)) return repaired;
  return `milestones/legacy/${filename}`;
}

const STORAGE_URL_CACHE_MAX = 200;
const STORAGE_URL_STORAGE_KEY = 'everglow:storage-urls:v1';
const resolvedStorageUrlCache = new Map<string, Promise<string | null>>();
const resolvedStorageUrlStrings = new Map<string, string>();
let storageUrlGeneration = 0;

function hydrateStorageUrlCache(): void {
  if (typeof window === 'undefined' || AgentMode.demo) return;
  try {
    const raw = localStorage.getItem(STORAGE_URL_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v) {
        setBoundedCache(resolvedStorageUrlStrings, k, v, STORAGE_URL_CACHE_MAX);
      }
    }
  } catch {
    // ignore storage errors
  }
}

function persistStorageUrlCache(): void {
  if (typeof window === 'undefined' || AgentMode.demo) return;
  try {
    const obj: Record<string, string> = {};
    for (const [k, v] of resolvedStorageUrlStrings.entries()) obj[k] = v;
    localStorage.setItem(STORAGE_URL_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // ignore storage quota errors
  }
}

hydrateStorageUrlCache();

clearOnLogout(resolvedStorageUrlCache, resolvedStorageUrlStrings);
if (typeof window !== 'undefined') {
  window.addEventListener('everglow:logout', () => {
    storageUrlGeneration += 1;
    try {
      localStorage.removeItem(STORAGE_URL_STORAGE_KEY);
    } catch {
      // ignore
    }
  });
}

export function invalidateCachedMilestoneImageUrl(path: string): void {
  const normalized = repairLegacyMilestoneImageUrl(path);
  if (!normalized) return;
  resolvedStorageUrlStrings.delete(normalized);
  resolvedStorageUrlCache.delete(normalized);
  persistStorageUrlCache();
}

export function getCachedMilestoneImageUrl(path: string): string | null {
  const normalized = repairLegacyMilestoneImageUrl(path);
  if (!normalized) return null;
  if (/^(https?:|data:|blob:|\/)/i.test(normalized)) return normalized;
  return resolvedStorageUrlStrings.get(normalized) ?? null;
}

export function resolveMilestoneImageUrl(path: string): Promise<string | null> {
  const normalized = repairLegacyMilestoneImageUrl(path);
  if (!normalized) return Promise.resolve(null);
  if (/^(https?:|data:|blob:|\/)/i.test(normalized)) {
    return Promise.resolve(normalized);
  }
  const known = resolvedStorageUrlStrings.get(normalized);
  if (known) return Promise.resolve(known);
  const cached = resolvedStorageUrlCache.get(normalized);
  if (cached) return cached;
  const gen = storageUrlGeneration;
  const pending = loadStorage()
    .then(({ storage, mod }) => mod.getDownloadURL(mod.ref(storage, normalized)))
    .then((url) => {
      if (gen !== storageUrlGeneration) return null;
      if (url) {
        setBoundedCache(resolvedStorageUrlStrings, normalized, url, STORAGE_URL_CACHE_MAX);
        persistStorageUrlCache();
      }
      return url;
    })
    .catch((e: unknown) => {
      Logger.e(`Milestone photo could not load (${normalized})`, e);
      if (gen === storageUrlGeneration) resolvedStorageUrlCache.delete(normalized);
      return null;
    });
  setBoundedCache(resolvedStorageUrlCache, normalized, pending, STORAGE_URL_CACHE_MAX);
  return pending;
}

function parseCategory(v: unknown): MilestoneCategory {
  if (v === 'firstDate' || v === 'anniversary' || v === 'trip' || v === 'memory') return v;
  return 'other';
}

function parseMilestoneDate(v: unknown): Date {
  if (v && typeof (v as Timestamp).toDate === 'function') return (v as Timestamp).toDate();
  if (typeof v === 'number' && Number.isFinite(v)) return new Date(v);
  if (typeof v === 'string' && v) {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

const PREFETCHED_LEAD_URLS_MAX = 200;
const prefetchedLeadUrls = new Set<string>();

clearOnLogout(prefetchedLeadUrls);

export function prefetchMilestoneLeadPhotos(milestones: Milestone[], max = 6): void {
  if (typeof window === 'undefined') return;
  for (const m of milestones.slice(0, max)) {
    const lead = m.imageUrls[0];
    if (!lead) continue;
    // This runs on every milestones emission. Without a dedupe, each one
    // re-created the same `Image()` objects and re-decoded photos already
    // on screen; the set is bounded and cleared on logout like the URL caches.
    if (prefetchedLeadUrls.has(lead)) continue;
    prefetchedLeadUrls.add(lead);
    while (prefetchedLeadUrls.size > PREFETCHED_LEAD_URLS_MAX) {
      const oldest = prefetchedLeadUrls.values().next().value;
      if (oldest === undefined) break;
      prefetchedLeadUrls.delete(oldest);
    }
    const known = getCachedMilestoneImageUrl(lead);
    if (known) {
      const img = new Image();
      img.decoding = 'async';
      img.src = known;
    } else {
      void resolveMilestoneImageUrl(lead).then((url) => {
        if (!url) return;
        const img = new Image();
        img.decoding = 'async';
        img.src = url;
      });
    }
  }
}

class MilestoneService {
  milestonesPreview(max = 12): Source<Milestone[]> {
    if (AgentMode.demo) {
      const demo = dedupeMilestones(AgentFixtures.demoMilestones()).slice(0, max);
      prefetchMilestoneLeadPhotos(demo, max);
      return just(demo);
    }
    const fetchLimit = Math.min(Math.max(max * 3, 24), 50);
    return lazySource(async () => {
      const { db, fs: mod } = await loadFirestore();
      const q = mod.query(mod.collection(db, 'milestones'), mod.orderBy('date', 'desc'), mod.limit(fetchLimit));
      return withFirestoreTimeout(
        snapshots<QuerySnapshot<DocumentData>, Milestone[]>(
          (next, error) => mod.onSnapshot(q, next, error),
          (s) => {
            const list = dedupeMilestones(
              s.docs.map((d) => {
                const data = d.data();
                const rawUrls = Array.isArray(data.imageUrls)
                  ? data.imageUrls.map((u) => repairLegacyMilestoneImageUrl(String(u)))
                  : [];
                if (rawUrls.length === 0 && typeof data.imageUrl === 'string' && data.imageUrl) {
                  rawUrls.push(repairLegacyMilestoneImageUrl(data.imageUrl));
                }
                return {
                  id: d.id,
                  title: String(data.title ?? ''),
                  description: String(data.description ?? ''),
                  date: parseMilestoneDate(data.date),
                  author: String(data.author ?? ''),
                  category: parseCategory(data.category),
                  imageUrls: rawUrls.filter(Boolean),
                };
              }),
            ).slice(0, max);
            prefetchMilestoneLeadPhotos(list, 6);
            return list;
          },
        ),
        { label: 'milestones-preview', idleMs: 240_000 },
      );
    });
  }
}

export const milestoneService = new MilestoneService();
