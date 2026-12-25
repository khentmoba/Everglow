// Port of lib/features/cinema/presentation/widgets/tabs/cinema_search_tab.dart.
import { useEffect, useRef, useState } from 'react';
import { useValue } from '../../core/system/store';
import { TvMode } from '../../core/system/tvMode';
import { lineHeight } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { CircularProgress } from '../../shared/widgets/CircularProgress';
import { Icon } from '../../shared/widgets/Icon';
import { cinemaTopInset } from './CinemaLibraryTab';
import { NetflixColors, type MediaItem } from './cinemaTypes';
import { CinemaTabTitle, CinemaTextButton, NetflixPill, NetflixPosterCard } from './NetflixUi';
import { searchMulti } from './tmdbService';

type State = {
  results: MediaItem[];
  searching: boolean;
  page: number;
  hasMore: boolean;
  failed: boolean;
  loadingMore: boolean;
};
const RESET: State = { results: [], searching: false, page: 0, hasMore: false, failed: false, loadingMore: false };
type ResultType = 'all' | 'movie' | 'tv';
type Filters = { type: ResultType; years: string[] };
const NO_FILTERS: Filters = { type: 'all', years: [] };

const TV_KEYS = [
  'a', 'b', 'c', 'd', 'e', 'f',
  'g', 'h', 'i', 'j', 'k', 'l',
  'm', 'n', 'o', 'p', 'q', 'r',
  's', 't', 'u', 'v', 'w', 'x',
  'y', 'z', '1', '2', '3', '4',
  '5', '6', '7', '8', '9', '0',
] as const;

