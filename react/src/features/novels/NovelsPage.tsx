import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { Prefs } from '../../core/system/prefs';
import { useViewport } from '../../core/system/viewport';
import { withAlpha } from '../../core/theme/colors';
import { Fonts } from '../../core/theme/typography';
import { useSource } from '../../core/utils/liveSource';
import { Icon } from '../../shared/widgets/Icon';
import { TvMediaNavHeader } from '../../shared/widgets/shelf/TvMediaNavHeader';
import {
  NovelBottomBar,
  NovelHeader,
  type NovelTabKey,
} from './NovelChrome';
import {
  ContinueReadingBanner,
  FeaturedNovelHero,
  NovelIndexRow,
  NovelResultRow,
} from './NovelHomeWidgets';
import {
  listDdlNovels,
  listWebNovelPopular,
  readCachedDdlNovels,
  readCachedWebNovelPopular,
  searchNovels,
} from './novelSources';
import {
  novelFromShelf,
  watchNovelLibrary,
  watchNovelProgress,
  type NovelProgress,
} from './novelsService';
import { NOVEL_SOURCES, NovelColors, novelReaderLink, type NovelSourceId, type NovelSummary } from './novelTypes';
import { NovelCard, NovelEmpty, NovelRail, NovelShelfHeader } from './NovelUi';

type SourceFilter = 'all' | NovelSourceId;
type ShelfFilter = 'all' | 'reading' | 'queued';

const VALID_TABS = new Set<NovelTabKey>(['home', 'search', 'reading', 'shelf']);
const RECENT_SEARCH_KEY = 'novels_recent_searches';
const BROWSE_GENRES = [
  'Fantasy',
  'Romance',
  'Action',
  'Cultivation',
  'Mystery',
  'Sci-Fi',
  'Slice of Life',
  'Comedy',
] as const;

