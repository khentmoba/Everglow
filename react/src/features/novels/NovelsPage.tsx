import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { useViewport } from '../../core/system/viewport';
import { withAlpha } from '../../core/theme/colors';
import { Fonts } from '../../core/theme/typography';
import { useSource } from '../../core/utils/liveSource';
import { Icon } from '../../shared/widgets/Icon';
import { MediaSectionMenuButton } from '../../shared/widgets/shelf/MediaSectionMenuButton';
import {
  ContinueReadingBanner,
  FeaturedNovelHero,
  NovelIndexRow,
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
    }, 320);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query]);

  useEffect(() => {
    if (tab !== 1) return;
    const timer = window.setTimeout(() => searchRef.current?.focus(), 60);
    return () => window.clearTimeout(timer);
  }, [tab]);

  const openNovel = (novel: NovelSummary) => {
    void navigate(`/novels/detail?key=${encodeURIComponent(novel.key)}`, { state: { novel } });
  };

  const openProgress = (item: NovelProgress) => {
    const shelfMatch = shelf.find((saved) => saved.key === item.key);
    const target = novelReaderLink(item.key, item.chapterId, {
      novel: shelfMatch ? novelFromShelf(shelfMatch) : undefined,
      chapterN: item.chapterN,
      chapterTitle: item.chapterTitle,
      percent: item.percent,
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
  const coverWidth = isTablet ? 132 : 112;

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

  const filteredResults = useMemo(
    () => (sourceFilter === 'all' ? results : results.filter((item) => item.source === sourceFilter)),
    [results, sourceFilter],
  );

  const filteredShelf = useMemo(() => {
    if (shelfFilter === 'all') return shelfCards;
    if (shelfFilter === 'reading') return shelfCards.filter(({ item }) => progressByKey.has(item.key));
    return shelfCards.filter(({ item }) => !progressByKey.has(item.key));
  }, [shelfCards, shelfFilter, progressByKey]);

  const topChrome = (
    <header
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 8,
        background: NovelColors.ground,
        borderBottom: `1px solid ${NovelColors.hairline}`,
      }}
    >
      <div
        style={{
          maxWidth: isTablet ? 1120 : undefined,
          margin: '0 auto',
          padding: '12px 18px 10px',
          paddingTop: 'calc(12px + env(safe-area-inset-top, 0px))',
          display: 'flex',
          alignItems: 'center',
          gap: 11,
        }}
      >
        <MediaSectionMenuButton currentRoute="/novels" />
        <div style={{ flex: 1, minWidth: 0 }}>
          <h1
            style={{
              margin: 0,
              fontFamily: Fonts.display,
              fontWeight: 700,
              fontSize: 28,
              lineHeight: '28px',
              color: NovelColors.ink,
              letterSpacing: -0.2,
            }}
          >
            Novels
          </h1>
          <div style={{ marginTop: 2, fontFamily: Fonts.body, fontSize: 11.5, color: NovelColors.muted }}>
            Serial stories, one chapter at a time
          </div>
        </div>
        <button
          type="button"
          className="bare-button"
          aria-label="Add a story link"
          onClick={() => setTab(1)}
          style={{
            minHeight: 34,
            padding: '0 10px',
            borderRadius: 2,
            border: `1px solid ${withAlpha(NovelColors.persimmon, 0.55)}`,
            color: NovelColors.persimmon,
            fontFamily: Fonts.body,
            fontWeight: 700,
            fontSize: 11,
            letterSpacing: 0.6,
            textTransform: 'uppercase',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            flexShrink: 0,
          }}
        >
          <Icon name="link" size={14} color={NovelColors.persimmon} />
          Paste URL
        </button>
      </div>

      <nav
        aria-label="Novels sections"
        style={{
          maxWidth: isTablet ? 1120 : undefined,
          margin: '0 auto',
          padding: '0 18px 10px',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        {([
          [0, 'Home', 'Home'],
          [1, 'Search', 'Search'],
          [2, 'Shelf', shelfCards.length > 0 ? `Shelf (${shelfCards.length})` : 'Shelf'],
        ] as const).map(([index, ariaLabel, label]) => {
          const active = tab === index;
          return (
            <button
              key={ariaLabel}
              type="button"
              className="bare-button"
              aria-label={ariaLabel}
              aria-current={active ? 'page' : undefined}
              onClick={() => setTab(index)}
              style={{
                minHeight: 32,
                padding: '0 12px',
                borderRadius: 2,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: active ? NovelColors.persimmon : 'transparent',
                border: active ? `1px solid ${NovelColors.persimmon}` : `1px solid ${NovelColors.hairline}`,
                color: active ? NovelColors.persimmonInk : NovelColors.muted,
                fontFamily: Fonts.body,
                fontWeight: 700,
                fontSize: 12,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {label}
            </button>
          );
        })}
      </nav>
    </header>
  );

  const home = (
    <div style={{ maxWidth: isTablet ? 1120 : undefined, margin: '0 auto', paddingBottom: 48 }}>
      {resume && <ContinueReadingBanner resume={resume} onOpen={() => openProgress(resume)} />}

      {spotlight.length > 0 && (
        <FeaturedNovelHero novels={spotlight} isTablet={isTablet} onOpen={openNovel} />
      )}

      {shelfCards.length > 0 && (
        <section>
          <NovelShelfHeader
            title="Saved for later"
            count={`${shelfCards.length}`}
            actionLabel="See all"
            onAction={() => setTab(2)}
          />
          <NovelRail height={Math.round(coverWidth * 1.5) + 54}>
            {shelfCards.map(({ item, novel }) => {
              const saved = progressByKey.get(item.key);
              const obi = saved
                ? `CH. ${saved.chapterN || 1} · ${Math.max(4, Math.round(saved.percent * 100))}%`
                : undefined;
              return (
                <NovelCard
                  key={item.key}
                  novel={novel}
                  width={coverWidth}
                  onOpen={() => openNovel(novel)}
                  subtitle={saved?.chapterTitle || item.author || NOVEL_SOURCES[item.source].short}
                  obiText={obi}
                  obiTone={saved ? 'persimmon' : 'auto'}
                  progress={saved?.percent}
                />
              );
            })}
          </NovelRail>
        </section>
      )}

      <section>
        <NovelShelfHeader
          title="New on Divine Dao Library"
          count={fresh.length > 0 ? `${fresh.length}` : undefined}
          actionLabel="Search"
          onAction={() => setTab(1)}
        />

        {homeLoading && fresh.length === 0 && (
          <div style={{ padding: '0 18px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {Array.from({ length: 4 }, (_, i) => (
              <div
                key={i}
                style={{
                  height: 48,
                  borderRadius: 2,
                  background: NovelColors.surface,
                  border: `1px solid ${NovelColors.hairline}`,
                }}
              />
            ))}
          </div>
        )}

        {homeError && !homeLoading && (
          <div
            style={{
              margin: '0 18px',
              padding: 15,
              borderRadius: 3,
              background: NovelColors.surface,
              border: `1px solid ${withAlpha(NovelColors.error, 0.45)}`,
            }}
          >
            <div style={{ fontFamily: Fonts.body, fontWeight: 700, fontSize: 13, color: NovelColors.ink }}>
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
                minHeight: 36,
                padding: '0 14px',
                borderRadius: 2,
                background: NovelColors.persimmon,
                color: NovelColors.persimmonInk,
                fontFamily: Fonts.body,
                fontWeight: 700,
                fontSize: 12,
              }}
            >
              Try again
            </button>
          </div>
        )}

        {fresh.length > 0 && (
          <div
            style={{
              borderTop: `1px solid ${NovelColors.hairline}`,
              display: 'grid',
              gridTemplateColumns: isTablet ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)',
            }}
          >
            {fresh.slice(0, 10).map((novel, idx) => (
              <NovelIndexRow key={novel.key} index={idx + 1} novel={novel} onOpen={() => openNovel(novel)} />
            ))}
          </div>
        )}
      </section>

      {popular.some((item) => !fresh.some((existing) => existing.key === item.key)) && (
        <section>
          <NovelShelfHeader
            title="Popular on WebNovel"
            actionLabel="Search"
            onAction={() => setTab(1)}
          />
          <NovelRail height={Math.round(coverWidth * 1.5) + 54}>
            {popular.map((novel) => (
              <NovelCard
                key={novel.key}
                novel={novel}
                width={coverWidth}
                onOpen={() => openNovel(novel)}
                subtitle={novel.chapterCount ? `${novel.chapterCount.toLocaleString()} chapters` : undefined}
                obiTone="ochre"
              />
            ))}
          </NovelRail>
        </section>
      )}

      <div style={{ padding: '24px 18px 0' }}>
        <NovelLinkImportBar
          link={link}
          linkBusy={linkBusy}
          linkError={linkError}
          onChange={(value) => {
            setLink(value);
            setLinkError(null);
          }}
          onSubmit={() => void importLink()}
          compact
        />
      </div>
    </div>
  );

  const searchPane = (
    <div style={{ maxWidth: isTablet ? 900 : undefined, margin: '0 auto', padding: '16px 18px 48px' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          height: 44,
          padding: '0 12px',
          borderRadius: 2,
          background: NovelColors.surface,
          border: `1px solid ${NovelColors.hairlineStrong}`,
        }}
      >
        <Icon name="search" size={18} color={NovelColors.persimmon} />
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
            color: NovelColors.ink,
            fontFamily: Fonts.body,
            fontSize: 14,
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
            ['ddl', NOVEL_SOURCES.ddl.short],
            ['wn', NOVEL_SOURCES.wn.short],
          ] as const).map(([value, label]) => {
            const active = sourceFilter === value;
            return (
              <button
                key={value}
                type="button"
                className="bare-button"
                onClick={() => setSourceFilter(value)}
                style={{
                  minHeight: 32,
                  padding: '0 11px',
                  borderRadius: 2,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: active ? NovelColors.persimmon : NovelColors.surface,
                  border: `1px solid ${active ? NovelColors.persimmon : NovelColors.hairline}`,
                  color: active ? NovelColors.persimmonInk : NovelColors.muted,
                  fontFamily: Fonts.body,
                  fontWeight: 700,
                  fontSize: 11.5,
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}

      <div style={{ marginTop: 14 }}>
        {searching && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: NovelColors.muted }}>
            <Icon name="hourglass_top" size={16} color={NovelColors.persimmon} />
            Searching the library…
          </div>
        )}
        {!searching && filteredResults.length > 0 && (
          <div style={{ borderTop: `1px solid ${NovelColors.hairline}` }}>
            {filteredResults.map((novel) => (
              <NovelResultRow key={novel.key} novel={novel} onOpen={() => openNovel(novel)} />
            ))}
          </div>
        )}
        {!searching && searchTouched && query.trim().length >= 2 && filteredResults.length === 0 && (
          <NovelEmpty
            icon="search_off"
            title="No story by that name"
            body="Try fewer words, switch source filter, or paste a link above."
          />
        )}
        {!searchTouched && (
          <div style={{ paddingTop: 10 }}>
            <div style={{ fontFamily: Fonts.body, fontWeight: 700, fontSize: 11, color: NovelColors.dim }}>
              Quick terms
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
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
                    minHeight: 34,
                    padding: '0 12px',
                    borderRadius: 2,
                    background: NovelColors.surface,
                    border: `1px solid ${NovelColors.hairlineStrong}`,
                    color: NovelColors.ink,
                    fontFamily: Fonts.body,
                    fontWeight: 600,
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
  );

  const shelfPane = (
    <div style={{ maxWidth: isTablet ? 980 : undefined, margin: '0 auto', padding: '18px 18px 48px' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 }}>
        <h2 style={{ margin: 0, fontFamily: Fonts.display, fontSize: 26, fontWeight: 700, color: NovelColors.ink }}>
          Stories we keep
        </h2>
        <span style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums', color: NovelColors.dim }}>
          {shelfCards.length} saved
        </span>
      </div>

      {shelfCards.length > 0 && (
        <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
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
                  minHeight: 32,
                  padding: '0 12px',
                  borderRadius: 2,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: active ? NovelColors.persimmon : NovelColors.surface,
                  border: `1px solid ${active ? NovelColors.persimmon : NovelColors.hairline}`,
                  color: active ? NovelColors.persimmonInk : NovelColors.muted,
                  fontFamily: Fonts.body,
                  fontWeight: 700,
                  fontSize: 11.5,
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
        <div style={{ marginTop: 14, borderTop: `1px solid ${NovelColors.hairline}` }}>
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
      {topChrome}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden' }}>
        {tab === 0 && home}
        {tab === 1 && searchPane}
        {tab === 2 && shelfPane}
      </div>
    </div>
  );
}
