import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { Logger } from '../../core/system/logger';
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { lineHeight } from '../../core/theme/paint';
import { AppTypography, Fonts } from '../../core/theme/typography';
import { useSource } from '../../core/utils/liveSource';
import { Icon } from '../../shared/widgets/Icon';
import { ShelfAtmosphericBackdrop } from '../../shared/widgets/shelf/Shelf';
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
import { NovelBackButton, NovelCover, NovelSourceBadge, clothPaletteFor } from './NovelUi';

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
    getNovel(key, shelfSlugRef.current)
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
    if (!novel || !novelKeyId) return;
    let alive = true;
    setIndexState('loading');
    setIndexError(null);
    loadChapterIndex(novel, (count, countTotal) => {
      if (!alive) return;
      setLoaded(count);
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

  const filtered = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return ordered;
    return ordered.filter((chapter) => chapter.title.toLowerCase().includes(needle) || String(chapter.n) === needle);
  }, [ordered, filter]);

  const startChapter = (chapter: NovelChapterRef) => {
    const target = novelReaderLink(key, chapter.id, {
      novel: novel ?? undefined,
      chapterN: chapter.n,
      chapterTitle: chapter.title,
    });
    void navigate(target.to, target.state ? { state: target.state } : undefined);
  };

  const primaryChapter = savedProgress
    ? chapters.find((chapter) => chapter.id === savedProgress.chapterId) ?? chapters[0]
    : chapters[0];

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
  const palette = clothPaletteFor(novel?.title ?? 'Novel');

  return (
    <div style={{ position: 'relative', height: '100%', background: NovelColors.ground, color: AppColors.petalWhite, overflow: 'hidden' }}>
      <ShelfAtmosphericBackdrop
        glows={[
          { color: meta.accent, alignment: [-0.8, -0.95], size: 0.95, opacity: 0.14 },
          { color: NovelColors.lilac, alignment: [0.9, 0.7], size: 0.8, opacity: 0.1 },
        ]}
      />
      <div
        style={{
          position: 'absolute',
          inset: 0,
          overflowY: 'auto',
          overflowX: 'hidden',
          paddingBottom: 64,
        }}
      >
        <div style={{ position: 'relative', overflow: 'hidden' }}>
          {novel?.coverUrl ? (
            <img
              src={novel.coverUrl}
              alt=""
              aria-hidden
              decoding="async"
              referrerPolicy="no-referrer"
              style={{
                position: 'absolute',
                inset: 0,
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                filter: 'blur(28px) saturate(1.25) brightness(0.35)',
                transform: 'scale(1.18)',
                pointerEvents: 'none',
              }}
            />
          ) : (
            <div
              aria-hidden
              style={{
                position: 'absolute',
                inset: 0,
                background: `radial-gradient(circle at 30% 20%, ${withAlpha(palette.foil, 0.25)}, transparent 62%), radial-gradient(circle at 80% 45%, ${withAlpha(meta.accent, 0.14)}, transparent 58%)`,
                pointerEvents: 'none',
              }}
            />
          )}
          <div
            aria-hidden
            style={{
              position: 'absolute',
              inset: 0,
              background: `linear-gradient(180deg, ${withAlpha(NovelColors.ground, 0.22)} 0%, ${withAlpha(NovelColors.ground, 0.72)} 68%, ${NovelColors.ground} 100%)`,
              pointerEvents: 'none',
            }}
          />

          <div style={{ position: 'relative', maxWidth: isTablet ? 980 : undefined, margin: '0 auto' }}>
            <div
              style={{
                padding: '14px 20px 0',
                paddingTop: 'calc(14px + env(safe-area-inset-top, 0px))',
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
                    minHeight: 40,
                    padding: '0 16px',
                    borderRadius: 20,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 7,
                    background: saved ? withAlpha(NovelColors.gold, 0.2) : withAlpha(AppColors.inkDeep, 0.55),
                    backdropFilter: 'blur(12px)',
                    border: `1px solid ${saved ? withAlpha(NovelColors.gold, 0.58) : withAlpha(AppColors.petalWhite, 0.16)}`,
                    ...AppTypography.outfitBold,
                    color: saved ? NovelColors.gold : AppColors.petalWhite,
                    fontSize: 12.5,
                  }}
                >
                  <Icon name={saved ? 'bookmark' : 'bookmark_border'} size={17} color={saved ? NovelColors.gold : AppColors.petalWhite} />
                  {saved ? 'On shelf' : 'Save'}
                </button>
              )}
            </div>

            {novelError && (
              <div style={{ margin: '20px 20px 0', padding: 16, borderRadius: 16, background: withAlpha(AppColors.error, 0.12), border: `1px solid ${withAlpha(AppColors.error, 0.35)}` }}>
                <div style={{ ...AppTypography.outfitBold, fontSize: 13.5 }}>That story did not open.</div>
                <div style={{ marginTop: 4, fontSize: 12, color: NovelColors.muted }}>{novelError}</div>
              </div>
            )}

            {novel && (
              <>
                <div style={{ padding: '22px 20px 6px', display: 'flex', gap: isTablet ? 24 : 18, alignItems: isTablet ? 'center' : 'flex-start' }}>
                  <NovelCover novel={novel} width={isTablet ? 156 : 120} radius={14} />
                  <div style={{ flex: 1, minWidth: 0, paddingTop: 2 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <NovelSourceBadge source={novel.source} />
                      {novel.status && (
                        <span
                          style={{
                            padding: '3px 8px',
                            borderRadius: 999,
                            background: withAlpha(AppColors.petalWhite, 0.08),
                            border: `1px solid ${withAlpha(AppColors.petalWhite, 0.12)}`,
                            ...AppTypography.outfitBold,
                            fontSize: 10,
                            letterSpacing: 0.8,
                            textTransform: 'uppercase',
                            color: withAlpha(AppColors.petalWhite, 0.82),
                          }}
                        >
                          {novel.status}
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        marginTop: 10,
                        fontFamily: Fonts.display,
                        fontSize: isTablet ? 36 : 28,
                        lineHeight: 1.05,
                        fontWeight: 700,
                        color: AppColors.petalWhite,
                      }}
                    >
                      {novel.title}
                    </div>
                    <div style={{ marginTop: 6, fontSize: 13, color: withAlpha(AppColors.petalWhite, 0.78) }}>
                      {novel.author ? `by ${novel.author}` : meta.label}
                    </div>
                    <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span
                        style={{
                          padding: '3px 9px',
                          borderRadius: 8,
                          background: withAlpha(AppColors.inkDeep, 0.55),
                          border: `1px solid ${NovelColors.hairline}`,
                          ...AppTypography.outfitBold,
                          fontSize: 11,
                          color: NovelColors.muted,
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
                            padding: '3px 9px',
                            borderRadius: 8,
                            background: withAlpha(meta.accent, 0.12),
                            border: `1px solid ${withAlpha(meta.accent, 0.25)}`,
                            fontSize: 11,
                            color: withAlpha(meta.accent, 0.95),
                          }}
                        >
                          {genre}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>

                <div style={{ padding: '16px 20px 8px', display: 'flex', gap: 10 }}>
                  <button
                    type="button"
                    className="bare-button"
                    disabled={!primaryChapter}
                    onClick={() => primaryChapter && startChapter(primaryChapter)}
                    style={{
                      flex: 1,
                      minHeight: 50,
                      borderRadius: 16,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                      background: `linear-gradient(135deg, ${NovelColors.gold}, #DDA246)`,
                      boxShadow: `0 12px 26px ${withAlpha(NovelColors.gold, 0.24)}`,
                      ...AppTypography.outfitBold,
                      color: AppColors.inkDeep,
                      fontSize: 14.5,
                      opacity: primaryChapter ? 1 : 0.5,
                    }}
                  >
                    <Icon name="menu_book" size={19} color={AppColors.inkDeep} />
                    {savedProgress ? `Continue chapter ${savedProgress.chapterN || ''}`.trim() : 'Start reading'}
                  </button>
                  {novel.url && (
                    <a
                      href={novel.url}
                      target="_blank"
                      rel="noreferrer"
                      className="bare-button"
                      style={{
                        minHeight: 50,
                        padding: '0 16px',
                        borderRadius: 16,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        background: withAlpha(AppColors.petalWhite, 0.08),
                        backdropFilter: 'blur(10px)',
                        border: `1px solid ${withAlpha(AppColors.petalWhite, 0.14)}`,
                        color: AppColors.petalWhite,
                        ...AppTypography.outfitBold,
                        fontSize: 12.5,
                        textDecoration: 'none',
                      }}
                    >
                      <Icon name="open_in_new" size={16} color={AppColors.petalWhite} />
                      {novel.source === 'wn' ? 'WebNovel' : 'Source'}
                    </a>
                  )}
                </div>
              </>
            )}
          </div>
        </div>

        <div style={{ maxWidth: isTablet ? 980 : undefined, margin: '0 auto' }}>
          {novel && (
            <>
              {novel.source === 'wn' && (
                <div style={{ margin: '8px 20px 0', fontSize: 11.5, lineHeight: 1.5, color: NovelColors.muted }}>
                  Reads free WebNovel chapters and uses the mirror for locked ones when available.
                </div>
              )}

              {novel.synopsis && (
                <div style={{ padding: '16px 20px 0' }}>
                  <div
                    style={{
                      padding: '14px 16px',
                      borderRadius: 16,
                      background: withAlpha(AppColors.shimmerBase, 0.65),
                      border: `1px solid ${NovelColors.hairline}`,
                      borderLeft: `3px solid ${withAlpha(meta.accent, 0.72)}`,
                    }}
                  >
                    <div style={{ ...AppTypography.outfitBold, fontSize: 10, letterSpacing: 1.6, color: withAlpha(meta.accent, 0.9) }}>
                      SYNOPSIS
                    </div>
                    <div
                      style={{
                        marginTop: 7,
                        fontSize: 13.5,
                        lineHeight: 1.65,
                        color: withAlpha(AppColors.petalWhite, 0.86),
                        display: '-webkit-box',
                        WebkitLineClamp: showSynopsis ? undefined : 4,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                      }}
                    >
                      {novel.synopsis}
                    </div>
                    {novel.synopsis.length > 210 && (
                      <button
                        type="button"
                        className="bare-button"
                        onClick={() => setShowSynopsis((v) => !v)}
                        style={{ marginTop: 8, ...AppTypography.outfitBold, fontSize: 12, color: meta.accent }}
                      >
                        {showSynopsis ? 'Show less' : 'Read more'}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div style={{ padding: '24px 20px 0' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div
                    aria-hidden
                    style={{
                      width: 3,
                      height: 22,
                      borderRadius: 2,
                      background: `linear-gradient(180deg, ${NovelColors.gold}, ${withAlpha(NovelColors.gold, 0.2)})`,
                    }}
                  />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontFamily: Fonts.display, fontSize: 22, fontWeight: 700, color: AppColors.petalWhite }}>
                      Chapters
                    </div>
                  </div>
                  {indexState === 'loading' && (
                    <span style={{ fontSize: 11.5, color: NovelColors.muted }}>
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
                        minHeight: 34,
                        padding: '0 11px',
                        borderRadius: 17,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        background: withAlpha(AppColors.petalWhite, 0.06),
                        border: `1px solid ${NovelColors.hairline}`,
                        color: NovelColors.muted,
                        ...AppTypography.outfitBold,
                        fontSize: 11.5,
                      }}
                    >
                      <Icon name="swap_vert" size={15} color={NovelColors.muted} />
                      {descending ? 'Latest first' : 'Oldest first'}
                    </button>
                  )}
                </div>

                {indexState === 'error' && (
                  <div style={{ marginTop: 12, padding: 14, borderRadius: 16, background: withAlpha(AppColors.error, 0.1), border: `1px solid ${withAlpha(AppColors.error, 0.3)}` }}>
                    <div style={{ fontSize: 12.5, color: AppColors.petalWhite }}>{indexError}</div>
                    <button
                      type="button"
                      className="bare-button"
                      onClick={() => setIndexAttempt((n) => n + 1)}
                      style={{ marginTop: 8, ...AppTypography.outfitBold, fontSize: 12, color: NovelColors.gold }}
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
                        height: 44,
                        padding: '0 14px',
                        borderRadius: 14,
                        background: withAlpha(AppColors.shimmerBase, 0.8),
                        border: `1px solid ${NovelColors.hairline}`,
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
                          outline: 'none',
                          color: AppColors.petalWhite,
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

                    <div
                      style={{
                        marginTop: 12,
                        borderRadius: 18,
                        overflow: 'hidden',
                        background: withAlpha(AppColors.shimmerBase, 0.58),
                        border: `1px solid ${NovelColors.hairline}`,
                      }}
                    >
                      {filtered.slice(0, visible).map((chapter, idx) => {
                        const isCurrent = savedProgress?.chapterId === chapter.id;
                        const label = chapterDisplayTitle(chapter.title, chapter.n) || chapter.title;
                        return (
                          <button
                            key={chapter.id}
                            type="button"
                            className="bare-button"
                            onClick={() => startChapter(chapter)}
                            style={{
                              width: '100%',
                              minHeight: 52,
                              display: 'flex',
                              alignItems: 'center',
                              gap: 12,
                              padding: '10px 14px',
                              background: isCurrent ? withAlpha(NovelColors.gold, 0.1) : 'transparent',
                              borderBottom:
                                idx < Math.min(visible, filtered.length) - 1
                                  ? `1px solid ${withAlpha(AppColors.petalWhite, 0.06)}`
                                  : 'none',
                              textAlign: 'left',
                            }}
                          >
                            <span
                              style={{
                                minWidth: 34,
                                textAlign: 'right',
                                fontVariantNumeric: 'tabular-nums',
                                ...AppTypography.outfitBold,
                                fontSize: 11.5,
                                color: isCurrent ? NovelColors.gold : NovelColors.muted,
                              }}
                            >
                              {chapter.n || '·'}
                            </span>
                            <span
                              style={{
                                flex: 1,
                                minWidth: 0,
                                fontSize: 13.5,
                                lineHeight: lineHeight(13.5, 1.35),
                                fontWeight: isCurrent ? 600 : 400,
                                color: isCurrent ? NovelColors.gold : AppColors.petalWhite,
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
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  background: withAlpha(NovelColors.gold, 0.2),
                                  ...AppTypography.outfitBold,
                                  color: NovelColors.gold,
                                  fontSize: 10,
                                }}
                              >
                                Reading
                              </span>
                            ) : (
                              <Icon name="chevron_right" size={16} color={withAlpha(AppColors.petalWhite, 0.28)} />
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
                          minHeight: 44,
                          borderRadius: 14,
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          background: withAlpha(NovelColors.lilac, 0.12),
                          border: `1px solid ${withAlpha(NovelColors.lilac, 0.32)}`,
                          ...AppTypography.outfitBold,
                          color: AppColors.petalWhite,
                          fontSize: 12.5,
                        }}
                      >
                        Show {Math.min(PAGE, filtered.length - visible)} more
                      </button>
                    )}
                    {filtered.length === 0 && (
                      <div style={{ padding: '22px 4px', fontSize: 12.5, color: NovelColors.muted }}>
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
                          height: 46,
                          borderRadius: 14,
                          background: withAlpha(AppColors.petalWhite, 0.04),
                          border: `1px solid ${withAlpha(AppColors.petalWhite, 0.05)}`,
                        }}
                      />
                    ))}
                  </div>
                )}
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
    </div>
  );
}
