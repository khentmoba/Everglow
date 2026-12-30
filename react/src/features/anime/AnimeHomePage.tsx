import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useOptimisticAuthPending } from '../../core/services/optimisticAuth';
import { Prefs } from '../../core/system/prefs';
import { useValue } from '../../core/system/store';
import { TvMode } from '../../core/system/tvMode';
import { Align, boxShadow, linear } from '../../core/theme/paint';
import { Icon } from '../../shared/widgets/Icon';
import type { MediaItem } from '../cinema/cinemaTypes';
import {
  currentAnimeSeason,
  fetchAnimexPage,
  type AnimexHistoryEntry,
  type AnimexPageKind,
} from './animeService';
import type { AnimexPlaylist } from './animexStores';
import { AnimeXTokens, bebasStyle, dmSansStyle } from './animeTokens';
import {
  AnimeXBadge,
  AnimeXFooter,
  AnimeXPosterRow,
  AnimeXRowSkeleton,
  AnimeXSectionHeader,
  AnimeXSpotlight,
  AnimeXTicker,
} from './AnimeUi';

export interface AnimeNavActions {
  width: number;
  height: number;
  userName: string;
  titleJapanese: boolean;
  library: MediaItem[];
  history: AnimexHistoryEntry[];
  continueWatching: AnimexHistoryEntry[];
  playlists: AnimexPlaylist[];
  onWatch: (item: MediaItem, episode?: number) => void;
  /** Open the title's watch page scrolled to its about synopsis. */
  onInfo: (item: MediaItem) => void;
  onTrailer: (item: MediaItem) => void;
  onNavigate: (page: AnimexPageKind) => void;
  onPresetBrowse: (preset: { sort?: string; status?: string; season?: string; year?: number; genre?: string }) => void;
  onToggleLibrary: (item: MediaItem, add: boolean) => void;
  onClearHistory: (entries: AnimexHistoryEntry[]) => Promise<void>;
  onOpenDmca: () => void;
  onOpenSearch: () => void;
}

interface HomeRowState {
  id: string;
  title: string;
  icon: string;
  loading: boolean;
  items: MediaItem[];
}

