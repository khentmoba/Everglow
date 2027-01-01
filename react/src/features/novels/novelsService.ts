import type { DocumentData, QuerySnapshot } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { auth, loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { Prefs } from '../../core/system/prefs';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';
import { timestampMillis } from '../../core/utils/timestamp';
import {
  Changes,
  just,
  lazySource,
  snapshots,
  withFirestoreTimeout,
  withGetTimeout,
  type Source,
} from '../../core/utils/liveSource';
import { demoChapters, demoNovels } from './novelDemo';
import {
  NovelError,
  getNovelChapter,
  getNovelChapters,
} from './novelSources';
import {
  type NovelChapter,
  type NovelChapterRef,
  type NovelSourceId,
  type NovelSummary,
} from './novelTypes';

/**
 * The shelf and the bookmark. Stories themselves live on their source; this
 * file only keeps what Clair needs to come back: saved novels, the chapter she
 * stopped on, and a cached chapter index so a 6,000-chapter story opens once.
 */

export interface NovelShelfItem {
  key: string;
  source: NovelSourceId;
  sourceId: string;
  slug: string;
  title: string;
  author: string;
  coverUrl: string;
  url: string;
  addedBy: string;
  addedAt: Date;
}

export interface NovelProgress {
  key: string;
  userName: string;
  title: string;
  coverUrl: string;
  source: NovelSourceId;
  chapterId: string;
  chapterN: number;
  chapterTitle: string;
  percent: number;
  updatedAt: number;
}

const LIBRARY_COL = 'novel_library';
const PROGRESS_COL = 'novel_progress';
const INDEX_COL = 'novel_index';

const demoLibrary: NovelShelfItem[] = demoNovels.slice(0, 2).map((novel, i) => ({
  key: novel.key,
  source: novel.source,
  sourceId: novel.sourceId,
  slug: novel.slug,
  title: novel.title,
  author: novel.author,
  coverUrl: novel.coverUrl,
  url: novel.url,
  addedBy: i === 0 ? 'clairjassen' : 'khentsgdz',
  addedAt: new Date(2026, 11, 12 + i),
}));

const demoProgress: NovelProgress[] = [
  {
    key: demoNovels[0].key,
    userName: 'clairjassen',
    title: demoNovels[0].title,
    coverUrl: demoNovels[0].coverUrl,
    source: 'ddl',
    chapterId: `${demoNovels[0].key}#4`,
    chapterN: 4,
    chapterTitle: 'Chapter 4: The Ledger Balances',
    percent: 0.42,
    updatedAt: Date.now() - 1000 * 60 * 60 * 3,
  },
];

const demoChanges = new Changes<number>(() => Date.now());

/** Demo streams reuse Changes, the same way the Books service does. */
function demoSource<T>(read: () => T): Source<T> {
  return (listener) => demoChanges.source({ data: () => listener.data(read()) });
}

const liveEphemeralLibrary: NovelShelfItem[] = [];
const liveEphemeralProgress: NovelProgress[] = [];

const activeLocalLibrary = () => (AgentMode.demo ? demoLibrary : liveEphemeralLibrary);
const activeLocalProgress = () => (AgentMode.demo ? demoProgress : liveEphemeralProgress);
const sortedLocalLibrary = () => [...activeLocalLibrary()].sort((a, b) => b.addedAt.getTime() - a.addedAt.getTime());

const parseSourceId = (raw: unknown): NovelSourceId =>
  raw === 'wn' || raw === 'fwn' || raw === 'nf' ? raw : 'ddl';

/** Uses local in-memory state in demo mode or when no Firebase auth token exists (local agent testing). */
const isLocalShelf = (): boolean => AgentMode.demo || !auth.currentUser;

function shelfFromDoc(data: Record<string, unknown>): NovelShelfItem {
  return {
    key: String(data.key ?? ''),
    source: parseSourceId(data.source),
    sourceId: String(data.sourceId ?? ''),
    slug: String(data.slug ?? ''),
    title: String(data.title ?? ''),
    author: String(data.author ?? ''),
    coverUrl: String(data.coverUrl ?? ''),
    url: String(data.url ?? ''),
    addedBy: String(data.addedBy ?? ''),
    addedAt: new Date(timestampMillis(data.addedAt)),
  };
}

function progressFromDoc(data: Record<string, unknown>): NovelProgress {
  return {
    key: String(data.key ?? ''),
    userName: String(data.userName ?? ''),
    title: String(data.title ?? ''),
    coverUrl: String(data.coverUrl ?? ''),
    source: parseSourceId(data.source),
    chapterId: String(data.chapterId ?? ''),
    chapterN: Number(data.chapterN ?? 0) || 0,
    chapterTitle: String(data.chapterTitle ?? ''),
    percent: Number(data.percent ?? 0) || 0,
    updatedAt: timestampMillis(data.updatedAt),
  };
}

const toMillis = (value: Date | number | null | undefined): number =>
  value instanceof Date ? value.getTime() : typeof value === 'number' ? value : 0;

export function watchNovelLibrary(): Source<NovelShelfItem[]> {
  if (isLocalShelf()) return demoSource(sortedLocalLibrary);
  return lazySource(async () => {
    const { db, fs } = await loadFirestore();
    const query = fs.query(fs.collection(db, LIBRARY_COL), fs.orderBy('addedAt', 'desc'), fs.limit(100));
    return withFirestoreTimeout(
      snapshots<QuerySnapshot<DocumentData>, NovelShelfItem[]>(
        (next, error) => fs.onSnapshot(query, next, error),
        (snap) =>
          snap.docs
            .map((doc) => shelfFromDoc(doc.data()))
            .filter((item) => item.key.length > 0)
            .sort((a, b) => b.addedAt.getTime() - a.addedAt.getTime()),
      ),
      { label: 'novel-library' },
    );
  });
}

export async function saveNovelToLibrary(novel: NovelSummary, userName: string): Promise<void> {
  if (isLocalShelf()) {
    const store = activeLocalLibrary();
    if (!store.some((item) => item.key === novel.key)) {
      store.unshift({
        key: novel.key,
        source: novel.source,
        sourceId: novel.sourceId,
        slug: novel.slug,
        title: novel.title,
        author: novel.author,
        coverUrl: novel.coverUrl,
        url: novel.url,
        addedBy: userName,
        addedAt: new Date(),
      });
      demoChanges.emit();
    }
    return;
  }
  const { db, fs } = await loadFirestore();
  const ref = fs.doc(db, LIBRARY_COL, novel.key);
  const existing = await withGetTimeout(fs.getDoc(ref), 'novel library lookup');
  await fs.setDoc(
    ref,
    {
      key: novel.key,
      source: novel.source,
      sourceId: novel.sourceId,
      slug: novel.slug,
      title: novel.title,
      author: novel.author,
      coverUrl: novel.coverUrl,
      url: novel.url,
      ...(existing.exists() ? {} : { addedBy: userName, addedAt: fs.serverTimestamp() }),
      updatedAt: fs.serverTimestamp(),
    },
    { merge: true },
  );
}

export async function removeNovelFromLibrary(key: string): Promise<void> {
  if (isLocalShelf()) {
    const store = activeLocalLibrary();
    const at = store.findIndex((item) => item.key === key);
    if (at >= 0) {
      store.splice(at, 1);
      demoChanges.emit();
    }
    return;
  }
  const { db, fs } = await loadFirestore();
  await fs.deleteDoc(fs.doc(db, LIBRARY_COL, key));
}

export function watchNovelProgress(userName: string): Source<NovelProgress[]> {
  if (!userName) return just<NovelProgress[]>([]);
  if (isLocalShelf()) {
    return demoSource(() => activeLocalProgress().filter((item) => item.userName === userName));
  }
  return lazySource(async () => {
    const { db, fs } = await loadFirestore();
    const query = fs.query(
      fs.collection(db, PROGRESS_COL),
      fs.where('userName', '==', userName),
      fs.limit(60),
    );
    return withFirestoreTimeout(
      snapshots<QuerySnapshot<DocumentData>, NovelProgress[]>(
        (next, error) => fs.onSnapshot(query, next, error),
        (snap) =>
          snap.docs
            .map((doc) => progressFromDoc(doc.data()))
            .filter((item) => item.key.length > 0)
            .sort((a, b) => b.updatedAt - a.updatedAt),
      ),
      { label: `novel-progress-${userName}` },
    );
  });
}

export async function saveNovelProgress(progress: NovelProgress): Promise<void> {
  if (isLocalShelf()) {
    const store = activeLocalProgress();
    const at = store.findIndex((item) => item.key === progress.key && item.userName === progress.userName);
    if (at >= 0) store[at] = { ...progress, updatedAt: Date.now() };
    else store.unshift({ ...progress, updatedAt: Date.now() });
    demoChanges.emit();
    return;
  }
  const { db, fs } = await loadFirestore();
  const docId = `${encodeURIComponent(progress.userName)}__${progress.key}`;
  await fs.setDoc(
    fs.doc(db, PROGRESS_COL, docId),
    {
      ...progress,
      updatedAt: fs.serverTimestamp(),
    },
    { merge: true },
  );
}

const INDEX_FRESH_MS = 1000 * 60 * 60 * 24 * 7;
const INDEX_CACHE_LIMIT = 24;
const indexMemory = new Map<string, NovelChapterRef[]>();
const indexInFlight = new Map<string, Promise<NovelChapterRef[]>>();
const textInFlight = new Map<string, Promise<NovelChapter>>();

clearOnLogout(indexMemory, {
  clear: () => {
    liveEphemeralLibrary.length = 0;
    liveEphemeralProgress.length = 0;
  },
});

function encodeIndex(chapters: NovelChapterRef[]): string {
  return chapters
    .map((chapter) => `${chapter.n}\u0001${chapter.id}\u0001${chapter.title.replace(/[\n\r\u0001]/g, ' ')}`)
    .join('\n');
}

function decodeIndex(blob: string): NovelChapterRef[] {
  return blob
    .split('\n')
    .map((line) => {
      const [n, id, title] = line.split('\u0001');
      return { n: Number(n) || 0, id: id ?? '', title: title ?? '' };
    })
    .filter((chapter) => chapter.id.length > 0);
}

/**
 * Opens once, then stays. The first open of a long story reads its index in
 * parallel pages; every later open (and the other phone) reads one document.
 */
export async function loadChapterIndex(
  novel: NovelSummary,
  onProgress?: (loaded: number, total: number) => void,
): Promise<NovelChapterRef[]> {
  const cached = indexMemory.get(novel.key);
  if (cached) return cached;

  const existing = indexInFlight.get(novel.key);
  if (existing) return existing;

  if (AgentMode.demo) {
    const chapters = demoChapters(novel.key);
    setBoundedCache(indexMemory, novel.key, chapters, INDEX_CACHE_LIMIT);
    return chapters;
  }

  const task = (async (): Promise<NovelChapterRef[]> => {
    if (!isLocalShelf()) {
      try {
        const { db, fs } = await loadFirestore();
        const snap = await withGetTimeout(fs.getDoc(fs.doc(db, INDEX_COL, novel.key)), 'novel index');
        if (snap.exists()) {
          const data = snap.data() as { chapters?: string; savedAt?: unknown };
          const savedAt = timestampMillis(data.savedAt);
          if (data.chapters && Date.now() - savedAt < INDEX_FRESH_MS) {
            const chapters = decodeIndex(data.chapters);
            // Cached WebNovel indexes from the retired reader proxy carry plain
            // WebNovel ids and must re-resolve through the mirrors.
            const staleWebNovelIndex =
              novel.source === 'wn' && chapters.some((chapter) => !/^(?:nf|fwn):/.test(chapter.id));
            if (chapters.length > 0 && !staleWebNovelIndex) {
              setBoundedCache(indexMemory, novel.key, chapters, INDEX_CACHE_LIMIT);
              return chapters;
            }
          }
        }
      } catch (e) {
        Logger.w(`[novels] index cache read failed: ${String(e)}`);
      }
    }

    const chapters = await getNovelChapters(novel, onProgress);
    setBoundedCache(indexMemory, novel.key, chapters, INDEX_CACHE_LIMIT);
    if (!isLocalShelf() && chapters.length > 0) {
      const encoded = encodeIndex(chapters);
      if (encoded.length < 850_000) {
        try {
          const { db, fs } = await loadFirestore();
          await fs.setDoc(
            fs.doc(db, INDEX_COL, novel.key),
            { key: novel.key, chapters: encoded, count: chapters.length, savedAt: fs.serverTimestamp() },
            { merge: true },
          );
        } catch (e) {
          Logger.w(`[novels] index cache write failed: ${String(e)}`);
        }
      }
    }
    return chapters;
  })();

  indexInFlight.set(novel.key, task);
  try {
    return await task;
  } finally {
    indexInFlight.delete(novel.key);
  }
}

const TEXT_PREFIX = 'novel_text_v1:';
const TEXT_INDEX = 'novel_text_v1_order';
const TEXT_LIMIT = 24;

const textKey = (key: string, chapterId: string) => `${TEXT_PREFIX}${key}::${chapterId}`;

function readTextCache(key: string, chapterId: string): NovelChapter | null {
  try {
    const raw = Prefs.get(textKey(key, chapterId));
    if (!raw) return null;
    const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as NovelChapter;
    return parsed && typeof parsed === 'object' && Array.isArray(parsed.paragraphs) && parsed.paragraphs.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeTextCache(key: string, chapter: NovelChapter): void {
  try {
    const cacheKey = textKey(key, chapter.id);
    Prefs.set(cacheKey, chapter);
    const order = (() => {
      try {
        const raw = Prefs.get(TEXT_INDEX);
        const parsed = raw ? ((typeof raw === 'string' ? JSON.parse(raw) : raw) as string[]) : [];
        return Array.isArray(parsed) ? parsed.filter((entry) => entry !== cacheKey) : [];
      } catch {
        return [];
      }
    })();
    order.push(cacheKey);
    while (order.length > TEXT_LIMIT) {
      const oldest = order.shift();
      if (oldest) Prefs.remove(oldest);
    }
    Prefs.set(TEXT_INDEX, order);
  } catch {
    // Storage full or disabled — reading still works without the cache.
  }
}

export async function loadChapterText(novel: NovelSummary, ref: NovelChapterRef): Promise<NovelChapter> {
  const cached = readTextCache(novel.key, ref.id);
  if (cached) return cached;
  const cacheKey = textKey(novel.key, ref.id);
  const existing = textInFlight.get(cacheKey);
  if (existing) return existing;
  const task = (async () => {
    const chapter = await getNovelChapter(novel, ref);
    writeTextCache(novel.key, chapter);
    return chapter;
  })();
  textInFlight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    textInFlight.delete(cacheKey);
  }
}

/** Silently warms the next chapter into local storage so turning the page is instant. */
export function prefetchChapterText(novel: NovelSummary, ref: NovelChapterRef): void {
  if (readTextCache(novel.key, ref.id)) return;
  const cacheKey = textKey(novel.key, ref.id);
  if (textInFlight.has(cacheKey)) return;
  void loadChapterText(novel, ref).catch(() => {
    // Best-effort prefetch — ignore transient failures until the user opens the chapter.
  });
}

export function novelErrorMessage(error: unknown): string {
  if (error instanceof NovelError) {
    switch (error.code) {
      case 'paywall':
        return 'This chapter is locked on WebNovel. Open it there to keep reading.';
      case 'blocked':
        return error.message || 'The story site is not answering right now. Try again in a moment.';
      case 'empty':
        return 'There is nothing to read here yet.';
      case 'missing':
        return error.message;
      default:
        break;
    }
  }
  return 'Something went wrong loading this story.';
}

export function progressForNovel(progress: NovelProgress[], key: string): NovelProgress | null {
  return progress.find((item) => item.key === key) ?? null;
}

export function novelFromShelf(item: NovelShelfItem): NovelSummary {
  return {
    key: item.key,
    source: item.source,
    sourceId: item.sourceId,
    slug: item.slug,
    title: item.title,
    author: item.author,
    coverUrl: item.coverUrl,
    synopsis: '',
    genres: [],
    status: '',
    chapterCount: 0,
    updatedAt: toMillis(item.addedAt),
    url: item.url,
  };
}
