import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { Logger } from '../../core/system/logger';
import { Prefs } from '../../core/system/prefs';
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppTypography, Fonts } from '../../core/theme/typography';
import { useSource } from '../../core/utils/liveSource';
import { Icon } from '../../shared/widgets/Icon';
import { getNovel } from './novelSources';
import {
  loadChapterIndex,
  loadChapterText,
  novelErrorMessage,
  novelFromShelf,
  saveNovelProgress,
  saveNovelToLibrary,
  watchNovelLibrary,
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
  return raw === 'sepia' || raw === 'slate' || raw === 'paper' ? raw : 'midnight';
}

function storedFont(): ReaderFontId {
  return Prefs.getString(FONT_KEY) === 'serif' ? 'serif' : 'sans';
}

function storedLeading(): number {
  const raw = Number(Prefs.getString(LEADING_KEY));
  return READER_LEADINGS.some((item) => Math.abs(item.value - raw) < 0.05) ? raw : 1.78;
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

  const shelf = useSource(() => watchNovelLibrary(), [], []);
  const shelfItem = shelf.find((item) => item.key === key) ?? null;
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
      .catch((e) => {
        if (!alive) return;
        if (chapterId.startsWith('fwn:')) {
          const rest = chapterId.slice(4);
          const slug = rest.slice(0, rest.indexOf(':'));
          const parts = splitNovelKey(key);
          if (slug && parts) {
            setNovel({
              key,
              source: parts.source,
              sourceId: parts.sourceId,
              slug,
              title: slug.replace(/-/g, ' '),
              author: '',
              coverUrl: '',
              synopsis: '',
              genres: [],
              status: '',
              chapterCount: 0,
              updatedAt: 0,
              url: '',
            });
            return;
          }
        }
        setError(novelErrorMessage(e));
        setState('error');
      });
    return () => {
      alive = false;
    };
  }, [key, seeded, shelfItem, chapterId]);

  useEffect(() => {
    if (!novel) return;
    let alive = true;
    loadChapterIndex(novel)
      .then((rows) => {
        if (alive) setChapters(rows);
      })
      .catch((e) => Logger.w(`[novels] reader index failed: ${String(e)}`));
    return () => {
      alive = false;
    };
  }, [novel]);

  const index = useMemo(() => chapters.findIndex((item) => item.id === chapterId), [chapters, chapterId]);
  const currentRef = index >= 0 ? chapters[index] : null;
  const prev = index > 0 ? chapters[index - 1] : null;
  const next = index >= 0 && index < chapters.length - 1 ? chapters[index + 1] : null;
  const position = index >= 0 ? index + 1 : 0;

  useEffect(() => {
    if (!novel || !chapterId) return;
    let alive = true;
    setState('loading');
    setError(null);
    const ref: NovelChapterRef = currentRef ?? {
      id: chapterId,
      n: routeState?.chapterN || chapterNumberFromId(chapterId),
      title: routeState?.chapterTitle || '',
    };
    loadChapterText(novel, ref)
      .then((loaded) => {
        if (!alive) return;
        setChapter(loaded);
        setState('ready');
        percentRef.current = 0;
        window.requestAnimationFrame(() => scrollRef.current?.scrollTo({ top: 0 }));
      })
      .catch((e) => {
        if (!alive) return;
        setChapter(null);
        setError(novelErrorMessage(e));
        setState('error');
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [novel, chapterId, attempt]);

  // Reading a story puts it on the shelf, so coming back is one tap.
  useEffect(() => {
    if (!novel || onShelf || !userName) return;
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
    persistProgress(percentRef.current, chapter);
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
      persistProgress(percentRef.current, chapter);
    };
  }, [state, chapter, persistProgress]);

  const onScroll = () => {
    const node = scrollRef.current;
    if (!node || !chapter) return;
    const scrollable = node.scrollHeight - node.clientHeight;
    percentRef.current = scrollable > 24 ? Math.min(1, Math.max(0, node.scrollTop / scrollable)) : 1;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => persistProgress(percentRef.current, chapter), 1400);
  };

  const goTo = useCallback(
    (target: NovelChapterRef | null) => {
      if (!target) return;
      const nextRoute = novelReaderLink(key, target.id, {
        novel: novel ?? undefined,
        chapterN: target.n,
        chapterTitle: target.title,
      });
      void navigate(nextRoute.to, { replace: true, ...(nextRoute.state ? { state: nextRoute.state } : {}) });
      setDrawer(false);
      setSettingsOpen(false);
      setFilter('');
    },
    [navigate, key, novel],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (drawer || settingsOpen) {
        if (event.key === 'Escape') {
          setDrawer(false);
          setSettingsOpen(false);
        }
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

  const filteredChapters = useMemo(() => {
    const base = drawerDescending ? [...chapters].reverse() : chapters;
    const needle = filter.trim().toLowerCase();
    if (!needle) return base;
    return base.filter((item) => item.title.toLowerCase().includes(needle) || String(item.n) === needle);
  }, [chapters, filter, drawerDescending]);

  const theme = READER_THEMES[themeId];
  const proseFont = fontId === 'serif' ? `'Georgia', 'Cambria', 'Times New Roman', serif` : Fonts.reading;
  const sourceMeta = novel ? NOVEL_SOURCES[novel.source] : NOVEL_SOURCES.ddl;
  const progressPercent = chapters.length > 0 && position > 0 ? position / chapters.length : 0;

  const handleProseTap = (event: React.MouseEvent) => {
    const sel = window.getSelection?.()?.toString() ?? '';
    if (sel.length > 0) return;
    const target = event.target as HTMLElement;
    if (target.closest('button, a, input, [role="dialog"]')) return;
    setChromeVisible((visible) => !visible);
  };

  return (
    <div style={{ position: 'relative', height: '100%', background: theme.bg, color: theme.fg, overflow: 'hidden', transition: 'background 220ms ease, color 220ms ease' }}>
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: 3,
          background: withAlpha(theme.fg, 0.08),
          zIndex: 8,
        }}
      >
        <div
          style={{
            width: `${Math.round(progressPercent * 100)}%`,
            height: '100%',
            background: theme.accent,
            transition: 'width 240ms ease',
          }}
        />
      </div>

      <ReaderTopBar
        theme={theme}
        chromeVisible={chromeVisible}
        novelKey={key}
        title={novel?.title ?? 'Novel'}
        subtitle={position > 0 ? `Chapter ${position} of ${chapters.length}` : sourceMeta.short}
        settingsOpen={settingsOpen}
        onToggleSettings={() => setSettingsOpen((open) => !open)}
        onOpenDrawer={() => {
          setSettingsOpen(false);
          setDrawer(true);
        }}
      />

      <div
        ref={scrollRef}
        onScroll={onScroll}
        onClick={handleProseTap}
        style={{
          position: 'absolute',
          inset: 0,
          paddingTop: 'calc(76px + env(safe-area-inset-top, 0px))',
          paddingBottom: 92,
          overflowY: 'auto',
          overflowX: 'hidden',
        }}
      >
        <div style={{ maxWidth: isTablet ? 700 : '64ch', margin: '0 auto', padding: '0 22px' }}>
          {state === 'loading' && (
            <div style={{ paddingTop: 42, display: 'flex', flexDirection: 'column', gap: 13 }}>
              {Array.from({ length: 8 }, (_, i) => (
                <div
                  key={i}
                  style={{
                    height: i === 0 ? 28 : 14,
                    width: i === 0 ? '64%' : `${88 - (i % 3) * 9}%`,
                    borderRadius: 7,
                    background: withAlpha(theme.fg, 0.08),
                  }}
                />
              ))}
            </div>
          )}

          {state === 'error' && (
            <div style={{ paddingTop: 52, textAlign: 'center' }}>
              <div style={{ fontFamily: Fonts.display, fontSize: 24, fontWeight: 700 }}>This chapter did not open</div>
              <div style={{ marginTop: 8, fontSize: 13, color: theme.muted, lineHeight: 1.55 }}>{error}</div>
              <div style={{ marginTop: 20, display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="bare-button"
                  onClick={() => setAttempt((n) => n + 1)}
                  style={{
                    minHeight: 44,
                    padding: '0 18px',
                    borderRadius: 22,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: withAlpha(theme.accent, 0.18),
                    border: `1px solid ${withAlpha(theme.accent, 0.5)}`,
                    ...AppTypography.outfitBold,
                    color: theme.fg,
                    fontSize: 13,
                  }}
                >
                  Try again
                </button>
                {novel && (
                  <a
                    href={`${novel.url}${novel.source === 'wn' ? `/${chapterId}` : ''}`}
                    target="_blank"
                    rel="noreferrer"
                    className="bare-button"
                    style={{
                      minHeight: 44,
                      padding: '0 18px',
                      borderRadius: 22,
                      background: withAlpha(theme.fg, 0.06),
                      border: `1px solid ${theme.border}`,
                      ...AppTypography.outfitBold,
                      color: theme.fg,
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
              <div style={{ padding: '26px 0 8px', textAlign: 'center' }}>
                <div
                  style={{
                    ...AppTypography.outfitBold,
                    fontSize: 10.5,
                    letterSpacing: 2,
                    color: theme.accent,
                    textTransform: 'uppercase',
                  }}
                >
                  {currentRef?.n || chapter.n ? `Chapter ${currentRef?.n || chapter.n}` : sourceMeta.short}
                </div>
                <div
                  style={{
                    marginTop: 10,
                    fontFamily: Fonts.display,
                    fontSize: isTablet ? 33 : 27,
                    lineHeight: 1.15,
                    fontWeight: 700,
                    color: theme.fg,
                  }}
                >
                  {chapterDisplayTitle(chapter.title || currentRef?.title || '', currentRef?.n || chapter.n) ||
                    `Chapter ${position}`}
                </div>
                <div style={{ marginTop: 18, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>
                  <span style={{ width: 34, height: 1, background: theme.border }} />
                  <span style={{ fontSize: 10, color: withAlpha(theme.accent, 0.8) }}>✦</span>
                  <span style={{ width: 34, height: 1, background: theme.border }} />
                </div>
              </div>

              <div style={{ height: 18 }} />

              <article>
                {chapter.paragraphs.map((paragraph, i) => (
                  <p
                    key={i}
                    style={{
                      margin: '0 0 1.08em',
                      fontFamily: proseFont,
                      fontSize: size,
                      lineHeight: leading,
                      color: withAlpha(theme.fg, 0.92),
                      letterSpacing: fontId === 'serif' ? 0.12 : 0.08,
                    }}
                  >
                    {paragraph}
                  </p>
                ))}
              </article>

              <div
                style={{
                  marginTop: 34,
                  paddingTop: 22,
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
                    minHeight: 50,
                    borderRadius: 16,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    background: withAlpha(theme.fg, 0.06),
                    border: `1px solid ${theme.border}`,
                    ...AppTypography.outfitBold,
                    color: theme.fg,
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
                    minHeight: 50,
                    borderRadius: 16,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    background: `linear-gradient(135deg, ${theme.accent}, ${withAlpha(theme.accent, 0.82)})`,
                    ...AppTypography.outfitBold,
                    color: themeId === 'sepia' || themeId === 'paper' ? '#FFFFFF' : AppColors.inkDeep,
                    fontSize: 13,
                    opacity: next ? 1 : 0.35,
                  }}
                >
                  Next chapter
                  <Icon
                    name="chevron_right"
                    size={18}
                    color={themeId === 'sepia' || themeId === 'paper' ? '#FFFFFF' : AppColors.inkDeep}
                  />
                </button>
              </div>

              {!next && chapters.length > 0 && (
                <div style={{ marginTop: 16, textAlign: 'center', fontSize: 12, color: theme.muted, lineHeight: 1.5 }}>
                  You have reached the latest chapter. {sourceMeta.short} updates this story as new chapters arrive.
                </div>
              )}

              <div
                style={{
                  marginTop: 26,
                  padding: '12px 14px',
                  borderRadius: 16,
                  background: withAlpha(theme.fg, 0.04),
                  border: `1px solid ${theme.border}`,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                {novel && (
                  <NovelCover
                    novel={novel}
                    width={42}
                    radius={8}
                    onOpen={() => navigate(`/novels/detail?key=${encodeURIComponent(key)}`)}
                  />
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 10.5, letterSpacing: 1, textTransform: 'uppercase', color: theme.muted }}>
                    Reading
                  </div>
                  <div className="ellipsis" style={{ fontSize: 13.5, fontWeight: 600, color: theme.fg }}>
                    {novel?.title}
                  </div>
                </div>
                <div style={{ ...AppTypography.outfitBold, fontSize: 12, color: theme.accent }}>
                  {Math.round(progressPercent * 100)}%
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {state === 'ready' && (
        <ReaderBottomDock
          theme={theme}
          chromeVisible={chromeVisible}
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