function readRecentSearches(): string[] {
  try {
    const raw = Prefs.get(RECENT_SEARCH_KEY);
    if (!raw) return [];
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}

function writeRecentSearches(items: string[]): void {
  try {
    Prefs.set(RECENT_SEARCH_KEY, items.slice(0, 8));
  } catch {
    // Ignore storage errors in private browsing.
  }
}

export function NovelsPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const auth = useAuth();
  const { width } = useViewport();
  const isTablet = width >= 820;
  const userName = auth.currentUser ?? '';

  const rawTab = searchParams.get('tab') as NovelTabKey | null;
  const urlQuery = searchParams.get('q') ?? '';
  const tab: NovelTabKey = rawTab && VALID_TABS.has(rawTab) ? rawTab : urlQuery ? 'search' : 'home';

  const [fresh, setFresh] = useState<NovelSummary[]>(() => readCachedDdlNovels());
  const [popular, setPopular] = useState<NovelSummary[]>(() => readCachedWebNovelPopular());
  const [homeLoading, setHomeLoading] = useState(() => readCachedDdlNovels().length === 0);
  const [homeError, setHomeError] = useState(false);
  const [homeAttempt, setHomeAttempt] = useState(0);

  const [query, setQuery] = useState(urlQuery);
  const [results, setResults] = useState<NovelSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchTouched, setSearchTouched] = useState(Boolean(urlQuery));
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');
  const [shelfFilter, setShelfFilter] = useState<ShelfFilter>('all');
  const [recentSearches, setRecentSearches] = useState<string[]>(() => readRecentSearches());

  const searchRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const shelf = useSource(() => watchNovelLibrary(), [], []);
  const progress = useSource(() => watchNovelProgress(userName), [userName], []);

  const setTab = useCallback(
    (next: NovelTabKey, nextQuery?: string) => {
      const params = new URLSearchParams(searchParams);
      if (next === 'home') params.delete('tab');
      else params.set('tab', next);
      if (nextQuery !== undefined) {
        if (nextQuery.trim()) params.set('q', nextQuery.trim());
        else params.delete('q');
      } else if (next !== 'search') {
        params.delete('q');
      }
      setSearchParams(params, { replace: true });
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    },
    [searchParams, setSearchParams],
  );

  const saveRecentSearch = useCallback((term: string) => {
    const clean = term.trim();
    if (clean.length < 2) return;
    setRecentSearches((prev) => {
      const next = [clean, ...prev.filter((item) => item.toLowerCase() !== clean.toLowerCase())].slice(0, 8);
      writeRecentSearches(next);
      return next;
    });
  }, []);

  const removeRecentSearch = useCallback((term: string) => {
    setRecentSearches((prev) => {
      const next = prev.filter((item) => item !== term);
      writeRecentSearches(next);
      return next;
    });
  }, []);

  const submitSearch = useCallback(
    (override?: string) => {
      const value = (override ?? query).trim();
      setQuery(value);
      setSearchTouched(Boolean(value));
      if (value) saveRecentSearch(value);
      setTab('search', value);
    },
    [query, saveRecentSearch, setTab],
  );

  useEffect(() => {
    let alive = true;
    const force = homeAttempt > 0;
    const hasDdlSeed = readCachedDdlNovels().length > 0;
    if (force || !hasDdlSeed) setHomeLoading(true);
    setHomeError(false);
    void Promise.allSettled([listDdlNovels(1, 24, force), listWebNovelPopular(force)])
      .then(([ddlResult, wnResult]) => {
        if (!alive) return;
        const ddlRows = ddlResult.status === 'fulfilled' ? ddlResult.value : [];
        const wnRows = wnResult.status === 'fulfilled' ? wnResult.value : [];
        if (ddlRows.length > 0) setFresh(ddlRows);
        if (wnRows.length > 0) setPopular(wnRows);
        if (ddlRows.length === 0 && !hasDdlSeed) {
          setHomeError(true);
        }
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
    if (tab !== 'search') return;
    const timer = window.setTimeout(() => searchRef.current?.focus(), 60);
    return () => window.clearTimeout(timer);
  }, [tab]);

  const openNovel = (novel: NovelSummary) => {
    void navigate(`/novels/detail?key=${encodeURIComponent(novel.key)}`, { state: { novel } });
  };

  const resume = progress[0] ?? null;
  const shelfCards = useMemo(() => shelf.map((item) => ({ item, novel: novelFromShelf(item) })), [shelf]);
  const shelfNovelByKey = useMemo(() => {
    const map = new Map<string, NovelSummary>();
    for (const c of shelfCards) if (!map.has(c.item.key)) map.set(c.item.key, c.novel);
    return map;
  }, [shelfCards]);
  const progressByKey = useMemo(() => new Map(progress.map((item) => [item.key, item])), [progress]);

  const openProgress = (item: NovelProgress) => {
    const target = novelReaderLink(item.key, item.chapterId, {
      novel: shelfNovelByKey.get(item.key),
      chapterN: item.chapterN,
      chapterTitle: item.chapterTitle,
      percent: item.percent,
    });
    void navigate(target.to, target.state ? { state: target.state } : undefined);
  };
  const coverWidth = isTablet ? 136 : 114;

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

  const browseCatalog = useMemo(() => {
    const out: NovelSummary[] = [];
    const seen = new Set<string>();
    const max = Math.max(popular.length, fresh.length);
    for (let i = 0; i < max; i++) {
      for (const item of [popular[i], fresh[i]]) {
        if (!item || seen.has(item.key)) continue;
        seen.add(item.key);
        out.push(item);
      }
    }
    return out;
  }, [popular, fresh]);

  const filteredResults = useMemo(
    () => (sourceFilter === 'all' ? results : results.filter((item) => item.source === sourceFilter)),
    [results, sourceFilter],
  );

  const filteredBrowse = useMemo(
    () => (sourceFilter === 'all' ? browseCatalog : browseCatalog.filter((item) => item.source === sourceFilter)),
    [browseCatalog, sourceFilter],
  );

  const filteredShelf = useMemo(() => {
    if (shelfFilter === 'all') return shelfCards;
    if (shelfFilter === 'reading') return shelfCards.filter(({ item }) => progressByKey.has(item.key));
    return shelfCards.filter(({ item }) => !progressByKey.has(item.key));
  }, [shelfCards, shelfFilter, progressByKey]);

  const availableSources = useMemo(() => {
    const pool = query.trim().length >= 2 ? results : browseCatalog;
    const present = new Set<NovelSourceId>(pool.map((item) => item.source));
    if (sourceFilter !== 'all') present.add(sourceFilter);
    return (['ddl', 'nf', 'wn', 'fwn'] as const).filter((id) => present.has(id));
  }, [query, results, browseCatalog, sourceFilter]);

  const homePane = (
    <div style={{ maxWidth: isTablet ? 1120 : undefined, margin: '0 auto', paddingBottom: 48 }}>
      {resume && (
        <div>
          <ContinueReadingBanner resume={resume} onOpen={() => openProgress(resume)} />
          {progress.length > 1 && (
            <button
              type="button"
              className="bare-button"
              onClick={() => setTab('reading')}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                margin: '8px 18px 0',
                fontFamily: Fonts.body,
                fontSize: 12,
                fontWeight: 700,
                color: NovelColors.persimmon,
              }}
            >
              <span>{progress.length} stories in progress — see Reading</span>
              <Icon name="chevron_right" size={15} color={NovelColors.persimmon} />
            </button>
          )}
        </div>
      )}

      {spotlight.length > 0 && (
        <FeaturedNovelHero novels={spotlight} isTablet={isTablet} onOpen={openNovel} />
      )}

      <section aria-label="Browse by genre" style={{ paddingTop: 18 }}>
        <div
          className="no-scrollbar"
          style={{
            display: 'flex',
            gap: 8,
            overflowX: 'auto',
            padding: '0 18px',
          }}
        >
          {BROWSE_GENRES.map((genre) => (
            <button
              key={genre}
              type="button"
              className="bare-button eg-press"
              onClick={() => submitSearch(genre)}
              style={{
                flexShrink: 0,
                minHeight: 34,
                padding: '0 13px',
                borderRadius: 2,
                background: NovelColors.surface,
                border: `1px solid ${NovelColors.hairlineStrong}`,
                color: NovelColors.ink,
                fontFamily: Fonts.body,
                fontWeight: 600,
                fontSize: 12,
                whiteSpace: 'nowrap',
              }}
            >
              {genre}
            </button>
          ))}
        </div>
      </section>

      {shelfCards.length > 0 && (
        <section>
          <NovelShelfHeader
            title="Saved for later"
            count={`${shelfCards.length}`}
            actionLabel="See all"
            onAction={() => setTab('shelf')}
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

      {popular.length > 0 && (
        <section>
          <NovelShelfHeader
            title="Popular stories"
            count={`${popular.length}`}
            actionLabel="Browse all"
            onAction={() => setTab('search')}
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

      <section>
        <NovelShelfHeader
          title="Latest updates"
          count={fresh.length > 0 ? `${fresh.length}` : undefined}
          actionLabel="Search"
          onAction={() => setTab('search')}
        />

        {homeLoading && fresh.length === 0 && (
          <div style={{ padding: '0 18px', display: 'flex', flexDirection: 'column', gap: 10 }} aria-busy="true" aria-label="Loading latest updates">
            {Array.from({ length: 4 }, (_, i) => (
              <div
                key={i}
                className="eg-shimmer"
                style={{
                  height: 48,
                  borderRadius: 2,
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
              Our novel catalogs did not answer. Your saved shelf still works.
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
            {fresh.slice(0, 12).map((novel, idx) => (
              <NovelIndexRow key={novel.key} index={idx + 1} novel={novel} onOpen={() => openNovel(novel)} />
            ))}
          </div>
        )}
      </section>
    </div>
  );

  const searchPane = (
    <div style={{ maxWidth: isTablet ? 980 : undefined, margin: '0 auto', padding: '16px 18px 48px' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          height: 44,
          padding: '0 12px',
          borderRadius: 3,
          background: NovelColors.surface,
          border: `1px solid ${query.trim() ? NovelColors.persimmon : NovelColors.hairlineStrong}`,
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
          onKeyDown={(e) => {
            if (e.key === 'Enter' && query.trim().length >= 2) {
              saveRecentSearch(query);
            }
          }}
          placeholder="Search novels by title or genre…"
          aria-label="Search novels"
          enterKeyHint="search"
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
            onClick={() => {
              setQuery('');
              setSearchTouched(false);
              setTab('search', '');
            }}
            style={{ display: 'flex', alignItems: 'center' }}
          >
            <Icon name="close" size={18} color={NovelColors.muted} />
          </button>
        )}
      </div>

      {(availableSources.length > 1 || sourceFilter !== 'all') && (
        <div style={{ marginTop: 12, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {([
            ['all', 'All sources'],
            ...availableSources.map((id) => [id, NOVEL_SOURCES[id].short] as const),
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

      {query.trim().length < 2 ? (
        <div style={{ marginTop: 16 }}>
          {recentSearches.length > 0 && (
            <div style={{ marginBottom: 18 }}>
              <div style={{ fontFamily: Fonts.body, fontWeight: 700, fontSize: 11, letterSpacing: 0.6, textTransform: 'uppercase', color: NovelColors.dim }}>
                Recent searches
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                {recentSearches.map((term) => (
                  <div
                    key={term}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      borderRadius: 2,
                      background: NovelColors.surface,
                      border: `1px solid ${NovelColors.hairlineStrong}`,
                    }}
                  >
                    <button
                      type="button"
                      className="bare-button"
                      onClick={() => submitSearch(term)}
                      style={{
                        minHeight: 32,
                        padding: '0 8px 0 10px',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        color: NovelColors.ink,
                        fontFamily: Fonts.body,
                        fontWeight: 600,
                        fontSize: 12.5,
                      }}
                    >
                      <Icon name="history" size={14} color={NovelColors.dim} />
                      <span>{term}</span>
                    </button>
                    <button
                      type="button"
                      className="bare-button"
                      aria-label={`Remove ${term} from recent searches`}
                      onClick={() => removeRecentSearch(term)}
                      style={{
                        width: 28,
                        height: 32,
                        display: 'grid',
                        placeItems: 'center',
                      }}
                    >
                      <Icon name="close" size={13} color={NovelColors.dim} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div>
            <div style={{ fontFamily: Fonts.body, fontWeight: 700, fontSize: 11, letterSpacing: 0.6, textTransform: 'uppercase', color: NovelColors.dim }}>
              Browse by genre
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
              {BROWSE_GENRES.map((term) => (
                <button
                  key={term}
                  type="button"
                  className="bare-button"
                  onClick={() => submitSearch(term)}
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

          {filteredBrowse.length > 0 && (
            <div style={{ marginTop: 22 }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'baseline',
                  justifyContent: 'space-between',
                  marginBottom: 10,
                }}
              >
                <div style={{ fontFamily: Fonts.display, fontWeight: 700, fontSize: 22, color: NovelColors.ink }}>
                  Browse catalog
                </div>
                <span style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums', color: NovelColors.dim }}>
                  {filteredBrowse.length} stories
                </span>
              </div>
              <div style={{ borderTop: `1px solid ${NovelColors.hairline}` }}>
                {filteredBrowse.map((novel) => (
                  <NovelResultRow key={novel.key} novel={novel} onOpen={() => openNovel(novel)} />
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div style={{ marginTop: 14 }}>
          {searching && (
            <div className="eg-panel-enter" style={{ display: 'flex', flexDirection: 'column', gap: 10 }} aria-busy="true" aria-label="Searching novels">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: NovelColors.muted }}>
                <span className="eg-search-pulse" style={{ display: 'inline-flex' }}>
                  <Icon name="hourglass_top" size={16} color={NovelColors.persimmon} />
                </span>
                Searching the library…
              </div>
              {Array.from({ length: 4 }, (_, i) => (
                <div key={i} className="eg-shimmer" style={{ height: 56, borderRadius: 2, border: `1px solid ${NovelColors.hairline}` }} />
              ))}
            </div>
          )}
          {!searching && filteredResults.length > 0 && (
            <div className="eg-view-enter" style={{ borderTop: `1px solid ${NovelColors.hairline}` }}>
              {filteredResults.map((novel) => (
                <NovelResultRow
                  key={novel.key}
                  novel={novel}
                  onOpen={() => {
                    saveRecentSearch(query);
                    openNovel(novel);
                  }}
                />
              ))}
            </div>
          )}
          {!searching && searchTouched && filteredResults.length === 0 && (
            <NovelEmpty
              icon="search_off"
              title="No story by that name"
              body="Try fewer words, a different title, or switch the source filter above."
            />
          )}
        </div>
      )}
    </div>
  );

  const readingPane = (
    <div style={{ maxWidth: isTablet ? 980 : undefined, margin: '0 auto', padding: '18px 18px 48px' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 }}>
        <h2 style={{ margin: 0, fontFamily: Fonts.display, fontSize: 26, fontWeight: 700, color: NovelColors.ink }}>
          Currently reading
        </h2>
        <span style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums', color: NovelColors.dim }}>
          {progress.length} in progress
        </span>
      </div>

      {progress.length === 0 ? (
        <NovelEmpty
          icon="auto_stories"
          title="Nothing in progress yet"
          body="Open any story from Home or Search and your place will be saved here."
          actionLabel="Browse Home"
          onAction={() => setTab('home')}
        />
      ) : (
        <div style={{ marginTop: 14, borderTop: `1px solid ${NovelColors.hairline}` }}>
          {progress.map((item) => {
            const summary: NovelSummary = shelfNovelByKey.get(item.key) ?? {
                  key: item.key,
                  source: item.source,
                  sourceId: item.key.split(':').slice(1).join(':'),
                  slug: '',
                  title: item.title,
                  author: '',
                  coverUrl: item.coverUrl,
                  synopsis: '',
                  genres: [],
                  status: '',
                  chapterCount: 0,
                  updatedAt: item.updatedAt,
                  url: '',
                };
            const pct = Math.max(4, Math.min(100, Math.round(item.percent * 100)));
            const subtitle = `${item.chapterTitle || `Chapter ${item.chapterN || 1}`} · ${pct}%`;
            return (
              <NovelResultRow
                key={item.key}
                novel={summary}
                onOpen={() => openNovel(summary)}
                subtitle={subtitle}
                actionLabel={`Continue · Ch. ${item.chapterN || 1}`}
                onAction={() => openProgress(item)}
              />
            );
          })}
        </div>
      )}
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
          body="Save any story from Home or Search and it will land here."
          actionLabel="Find a story"
          onAction={() => setTab('search')}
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
      <TvMediaNavHeader currentRoute="/novels" />
      <NovelHeader
        activeTab={tab}
        isTablet={isTablet}
        query={query}
        shelfCount={shelfCards.length}
        readingCount={progress.length}
        searchInputRef={searchRef}
        backLabel={auth.isCinemaOnlyUser ? 'Back to Cinema' : 'Back to Dashboard'}
        onBack={() => void navigate(auth.isCinemaOnlyUser ? '/cinema' : '/dashboard')}
        onSelectTab={(next) => setTab(next)}
        onQueryChange={(value) => {
          setQuery(value);
          setSearchTouched(Boolean(value.trim()));
        }}
        onSearchSubmit={submitSearch}
      />
      <div ref={scrollRef} style={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden' }}>
        <div key={tab} className="eg-view-enter">
          {tab === 'home' && homePane}
          {tab === 'search' && searchPane}
          {tab === 'reading' && readingPane}
          {tab === 'shelf' && shelfPane}
        </div>
      </div>
      {!isTablet && (
        <NovelBottomBar
          activeTab={tab}
          readingCount={progress.length}
          shelfCount={shelfCards.length}
          onSelectTab={(next) => setTab(next)}
        />
      )}
    </div>
  );
}
