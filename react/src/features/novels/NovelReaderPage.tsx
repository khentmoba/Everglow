import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { Logger } from '../../core/system/logger';
import { Prefs } from '../../core/system/prefs';
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { lineHeight } from '../../core/theme/paint';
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
import { NOVEL_SOURCES, NovelColors, chapterDisplayTitle, chapterNumberFromId, novelReaderLink, parseChapterNumber, splitNovelKey, type NovelChapter, type NovelChapterRef, type NovelReaderRouteState, type NovelSummary } from './novelTypes';
import { NovelBackButton, NovelCover } from './NovelUi';

const SIZE_KEY = 'novel_reader_size';
const SIZES = [16, 17.5, 19, 21];

function storedSize(): number {
  const raw = Number(Prefs.getString(SIZE_KEY));
  return SIZES.includes(raw) ? raw : 17.5;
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
  const [drawer, setDrawer] = useState(false);
  const [filter, setFilter] = useState('');
  const [size, setSize] = useState(storedSize);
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
      setFilter('');
    },
    [navigate, key, novel],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (drawer) return;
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
  }, [drawer, goTo, prev, next]);

  const cycleSize = () => {
    const at = SIZES.indexOf(size);
    const nextSize = SIZES[(at + 1) % SIZES.length];
    setSize(nextSize);
    Prefs.set(SIZE_KEY, String(nextSize));
  };

  const filteredChapters = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return chapters;
    return chapters.filter((item) => item.title.toLowerCase().includes(needle) || String(item.n) === needle);
  }, [chapters, filter]);

  const sourceMeta = novel ? NOVEL_SOURCES[novel.source] : NOVEL_SOURCES.ddl;
  const progressPercent = chapters.length > 0 && position > 0 ? position / chapters.length : 0;

  return (
    <div style={{ position: 'relative', height: '100%', background: NovelColors.ground, color: AppColors.petalWhite, overflow: 'hidden' }}>
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: 3,
          background: withAlpha(AppColors.petalWhite, 0.08),
          zIndex: 6,
        }}
      >
        <div style={{ width: `${Math.round(progressPercent * 100)}%`, height: '100%', background: NovelColors.gold }} />
      </div>

      <div
        style={{
          position: 'absolute',
          top: 3,
          left: 0,
          right: 0,
          zIndex: 5,
          padding: '10px 14px',
          paddingTop: 'calc(10px + env(safe-area-inset-top, 0px))',
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          background: withAlpha(NovelColors.ground, 0.86),
          backdropFilter: 'blur(14px)',
          borderBottom: `1px solid ${NovelColors.hairline}`,
        }}
      >
        <NovelBackButton to={`/novels/detail?key=${encodeURIComponent(key)}`} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontFamily: Fonts.display,
              fontSize: 15.5,
              fontWeight: 700,
              color: AppColors.petalWhite,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {novel?.title ?? 'Novel'}
          </div>
          <div style={{ fontSize: 10.5, color: NovelColors.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {position > 0 ? `Chapter ${position} of ${chapters.length}` : sourceMeta.short}
          </div>
        </div>
        <button
          type="button"
          className="bare-button"
          aria-label="Text size"
          onClick={cycleSize}
          style={{
            minWidth: 40,
            height: 40,
            borderRadius: 20,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 1,
            background: withAlpha(AppColors.petalWhite, 0.06),
            border: `1px solid ${NovelColors.hairline}`,
          }}
        >
          <span style={{ fontFamily: Fonts.display, fontSize: 15, fontWeight: 700, color: AppColors.petalWhite }}>A</span>
          <span style={{ fontFamily: Fonts.display, fontSize: 11, fontWeight: 700, color: NovelColors.muted }}>A</span>
        </button>
        <button
          type="button"
          className="bare-button"
          aria-label="Chapters"
          onClick={() => setDrawer(true)}
          style={{
            width: 40,
            height: 40,
            borderRadius: 20,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: withAlpha(AppColors.petalWhite, 0.06),
            border: `1px solid ${NovelColors.hairline}`,
          }}
        >
          <Icon name="list" size={20} color={AppColors.petalWhite} />
        </button>
      </div>

      <div
        ref={scrollRef}
        onScroll={onScroll}
        style={{
          position: 'absolute',
          inset: 0,
          paddingTop: 'calc(76px + env(safe-area-inset-top, 0px))',
          paddingBottom: 40,
          overflowY: 'auto',
          overflowX: 'hidden',
        }}
      >
        <div style={{ maxWidth: isTablet ? 700 : undefined, margin: '0 auto', padding: '0 22px' }}>
          {state === 'loading' && (
            <div style={{ paddingTop: 40, display: 'flex', flexDirection: 'column', gap: 12 }}>
              {Array.from({ length: 7 }, (_, i) => (
                <div
                  key={i}
                  style={{
                    height: i === 0 ? 26 : 15,
                    width: i === 0 ? '70%' : `${86 - (i % 3) * 8}%`,
                    borderRadius: 8,
                    background: withAlpha(AppColors.petalWhite, 0.05),
                  }}
                />
              ))}
            </div>
          )}

          {state === 'error' && (
            <div style={{ paddingTop: 46, textAlign: 'center' }}>
              <div style={{ fontFamily: Fonts.display, fontSize: 23, fontWeight: 700 }}>This chapter did not open</div>
              <div style={{ marginTop: 8, fontSize: 13, color: NovelColors.muted, lineHeight: 1.55 }}>{error}</div>
              <div style={{ marginTop: 18, display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="bare-button"
                  onClick={() => setAttempt((n) => n + 1)}
                  style={{
                    minHeight: 44,
                    padding: '0 18px',
                    borderRadius: 22,
                    background: withAlpha(NovelColors.gold, 0.16),
                    border: `1px solid ${withAlpha(NovelColors.gold, 0.45)}`,
                    color: AppColors.petalWhite,
                    ...AppTypography.outfitBold,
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
                      background: withAlpha(AppColors.petalWhite, 0.06),
                      border: `1px solid ${NovelColors.hairline}`,
                      color: AppColors.petalWhite,
                      ...AppTypography.outfitBold,
                      fontSize: 13,
                      textDecoration: 'none',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <Icon name="open_in_new" size={16} color={AppColors.petalWhite} />
                    Open on {sourceMeta.short}
                  </a>
                )}
              </div>
            </div>
          )}

          {state === 'ready' && chapter && (
            <>
              <div style={{ padding: '26px 0 6px' }}>
                <div style={{ ...AppTypography.outfitBold, fontSize: 10.5, letterSpacing: 1.6, color: NovelColors.gold }}>
                  {currentRef?.n || chapter.n ? `CHAPTER ${currentRef?.n || chapter.n}` : sourceMeta.short.toUpperCase()}
                </div>
                <div
                  style={{
                    marginTop: 8,
                    fontFamily: Fonts.display,
                    fontSize: isTablet ? 30 : 25,
                    lineHeight: 1.15,
                    fontWeight: 700,
                    color: AppColors.petalWhite,
                  }}
                >
                  {chapterDisplayTitle(chapter.title || currentRef?.title || '', currentRef?.n || chapter.n) ||
                    `Chapter ${position}`}
                </div>
              </div>
              <div style={{ height: 14 }} />
              {chapter.paragraphs.map((paragraph, i) => (
                <p
                  key={i}
                  style={{
                    margin: '0 0 18px',
                    fontFamily: Fonts.reading,
                    fontSize: size,
                    lineHeight: 1.75,
                    color: withAlpha(AppColors.petalWhite, 0.9),
                    letterSpacing: 0.1,
                  }}
                >
                  {paragraph}
                </p>
              ))}

              <div style={{ marginTop: 26, display: 'flex', gap: 10 }}>
                <button
                  type="button"
                  className="bare-button"
                  disabled={!prev}
                  onClick={() => goTo(prev)}
                  style={{
                    flex: 1,
                    minHeight: 50,
                    borderRadius: 15,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    background: withAlpha(AppColors.petalWhite, 0.05),
                    border: `1px solid ${NovelColors.hairline}`,
                    color: AppColors.petalWhite,
                    ...AppTypography.outfitBold,
                    fontSize: 13,
                    opacity: prev ? 1 : 0.35,
                  }}
                >
                  <Icon name="chevron_left" size={18} color={AppColors.petalWhite} />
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
                    borderRadius: 15,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    background: withAlpha(NovelColors.gold, 0.88),
                    color: AppColors.inkDeep,
                    ...AppTypography.outfitBold,
                    fontSize: 13,
                    opacity: next ? 1 : 0.35,
                  }}
                >
                  Next chapter
                  <Icon name="chevron_right" size={18} color={AppColors.inkDeep} />
                </button>
              </div>

              {!next && chapters.length > 0 && (
                <div style={{ marginTop: 16, textAlign: 'center', fontSize: 12, color: NovelColors.muted, lineHeight: 1.5 }}>
                  You have reached the latest chapter. {sourceMeta.short} updates this story as new chapters arrive.
                </div>
              )}

              <div style={{ marginTop: 28, display: 'flex', alignItems: 'center', gap: 12, paddingTop: 16, borderTop: `1px solid ${withAlpha(AppColors.petalWhite, 0.07)}` }}>
                {novel && <NovelCover novel={novel} width={42} radius={8} onOpen={() => navigate(`/novels/detail?key=${encodeURIComponent(key)}`)} />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, color: NovelColors.muted }}>Reading</div>
                  <div style={{ fontSize: 13.5, color: AppColors.petalWhite, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {novel?.title}
                  </div>
                </div>
                <div style={{ fontSize: 11.5, color: NovelColors.muted }}>
                  {Math.round(progressPercent * 100)}%
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {drawer && (
        <div
          role="dialog"
          aria-label="Chapter list"
          style={{ position: 'absolute', inset: 0, zIndex: 20, background: withAlpha(AppColors.inkDeep, 0.55) }}
          onClick={() => setDrawer(false)}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              bottom: 0,
              maxHeight: '82%',
              borderTopLeftRadius: 22,
              borderTopRightRadius: 22,
              background: AppColors.inkDeep,
              borderTop: `1px solid ${NovelColors.hairline}`,
              display: 'flex',
              flexDirection: 'column',
              paddingBottom: 'env(safe-area-inset-bottom, 0px)',
            }}
          >
            <div style={{ padding: '14px 18px 8px', display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ flex: 1, fontFamily: Fonts.display, fontSize: 20, fontWeight: 700 }}>Chapters</div>
              <span style={{ fontSize: 11.5, color: NovelColors.muted }}>{chapters.length}</span>
              <button type="button" className="bare-button" aria-label="Close chapters" onClick={() => setDrawer(false)}>
                <Icon name="close" size={20} color={AppColors.petalWhite} />
              </button>
            </div>
            <div style={{ padding: '0 18px 10px' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  height: 42,
                  padding: '0 12px',
                  borderRadius: 12,
                  background: withAlpha(AppColors.petalWhite, 0.05),
                  border: `1px solid ${NovelColors.hairline}`,
                }}
              >
                <Icon name="search" size={16} color={NovelColors.muted} />
                <input
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder="Find a chapter"
                  aria-label="Find a chapter"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    background: 'transparent',
                    border: 'none',
                    outline: 'none',
                    color: AppColors.petalWhite,
                    fontFamily: Fonts.body,
                    fontSize: 13,
                  }}
                />
              </div>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: '0 18px 18px' }}>
              {filteredChapters.slice(0, 400).map((item) => {
                const current = item.id === chapterId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="bare-button"
                    onClick={() => goTo(item)}
                    style={{
                      width: '100%',
                      minHeight: 46,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '8px 2px',
                      borderBottom: `1px solid ${withAlpha(AppColors.petalWhite, 0.05)}`,
                      textAlign: 'left',
                    }}
                  >
                    <span style={{ width: 32, textAlign: 'right', fontSize: 11, color: current ? NovelColors.gold : NovelColors.muted }}>
                      {item.n || '·'}
                    </span>
                    <span
                      style={{
                        flex: 1,
                        minWidth: 0,
                        fontSize: 13,
                        lineHeight: lineHeight(13, 1.35),
                        color: current ? NovelColors.gold : AppColors.petalWhite,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {item.title}
                    </span>
                  </button>
                );
              })}
              {filteredChapters.length === 0 && (
                <div style={{ padding: '18px 0', fontSize: 12.5, color: NovelColors.muted }}>No chapter matches that.</div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