export function CinemaSearchTab({
  width,
  height,
  trendingGlobal,
  onMediaTap,
  onBrowse,
}: {
  width: number;
  height: number;
  trendingGlobal: MediaItem[];
  onMediaTap: (m: MediaItem) => void;
  /** The empty state's way out: the Browse shelves. */
  onBrowse: () => void;
}) {
  const isTv = useValue(TvMode.isTvMode);
  const isDesktop = isTv || width >= 1024;
  const h = isTv ? 32 : isDesktop ? 48 : 16;
  const cols = isTv ? (width >= 1400 ? 5 : 4) : isDesktop ? 6 : width >= 600 ? 5 : 3;
  const [query, setQuery] = useState('');
  const [state, setState] = useState<State>(RESET);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const stateRef = useRef(state);
  stateRef.current = state;
  const version = useRef(0);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(
    () => () => {
      version.current++;
      if (debounce.current) clearTimeout(debounce.current);
    },
    [],
  );

  const performSearch = async (q: string, page = 1) => {
    const v = version.current;
    const pending = { ...stateRef.current, searching: page === 1, loadingMore: page > 1, failed: false };
    stateRef.current = pending;
    setState(pending);
    try {
      const { results, totalPages } = await searchMulti(q, page, { failOnError: true });
      if (v !== version.current) return;
      const cur = stateRef.current;
      const seen = new Set(cur.results.map((m) => `${m.mediaType}:${m.tmdbId}`));
      const added = results.filter((m) => {
        const key = `${m.mediaType}:${m.tmdbId}`;
        if (m.isAnime || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      setState({
        ...cur,
        results: [...cur.results, ...added],
        page,
        // Real TMDB page count: an exact-multiple-of-20 result set used to
        // show one pointless extra Load More returning empty. A page with
        // nothing new (all anime-filtered / duplicates) also ends paging.
        hasMore: page < totalPages && added.length > 0 && page < 500,
        searching: false,
        loadingMore: false,
      });
    } catch {
      if (v !== version.current) return;
      setState({ ...stateRef.current, failed: true, searching: false, loadingMore: false });
    }
  };

  const onSearchChanged = (q: string) => {
    if (debounce.current) clearTimeout(debounce.current);
    const v = ++version.current;
    const next = { ...RESET, searching: q.trim().length > 0 };
    stateRef.current = next;
    setState(next);
    setFilters(NO_FILTERS);
    if (!q.trim()) return;
    debounce.current = setTimeout(() => {
      if (v === version.current) void performSearch(q.trim());
    }, 500);
  };

  const runSearch = (q: string) => {
    setQuery(q);
    onSearchChanged(q);
    if (debounce.current) clearTimeout(debounce.current);
    if (q.trim()) void performSearch(q.trim());
  };

  const year = new Date().getFullYear();
  const chips = [
    ...(
      [
        ['All', 'all'],
        ['Movies', 'movie'],
        ['TV shows', 'tv'],
      ] as const
    ).map(([label, value]) => ({
      label,
      selected: filters.type === value,
      onTap: () => setFilters((f) => ({ ...f, type: value })),
    })),
    ...[0, 1, 2].map((offset) => {
      const y = String(year - offset);
      const selected = filters.years.includes(y);
      return {
        label: y,
        selected,
        onTap: () => setFilters((f) => ({ ...f, years: selected ? f.years.filter((x) => x !== y) : [...f.years, y] })),
      };
    }),
    { label: 'Clear', selected: false, onTap: () => setFilters(NO_FILTERS) },
  ];

  let filtered = state.results;
  if (filters.type !== 'all') filtered = filtered.filter((i) => i.mediaType === filters.type);
  if (filters.years.length) filtered = filtered.filter((i) => filters.years.includes(i.year));

  // `caption` names the title under the art: a poster alone cannot confirm a match.
  const grid = (items: MediaItem[]) => (
    <div style={{ padding: `0 ${h}px`, display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: 10 }}>
      {items.map((item) => (
        <div key={`${item.mediaType}:${item.tmdbId}`}>
          <div style={{ aspectRatio: '0.67' }}>
            <NetflixPosterCard item={item} compact caption onTap={() => onMediaTap(item)} />
          </div>
        </div>
      ))}
    </div>
  );

  const heading = (text: string, top: number) => (
    <div
      style={{
        padding: `${top}px ${h}px 14px`,
        ...AppTypography.outfitHeading,
        fontSize: isDesktop ? 18 : 16,
        lineHeight: lineHeight(isDesktop ? 18 : 16),
        color: NetflixColors.textPrimary,
      }}
    >
      {text}
    </div>
  );

  const updateQuery = (nextQ: string) => {
    setQuery(nextQ);
    onSearchChanged(nextQ);
  };

  if (isTv) {
    return (
      <div
        style={{
          minHeight: height,
          padding: `${cinemaTopInset(width)}px ${h}px 40px`,
          display: 'flex',
          gap: 32,
          alignItems: 'flex-start',
        }}
      >
        <div style={{ width: 344, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <CinemaTabTitle title="Search" isDesktop />
          <div
            style={{
              background: NetflixColors.surface,
              borderRadius: 10,
              border: `1.5px solid ${NetflixColors.hairline}`,
              display: 'flex',
              alignItems: 'center',
              paddingRight: 8,
            }}
            onClick={() => input.current?.focus()}
          >
            <div style={{ width: 46, height: 48, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="search" size={21} color={NetflixColors.textSecondary} />
            </div>
            <input
              ref={input}
              value={query}
              placeholder="Search titles…"
              aria-label="Search movie and TV titles"
              className="cinema-search-input"
              onChange={(e) => updateQuery(e.target.value)}
              style={{
                flex: 1,
                minWidth: 0,
                border: 'none',
                outline: 'none', // ci:outline-none - input sits in search shell
                background: 'transparent',
                padding: '13px 0 13px 2px',
                ...AppTypography.outfitWhite,
                fontSize: 17,
                lineHeight: '24px',
                color: NetflixColors.textPrimary,
                caretColor: NetflixColors.accent,
              }}
            />
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
            <button
              type="button"
              className="bare-button"
              onClick={() => updateQuery(`${query} `)}
              style={{
                height: 44,
                borderRadius: 8,
                background: NetflixColors.surfaceElevated,
                border: `1px solid ${NetflixColors.hairline}`,
                ...AppTypography.outfitHeading,
                fontSize: 13,
                color: NetflixColors.textPrimary,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
              }}
            >
              <Icon name="space_bar" size={18} color={NetflixColors.textSecondary} />
              <span>Space</span>
            </button>
            <button
              type="button"
              className="bare-button"
              aria-label="Backspace"
              onClick={() => updateQuery(query.slice(0, -1))}
              style={{
                height: 44,
                borderRadius: 8,
                background: NetflixColors.surfaceElevated,
                border: `1px solid ${NetflixColors.hairline}`,
                ...AppTypography.outfitHeading,
                fontSize: 13,
                color: NetflixColors.textPrimary,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
              }}
            >
              <Icon name="backspace" size={17} color={NetflixColors.textSecondary} />
              <span>Del</span>
            </button>
            <button
              type="button"
              className="bare-button"
              aria-label="Clear search"
              onClick={() => updateQuery('')}
              style={{
                height: 44,
                borderRadius: 8,
                background: NetflixColors.surfaceElevated,
                border: `1px solid ${NetflixColors.hairline}`,
                ...AppTypography.outfitHeading,
                fontSize: 13,
                color: NetflixColors.textPrimary,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
              }}
            >
              <Icon name="close" size={17} color={NetflixColors.textSecondary} />
              <span>Clear</span>
            </button>
          </div>

          <div
            role="group"
            aria-label="On-screen TV keyboard"
            style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 7 }}
          >
            {TV_KEYS.map((ch) => (
              <button
                key={ch}
                type="button"
                className="bare-button"
                data-tv-autofocus={ch === 'a' ? 'true' : undefined}
                onClick={() => updateQuery(`${query}${ch}`)}
                style={{
                  height: 46,
                  borderRadius: 8,
                  background: NetflixColors.surface,
                  border: `1px solid ${NetflixColors.hairline}`,
                  ...AppTypography.outfitHeading,
                  fontSize: 16,
                  color: NetflixColors.textPrimary,
                  textTransform: 'uppercase',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {ch}
              </button>
            ))}
          </div>
        </div>

        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          {state.results.length > 0 && !state.searching && (
            <div
              data-tv-rail="true"
              className="no-scrollbar"
              style={{ marginBottom: 14, padding: '4px 2px', display: 'flex', alignItems: 'center', gap: 8, overflowX: 'auto' }}
            >
              {chips.map((c) => (
                <NetflixPill paddingX={13} key={c.label} label={c.label} selected={c.selected} onTap={c.onTap} />
              ))}
            </div>
          )}

          {state.searching ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }} aria-busy="true" aria-label="Searching titles">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <CircularProgress size={18} strokeWidth={2.5} color={NetflixColors.accent} />
                <span style={{ ...AppTypography.outfitWhite, fontSize: 14, color: NetflixColors.textSecondary }}>
                  Searching titles…
                </span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: 14 }}>
                {Array.from({ length: cols * 2 }).map((_, i) => (
                  <div key={i} className="eg-shimmer" style={{ aspectRatio: '2 / 3', borderRadius: 6 }} />
                ))}
              </div>
            </div>
          ) : !query.trim() ? (
            <div>
              {trendingGlobal.length > 0 && (
                <div style={{ marginBottom: 22 }}>
                  <div
                    style={{
                      marginBottom: 12,
                      ...AppTypography.outfitHeading,
                      fontSize: 18,
                      color: NetflixColors.textPrimary,
                    }}
                  >
                    Popular Searches
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                    {trendingGlobal.slice(0, 6).map((item) => (
                      <NetflixPill
                        paddingX={14}
                        key={`${item.mediaType}:${item.tmdbId}`}
                        label={item.title}
                        selected={false}
                        onTap={() => runSearch(item.title)}
                      />
                    ))}
                  </div>
                </div>
              )}
              <div
                style={{
                  marginBottom: 14,
                  ...AppTypography.outfitHeading,
                  fontSize: 18,
                  color: NetflixColors.textPrimary,
                }}
              >
                Popular Now
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: 14 }}>
                {trendingGlobal.map((item) => (
                  <div key={`${item.mediaType}:${item.tmdbId}`}>
                    <div style={{ aspectRatio: '0.67' }}>
                      <NetflixPosterCard item={item} compact caption onTap={() => onMediaTap(item)} />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div>
              {filtered.length === 0 && !state.failed && (
                <div style={{ padding: '48px 24px', textAlign: 'center' }}>
                  <Icon name="search_off" size={44} color={NetflixColors.textMuted} />
                  <div style={{ height: 12 }} />
                  <div style={{ ...AppTypography.outfitHeading, fontSize: 18, color: NetflixColors.textPrimary }}>
                    {state.results.length === 0 ? 'No results found' : 'No titles match these filters'}
                  </div>
                  <div style={{ height: 14 }} />
                  <button
                    type="button"
                    className="bare-button"
                    onClick={() => (state.results.length === 0 ? onBrowse() : setFilters(NO_FILTERS))}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      height: 46,
                      padding: '0 20px',
                      borderRadius: 24,
                      background: NetflixColors.textPrimary,
                      ...AppTypography.outfitHeading,
                      fontSize: 14,
                      color: NetflixColors.background,
                    }}
                  >
                    {state.results.length === 0 ? 'Browse movies' : 'Clear filters'}
                  </button>
                </div>
              )}
              {filtered.length > 0 && (
                <div
                  style={{
                    marginBottom: 12,
                    ...AppTypography.outfitWhite,
                    fontSize: 13.5,
                    color: NetflixColors.textMuted,
                  }}
                >
                  {`${filtered.length} ${filtered.length === 1 ? 'result' : 'results'} for “${query.trim()}”`}
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: 14 }}>
                {filtered.map((item) => (
                  <div key={`${item.mediaType}:${item.tmdbId}`}>
                    <div style={{ aspectRatio: '0.67' }}>
                      <NetflixPosterCard item={item} compact caption onTap={() => onMediaTap(item)} />
                    </div>
                  </div>
                ))}
              </div>
              {(state.failed || state.hasMore) && (
                <div style={{ paddingTop: 18, display: 'flex', justifyContent: 'center' }}>
                  <CinemaTextButton
                    background={NetflixColors.surface}
                    disabled={state.loadingMore}
                    onPressed={() => void performSearch(query.trim(), state.page + 1)}
                  >
                    {state.loadingMore ? 'Loading…' : state.failed ? 'Retry' : 'Load More'}
                  </CinemaTextButton>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    // A Column filling the screen: the spinner and empty state centre in what is left.
    <div style={{ minHeight: height, display: 'flex', flexDirection: 'column' }}>
      <div style={{ padding: `${cinemaTopInset(width)}px ${h}px 4px` }}>
        <CinemaTabTitle title="Search" isDesktop={isDesktop}>
          <div style={{ height: 14 }} />
        </CinemaTabTitle>
        <div
          style={{
            background: NetflixColors.surface,
            borderRadius: 8,
            border: `1px solid ${NetflixColors.hairline}`,
            display: 'flex',
            alignItems: 'center',
          }}
          onClick={() => input.current?.focus()}
        >
          <div style={{ width: 48, height: 48, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Icon name="search" size={21} color={NetflixColors.textSecondary} />
          </div>
          <input
            ref={input}
            value={query}
            placeholder="Search movie and TV titles"
            aria-label="Search movie and TV titles"
            className="cinema-search-input"
            onChange={(e) => {
              setQuery(e.target.value);
              onSearchChanged(e.target.value);
            }}
            style={{
              flex: 1,
              minWidth: 0,
              border: 'none',
              outline: 'none', // ci:outline-none - input sits in search shell
              background: 'transparent',
              padding: '15px 0 15px 4px',
              ...AppTypography.outfitWhite,
              fontSize: 16,
              lineHeight: '23px',
              color: NetflixColors.textPrimary,
              caretColor: NetflixColors.accent,
            }}
          />
          {query && (
            <button
              type="button"
              className="bare-button eg-press"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => {
                setQuery('');
                onSearchChanged('');
              }}
              style={{
                width: 48,
                height: 48,
                flexShrink: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: '50%',
              }}
            >
              <Icon name="close" size={18} color={NetflixColors.textMuted} />
            </button>
          )}
        </div>
      </div>

      {state.results.length > 0 && !state.searching && (
        <div
          className="no-scrollbar eg-panel-enter"
          style={{ margin: `10px ${h}px 4px`, padding: '2px 0', display: 'flex', alignItems: 'center', gap: 8, overflowX: 'auto', overflowY: 'hidden' }}
        >
          {chips.map((c) => (
            <NetflixPill paddingX={13} key={c.label} label={c.label} selected={c.selected} onTap={c.onTap} />
          ))}
          {/* Clear sits at the end of a scrolling row: give it room to show. */}
          <div style={{ flex: `0 0 ${h}px` }} />
        </div>
      )}

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>
        {state.searching ? (
          <div className="eg-panel-enter" style={{ padding: `20px ${h}px`, display: 'flex', flexDirection: 'column', gap: 16 }} aria-busy="true" aria-label="Searching titles">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <CircularProgress size={18} strokeWidth={2.5} color={NetflixColors.accent} />
              <span style={{ ...AppTypography.outfitWhite, fontSize: 13, color: NetflixColors.textSecondary }}>Searching titles…</span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${isDesktop ? 5 : 3}, minmax(0, 1fr))`, gap: 10 }}>
              {Array.from({ length: isDesktop ? 10 : 6 }).map((_, i) => (
                <div key={i} className="eg-shimmer" style={{ aspectRatio: '2 / 3', borderRadius: 6 }} />
              ))}
            </div>
          </div>
        ) : !query.trim() ? (
          <div className="eg-view-enter">
            {trendingGlobal.length > 0 && (
              <div style={{ padding: `20px ${h}px 14px` }}>
                <div
                  style={{
                    ...AppTypography.outfitHeading,
                    fontSize: isDesktop ? 18 : 16,
                    lineHeight: lineHeight(isDesktop ? 18 : 16),
                    color: NetflixColors.textPrimary,
                  }}
                >
                  Popular Searches
                </div>
                <div style={{ height: 12 }} />
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                  {trendingGlobal.slice(0, 6).map((item) => (
                    <NetflixPill paddingX={13}
                      key={`${item.mediaType}:${item.tmdbId}`}
                      label={item.title}
                      selected={false}
                      onTap={() => runSearch(item.title)}
                    />
                  ))}
                </div>
              </div>
            )}
            {heading('Popular Now', 20)}
            {grid(trendingGlobal)}
            <div style={{ height: 120 }} />
          </div>
        ) : (
          <div className="eg-view-enter">
            {filtered.length === 0 && !state.failed && (
              <div style={{ height: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 32px' }}>
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  <Icon name="search_off" size={42} color={NetflixColors.textMuted} />
                  <div style={{ height: 14 }} />
                  <div
                    style={{
                      ...AppTypography.outfitHeading,
                      fontSize: 17,
                      lineHeight: lineHeight(17),
                      color: NetflixColors.textPrimary,
                    }}
                  >
                    {state.results.length === 0 ? 'No results found' : 'No titles match these filters'}
                  </div>
                  <div style={{ height: 6 }} />
                  <div
                    style={{
                      textAlign: 'center',
                      ...AppTypography.outfitWhite,
                      fontSize: 13,
                      lineHeight: lineHeight(13),
                      color: NetflixColors.textMuted,
                    }}
                  >
                    {state.results.length === 0 ? 'Try a different title, or browse the movies.' : 'Clear the filters or load more titles.'}
                  </div>
                  <div style={{ height: 14 }} />
                  <button
                    type="button"
                    className="bare-button"
                    onClick={() => {
                      if (state.results.length === 0) {
                        onBrowse();
                      } else {
                        setFilters(NO_FILTERS);
                      }
                    }}
                    style={{
                      height: 44,
                      padding: '0 18px',
                      borderRadius: 22,
                      background: NetflixColors.textPrimary,
                      ...AppTypography.outfitHeading,
                      fontSize: 13,
                      lineHeight: lineHeight(13),
                      color: NetflixColors.background,
                    }}
                  >
                    {state.results.length === 0 ? 'Browse movies' : 'Clear filters'}
                  </button>
                </div>
              </div>
            )}
            {filtered.length > 0 && (
              <div
                style={{
                  padding: `2px ${h}px 10px`,
                  ...AppTypography.outfitWhite,
                  fontSize: 13,
                  lineHeight: lineHeight(13),
                  color: NetflixColors.textMuted,
                }}
              >
                {`${filtered.length} ${filtered.length === 1 ? 'result' : 'results'} for “${query.trim()}”`}
              </div>
            )}
            {grid(filtered)}
            {(state.failed || state.hasMore) && (
              <div style={{ padding: 16, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                {state.failed && (
                  <div
                    style={{
                      ...AppTypography.outfitWhite,
                      fontSize: 14,
                      lineHeight: lineHeight(14),
                      color: NetflixColors.textSecondary,
                    }}
                  >
                    Couldn’t search titles. Please try again.
                  </div>
                )}
                <CinemaTextButton background={NetflixColors.surface} disabled={state.loadingMore} onPressed={() => void performSearch(query.trim(), state.page + 1)}>
                  {state.loadingMore ? 'Loading…' : state.failed ? 'Retry' : 'Load More'}
                </CinemaTextButton>
              </div>
            )}
            <div style={{ height: 120 }} />
          </div>
        )}
      </div>
    </div>
  );
}
