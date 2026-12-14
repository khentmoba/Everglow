import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { lineHeight } from '../../core/theme/paint';
import { AppTypography, Fonts } from '../../core/theme/typography';
import { useSource } from '../../core/utils/liveSource';
import { EverglowPillNav } from '../../shared/widgets/EverglowPillNav';
import { Icon } from '../../shared/widgets/Icon';
import { MediaSectionMenuButton } from '../../shared/widgets/shelf/MediaSectionMenuButton';
import { ShelfAtmosphericBackdrop, ShelfIconButton, StaggeredEntrance } from '../../shared/widgets/shelf/Shelf';
import {
  listDdlNovels,
  listWebNovelPopular,
  resolveNovelLink,
  searchNovels,
} from './novelSources';
import {
  novelErrorMessage,
  novelFromShelf,
  saveNovelToLibrary,
  watchNovelLibrary,
  watchNovelProgress,
  type NovelProgress,
} from './novelsService';
import { NOVEL_SOURCES, NovelColors, novelReaderLink, type NovelSummary } from './novelTypes';
import { NovelCard, NovelCover, NovelEmpty, NovelRail, NovelShelfHeader, NovelSourceBadge } from './NovelUi';

const PAGE_TABS = [
  { icon: 'auto_stories', activeIcon: 'auto_stories', label: 'Home' },
  { icon: 'search', activeIcon: 'search', label: 'Search', iconVariant: 'round' as const },
  { icon: 'library_books', activeIcon: 'library_books', label: 'Shelf' },
];

