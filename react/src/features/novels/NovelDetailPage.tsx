import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { Logger } from '../../core/system/logger';
import { useViewport } from '../../core/system/viewport';
import { withAlpha } from '../../core/theme/colors';
import { lineHeight } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { useSource } from '../../core/utils/liveSource';
import { Icon } from '../../shared/widgets/Icon';
import { getNovel } from './novelSources';
import {
  loadChapterIndex,
  novelErrorMessage,
  novelFromShelf,
  progressForNovel,
  removeNovelFromLibrary,
  saveNovelToLibrary,
  watchNovelLibrary,
  watchNovelProgress,
} from './novelsService';
import {
  NOVEL_SOURCES,
  NovelColors,
  chapterDisplayTitle,
  novelReaderLink,
  type NovelChapterRef,
  type NovelSummary,
} from './novelTypes';
import { NovelBackButton, NovelCover, NovelSourceBadge } from './NovelUi';

const PAGE = 120;

export function NovelDetailPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const auth = useAuth();
  const [params] = useSearchParams();
  const { width } = useViewport();
  const isTablet = width >= 820;
  const userName = auth.currentUser ?? '';

  const key = params.get('key') ?? '';
  const seeded = (location.state as { novel?: NovelSummary } | null)?.novel ?? null;

  const [novel, setNovel] = useState<NovelSummary | null>(seeded);
  const [novelError, setNovelError] = useState<string | null>(null);
  const [chapters, setChapters] = useState<NovelChapterRef[]>([]);
  const [indexState, setIndexState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [indexError, setIndexError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(0);
  const [total, setTotal] = useState(0);
  const [visible, setVisible] = useState(PAGE);
  const [filter, setFilter] = useState('');
  const [descending, setDescending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showSynopsis, setShowSynopsis] = useState(false);
  const [indexAttempt, setIndexAttempt] = useState(0);

  const shelf = useSource(() => watchNovelLibrary(), [], []);
  const progress = useSource(() => watchNovelProgress(userName), [userName], []);
  const shelfItem = shelf.find((item) => item.key === key) ?? null;
  const saved = shelfItem != null;
  const savedProgress = progressForNovel(progress, key);
  const shelfSlugRef = useRef(shelfItem?.slug ?? '');
  shelfSlugRef.current = shelfItem?.slug ?? '';

  useEffect(() => {
    if (!seeded && shelfItem) {
      setNovel((prev) => prev ?? novelFromShelf(shelfItem));
      setNovelError(null);
    }
  }, [seeded, shelfItem]);

  useEffect(() => {
    if (!key) return;
    if (seeded?.synopsis) return;
    let alive = true;
    // Shelf entries only keep a cover and a title, so a story opened from the
    // shelf still needs its synopsis and genres from the source.
    getNovel(key, seeded?.slug || shelfSlugRef.current)
      .then((found) => {
        if (!alive) return;
        setNovel((prev) =>
          prev
            ? {
                ...prev,
                ...found,
                coverUrl: found.coverUrl || prev.coverUrl,
                author: found.author || prev.author,
                slug: found.slug || prev.slug,
                genres: found.genres.length > 0 ? found.genres : prev.genres,
                status: found.status || prev.status,
                chapterCount: found.chapterCount || prev.chapterCount,
                url: found.url || prev.url,
              }
            : found,
        );
      })
      .catch((e) => {
        if (alive && !seeded && !shelfSlugRef.current) setNovelError(novelErrorMessage(e));
      });
    return () => {
      alive = false;
    };
  }, [key, seeded]);

  const novelKeyId = novel?.key ?? '';
  useEffect(() => {
    if (!novel) return;
    let alive = true;
    setIndexState('loading');
    setIndexError(null);
    setLoaded(0);
    setTotal(0);
    loadChapterIndex(novel, (countLoaded, countTotal) => {
      if (!alive) return;
      setLoaded(countLoaded);
      setTotal(countTotal);
    })
      .then((rows) => {
        if (!alive) return;
        setChapters(rows);
        setIndexState('ready');
      })
      .catch((e) => {
        if (!alive) return;
        Logger.w(`[novels] chapter index failed: ${String(e)}`);
        setIndexError(novelErrorMessage(e));
        setIndexState('error');
      });
    return () => {
      alive = false;
    };
    // Key on novelKeyId so metadata enrichment doesn't restart a 60-page index fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [novelKeyId, indexAttempt]);

  const ordered = useMemo(() => (descending ? [...chapters].reverse() : chapters), [chapters, descending]);
  const indexedOrdered = useMemo(
    () => ordered.map((chapter) => ({ chapter, lowerTitle: chapter.title.toLowerCase(), numStr: String(chapter.n) })),
    [ordered],
  );
  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return ordered;
    const out: NovelChapterRef[] = [];
    for (const row of indexedOrdered) {
      if (row.lowerTitle.includes(needle) || row.numStr === needle) out.push(row.chapter);
    }
    return out;
  }, [ordered, indexedOrdered, filter]);

  const startChapter = (chapter: NovelChapterRef, resumePercent?: number) => {
    const target = novelReaderLink(key, chapter.id, {
      novel: novel ?? undefined,
      chapterN: chapter.n,
      chapterTitle: chapter.title,
      ...(typeof resumePercent === 'number' && resumePercent > 0 ? { percent: resumePercent } : {}),
    });
    void navigate(target.to, target.state ? { state: target.state } : undefined);
  };

  const primaryChapter: NovelChapterRef | undefined = useMemo(
    () =>
      savedProgress
        ? chapters.find((chapter) => chapter.id === savedProgress.chapterId) ??
          (savedProgress.chapterN > 0 ? chapters.find((chapter) => chapter.n === savedProgress.chapterN) : undefined) ?? {
            id: savedProgress.chapterId,
            n: savedProgress.chapterN,
            title: savedProgress.chapterTitle,
          }
        : chapters[0],
    [chapters, savedProgress],
  );

  const onSave = async () => {
    if (!novel || saving) return;
    setSaving(true);
    try {
      if (saved) await removeNovelFromLibrary(novel.key);
      else await saveNovelToLibrary(novel, userName);
    } finally {
      setSaving(false);
    }
  };

  const meta = novel ? NOVEL_SOURCES[novel.source] : NOVEL_SOURCES.ddl;

  return (
    <div
      className="bunkobon-scope"
      style={{
        position: 'relative',
        height: '100%',
        background: NovelColors.ground,
        color: NovelColors.ink,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}
    >
      <header
        style={{
          background: NovelColors.ground,
          borderBottom: `1px solid ${NovelColors.hairline}`,
        }}
      >
        <div
          style={{
            maxWidth: isTablet ? 960 : undefined,
            margin: '0 auto',
            padding: '12px 18px',
            paddingTop: 'calc(12px + env(safe-area-inset-top, 0px))',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <NovelBackButton />
          <div style={{ flex: 1 }} />
          {novel && (
            <button
              type="button"
              className="bare-button"
              aria-label={saved ? 'Remove from shelf' : 'Save to shelf'}
              onClick={() => void onSave()}
              disabled={saving}
              style={{
                minHeight: 38,
                padding: '0 14px',
                borderRadius: 3,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                background: saved ? NovelColors.persimmon : NovelColors.surface,
                border: `1px solid ${saved ? NovelColors.persimmon : NovelColors.hairlineStrong}`,
                color: saved ? NovelColors.persimmonInk : NovelColors.ink,
                fontFamily: Fonts.body,
                fontWeight: 700,
                fontSize: 12,
              }}
            >
              <Icon name={saved ? 'bookmark' : 'bookmark_border'} size={16} color={saved ? NovelColors.persimmonInk : NovelColors.ink} />
              {saved ? 'On shelf' : 'Save to shelf'}
            </button>
          )}
        </div>
      </header>

      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: 56 }}>
        {novelError && !novel && (
          <div style={{ maxWidth: isTablet ? 960 : undefined, margin: '20px auto', padding: '0 18px' }}>
            <div style={{ padding: 16, borderRadius: 3, background: NovelColors.surface, border: `1px solid ${withAlpha(NovelColors.error, 0.45)}` }}>
              <div style={{ fontFamily: Fonts.body, fontWeight: 700, fontSize: 13.5 }}>That story did not open.</div>
              <div style={{ marginTop: 4, fontSize: 12.5, color: NovelColors.muted }}>{novelError}</div>
            </div>
          </div>
        )}

        {novel && (
          <>
            <section
              style={{
                background: NovelColors.surface,
                borderBottom: `1px solid ${NovelColors.hairline}`,
              }}
            >
              <div style={{ maxWidth: isTablet ? 960 : undefined, margin: '0 auto', padding: isTablet ? '24px 20px 22px' : '18px 18px 18px' }}>
                <div style={{ display: 'flex', gap: isTablet ? 22 : 15, alignItems: 'flex-start' }}>
                  <NovelCover
                    novel={novel}
                    width={isTablet ? 148 : 108}
                    radius={3}
                    obiTone="persimmon"
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <NovelSourceBadge source={novel.source} />
                      {novel.status && (
                        <span
                          style={{
                            fontFamily: Fonts.body,
                            fontWeight: 600,
                            fontSize: 10.5,
                            letterSpacing: 0.6,
                            textTransform: 'uppercase',
                            color: NovelColors.muted,
                          }}
                        >
                          {novel.status}
                        </span>
                      )}
                    </div>
                    <h1
                      style={{
                        margin: '8px 0 0',
                        fontFamily: Fonts.display,
                        fontSize: isTablet ? 34 : 26,
                        lineHeight: 1.06,
                        fontWeight: 700,
                        color: NovelColors.ink,
                      }}
                    >
                      {novel.title}
                    </h1>
                    <div style={{ marginTop: 5, fontSize: 13, color: NovelColors.muted }}>
                      {novel.author ? `by ${novel.author}` : meta.label}
                    </div>
                    <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          padding: '3px 8px',
                          borderRadius: 2,
                          background: NovelColors.ground,
                          border: `1px solid ${NovelColors.hairline}`,
                          fontSize: 11,
                          fontVariantNumeric: 'tabular-nums',
                          color: NovelColors.ink,
                        }}
                      >
                        {chapters.length > 0
                          ? `${chapters.length.toLocaleString()} chapters`
                          : novel.chapterCount
                            ? `${novel.chapterCount.toLocaleString()} chapters`
                            : 'Chapter list'}
                      </span>
                      {novel.genres.slice(0, 3).map((genre) => (
                        <span
                          key={genre}
                          style={{
                            padding: '3px 8px',
                            borderRadius: 2,
                            background: NovelColors.ground,
                            border: `1px solid ${NovelColors.hairline}`,
                            fontSize: 11,
                            color: NovelColors.muted,
                          }}
                        >
                          {genre}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                <div style={{ marginTop: 16, display: 'flex', gap: 10 }}>
                  <button
                    type="button"
                    className="bare-button"
                    disabled={!primaryChapter}
                    onClick={() =>
                      primaryChapter &&
                      startChapter(
                        primaryChapter,
                        savedProgress && primaryChapter.id === savedProgress.chapterId
                          ? savedProgress.percent
                          : undefined,
                      )
                    }
                    style={{
                      flex: 1,
                      minHeight: 46,
                      borderRadius: 3,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                      background: NovelColors.persimmon,
                      color: NovelColors.persimmonInk,
                      fontFamily: Fonts.body,
                      fontWeight: 700,
                      fontSize: 14,
                      opacity: primaryChapter ? 1 : 0.45,
                    }}
                  >
                    <Icon name="menu_book" size={18} color={NovelColors.persimmonInk} />
                    {savedProgress ? `Continue chapter ${savedProgress.chapterN || ''}`.trim() : 'Start reading'}
                  </button>
                  {novel.url && (
                    <a
                      href={novel.url}
                      target="_blank"
                      rel="noreferrer"
                      className="bare-button"
                      style={{
                        minHeight: 46,
                        padding: '0 14px',
                        borderRadius: 3,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        background: NovelColors.ground,
                        border: `1px solid ${NovelColors.hairlineStrong}`,
                        color: NovelColors.ink,
                        fontFamily: Fonts.body,
                        fontWeight: 700,
                        fontSize: 12.5,
                        textDecoration: 'none',
                      }}
                    >
                      <Icon name="open_in_new" size={15} color={NovelColors.ink} />
                      {novel.source === 'wn' ? 'WebNovel' : 'Source'}
                    </a>
                  )}
                </div>
                {savedProgress && (
                  <div
                    style={{
                      marginTop: 9,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11.5,
                      color: NovelColors.muted,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <Icon name="bookmark" size={13} color={NovelColors.persimmon} />
                    <span>
                      Left off at {savedProgress.chapterN ? `Chapter ${savedProgress.chapterN}` : 'your last chapter'}
                      {savedProgress.percent > 0 ? ` · ${Math.round(savedProgress.percent * 100)}%` : ''}
                    </span>
                  </div>
                )}
              </div>
            </section>

            <div style={{ maxWidth: isTablet ? 960 : undefined, margin: '0 auto' }}>
              {novel.source === 'wn' && (
                <div style={{ padding: '12px 18px 0', fontSize: 12, lineHeight: 1.5, color: NovelColors.muted }}>
                  Reads free WebNovel chapters and uses the mirror for locked ones when available.
                </div>
              )}

              {novel.synopsis && (
                <section style={{ padding: '18px 18px 16px', borderBottom: `1px solid ${NovelColors.hairline}` }}>
                  <div
                    style={{
                      fontFamily: Fonts.reading,
                      fontSize: 13.5,
                      lineHeight: 1.65,
                      color: NovelColors.ink,
                      display: '-webkit-box',
                      WebkitLineClamp: showSynopsis ? undefined : 4,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {novel.synopsis}
                  </div>
                  {novel.synopsis.length > 220 && (
                    <button
                      type="button"
                      className="bare-button"
                      onClick={() => setShowSynopsis((open) => !open)}
                      style={{
                        marginTop: 8,
                        fontFamily: Fonts.body,
                        fontWeight: 700,
                        fontSize: 12,
                        color: NovelColors.persimmon,
                      }}
                    >
                      {showSynopsis ? 'Show less' : 'Read more'}
                    </button>
                  )}
                </section>
              )}

              <section style={{ padding: '20px 18px 0' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <h2 style={{ margin: 0, fontFamily: Fonts.display, fontSize: 22, fontWeight: 700, color: NovelColors.ink }}>
                    Chapters
                  </h2>
                  <div style={{ flex: 1 }} />
                  {indexState === 'loading' && (
                    <span style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums', color: NovelColors.muted }}>
                      {total > 0 ? `${loaded.toLocaleString()} / ${total.toLocaleString()}` : 'Loading…'}
                    </span>
                  )}
                  {chapters.length > 1 && (
                    <button
                      type="button"
                      className="bare-button"
                      onClick={() => {
                        setDescending((d) => !d);
                        setVisible(PAGE);
                      }}
                      style={{
                        minHeight: 32,
                        padding: '0 10px',
                        borderRadius: 2,
                        background: NovelColors.surface,
                        border: `1px solid ${NovelColors.hairlineStrong}`,
                        color: NovelColors.ink,
                        fontFamily: Fonts.body,
                        fontWeight: 600,
                        fontSize: 11.5,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      <Icon name="swap_vert" size={14} color={NovelColors.persimmon} />
                      {descending ? 'Latest first' : 'Oldest first'}
                    </button>
                  )}
                </div>

                {indexState === 'error' && (
                  <div style={{ marginTop: 10, padding: 14, borderRadius: 3, background: NovelColors.surface, border: `1px solid ${withAlpha(NovelColors.error, 0.4)}` }}>
                    <div style={{ fontSize: 12.5, color: NovelColors.ink }}>{indexError}</div>
                    <button
                      type="button"
                      className="bare-button"
                      onClick={() => setIndexAttempt((n) => n + 1)}
                      style={{ marginTop: 8, fontFamily: Fonts.body, fontWeight: 700, fontSize: 12, color: NovelColors.persimmon }}
                    >
                      Try again
                    </button>
                  </div>
                )}

                {chapters.length > 0 && (
                  <>
                    <div
                      style={{
                        marginTop: 12,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        height: 42,
                        padding: '0 12px',
                        borderRadius: 2,
                        background: NovelColors.surface,
                        border: `1px solid ${NovelColors.hairlineStrong}`,
                      }}
                    >
                      <Icon name="search" size={17} color={NovelColors.muted} />
                      <input
                        value={filter}
                        onChange={(e) => {
                          setFilter(e.target.value);
                          setVisible(PAGE);
                        }}
                        placeholder="Find a chapter by number or title"
                        aria-label="Find a chapter"
                        style={{
                          flex: 1,
                          minWidth: 0,
                          background: 'transparent',
                          border: 'none',
                          color: NovelColors.ink,
                          fontFamily: Fonts.body,
                          fontSize: 13,
                        }}
                      />
                      {filter && (
                        <button type="button" className="bare-button" aria-label="Clear chapter search" onClick={() => setFilter('')}>
                          <Icon name="close" size={16} color={NovelColors.muted} />
                        </button>
                      )}
                    </div>

                    <div style={{ marginTop: 12, borderTop: `1px solid ${NovelColors.hairline}` }}>
                      {filtered.slice(0, visible).map((chapter) => {
                        const isCurrent = savedProgress?.chapterId === chapter.id;
                        const label = chapterDisplayTitle(chapter.title, chapter.n);
                        return (
                          <button
                            key={chapter.id}
                            type="button"
                            className="bare-button"
                            onClick={() => startChapter(chapter)}
                            style={{
                              width: '100%',
                              minHeight: 48,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 12,
                              padding: '10px 4px',
                              borderBottom: `1px solid ${NovelColors.hairline}`,
                              background: isCurrent ? withAlpha(NovelColors.persimmon, 0.1) : 'transparent',
                              textAlign: 'left',
                            }}
                          >
                            <span
                              style={{
                                minWidth: 36,
                                fontVariantNumeric: 'tabular-nums',
                                fontFamily: Fonts.body,
                                fontWeight: 700,
                                fontSize: 11.5,
                                color: isCurrent ? NovelColors.persimmon : NovelColors.dim,
                                textAlign: 'right',
                              }}
                            >
                              {chapter.n ? String(chapter.n).padStart(2, '0') : '·'}
                            </span>
                            <span
                              style={{
                                flex: 1,
                                minWidth: 0,
                                fontSize: 13.5,
                                lineHeight: lineHeight(13.5, 1.35),
                                fontWeight: isCurrent ? 600 : 400,
                                color: isCurrent ? NovelColors.persimmon : NovelColors.ink,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {chapter.n && label !== chapter.title ? `Chapter ${chapter.n}: ${label}` : chapter.title}
                            </span>
                            {isCurrent ? (
                              <span
                                style={{
                                  padding: '2px 7px',
                                  borderRadius: 2,
                                  background: NovelColors.persimmon,
                                  color: NovelColors.persimmonInk,
                                  fontFamily: Fonts.body,
                                  fontWeight: 700,
                                  fontSize: 10,
                                }}
                              >
                                Reading{isCurrent && savedProgress.percent > 0 ? ` · ${Math.round(savedProgress.percent * 100)}%` : ''}
                              </span>
                            ) : (
                              <Icon name="chevron_right" size={16} color={NovelColors.dim} />
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {filtered.length > visible && (
                      <button
                        type="button"
                        className="bare-button"
                        onClick={() => setVisible((count) => count + PAGE)}
                        style={{
                          marginTop: 14,
                          width: '100%',
                          minHeight: 42,
                          borderRadius: 2,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: NovelColors.surface,
                          border: `1px solid ${NovelColors.hairlineStrong}`,
                          color: NovelColors.ink,
                          fontFamily: Fonts.body,
                          fontWeight: 700,
                          fontSize: 12.5,
                        }}
                      >
                        Show {Math.min(PAGE, filtered.length - visible)} more
                      </button>
                    )}
                    {filtered.length === 0 && (
                      <div style={{ padding: '20px 0', fontSize: 12.5, color: NovelColors.muted }}>
                        No chapter matches “{filter}”.
                      </div>
                    )}
                  </>
                )}

                {indexState === 'loading' && chapters.length === 0 && (
                  <div style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {Array.from({ length: 6 }, (_, i) => (
                      <div
                        key={i}
                        style={{
                          height: 44,
                          borderRadius: 2,
                          background: NovelColors.surface,
                          border: `1px solid ${NovelColors.hairline}`,
                        }}
                      />
                    ))}
                  </div>
                )}
              </section>
            </div>
          </>
        )}

        {!novel && !novelError && (
          <div style={{ padding: '80px 20px', textAlign: 'center', fontSize: 13, color: NovelColors.muted }}>
            Opening the story…
          </div>
        )}
      </div>
    </div>
  );
}
