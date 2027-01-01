import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { Logger } from '../../core/system/logger';
import { Prefs } from '../../core/system/prefs';
import { useViewport } from '../../core/system/viewport';
import { withAlpha } from '../../core/theme/colors';
import { Fonts } from '../../core/theme/typography';
import { useSource, useSourceState } from '../../core/utils/liveSource';
import { Icon } from '../../shared/widgets/Icon';
import { getNovel } from './novelSources';
import {
  loadChapterIndex,
  loadChapterText,
  novelErrorMessage,
  novelFromShelf,
  prefetchChapterText,
  progressForNovel,
  saveNovelProgress,
  saveNovelToLibrary,
  watchNovelLibrary,
  watchNovelProgress,
} from './novelsService';
import {
  NOVEL_SOURCES,
  chapterDisplayTitle,
  chapterNumberFromId,
  novelReaderLink,
  parseChapterNumber,
  splitNovelKey,
  type NovelChapter,
  type NovelChapterRef,
  type NovelReaderRouteState,
  type NovelSummary,
} from './novelTypes';
import { ReaderBottomDock, ReaderTopBar } from './NovelReaderChrome';
import {
  READER_LEADINGS,
  READER_SIZES,
  READER_THEMES,
  ReaderChapterDrawer,
  ReaderSettingsSheet,
  type ReaderFontId,
  type ReaderThemeId,
} from './NovelReaderSheets';
import { NovelCover } from './NovelUi';

const SIZE_KEY = 'novel_reader_size';
const THEME_KEY = 'novel_reader_theme';
const FONT_KEY = 'novel_reader_font';
const LEADING_KEY = 'novel_reader_leading';

function storedSize(): number {
  const raw = Number(Prefs.getString(SIZE_KEY));
  if (!Number.isFinite(raw) || raw < 14 || raw > 24) return 17.5;
  return READER_SIZES.reduce((best, candidate) =>
    Math.abs(candidate - raw) < Math.abs(best - raw) ? candidate : best,
  );
}

function storedTheme(): ReaderThemeId {
  const raw = Prefs.getString(THEME_KEY);
  return raw === 'sepia' || raw === 'slate' || raw === 'paper' ? raw : 'sumi';
}

function storedFont(): ReaderFontId {
  return Prefs.getString(FONT_KEY) === 'serif' ? 'serif' : 'sans';
}

function storedLeading(): number {
  const raw = Number(Prefs.getString(LEADING_KEY));
  return READER_LEADINGS.some((item) => Math.abs(item.value - raw) < 0.05) ? raw : 1.78;
}

function externalChapterUrl(novel: NovelSummary, chapterId: string): string {
  if (chapterId.startsWith('nf:')) {
    const rest = chapterId.slice(3);
    const at = rest.indexOf(':');
    const path = at > 0 ? rest.slice(at + 1) : rest;
    if (path) return `https://novelfull.net/${path.replace(/^\/+/, '')}`;
  }
  if (chapterId.startsWith('fwn:')) {
    const rest = chapterId.slice(4);
    const at = rest.indexOf(':');
    const slug = at > 0 ? rest.slice(0, at) : novel.slug;
    const path = at > 0 ? rest.slice(at + 1) : rest;
    if (slug && path) return `https://freewebnovel.com/novel/${slug}/${path}`;
  }
  if (novel.source === 'nf' && chapterId) {
    return `https://novelfull.net/${chapterId.replace(/^\/+/, '')}`;
  }
  if ((novel.source === 'wn' || novel.source === 'fwn') && novel.url && chapterId) {
    return `${novel.url.replace(/\/+$/, '')}/${chapterId.replace(/^\/+/, '')}`;
  }
  return novel.url;
}