export function NovelsPage() {
  const navigate = useNavigate();
  const auth = useAuth();
  const { width } = useViewport();
  const isTablet = width >= 820;
  const userName = auth.currentUser ?? '';

  const [tab, setTab] = useState<0 | 1 | 2>(0);
  const [fresh, setFresh] = useState<NovelSummary[]>([]);
  const [popular, setPopular] = useState<NovelSummary[]>([]);
  const [homeLoading, setHomeLoading] = useState(true);
  const [homeError, setHomeError] = useState(false);
  const [homeAttempt, setHomeAttempt] = useState(0);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<NovelSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchTouched, setSearchTouched] = useState(false);

  const [link, setLink] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const shelf = useSource(() => watchNovelLibrary(), [], []);
  const progress = useSource(() => watchNovelProgress(userName), [userName], []);

  useEffect(() => {
    let alive = true;
    setHomeLoading(true);
    setHomeError(false);
    void Promise.allSettled([listDdlNovels(1, 24), listWebNovelPopular()])
      .then(([ddlResult, wnResult]) => {
        if (!alive) return;
        const ddlRows = ddlResult.status === 'fulfilled' ? ddlResult.value : [];
        const wnRows = wnResult.status === 'fulfilled' ? wnResult.value : [];
        setFresh(ddlRows);
        setPopular(wnRows);
        setHomeError(ddlRows.length === 0 && wnRows.length === 0);
      })
      .finally(() => {
        if (alive) setHomeLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [homeAttempt]);

  useEffect(() => {
    const needle = query.trim();
    if (needle.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }
    let alive = true;
    setSearching(true);
    const timer = setTimeout(() => {
      searchNovels(needle)
        .then((rows) => {
          if (alive) setResults(rows);
        })
        .catch(() => {
          if (alive) setResults([]);
        })
        .finally(() => {
          if (alive) setSearching(false);
        });
    }, 420);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    if (tab === 1) window.setTimeout(() => searchRef.current?.focus(), 80);
  }, [tab]);

  const openNovel = (novel: NovelSummary) =>
    navigate(`/novels/detail?key=${encodeURIComponent(novel.key)}`, { state: { novel } });

  const openProgress = (item: NovelProgress) => {
    const shelfMatch = shelf.find((entry) => entry.key === item.key);
    const target = novelReaderLink(item.key, item.chapterId, {
      novel: shelfMatch ? novelFromShelf(shelfMatch) : undefined,
      chapterN: item.chapterN,
      chapterTitle: item.chapterTitle,
    });
    void navigate(target.to, target.state ? { state: target.state } : undefined);
  };

  const importLink = async () => {
    const value = link.trim();
    if (!value || linkBusy) return;
    setLinkBusy(true);
    setLinkError(null);
    try {
      const novel = await resolveNovelLink(value);
      await saveNovelToLibrary(novel, userName);
      setLink('');
      void openNovel(novel);
    } catch (e) {
      setLinkError(novelErrorMessage(e));
    } finally {
      setLinkBusy(false);
    }
  };

  const resume = progress[0] ?? null;
  const shelfCards = shelf.map((item) => ({ item, novel: novelFromShelf(item) }));
  const progressByKey = new Map(progress.map((item) => [item.key, item]));
  const coverWidth = isTablet ? 138 : 118;

  const header = (
    <div
      style={{
        padding: '14px 20px 0',
        paddingTop: 'calc(14px + env(safe-area-inset-top, 0px))',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <MediaSectionMenuButton currentRoute="/novels" />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ ...AppTypography.cormorantBlackWhite, fontSize: 32, lineHeight: '32px' }}>Novels</div>
        <div
          style={{
            marginTop: 4,
            ...AppTypography.outfitWhite,
            fontSize: 12,
            lineHeight: lineHeight(12),
            color: NovelColors.muted,
          }}
        >
          Serial stories, one chapter at a time
        </div>
      </div>
      <ShelfIconButton
        icon="link"
        label="Add a story link"
        tooltip="Add a link"
        onClick={() => {
          setTab(1);
          window.setTimeout(() => searchRef.current?.focus(), 80);
        }}
      />
    </div>
  );

  const home = (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflowY: 'auto',
        overflowX: 'hidden',
        paddingBottom: 110,
        maxWidth: isTablet ? 1180 : undefined,
        margin: '0 auto',
      }}
    >
      {header}

      {resume && (
        <div style={{ padding: '20px 20px 0' }}>
          <button
            type="button"
            className="bare-button"
            onClick={() => openProgress(resume)}
            style={{
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 14,
              padding: 14,
              borderRadius: 20,
              textAlign: 'left',
              background: `linear-gradient(135deg, ${withAlpha(NovelColors.lilac, 0.16)}, ${withAlpha(AppColors.plum, 0.5)})`,
              border: `1px solid ${withAlpha(NovelColors.lilac, 0.32)}`,
              boxShadow: `0 16px 30px ${withAlpha(AppColors.black, 0.3)}`,
            }}
          >
            <NovelCover novel={{ title: resume.title, coverUrl: resume.coverUrl, source: resume.source }} width={58} radius={10} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ ...AppTypography.outfitBold, fontSize: 10.5, letterSpacing: 1.5, color: NovelColors.lilac }}>
                CONTINUE READING
              </div>
              <div
                style={{
                  marginTop: 4,
                  fontFamily: Fonts.display,
                  fontSize: 19,
                  fontWeight: 700,
                  color: AppColors.petalWhite,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {resume.title}
              </div>
              <div style={{ marginTop: 2, fontSize: 11.5, color: NovelColors.muted, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {resume.chapterTitle || `Chapter ${resume.chapterN}`}
              </div>
              <div style={{ marginTop: 8, height: 3, borderRadius: 2, background: withAlpha(AppColors.petalWhite, 0.14) }}>
                <div
                  style={{
                    width: `${Math.max(4, Math.round(resume.percent * 100))}%`,
                    height: '100%',
                    borderRadius: 2,
                    background: NovelColors.gold,
                  }}
                />
              </div>
            </div>
            <span
              style={{
                width: 38,
                height: 38,
                borderRadius: 19,
                background: withAlpha(NovelColors.gold, 0.2),
                border: `1px solid ${withAlpha(NovelColors.gold, 0.5)}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Icon name="play_arrow" size={22} color={NovelColors.gold} />
            </span>
          </button>
        </div>
      )}

      {shelfCards.length > 0 && (
        <div>
          <NovelShelfHeader
            eyebrow="Your shelf"
            title="Saved for later"
            accent={NovelColors.gold}
            actionLabel="See all"
            onAction={() => setTab(2)}
          />
          <NovelRail height={coverWidth * 1.5 + 44}>
            {shelfCards.map(({ item, novel }) => (
              <NovelCard
                key={item.key}
                novel={novel}
                width={coverWidth}
                onOpen={() => openNovel(novel)}
                subtitle={progressByKey.get(item.key)?.chapterTitle || item.author || NOVEL_SOURCES[item.source].short}
              />
            ))}
          </NovelRail>
        </div>
      )}

      <NovelShelfHeader
        eyebrow="Fresh chapters"
        title="New on Divine Dao Library"
        accent={NOVEL_SOURCES.ddl.accent}
        actionLabel="Search"
        onAction={() => setTab(1)}
      />

      {homeLoading && fresh.length === 0 && (
        <div style={{ display: 'flex', gap: 14, padding: '0 20px', overflow: 'hidden' }}>
          {Array.from({ length: 3 }, (_, i) => (
            <div
              key={i}
              style={{
                width: coverWidth,
                height: coverWidth * 1.5,
                borderRadius: 14,
                background: withAlpha(AppColors.petalWhite, 0.05),
                border: `1px solid ${NovelColors.hairline}`,
                flexShrink: 0,
              }}
            />
          ))}
        </div>
      )}

      {homeError && !homeLoading && (
        <div style={{ margin: '0 20px', padding: 16, borderRadius: 16, background: withAlpha(AppColors.error, 0.1), border: `1px solid ${withAlpha(AppColors.error, 0.35)}` }}>
          <div style={{ ...AppTypography.outfitBold, fontSize: 13, color: AppColors.petalWhite }}>
            The library is quiet right now.
          </div>
          <div style={{ marginTop: 4, fontSize: 12, color: NovelColors.muted }}>
            Divine Dao Library did not answer. Your saved shelf still works.
          </div>
          <button
            type="button"
            className="bare-button"
            onClick={() => setHomeAttempt((n) => n + 1)}
            style={{
              marginTop: 10,
              minHeight: 38,
              padding: '0 16px',
              borderRadius: 19,
              border: `1px solid ${withAlpha(AppColors.error, 0.5)}`,
              background: withAlpha(AppColors.error, 0.14),
              color: AppColors.petalWhite,
              ...AppTypography.outfitBold,
              fontSize: 12.5,
            }}
          >
            Try again
          </button>
        </div>
      )}

      {fresh.length > 0 && (
        <StaggeredEntrance>
          <NovelRail height={coverWidth * 1.5 + 44}>
            {fresh.map((novel) => (
              <NovelCard key={novel.key} novel={novel} width={coverWidth} onOpen={() => openNovel(novel)} />
            ))}
          </NovelRail>
        </StaggeredEntrance>
      )}

      {popular.some((item) => !fresh.some((existing) => existing.key === item.key)) && (
        <div>
          <NovelShelfHeader
            eyebrow="Top serials"
            title="Popular on WebNovel"
            accent={NOVEL_SOURCES.wn.accent}
            actionLabel="Search"
            onAction={() => setTab(1)}
          />
          <StaggeredEntrance>
            <NovelRail height={coverWidth * 1.5 + 44}>
              {popular.map((novel) => (
                <NovelCard
                  key={novel.key}
                  novel={novel}
                  width={coverWidth}
                  onOpen={() => openNovel(novel)}
                  subtitle={novel.chapterCount ? `${novel.chapterCount.toLocaleString()} chapters` : undefined}
                />
              ))}
            </NovelRail>
          </StaggeredEntrance>
        </div>
      )}

      <div style={{ padding: '30px 20px 0' }}>
        <div
          style={{
            borderRadius: 20,
            padding: 18,
            background: `linear-gradient(140deg, ${withAlpha(NOVEL_SOURCES.wn.accent, 0.16)}, ${withAlpha(AppColors.velvet, 0.6)})`,
            border: `1px solid ${withAlpha(NOVEL_SOURCES.wn.accent, 0.32)}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name="link" size={17} color={NOVEL_SOURCES.wn.accent} />
            <div style={{ ...AppTypography.outfitBold, fontSize: 13.5, color: AppColors.petalWhite }}>Have a novel link?</div>
          </div>
          <div style={{ marginTop: 6, fontSize: 12, lineHeight: 1.5, color: NovelColors.muted }}>
            Paste a WebNovel, Divine Dao Library, or FreeWebNovel link and it lands straight on your shelf.
          </div>
          <button
            type="button"
            className="bare-button"
            onClick={() => setTab(1)}
            style={{
              marginTop: 12,
              minHeight: 40,
              padding: '0 16px',
              borderRadius: 20,
              background: withAlpha(NOVEL_SOURCES.wn.accent, 0.22),
              border: `1px solid ${withAlpha(NOVEL_SOURCES.wn.accent, 0.5)}`,
              color: AppColors.petalWhite,
              ...AppTypography.outfitBold,
              fontSize: 12.5,
            }}
          >
            Add a link
          </button>
        </div>
      </div>
    </div>
  );

  const searchPane = (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflowY: 'auto',
        paddingBottom: 110,
        maxWidth: isTablet ? 900 : undefined,
        margin: '0 auto',
      }}
    >
      {header}
      <div style={{ padding: '20px 20px 0' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            height: 50,
            padding: '0 16px',
            borderRadius: 25,
            background: withAlpha(AppColors.shimmerBase, 0.75),
            border: `1px solid ${NovelColors.hairline}`,
          }}
        >
          <Icon name="search" size={19} color={withAlpha(NovelColors.lilac, 0.9)} />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSearchTouched(true);
            }}
            placeholder="Search novels by title"
            aria-label="Search novels"
            style={{
              flex: 1,
              minWidth: 0,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: AppColors.petalWhite,
              fontFamily: Fonts.body,
              fontSize: 15,
            }}
          />
          {query.length > 0 && (
            <button
              type="button"
              className="bare-button"
              aria-label="Clear search"
              onClick={() => setQuery('')}
              style={{ display: 'flex', alignItems: 'center' }}
            >
              <Icon name="close" size={18} color={NovelColors.muted} />
            </button>
          )}
        </div>

        <div
          style={{
            marginTop: 16,
            padding: 16,
            borderRadius: 18,
            background: withAlpha(AppColors.shimmerBase, 0.6),
            border: `1px solid ${NovelColors.hairline}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Icon name="add_link" size={17} color={NOVEL_SOURCES.wn.accent} />
            <div style={{ ...AppTypography.outfitBold, fontSize: 13, color: AppColors.petalWhite }}>Add by link</div>
          </div>
          <div style={{ marginTop: 4, fontSize: 11.5, color: NovelColors.muted }}>
            Works with WebNovel, Divine Dao Library, and FreeWebNovel links.
          </div>
          <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
            <input
              value={link}
              onChange={(e) => {
                setLink(e.target.value);
                setLinkError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void importLink();
              }}
              placeholder="https://www.webnovel.com/book/…"
              aria-label="Novel link"
              inputMode="url"
              style={{
                flex: 1,
                minWidth: 0,
                height: 42,
                borderRadius: 12,
                padding: '0 12px',
                background: withAlpha(AppColors.inkDeep, 0.7),
                border: `1px solid ${NovelColors.hairline}`,
                color: AppColors.petalWhite,
                fontFamily: Fonts.body,
                fontSize: 12.5,
                outline: 'none',
              }}
            />
            <button
              type="button"
              className="bare-button"
              disabled={linkBusy || link.trim().length === 0}
              onClick={() => void importLink()}
              style={{
                minWidth: 74,
                height: 42,
                borderRadius: 12,
                background: withAlpha(NOVEL_SOURCES.wn.accent, 0.22),
                border: `1px solid ${withAlpha(NOVEL_SOURCES.wn.accent, 0.5)}`,
                color: AppColors.petalWhite,
                ...AppTypography.outfitBold,
                fontSize: 12.5,
                opacity: linkBusy || link.trim().length === 0 ? 0.5 : 1,
              }}
            >
              {linkBusy ? 'Adding…' : 'Add'}
            </button>
          </div>
          {linkError && (
            <div role="alert" style={{ marginTop: 8, fontSize: 12, color: AppColors.error }}>
              {linkError}
            </div>
          )}
        </div>

        <div style={{ marginTop: 22 }}>
          {searching && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: NovelColors.muted }}>
              <Icon name="hourglass_top" size={16} color={NovelColors.lilac} />
              Searching the library…
            </div>
          )}
          {!searching && results.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${isTablet ? 5 : 3}, minmax(0, 1fr))`, gap: '18px 12px' }}>
              {results.map((novel) => (
                <NovelCard key={novel.key} novel={novel} width={Math.floor((Math.min(width, isTablet ? 900 : 520) - 40 - 24) / (isTablet ? 5 : 3))} onOpen={() => openNovel(novel)} />
              ))}
            </div>
          )}
          {!searching && searchTouched && query.trim().length >= 2 && results.length === 0 && (
            <NovelEmpty
              icon="search_off"
              title="No story by that name"
              body="Try fewer words, or paste a link above if you already know the story."
            />
          )}
          {!searchTouched && (
            <div style={{ paddingTop: 6 }}>
              <div style={{ ...AppTypography.outfitBold, fontSize: 10.5, letterSpacing: 1.5, color: NovelColors.muted }}>
                TRY
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                {['martial', 'sage', 'immortal', 'dungeon', 'villain'].map((term) => (
                  <button
                    key={term}
                    type="button"
                    className="bare-button"
                    onClick={() => {
                      setQuery(term);
                      setSearchTouched(true);
                    }}
                    style={{
                      minHeight: 38,
                      padding: '0 15px',
                      borderRadius: 19,
                      background: withAlpha(NovelColors.lilac, 0.1),
                      border: `1px solid ${withAlpha(NovelColors.lilac, 0.28)}`,
                      color: AppColors.petalWhite,
                      ...AppTypography.outfitBold,
                      fontSize: 12.5,
                    }}
                  >
                    {term}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  const shelfPane = (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflowY: 'auto',
        paddingBottom: 110,
        maxWidth: isTablet ? 1180 : undefined,
        margin: '0 auto',
      }}
    >
      {header}
      <div style={{ padding: '24px 20px 0', display: 'flex', alignItems: 'flex-end', gap: 10 }}>
        <div style={{ flex: 1 }}>
          <div style={{ ...AppTypography.outfitBold, fontSize: 10.5, letterSpacing: 1.6, color: NovelColors.gold }}>
            OUR SHELF
          </div>
          <div style={{ marginTop: 4, fontFamily: Fonts.display, fontSize: 25, fontWeight: 700, color: AppColors.petalWhite }}>
            Stories we keep
          </div>
        </div>
        <span style={{ fontSize: 12, color: NovelColors.muted }}>{shelfCards.length} saved</span>
      </div>

      {shelfCards.length === 0 ? (
        <NovelEmpty
          icon="auto_stories"
          title="Your shelf is empty"
          body="Save a story from the home shelf, or paste a link in Search and it will land here."
          actionLabel="Find a story"
          onAction={() => setTab(1)}
        />
      ) : (
        <div
          style={{
            padding: '20px 20px 0',
            display: 'grid',
            gridTemplateColumns: `repeat(${isTablet ? 5 : 3}, minmax(0, 1fr))`,
            gap: '20px 14px',
          }}
        >
          {shelfCards.map(({ item, novel }) => {
            const saved = progressByKey.get(item.key);
            return (
              <div key={item.key} style={{ minWidth: 0 }}>
                <NovelCard novel={novel} width={Math.floor((Math.min(width, isTablet ? 1180 : 520) - 40 - (isTablet ? 4 : 2) * 14) / (isTablet ? 5 : 3))} onOpen={() => openNovel(novel)} subtitle={item.author || NOVEL_SOURCES[item.source].short} />
                <div style={{ marginTop: 7 }}>
                  <NovelSourceBadge source={item.source} small />
                </div>
                {saved ? (
                  <button
                    type="button"
                    className="bare-button"
                    onClick={() => openProgress(saved)}
                    style={{
                      marginTop: 8,
                      width: '100%',
                      minHeight: 36,
                      borderRadius: 10,
                      background: withAlpha(NovelColors.gold, 0.14),
                      border: `1px solid ${withAlpha(NovelColors.gold, 0.34)}`,
                      color: NovelColors.gold,
                      ...AppTypography.outfitBold,
                      fontSize: 11,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    Continue · {saved.chapterN || 'ch.'}
                  </button>
                ) : (
                  <div style={{ marginTop: 8, fontSize: 10.5, color: NovelColors.muted }}>Not started</div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div style={{ position: 'relative', height: '100%', background: NovelColors.ground, color: AppColors.petalWhite, overflow: 'hidden' }}>
      <ShelfAtmosphericBackdrop
        glows={[
          { color: NovelColors.lilac, alignment: [-0.75, -0.9], size: 0.9, opacity: 0.16 },
          { color: NovelColors.gold, alignment: [0.9, 0.55], size: 0.8, opacity: 0.1 },
        ]}
      />
      {tab === 0 && home}
      {tab === 1 && searchPane}
      {tab === 2 && shelfPane}
      <EverglowPillNav currentIndex={tab} onTap={(index) => setTab(index as 0 | 1 | 2)} items={PAGE_TABS} />
    </div>
  );
}
