import { useEffect, useMemo, useRef, useState } from 'react';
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
  ContinueReadingBanner,
  FeaturedNovelHero,
  NovelLinkImportBar,
  NovelResultRow,
} from './NovelHomeWidgets';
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
import { NOVEL_SOURCES, NovelColors, novelReaderLink, type NovelSourceId, type NovelSummary } from './novelTypes';
import { NovelCard, NovelEmpty, NovelRail, NovelShelfHeader } from './NovelUi';

const PAGE_TABS = [
  { icon: 'auto_stories', activeIcon: 'auto_stories', label: 'Home' },
  { icon: 'search', activeIcon: 'search', label: 'Search', iconVariant: 'round' as const },
  { icon: 'library_books', activeIcon: 'library_books', label: 'Shelf' },
];

type SourceFilter = 'all' | NovelSourceId;
type ShelfFilter = 'all' | 'reading' | 'queued';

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
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [shelfFilter, setShelfFilter] = useState<ShelfFilter>('all');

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
  const shelfCards = useMemo(() => shelf.map((item) => ({ item, novel: novelFromShelf(item) })), [shelf]);
  const progressByKey = useMemo(() => new Map(progress.map((item) => [item.key, item])), [progress]);
  const coverWidth = isTablet ? 140 : 118;

  const spotlight = useMemo(() => {
    const picked: NovelSummary[] = [];
    const seen = new Set<string>();
    const interleaved = [popular[0], fresh[0], popular[1], fresh[1], popular[2], fresh[2], popular[3], fresh[3]];
    const skipResume = resume && interleaved.filter(Boolean).length > 1 ? resume.key : null;
    for (const candidate of interleaved) {
      if (!candidate || seen.has(candidate.key) || candidate.key === skipResume) continue;
      seen.add(candidate.key);
      picked.push(candidate);
      if (picked.length >= 4) break;
    }
    return picked;
  }, [popular, fresh, resume]);

  const filteredResults = useMemo(() => {
    if (sourceFilter === 'all') return results;
    return results.filter((novel) => novel.source === sourceFilter);
  }, [results, sourceFilter]);

  const filteredShelf = useMemo(() => {
    if (shelfFilter === 'reading') return shelfCards.filter(({ item }) => progressByKey.has(item.key));
    if (shelfFilter === 'queued') return shelfCards.filter(({ item }) => !progressByKey.has(item.key));
    return shelfCards;
  }, [shelfCards, shelfFilter, progressByKey]);

  const header = (
    <div
      style={{
        padding: '14px 20px 4px',
        paddingTop: 'calc(14px + env(safe-area-inset-top, 0px))',
        display: 'flex',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <MediaSectionMenuButton currentRoute="/novels" />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ ...AppTypography.cormorantBlackWhite, fontSize: 31, lineHeight: '30px', letterSpacing: 0.2 }}>
          Novels
        </div>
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
        paddingBottom: 112,
        maxWidth: isTablet ? 1180 : undefined,
        margin: '0 auto',
      }}
    >
      {header}

      {resume && <ContinueReadingBanner resume={resume} onOpen={() => openProgress(resume)} />}

      {spotlight.length > 0 && (
        <StaggeredEntrance>
          <FeaturedNovelHero candidates={spotlight} isTablet={isTablet} onOpen={openNovel} />
        </StaggeredEntrance>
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
          <NovelRail height={coverWidth * 1.5 + 48}>
            {shelfCards.map(({ item, novel }) => {
              const saved = progressByKey.get(item.key);
              return (
                <NovelCard
                  key={item.key}
                  novel={novel}
                  width={coverWidth}
                  onOpen={() => openNovel(novel)}
                  subtitle={saved?.chapterTitle || item.author || NOVEL_SOURCES[item.source].short}
                  progress={saved?.percent}
                />
              );
            })}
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
            <div key={i} style={{ width: coverWidth, flexShrink: 0 }}>
              <div
                style={{
                  width: coverWidth,
                  height: coverWidth * 1.5,
                  borderRadius: 12,
                  background: withAlpha(AppColors.petalWhite, 0.05),
                  border: `1px solid ${NovelColors.hairline}`,
                }}
              />
              <div style={{ marginTop: 9, height: 12, width: '82%', borderRadius: 6, background: withAlpha(AppColors.petalWhite, 0.06) }} />
              <div style={{ marginTop: 6, height: 10, width: '54%', borderRadius: 5, background: withAlpha(AppColors.petalWhite, 0.04) }} />
            </div>
          ))}
        </div>
      )}

      {homeError && !homeLoading && (
        <div
          style={{
            margin: '0 20px',
            padding: 16,
            borderRadius: 18,
            background: withAlpha(AppColors.error, 0.1),
            border: `1px solid ${withAlpha(AppColors.error, 0.32)}`,
          }}
        >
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
          <NovelRail height={coverWidth * 1.5 + 48}>
            {fresh.map((novel) => (
              <NovelCard key={novel.key} novel={novel} width={coverWidth} onOpen={() => openNovel(novel)} />
            ))}
          </NovelRail>
        </StaggeredEntrance>
      )}

      {popular.length > 0 && (
        <div>
          <NovelShelfHeader
            eyebrow="Top serials"
            title="Popular on WebNovel"
            accent={NOVEL_SOURCES.wn.accent}
            actionLabel="Search"
            onAction={() => setTab(1)}
          />
          <StaggeredEntrance>
            <NovelRail height={coverWidth * 1.5 + 48}>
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

      <div style={{ padding: '26px 20px 0' }}>
        <NovelLinkImportBar
          compact
          link={link}
          linkBusy={linkBusy}
          linkError={linkError}
          onChange={(value) => {
            setLink(value);
            setLinkError(null);
          }}
          onSubmit={() => void importLink()}
        />
      </div>
    </div>
  );

  const searchPane = (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        overflowY: 'auto',
        paddingBottom: 112,
        maxWidth: isTablet ? 920 : undefined,
        margin: '0 auto',
      }}
    >
      {header}
      <div style={{ padding: '18px 20px 0' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            height: 50,
            padding: '0 16px',
            borderRadius: 25,
            background: withAlpha(AppColors.shimmerBase, 0.84),
            border: `1px solid ${withAlpha(NovelColors.lilac, 0.28)}`,
            boxShadow: `0 12px 26px ${withAlpha(AppColors.black, 0.35)}`,
          }}
        >
          <Icon name="search" size={19} color={NovelColors.lilac} />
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

        <div style={{ marginTop: 14 }}>
          <NovelLinkImportBar
            link={link}
            linkBusy={linkBusy}
            linkError={linkError}
            onChange={(value) => {
              setLink(value);
              setLinkError(null);
            }}
            onSubmit={() => void importLink()}
          />
        </div>

        {results.length > 0 && (
          <div style={{ marginTop: 16, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {([
              ['all', 'All sources'],
              ['ddl', 'Divine Dao'],
              ['wn', 'WebNovel'],
            ] as const).map(([value, label]) => {
              const active = sourceFilter === value;
              return (
                <button
                  key={value}
                  type="button"
                  className="bare-button"
                  onClick={() => setSourceFilter(value)}
                  style={{
                    minHeight: 34,
                    padding: '0 13px',
                    borderRadius: 17,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    background: active ? withAlpha(NovelColors.lilac, 0.22) : withAlpha(AppColors.petalWhite, 0.05),
                    border: `1px solid ${active ? withAlpha(NovelColors.lilac, 0.55) : NovelColors.hairline}`,
                    ...AppTypography.outfitBold,
                    color: active ? AppColors.petalWhite : NovelColors.muted,
                    fontSize: 12,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        )}

        <div style={{ marginTop: 18 }}>
          {searching && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: NovelColors.muted }}>
              <Icon name="hourglass_top" size={16} color={NovelColors.lilac} />
              Searching the library…
            </div>
          )}
          {!searching && filteredResults.length > 0 && (
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: isTablet ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)',
                gap: 12,
              }}
            >
              {filteredResults.map((novel) => (
                <NovelResultRow key={novel.key} novel={novel} onOpen={() => openNovel(novel)} />
              ))}
            </div>
          )}
          {!searching && searchTouched && query.trim().length >= 2 && filteredResults.length === 0 && (
            <NovelEmpty
              icon="search_off"
              title="No story by that name"
              body="Try fewer words, switch sources, or paste a link above if you already know the story."
            />
          )}
          {!searchTouched && (
            <div style={{ paddingTop: 4 }}>
              <div style={{ ...AppTypography.outfitBold, fontSize: 10.5, letterSpacing: 1.5, color: NovelColors.muted }}>
                POPULAR SEARCHES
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
        paddingBottom: 112,
        maxWidth: isTablet ? 1040 : undefined,
        margin: '0 auto',
      }}
    >
      {header}
      <div style={{ padding: '20px 20px 0', display: 'flex', alignItems: 'flex-end', gap: 10 }}>
        <div style={{ flex: 1 }}>
          <div style={{ ...AppTypography.outfitBold, fontSize: 10.5, letterSpacing: 1.6, color: NovelColors.gold }}>
            OUR SHELF
          </div>
          <div style={{ marginTop: 4, fontFamily: Fonts.display, fontSize: 26, fontWeight: 700, color: AppColors.petalWhite }}>
            Stories we keep
          </div>
        </div>
        <span
          style={{
            padding: '4px 10px',
            borderRadius: 12,
            background: withAlpha(AppColors.petalWhite, 0.06),
            border: `1px solid ${NovelColors.hairline}`,
            fontSize: 11.5,
            color: NovelColors.muted,
          }}
        >
          {shelfCards.length} saved
        </span>
      </div>

      {shelfCards.length > 0 && (
        <div style={{ padding: '14px 20px 0', display: 'flex', gap: 8 }}>
          {([
            ['all', 'All'],
            ['reading', 'In progress'],
            ['queued', 'Not started'],
          ] as const).map(([value, label]) => {
            const active = shelfFilter === value;
            return (
              <button
                key={value}
                type="button"
                className="bare-button"
                onClick={() => setShelfFilter(value)}
                style={{
                  minHeight: 34,
                  padding: '0 14px',
                  borderRadius: 17,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: active ? withAlpha(NovelColors.gold, 0.2) : withAlpha(AppColors.petalWhite, 0.05),
                  border: `1px solid ${active ? withAlpha(NovelColors.gold, 0.52) : NovelColors.hairline}`,
                  ...AppTypography.outfitBold,
                  color: active ? NovelColors.gold : NovelColors.muted,
                  fontSize: 12,
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}

      {shelfCards.length === 0 ? (
        <NovelEmpty
          icon="auto_stories"
          title="Your shelf is empty"
          body="Save a story from the home shelf, or paste a link in Search and it will land here."
          actionLabel="Find a story"
          onAction={() => setTab(1)}
        />
      ) : filteredShelf.length === 0 ? (
        <NovelEmpty
          icon="filter_none"
          title="Nothing in this filter"
          body="Switch back to All to see every story on your shelf."
          actionLabel="Show all"
          onAction={() => setShelfFilter('all')}
        />
      ) : (
        <div
          style={{
            padding: '16px 20px 0',
            display: 'grid',
            gridTemplateColumns: isTablet ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)',
            gap: 12,
          }}
        >
          {filteredShelf.map(({ item, novel }) => {
            const saved = progressByKey.get(item.key);
            const subtitle = saved
              ? `${saved.chapterTitle || `Chapter ${saved.chapterN}`} · ${Math.round(saved.percent * 100)}%`
              : item.author || NOVEL_SOURCES[item.source].label;
            return (
              <NovelResultRow
                key={item.key}
                novel={novel}
                onOpen={() => openNovel(novel)}
                subtitle={subtitle}
                actionLabel={saved ? `Continue · ${saved.chapterN || 'ch.'}` : undefined}
                onAction={saved ? () => openProgress(saved) : undefined}
              />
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