export function ContinueWatchingCard({ entry, onClick, width }: { entry: AnimexHistoryEntry; onClick: () => void; width: number }) {
  const [hovered, setHovered] = useState(false);
  const badgeLabel = entry.isMovie
    ? 'MOVIE'
    : entry.totalEpisodes > 1
      ? `EP ${entry.episode}/${entry.totalEpisodes}`
      : `EP ${entry.episode}`;
  const baseResume = entry.isMovie ? 'Resume movie' : `Resume Episode ${entry.episode}`;
  const resumeSec = entry.resumeSeconds;
  const resumeLabel =
    resumeSec != null && resumeSec > 0
      ? `${baseResume} · ${Math.floor(resumeSec / 60)}:${String(resumeSec % 60).padStart(2, '0')}`
      : baseResume;

  return (
    <button
      type="button"
      className="bare-button tv-poster-card"
      data-animex-card="continue"
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        position: 'relative',
        width,
        height: 200,
        flexShrink: 0,
        borderRadius: AnimeXTokens.radius2xl,
        border: `1px solid ${hovered ? AnimeXTokens.accent : AnimeXTokens.border}`,
        boxShadow: boxShadow([{ color: '#0000004D', blur: 16, offset: [0, 6] }]),
        overflow: 'hidden',
        textAlign: 'left',
        transform: hovered ? 'translateY(-3px)' : undefined,
        transition: 'transform 180ms ease, border-color 180ms ease',
      }}
    >
      <div style={{ position: 'absolute', inset: 0, background: AnimeXTokens.surfaceRaised }}>
        {entry.posterUrl && (
          <img
            loading="lazy"
            decoding="async"
            src={entry.posterUrl}
            alt={entry.title}
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        )}
      </div>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: linear(['rgba(0,0,0,0.9)', 'rgba(0,0,0,0.55)'], {
            begin: Align.centerLeft,
            end: Align.centerRight,
          }),
        }}
      />
      <div style={{ position: 'absolute', left: 14, right: 62, bottom: 14, display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
        <AnimeXBadge label={badgeLabel} kind="airing" />
        <div style={{ height: 10 }} />
        <div className="clamp-2" style={bebasStyle({ size: 24, color: '#FFFFFF' })}>
          {entry.title}
        </div>
        <div style={{ height: 6 }} />
        <div className="ellipsis" style={{ ...dmSansStyle({ size: 12, color: '#FFFFFF', weight: 600 }), maxWidth: '100%' }}>
          {resumeLabel}
        </div>
        {entry.progress != null && (
          <>
            <div style={{ height: 10 }} />
            <div style={{ width: '100%', height: 3, borderRadius: 3, background: 'rgba(255,255,255,0.15)', overflow: 'hidden' }}>
              <div style={{ width: `${Math.min(100, Math.max(0, entry.progress * 100))}%`, height: '100%', background: AnimeXTokens.accent }} />
            </div>
          </>
        )}
      </div>
      <div
        style={{
          position: 'absolute',
          right: 12,
          top: '50%',
          transform: 'translateY(-50%)',
          width: 40,
          height: 40,
          borderRadius: '50%',
          background: AnimeXTokens.accent,
          boxShadow: boxShadow([{ color: 'rgba(194,24,91,0.45)', blur: 12 }]),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Icon name="play_arrow" size={24} color="#FFFFFF" />
      </div>
    </button>
  );
}

const ANIME_HOME_CACHE_KEY = 'anime_home_cache_v1';
const ANIME_HOME_FRESH_MS = 10 * 60 * 1000;

function readAnimeHomeCache(japaneseTitle: boolean): { savedAt: number; rows: Record<string, MediaItem[]> } | null {
  try {
    const raw = Prefs.get(ANIME_HOME_CACHE_KEY);
    if (!raw) return null;
    const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { savedAt?: number; japaneseTitle?: boolean; rows?: Record<string, MediaItem[]> };
    if (!parsed || typeof parsed !== 'object' || parsed.japaneseTitle !== japaneseTitle || !parsed.rows || typeof parsed.savedAt !== 'number') return null;
    const revived: Record<string, MediaItem[]> = {};
    for (const [k, list] of Object.entries(parsed.rows)) {
      if (!Array.isArray(list)) continue;
      revived[k] = list.map((m) => ({ ...m, addedAt: new Date(m.addedAt ?? 0) }));
    }
    return { savedAt: parsed.savedAt, rows: revived };
  } catch {
    return null;
  }
}

function writeAnimeHomeCache(japaneseTitle: boolean, rows: Record<string, MediaItem[]>): void {
  try {
    Prefs.set(ANIME_HOME_CACHE_KEY, { savedAt: Date.now(), japaneseTitle, rows });
  } catch {
    // Ignore storage quota failures.
  }
}

function DeferredAnimeRow({
  eager,
  fallback,
  children,
}: {
  eager: boolean;
  fallback: ReactNode;
  children: ReactNode;
}) {
  const [visible, setVisible] = useState(eager);
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (visible) return;
    const node = hostRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '320px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);

  return <div ref={hostRef}>{visible ? children : fallback}</div>;
}

export function AnimeXHomePage({ nav }: { nav: AnimeNavActions }) {
  const isTv = useValue(TvMode.isTvMode);
  const { season: curSeason, year: curYear } = currentAnimeSeason();
  const initialCache = useRef(readAnimeHomeCache(nav.titleJapanese));
  const [rows, setRows] = useState<HomeRowState[]>(() => {
    const cached = initialCache.current?.rows;
    const mk = (id: string, title: string, icon: string): HomeRowState => {
      const items = cached?.[id] ?? [];
      return { id, title, icon, loading: items.length === 0, items };
    };
    return [
      mk('trending', 'Trending This Week', 'trending_up'),
      mk('airing', 'Top Airing', 'local_fire_department'),
      mk('seasonal', `${curSeason} ${curYear}`, 'bolt'),
      mk('popular', 'Most Popular', 'star'),
      mk('completed', 'Recently Completed', 'check_circle_outline'),
    ];
  });
  const [retryCount, setRetryCount] = useState(0);
  const authPending = useOptimisticAuthPending();

  useEffect(() => {
    const cached = readAnimeHomeCache(nav.titleJapanese);
    const hasAllCached =
      cached != null &&
      ['trending', 'airing', 'seasonal', 'popular', 'completed'].every((id) => (cached.rows[id]?.length ?? 0) > 0);
    if (retryCount === 0 && hasAllCached && Date.now() - cached.savedAt < ANIME_HOME_FRESH_MS) {
      setRows((prev) => prev.map((r) => ({ ...r, loading: false, items: cached.rows[r.id] ?? r.items })));
      return;
    }
    if (authPending) return;
    let alive = true;
    const { season, year } = currentAnimeSeason();
    const specs: { id: string; opts: Parameters<typeof fetchAnimexPage>[0] }[] = [
      { id: 'trending', opts: { sort: 'TRENDING_DESC', perPage: 18, japaneseTitle: nav.titleJapanese } },
      { id: 'airing', opts: { sort: 'SCORE_DESC', status: 'RELEASING', perPage: 18, japaneseTitle: nav.titleJapanese } },
      { id: 'seasonal', opts: { season, seasonYear: year, sort: 'POPULARITY_DESC', perPage: 18, japaneseTitle: nav.titleJapanese } },
      { id: 'popular', opts: { sort: 'POPULARITY_DESC', perPage: 18, japaneseTitle: nav.titleJapanese } },
      { id: 'completed', opts: { sort: 'END_DATE_DESC', status: 'FINISHED', perPage: 18, japaneseTitle: nav.titleJapanese } },
    ];
    const collected: Record<string, MediaItem[]> = { ...(cached?.rows ?? {}) };
    let remaining = specs.length;
    for (const spec of specs) {
      fetchAnimexPage(spec.opts)
        .then((res) => {
          if (!alive) return;
          if (res.items.length > 0) collected[spec.id] = res.items;
          setRows((prev) =>
            prev.map((r) =>
              r.id === spec.id ? { ...r, loading: false, items: res.items.length > 0 ? res.items : r.items } : r,
            ),
          );
        })
        .catch(() => {
          if (!alive) return;
          setRows((prev) => prev.map((r) => (r.id === spec.id ? { ...r, loading: false } : r)));
        })
        .finally(() => {
          remaining--;
          if (remaining === 0 && Object.keys(collected).length > 0) {
            writeAnimeHomeCache(nav.titleJapanese, collected);
          }
        });
    }
    return () => {
      alive = false;
    };
  }, [nav.titleJapanese, retryCount, authPending]);

  const cardWidth = nav.width < 600 ? AnimeXTokens.rowPosterWidthMobile : AnimeXTokens.rowPosterWidthDesktop;
  const continueWidth =
    nav.width < 600 ? 280 : nav.width < 1200 ? Math.floor((nav.width - 48 - 14) / 2) : Math.floor((nav.width - 48 - 28) / 3);
  const trending = rows[0];
  const airing = rows[1];
  const allFailed = rows.every((r) => !r.loading && r.items.length === 0);

  const viewAllForRow = (id: string) => {
    const { season, year } = currentAnimeSeason();
    if (id === 'trending') nav.onPresetBrowse({ sort: 'TRENDING_DESC' });
    else if (id === 'airing') nav.onPresetBrowse({ sort: 'SCORE_DESC', status: 'RELEASING' });
    else if (id === 'seasonal') nav.onPresetBrowse({ season, year, sort: 'POPULARITY_DESC' });
    else if (id === 'popular') nav.onPresetBrowse({ sort: 'POPULARITY_DESC' });
    else if (id === 'completed') nav.onPresetBrowse({ sort: 'END_DATE_DESC', status: 'FINISHED' });
  };

  const { continueWatching } = nav;
  const continueIndex = useMemo(() => {
    const byAnilist = new Map<number, (typeof continueWatching)[number]>();
    const byTmdb = new Map<number, (typeof continueWatching)[number]>();
    for (const e of continueWatching) {
      const aId = e.savedItem?.anilistId;
      if (aId != null && !byAnilist.has(aId)) byAnilist.set(aId, e);
      const tId = e.savedItem?.tmdbId;
      if (tId != null && tId > 0 && !byTmdb.has(tId)) byTmdb.set(tId, e);
    }
    return { byAnilist, byTmdb };
  }, [continueWatching]);

  const resumeFor = useCallback(
    (item: MediaItem) => {
      const entry =
        (item.anilistId != null ? continueIndex.byAnilist.get(item.anilistId) : undefined) ??
        (item.tmdbId > 0 ? continueIndex.byTmdb.get(item.tmdbId) : undefined);
      return entry ? { episode: entry.episode, resumeSeconds: entry.resumeSeconds } : undefined;
    },
    [continueIndex],
  );

  const heroItems = useMemo(() => {
    const resume = continueWatching[0]?.savedItem;
    if (resume) return [resume];
    return trending.items.slice(0, 5);
  }, [continueWatching, trending.items]);

  return (
    <div style={{ paddingBottom: 64, minHeight: '100%', display: 'flex', flexDirection: 'column' }}>
      <AnimeXSpotlight
        items={heroItems}
        loading={trending.loading}
        width={nav.width}
        height={nav.height}
        resumeFor={resumeFor}
        latestResume={
          nav.continueWatching[0]
            ? {
                title: nav.continueWatching[0].title,
                episode: nav.continueWatching[0].episode,
                onTap: () => {
                  const e = nav.continueWatching[0]!;
                  if (e.savedItem) nav.onWatch(e.savedItem, e.episode);
                },
              }
            : undefined
        }
        onWatch={(it) => nav.onWatch(it)}
        onMoreInfo={(it) => nav.onInfo(it)}
        onTrailer={nav.onTrailer}
      />

      {nav.continueWatching.length > 0 && (
        <div style={{ marginTop: 24, marginBottom: 40 }}>
          <div style={{ padding: '0 24px' }}>
            <AnimeXSectionHeader
              icon="play_circle_filled"
              title="Continue Watching"
              viewAllLabel="History"
              onViewAll={() => nav.onNavigate('history')}
            />
          </div>
          <div
            data-tv-rail="true"
            className="no-scrollbar"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: isTv ? 18 : 14,
              overflowX: 'auto',
              padding: isTv ? '16px 24px' : '0 24px',
              height: isTv ? 236 : 200,
            }}
          >
            {nav.continueWatching.slice(0, 12).map((e) => (
              <ContinueWatchingCard
                key={e.key}
                entry={e}
                width={continueWidth}
                onClick={() => e.savedItem && nav.onWatch(e.savedItem, e.episode)}
              />
            ))}
          </div>
        </div>
      )}

      <AnimeXTicker items={airing.items.slice(0, 14)} narrow={nav.width < 600} onSelect={(it) => nav.onWatch(it)} />

      {allFailed && (
        <div style={{ padding: '20px 24px 0' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '14px 18px',
              background: 'rgba(194, 24, 91, 0.08)',
              borderRadius: AnimeXTokens.radiusLg,
              border: '1px solid rgba(194, 24, 91, 0.28)',
            }}
          >
            <Icon name="sync_problem" size={18} color={AnimeXTokens.accent} />
            <span style={{ ...dmSansStyle({ size: 13, weight: 600 }), flex: 1 }}>
              Anime feeds are temporarily unavailable
            </span>
            <button
              type="button"
              className="bare-button"
              onClick={() => setRetryCount((c) => c + 1)}
              style={dmSansStyle({ size: 12.5, color: AnimeXTokens.accent, weight: 700 })}
            >
              Retry
            </button>
          </div>
        </div>
      )}

      <div style={{ height: 40 }} />

      {rows.map((row, rowIndex) => (
        <div key={row.id} style={{ paddingBottom: 40 }}>
          <div style={{ padding: '0 24px' }}>
            <AnimeXSectionHeader icon={row.icon} title={row.title} onViewAll={() => viewAllForRow(row.id)} />
          </div>
          {row.loading ? (
            <AnimeXRowSkeleton cardWidth={cardWidth} />
          ) : row.items.length === 0 ? (
            <div style={{ padding: '0 24px' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '14px 18px',
                  borderRadius: AnimeXTokens.radiusLg,
                  background: AnimeXTokens.surfaceRaised,
                  border: `1px solid ${AnimeXTokens.border}`,
                }}
              >
                <Icon name="cloud_off" size={18} color={AnimeXTokens.textSecondary} />
                <span style={dmSansStyle({ size: 13, color: AnimeXTokens.textSecondary })}>
                  Couldn&apos;t load {row.title.toLowerCase()}
                </span>
              </div>
            </div>
          ) : (
            <DeferredAnimeRow eager={rowIndex < 2} fallback={<AnimeXRowSkeleton cardWidth={cardWidth} />}>
              <AnimeXPosterRow items={row.items} cardWidth={cardWidth} onSelect={(it) => nav.onWatch(it)} />
            </DeferredAnimeRow>
          )}
        </div>
      ))}

      <div style={{ padding: '24px 24px 0', maxWidth: 948 }}>
        <button
          type="button"
          className="bare-button"
          onClick={() => nav.onNavigate('schedule')}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            gap: 16,
            padding: '18px 22px',
            borderRadius: AnimeXTokens.radius2xl + 4,
            background: linear(['rgba(194,24,91,0.14)', 'rgba(194,24,91,0.04)', 'rgba(24,24,34,0.6)']),
            border: '1px solid rgba(194, 24, 91, 0.25)',
            boxShadow: boxShadow([{ color: 'rgba(0,0,0,0.3)', blur: 16, offset: [0, 6] }]),
          }}
        >
          <div
            style={{
              width: 44,
              height: 44,
              borderRadius: AnimeXTokens.radiusXl,
              background: linear([AnimeXTokens.accent, AnimeXTokens.accentHover], {
                begin: Align.topLeft,
                end: Align.bottomRight,
              }),
              boxShadow: boxShadow([{ color: 'rgba(194,24,91,0.4)', blur: 16, offset: [0, 4] }]),
              display: 'grid',
              placeItems: 'center',
              flexShrink: 0,
            }}
          >
            <Icon name="schedule" size={22} color="#FFF" />
          </div>
          <div style={{ flex: 1, textAlign: 'left' }}>
            <div style={dmSansStyle({ size: 16, weight: 800, color: AnimeXTokens.textPrimary })}>Airing Schedule</div>
            <div style={dmSansStyle({ size: 13, color: AnimeXTokens.textSecondary })}>
              See what&apos;s airing this week — all 7 days
            </div>
          </div>
          <div
            style={{
              width: 36,
              height: 36,
              borderRadius: 99,
              background: 'rgba(194,24,91,0.12)',
              border: '1px solid rgba(194,24,91,0.4)',
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <Icon name="arrow_forward" size={18} color={AnimeXTokens.accentWarm} />
          </div>
        </button>
      </div>

      <AnimeXFooter onGoHome={() => nav.onNavigate('home')} onOpenDmca={nav.onOpenDmca} />
    </div>
  );
}