export function NovelReaderPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const auth = useAuth();
  const [params] = useSearchParams();
  const { width } = useViewport();
  const isTablet = width >= 820;
  const userName = auth.currentUser ?? '';

  const key = params.get('key') ?? '';
  const chapterId = params.get('chapter') ?? '';
  const routeState = (location.state as NovelReaderRouteState | null) ?? null;
  const seeded = routeState?.novel ?? null;

  const [novel, setNovel] = useState<NovelSummary | null>(seeded);
  const [chapters, setChapters] = useState<NovelChapterRef[]>([]);
  const [chapter, setChapter] = useState<NovelChapter | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const [chromeVisible, setChromeVisible] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [drawerDescending, setDrawerDescending] = useState(false);

  const [size, setSize] = useState(storedSize);
  const [themeId, setThemeId] = useState<ReaderThemeId>(storedTheme);
  const [fontId, setFontId] = useState<ReaderFontId>(storedFont);
  const [leading, setLeading] = useState(storedLeading);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const saveTimer = useRef<number | null>(null);
  const percentRef = useRef(0);
  const lastScrollTopRef = useRef(0);
  const userScrolledRef = useRef(false);
  const restoredChapterRef = useRef('');
  const loadedWithNRef = useRef(0);
  const [chapterProgress, setChapterProgress] = useState(0);

  const shelf = useSource(() => watchNovelLibrary(), [], []);
  const progressState = useSourceState(() => watchNovelProgress(userName), [userName], []);
  const shelfItem = shelf.find((item) => item.key === key) ?? null;
  const savedProgress = progressForNovel(progressState.value, key);
  const onShelf = shelfItem != null;

  useEffect(() => {
    if (!key) return;
    if (seeded) return;
    if (shelfItem) {
      setNovel((prev) => prev ?? novelFromShelf(shelfItem));
      return;
    }
    let alive = true;
    getNovel(key)
      .then((found) => {
        if (alive) setNovel(found);
      })
      .catch(() => {
        const parsed = splitNovelKey(key);
        if (!alive || !parsed) return;
        setNovel({
          key,
          source: parsed.source,
          sourceId: parsed.sourceId,
          slug: parsed.sourceId,
          title: 'Novel',
          author: '',
          coverUrl: '',
          synopsis: '',
          genres: [],
          status: '',
          chapterCount: 0,
          updatedAt: 0,
          url: '',
        });
      });
    return () => {
      alive = false;
    };
  }, [key, seeded, shelfItem]);

  useEffect(() => {
    if (!novel) return;
    let alive = true;
    loadChapterIndex(novel)
      .then((rows) => {
        if (alive) setChapters(rows);
      })
      .catch((e) => Logger.w(`[novels] reader chapter index failed: ${String(e)}`));
    return () => {
      alive = false;
    };
  }, [novel]);

  const index = useMemo(() => {
    const direct = chapters.findIndex((item) => item.id === chapterId);
    if (direct >= 0) return direct;
    if (savedProgress && savedProgress.chapterId === chapterId && savedProgress.chapterN > 0) {
      return chapters.findIndex((item) => item.n === savedProgress.chapterN);
    }
    return -1;
  }, [chapters, chapterId, savedProgress]);
  const currentRef = index >= 0 ? chapters[index] : null;
  const prev = index > 0 ? chapters[index - 1] : null;
  const next = index >= 0 && index < chapters.length - 1 ? chapters[index + 1] : null;
  const position = index >= 0 ? index + 1 : 0;

  const pendingRestoreRef = useRef<{ chapterId: string; percent: number } | null>(null);
  const loadingRef = useRef(false);

  useEffect(() => {
    if (!novel || !chapterId) return;
    let alive = true;
    loadingRef.current = true;
    setState('loading');
    setError(null);
    userScrolledRef.current = false;
    restoredChapterRef.current = '';
    lastScrollTopRef.current = 0;
    pendingRestoreRef.current = null;
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
    const ref: NovelChapterRef = currentRef ?? {
      id: chapterId,
      n:
        routeState?.chapterN ||
        (savedProgress?.chapterId === chapterId ? savedProgress.chapterN : 0) ||
        chapterNumberFromId(chapterId),
      title:
        routeState?.chapterTitle ||
        (savedProgress?.chapterId === chapterId ? savedProgress.chapterTitle : ''),
    };
    loadedWithNRef.current = ref.n;
    loadChapterText(novel, ref)
      .then((loaded) => {
        if (!alive) return;
        const initialPercent =
          savedProgress &&
          (savedProgress.chapterId === chapterId ||
            (savedProgress.chapterN > 0 && savedProgress.chapterN === ref.n))
            ? savedProgress.percent
            : typeof routeState?.percent === 'number'
              ? routeState.percent
              : 0;
        const clamped = initialPercent > 0.02 && initialPercent < 0.98 ? initialPercent : 0;
        percentRef.current = clamped;
        pendingRestoreRef.current = { chapterId, percent: clamped };
        loadingRef.current = false;
        setChapterProgress(clamped);
        setChapter(loaded);
        setState('ready');
      })
      .catch((e) => {
        if (!alive) return;
        loadingRef.current = false;
        pendingRestoreRef.current = null;
        setChapter(null);
        setError(novelErrorMessage(e));
        setState('error');
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [novel, chapterId, attempt]);

  useLayoutEffect(() => {
    if (state !== 'ready' || !chapter) return;
    const pending = pendingRestoreRef.current;
    if (!pending || pending.chapterId !== chapterId) return;
    pendingRestoreRef.current = null;
    const node = scrollRef.current;
    if (!node) return;
    if (pending.percent > 0) {
      const scrollable = node.scrollHeight - node.clientHeight;
      if (scrollable > 24) {
        if (saveTimer.current) {
          window.clearTimeout(saveTimer.current);
          saveTimer.current = null;
        }
        userScrolledRef.current = false;
        node.scrollTop = Math.round(pending.percent * scrollable);
        lastScrollTopRef.current = node.scrollTop;
        percentRef.current = pending.percent;
        restoredChapterRef.current = chapterId;
        return;
      }
    }
    userScrolledRef.current = false;
    node.scrollTop = 0;
    lastScrollTopRef.current = 0;
    percentRef.current = 0;
  }, [state, chapter, chapterId]);

  // If a page refresh on a locked WebNovel chapter failed before the chapter
  // index resolved its chapter number, retry once so the mirror fallback can run.
  useEffect(() => {
    if (state === 'error' && currentRef && currentRef.n > 0 && loadedWithNRef.current === 0) {
      loadedWithNRef.current = currentRef.n;
      setAttempt((n) => n + 1);
    }
  }, [state, currentRef]);

  // Restore scroll position if Firestore progress arrives just after the chapter renders.
  useEffect(() => {
    if (state !== 'ready' || !chapter || userScrolledRef.current) return;
    if (restoredChapterRef.current === chapterId) return;
    if (!savedProgress) return;
    const chapterN = chapter.n || chapterNumberFromId(chapterId);
    const matchesSaved =
      savedProgress.chapterId === chapterId ||
      (savedProgress.chapterN > 0 && savedProgress.chapterN === chapterN);
    if (!matchesSaved) return;
    if (savedProgress.percent <= 0.02 || savedProgress.percent >= 0.98) return;
    const node = scrollRef.current;
    if (!node) return;
    const scrollable = node.scrollHeight - node.clientHeight;
    if (scrollable <= 24) return;
    node.scrollTop = Math.round(savedProgress.percent * scrollable);
    lastScrollTopRef.current = node.scrollTop;
    percentRef.current = savedProgress.percent;
    setChapterProgress(savedProgress.percent);
    restoredChapterRef.current = chapterId;
  }, [state, chapter, chapterId, savedProgress]);

  // Warm the next chapter in the background so tapping "Next chapter" is instant.
  useEffect(() => {
    if (state !== 'ready' || !novel || !next) return;
    prefetchChapterText(novel, next);
  }, [state, novel, next]);

  // Reading a story puts it on the shelf, so coming back is one tap.
  useEffect(() => {
    if (!novel || onShelf || !userName) return;
    if (!novel.url && novel.title === 'Novel') return;
    saveNovelToLibrary(novel, userName).catch((e) => Logger.w(`[novels] auto-save failed: ${String(e)}`));
  }, [novel, onShelf, userName]);

  const persistProgress = useCallback(
    (percent: number, target: NovelChapter | null) => {
      if (!novel || !target || !userName) return;
      const chapterN =
        currentRef?.n ||
        target.n ||
        routeState?.chapterN ||
        chapterNumberFromId(target.id) ||
        parseChapterNumber(target.title, '');
      const chapterTitle =
        target.title ||
        currentRef?.title ||
        routeState?.chapterTitle ||
        (chapterN ? `Chapter ${chapterN}` : '');
      void saveNovelProgress({
        key: novel.key,
        userName,
        title: novel.title,
        coverUrl: novel.coverUrl,
        source: novel.source,
        chapterId: target.id,
        chapterN,
        chapterTitle,
        percent: Math.max(0, Math.min(1, percent)),
        updatedAt: Date.now(),
      }).catch((e) => Logger.w(`[novels] progress save failed: ${String(e)}`));
    },
    [novel, userName, currentRef, routeState?.chapterN, routeState?.chapterTitle],
  );

  useEffect(() => {
    if (state !== 'ready' || !chapter) return;
    // Only a chapter the reader actually moved through becomes the saved spot;
    // opening another chapter to peek must not erase where she left off.
    const flush = () => {
      if (saveTimer.current) {
        window.clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      if (userScrolledRef.current) persistProgress(percentRef.current, chapter);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [state, chapter, persistProgress]);

  const onScroll = () => {
    const node = scrollRef.current;
    if (!node || !chapter || state !== 'ready' || loadingRef.current || pendingRestoreRef.current !== null) return;
    const top = node.scrollTop;
    const delta = top - lastScrollTopRef.current;
    lastScrollTopRef.current = top;
    if (Math.abs(delta) > 1) userScrolledRef.current = true;

    const scrollable = node.scrollHeight - node.clientHeight;
    const nextPercent = scrollable > 24 ? Math.min(1, Math.max(0, top / scrollable)) : 1;
    percentRef.current = nextPercent;
    setChapterProgress((prev) => (Math.abs(prev - nextPercent) >= 0.01 || nextPercent === 0 || nextPercent === 1 ? nextPercent : prev));

    if (delta > 24 && top > 90 && !settingsOpen && !drawer) {
      setChromeVisible(false);
    } else if (scrollable > 24 && scrollable - top < 120) {
      setChromeVisible(true);
    }

    if (!userScrolledRef.current) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => persistProgress(percentRef.current, chapter), 1200);
  };

  const goTo = useCallback(
    (target: NovelChapterRef | null, resumePercent?: number) => {
      if (!target) return;
      if (typeof resumePercent === 'number') {
        userScrolledRef.current = false;
        if (saveTimer.current) {
          window.clearTimeout(saveTimer.current);
          saveTimer.current = null;
        }
      }
      const nextRoute = novelReaderLink(key, target.id, {
        novel: novel ?? undefined,
        chapterN: target.n,
        chapterTitle: target.title,
        percent: resumePercent,
      });
      setDrawer(false);
      setSettingsOpen(false);
      setFilter('');
      void navigate(nextRoute.to, { replace: true, ...(nextRoute.state ? { state: nextRoute.state } : {}) });
    },
    [key, navigate, novel],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (drawer) setDrawer(false);
        if (settingsOpen) setSettingsOpen(false);
        return;
      }
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === 'ArrowLeft') goTo(prev);
      if (event.key === 'ArrowRight') goTo(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawer, settingsOpen, goTo, prev, next]);

  const updateSize = (nextSize: number) => {
    const clamped = Math.max(READER_SIZES[0], Math.min(READER_SIZES[READER_SIZES.length - 1], nextSize));
    setSize(clamped);
    Prefs.set(SIZE_KEY, String(clamped));
  };

  const updateTheme = (id: ReaderThemeId) => {
    setThemeId(id);
    Prefs.set(THEME_KEY, id);
  };

  const updateFont = (id: ReaderFontId) => {
    setFontId(id);
    Prefs.set(FONT_KEY, id);
  };

  const updateLeading = (value: number) => {
    setLeading(value);
    Prefs.set(LEADING_KEY, String(value));
  };

  const orderedDrawerChapters = useMemo(
    () => (drawerDescending ? [...chapters].reverse() : chapters),
    [chapters, drawerDescending],
  );

  const filteredChapters = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return orderedDrawerChapters;
    return orderedDrawerChapters.filter(
      (item) => item.title.toLowerCase().includes(needle) || String(item.n) === needle,
    );
  }, [orderedDrawerChapters, filter]);

  const theme = READER_THEMES[themeId];
  const proseFont = fontId === 'serif' ? `'Georgia', 'Cambria', 'Times New Roman', serif` : Fonts.reading;
  const sourceMeta = novel ? NOVEL_SOURCES[novel.source] : NOVEL_SOURCES.ddl;
  const progressPercent = chapters.length > 0 && position > 0 ? position / chapters.length : 0;
  const effectiveChrome = state !== 'ready' || chromeVisible;

  const leftOffRef = useMemo<NovelChapterRef | null>(() => {
    if (!savedProgress) return null;
    return (
      chapters.find((item) => item.id === savedProgress.chapterId) ??
      (savedProgress.chapterN > 0 ? chapters.find((item) => item.n === savedProgress.chapterN) : undefined) ?? {
        id: savedProgress.chapterId,
        n: savedProgress.chapterN,
        title: savedProgress.chapterTitle,
      }
    );
  }, [chapters, savedProgress]);
  const leftOffId = leftOffRef?.id ?? savedProgress?.chapterId ?? '';
  const awayFromLeftOff = Boolean(
    savedProgress && chapterId && savedProgress.chapterId !== chapterId && leftOffId !== chapterId,
  );
  const leftOffPercent = Math.round((savedProgress?.percent ?? 0) * 100);

  const handleProseTap = (event: React.MouseEvent) => {
    if (state !== 'ready') return;
    const sel = window.getSelection?.()?.toString() ?? '';
    if (sel.length > 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, a, input, [role="dialog"]')) return;
    setChromeVisible((visible) => !visible);
  };

  return (
    <div
      className="bunkobon-scope"
      style={{
        position: 'relative',
        height: '100%',
        background: theme.bg,
        color: theme.fg,
        overflow: 'hidden',
        transition: 'background 200ms ease, color 200ms ease',
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: 2,
          background: withAlpha(theme.fg, 0.1),
          zIndex: 8,
        }}
      >
        <div
          style={{
            width: `${Math.round((state === 'ready' ? chapterProgress : progressPercent) * 100)}%`,
            height: '100%',
            background: theme.accent,
            transition: 'width 120ms linear',
          }}
        />
      </div>

      <ReaderTopBar
        theme={theme}
        chromeVisible={effectiveChrome}
        novelKey={key}
        title={novel?.title ?? 'Novel'}
        subtitle={
          position > 0
            ? `Chapter ${position} of ${chapters.length}${
                state === 'ready' && chapterProgress > 0 ? ` · ${Math.round(chapterProgress * 100)}%` : ''
              }`
            : sourceMeta.short
        }
        settingsOpen={settingsOpen}
        onToggleSettings={() => setSettingsOpen((open) => !open)}
        onOpenDrawer={() => {
          setSettingsOpen(false);
          setDrawer(true);
        }}
      />

      {awayFromLeftOff && savedProgress && leftOffRef && (
        <button
          type="button"
          className="bare-button"
          aria-label={`Return to where you left off: ${
            leftOffRef.n || savedProgress.chapterN ? `Chapter ${leftOffRef.n || savedProgress.chapterN} at ` : ''
          }${leftOffPercent}%`}
          onClick={() => goTo(leftOffRef, savedProgress.percent)}
          style={{
            position: 'absolute',
            top: 'calc(62px + env(safe-area-inset-top, 0px))',
            left: 0,
            right: 0,
            zIndex: 7,
            minHeight: 38,
            padding: '0 16px',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            background: theme.surface,
            borderBottom: `1px solid ${theme.border}`,
            color: theme.fg,
            fontFamily: Fonts.body,
            fontSize: 12,
            textAlign: 'left',
            transform: effectiveChrome ? 'translateY(0)' : 'translateY(-115%)',
            opacity: effectiveChrome ? 1 : 0,
            transition: 'transform 220ms ease, opacity 200ms ease',
            pointerEvents: effectiveChrome ? 'auto' : 'none',
          }}
        >
          <Icon name="bookmark" size={15} color={theme.accent} />
          <span style={{ fontWeight: 700, color: theme.accent, whiteSpace: 'nowrap' }}>LEFT OFF</span>
          <span className="ellipsis" style={{ flex: 1, minWidth: 0, color: theme.muted }}>
            {(leftOffRef.n || savedProgress.chapterN) ? `Ch. ${leftOffRef.n || savedProgress.chapterN} · ` : ''}
            {leftOffPercent}%
          </span>
          <span style={{ fontWeight: 700, color: theme.accent, whiteSpace: 'nowrap' }}>Resume</span>
          <Icon name="chevron_right" size={16} color={theme.accent} />
        </button>
      )}

      <div
        ref={scrollRef}
        onScroll={onScroll}
        onClick={handleProseTap}
        style={{
          position: 'absolute',
          inset: 0,
          paddingTop: `calc(${awayFromLeftOff ? 106 : 76}px + env(safe-area-inset-top, 0px))`,
          paddingBottom: 96,
          overflowY: 'auto',
          overflowX: 'hidden',
        }}
      >
        <div style={{ maxWidth: isTablet ? 680 : undefined, margin: '0 auto', padding: '0 22px' }}>
          {state === 'loading' && (
            <div style={{ paddingTop: 36, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {Array.from({ length: 7 }, (_, i) => (
                <div
                  key={i}
                  style={{
                    height: i === 0 ? 24 : 15,
                    width: i === 0 ? '68%' : `${88 - (i % 3) * 8}%`,
                    borderRadius: 2,
                    background: withAlpha(theme.fg, 0.08),
                  }}
                />
              ))}
            </div>
          )}

          {state === 'error' && (
            <div style={{ paddingTop: 44, textAlign: 'center' }}>
              <div style={{ fontFamily: Fonts.display, fontSize: 23, fontWeight: 700 }}>This chapter did not open</div>
              <div style={{ marginTop: 8, fontSize: 13, color: theme.muted, lineHeight: 1.55 }}>{error}</div>
              <div style={{ marginTop: 18, display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="bare-button"
                  onClick={() => setAttempt((n) => n + 1)}
                  style={{
                    minHeight: 42,
                    padding: '0 16px',
                    borderRadius: 3,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: theme.accent,
                    color: theme.accentInk,
                    fontFamily: Fonts.body,
                    fontWeight: 700,
                    fontSize: 13,
                  }}
                >
                  Try again
                </button>
                {novel && externalChapterUrl(novel, chapterId) && (
                  <a
                    href={externalChapterUrl(novel, chapterId)}
                    target="_blank"
                    rel="noreferrer"
                    className="bare-button"
                    style={{
                      minHeight: 42,
                      padding: '0 16px',
                      borderRadius: 3,
                      background: theme.surface,
                      border: `1px solid ${theme.border}`,
                      color: theme.fg,
                      fontFamily: Fonts.body,
                      fontWeight: 700,
                      fontSize: 13,
                      textDecoration: 'none',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <Icon name="open_in_new" size={16} color={theme.fg} />
                    Open on {sourceMeta.short}
                  </a>
                )}
              </div>
            </div>
          )}

          {state === 'ready' && chapter && (
            <>
              <div style={{ padding: '22px 0 18px', borderBottom: `1px solid ${theme.border}` }}>
                <div
                  style={{
                    fontFamily: Fonts.body,
                    fontWeight: 700,
                    fontSize: 11,
                    letterSpacing: 1.2,
                    fontVariantNumeric: 'tabular-nums',
                    color: theme.accent,
                    textTransform: 'uppercase',
                  }}
                >
                  {currentRef?.n || chapter.n
                    ? `Chapter ${String(currentRef?.n || chapter.n).padStart(2, '0')}`
                    : sourceMeta.short}
                </div>
                <h1
                  style={{
                    margin: '6px 0 0',
                    fontFamily: Fonts.display,
                    fontSize: isTablet ? 32 : 26,
                    lineHeight: 1.12,
                    fontWeight: 700,
                    color: theme.fg,
                  }}
                >
                  {chapterDisplayTitle(chapter.title || currentRef?.title || '', currentRef?.n || chapter.n) ||
                    (currentRef?.n || chapter.n
                      ? `Chapter ${currentRef?.n || chapter.n}`
                      : position > 0
                        ? `Chapter ${position}`
                        : 'Chapter')}
                </h1>
              </div>

              <div style={{ height: 22 }} />

              <NovelChapterProse
                paragraphs={chapter.paragraphs}
                proseFont={proseFont}
                size={size}
                leading={leading}
                color={theme.fg}
              />

              <div
                style={{
                  marginTop: 32,
                  paddingTop: 20,
                  borderTop: `1px solid ${theme.border}`,
                  display: 'flex',
                  gap: 10,
                }}
              >
                <button
                  type="button"
                  className="bare-button"
                  disabled={!prev}
                  onClick={() => goTo(prev)}
                  style={{
                    flex: 1,
                    minHeight: 46,
                    borderRadius: 3,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    background: theme.surface,
                    border: `1px solid ${theme.border}`,
                    color: theme.fg,
                    fontFamily: Fonts.body,
                    fontWeight: 700,
                    fontSize: 13,
                    opacity: prev ? 1 : 0.35,
                  }}
                >
                  <Icon name="chevron_left" size={18} color={theme.fg} />
                  Previous
                </button>
                <button
                  type="button"
                  className="bare-button"
                  disabled={!next}
                  onClick={() => goTo(next)}
                  style={{
                    flex: 1,
                    minHeight: 46,
                    borderRadius: 3,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    background: theme.accent,
                    color: theme.accentInk,
                    fontFamily: Fonts.body,
                    fontWeight: 700,
                    fontSize: 13,
                    opacity: next ? 1 : 0.35,
                  }}
                >
                  Next chapter
                  <Icon name="chevron_right" size={18} color={theme.accentInk} />
                </button>
              </div>

              {!next && chapters.length > 0 && (
                <div style={{ marginTop: 14, textAlign: 'center', fontSize: 12, color: theme.muted, lineHeight: 1.5 }}>
                  You have reached the latest chapter. {sourceMeta.short} updates this story as new chapters arrive.
                </div>
              )}

              <div
                style={{
                  marginTop: 24,
                  padding: '12px 13px',
                  borderRadius: 3,
                  background: theme.surface,
                  border: `1px solid ${theme.border}`,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                {novel && (
                  <NovelCover
                    novel={novel}
                    width={40}
                    radius={2}
                    onOpen={() => navigate(`/novels/detail?key=${encodeURIComponent(key)}`)}
                  />
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 10.5, letterSpacing: 0.8, textTransform: 'uppercase', color: theme.muted }}>
                    Reading
                  </div>
                  <div className="ellipsis" style={{ fontSize: 13.5, fontWeight: 600, color: theme.fg }}>
                    {novel?.title}
                  </div>
                </div>
                <div style={{ fontFamily: Fonts.body, fontWeight: 700, fontSize: 12, fontVariantNumeric: 'tabular-nums', color: theme.accent }}>
                  {Math.round(progressPercent * 100)}%
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {(state === 'ready' || (state === 'error' && chapters.length > 0)) && (
        <ReaderBottomDock
          theme={theme}
          chromeVisible={effectiveChrome}
          hasPrev={Boolean(prev)}
          hasNext={Boolean(next)}
          position={position}
          totalCount={chapters.length}
          onPrev={() => goTo(prev)}
          onNext={() => goTo(next)}
          onOpenDrawer={() => setDrawer(true)}
        />
      )}

      {settingsOpen && (
        <ReaderSettingsSheet
          theme={theme}
          themeId={themeId}
          fontId={fontId}
          size={size}
          leading={leading}
          isTablet={isTablet}
          onSelectTheme={updateTheme}
          onSelectFont={updateFont}
          onChangeSize={updateSize}
          onSelectLeading={updateLeading}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {drawer && (
        <ReaderChapterDrawer
          theme={theme}
          chapters={chapters}
          filteredChapters={filteredChapters}
          totalCount={chapters.length}
          chapterId={chapterId}
          leftOff={
            savedProgress && leftOffRef
              ? {
                  chapterId: leftOffRef.id,
                  chapterN: leftOffRef.n || savedProgress.chapterN,
                  percent: leftOffPercent,
                }
              : undefined
          }
          onResumeLeftOff={
            awayFromLeftOff && savedProgress && leftOffRef
              ? () => goTo(leftOffRef, savedProgress.percent)
              : undefined
          }
          filter={filter}
          descending={drawerDescending}
          isTablet={isTablet}
          onChangeFilter={setFilter}
          onToggleOrder={() => setDrawerDescending((d) => !d)}
          onSelectChapter={goTo}
          onClose={() => setDrawer(false)}
        />
      )}
    </div>
  );
}

const NovelChapterProse = memo(function NovelChapterProse({
  paragraphs,
  proseFont,
  size,
  leading,
  color,
}: {
  paragraphs: string[];
  proseFont: string;
  size: number;
  leading: number;
  color: string;
}) {
  return (
    <article>
      {paragraphs.map((paragraph, i) => (
        <p
          key={i}
          style={{
            margin: '0 0 1.05em',
            fontFamily: proseFont,
            fontSize: size,
            lineHeight: leading,
            color,
            letterSpacing: 0.08,
          }}
        >
          {paragraph}
        </p>
      ))}
    </article>
  );
});
