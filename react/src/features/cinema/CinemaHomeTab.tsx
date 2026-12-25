import { useMemo } from 'react';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { CinemaHomeSkeleton } from './CinemaHomeSkeleton';
import { NetflixColors, catalogKeyOf, type MediaItem } from './cinemaTypes';
import { NetflixBillboard, NetflixRow } from './NetflixUi';
import { useCinemaHeroTitles, useCinemaRailPlan } from './useCinemaRailPlan';

/** "1h 4m left": the honest counterpart to the tile's progress hairline. */
function remainingLabelOf(m: MediaItem): string | null {
  const pos = m.currentTimestamp ?? 0;
  const dur = m.durationSeconds ?? 0;
  if (pos <= 0 || dur <= 0 || pos >= dur) return null;
  const left = Math.max(1, Math.round((dur - pos) / 60));
  const hours = Math.floor(left / 60);
  const where =
    m.mediaType === 'tv' && m.currentSeason != null && m.currentEpisode != null
      ? `S${m.currentSeason} E${m.currentEpisode} · `
      : '';
  return `${where}${hours > 0 ? `${hours}h ${left % 60}m left` : `${left}m left`}`;
}

export function HomeTab({
  isDesktop,
  viewportHeight,
  viewportWidth,
  isLoading,
  trendingGlobal,
  topTenToday,
  popularTV,
  newlyReleased,
  discoveryRows,
  watchingList,
  savedList,
  onRefresh,
  onTapItem,
  onTapContinue,
  onContinueOptions,
  onPlay,
  onRestart,
  onToggleList,
  isInList,
  rankOf,
  progressOf,
  onExploreBrowse,
  onFocusItem,
}: {
  isDesktop: boolean;
  viewportHeight: number;
  viewportWidth: number;
  isLoading: boolean;
  trendingGlobal: MediaItem[];
  topTenToday: MediaItem[];
  popularTV: MediaItem[];
  newlyReleased: MediaItem[];
  discoveryRows: Record<string, MediaItem[]>;
  watchingList: MediaItem[];
  savedList: MediaItem[];
  onRefresh: () => void;
  onTapItem: (m: MediaItem) => void;
  onTapContinue: (m: MediaItem) => void;
  onContinueOptions: (m: MediaItem) => void;
  onPlay: (m: MediaItem) => void;
  onRestart: (m: MediaItem) => void;
  onToggleList: (m: MediaItem, add: boolean) => Promise<boolean>;
  isInList: (m: MediaItem) => boolean;
  rankOf: (m: MediaItem) => number | null;
  progressOf: (m: MediaItem) => number | null;
  onExploreBrowse: () => void;
  onFocusItem?: (m: MediaItem) => void;
}) {
  const emptyCatalogue =
    !isLoading && trendingGlobal.length === 0 && topTenToday.length === 0 && newlyReleased.length === 0 && popularTV.length === 0;
  // Under this many posters a rail is not a recommendation, it is a stub.
  const heroTitles = useCinemaHeroTitles(trendingGlobal, watchingList, savedList);
  const rails = useCinemaRailPlan(
    {
      watchingList,
      savedList,
      trendingGlobal,
      topTenToday,
      popularTV,
      newlyReleased,
      discoveryRows,
    },
    heroTitles,
  );

  // '#N in Top 10' is a promise about this page. Without a ranked row underneath
  // it, the badge is a rank with nothing to hold it, so it is not printed.
  const watchingByKey = useMemo(() => {
    const map = new Map<string, MediaItem>();
    for (const w of watchingList) {
      const k = catalogKeyOf(w);
      if (!map.has(k)) map.set(k, w);
    }
    return map;
  }, [watchingList]);
  const rankedRailOnPage = rails.some((rail) => rail.ranked);
  const rowProps = {
    isDesktop,
    onTapItem,
    onPlayItem: onPlay,
    onRestartItem: onRestart,
    onToggleListItem: onToggleList,
    isInList,
    progress: progressOf,
    onFocusItem,
  };

  return (
    <div>
      {isLoading && trendingGlobal.length === 0 ? (
        <CinemaHomeSkeleton isDesktop={isDesktop} viewportHeight={viewportHeight} viewportWidth={viewportWidth} />
      ) : (
        <NetflixBillboard
          items={heroTitles}
          isDesktop={isDesktop}
          viewportHeight={viewportHeight}
          rankOf={rankedRailOnPage ? rankOf : undefined}
          resumeOf={(m) => {
            const saved = watchingByKey.get(catalogKeyOf(m));
            return saved?.currentTimestamp && saved.currentTimestamp > 0 ? saved.currentTimestamp : null;
          }}
          inListOf={isInList}
          onToggleList={onToggleList}
          onPlay={onPlay}
          onInfo={onTapItem}
        />
      )}

      {watchingList.length > 0 && (
        <NetflixRow
          title="Continue Watching"
          reason="Pick up where you left off"
          items={watchingList.slice(0, 10)}
          {...rowProps}
          onTapItem={onTapContinue}
          onOptionsItem={onContinueOptions}
          progressLabel={remainingLabelOf}
        />
      )}
      {savedList.length > 0 && (
        <NetflixRow
          title="Saved for later"
          reason="Not started yet — the rest of your list lives in My List"
          items={savedList.slice(0, 10)}
          {...rowProps}
        />
      )}

      {emptyCatalogue && (
        <div style={{ padding: 'calc(76px + env(safe-area-inset-top, 0px)) 24px 24px', textAlign: 'center' }}>
          <div style={{ ...AppTypography.outfitWhite, color: NetflixColors.textSecondary }}>The catalogue could not load.</div>
          <button
            type="button"
            className="bare-button"
            onClick={onRefresh}
            style={{
              marginTop: 10,
              padding: '8px 16px',
              borderRadius: 8,
              background: NetflixColors.surfaceElevated,
              ...AppTypography.outfitBold,
              color: NetflixColors.textPrimary,
            }}
          >
            Try again
          </button>
        </div>
      )}

      {rails.map((rail) => (
        <NetflixRow
          key={rail.title}
          title={rail.title}
          reason={rail.reason}
          items={rail.items}
          ranked={rail.ranked}
          rankOf={rail.ranked ? rankOf : undefined}
          {...rowProps}
        />
      ))}

      <div style={{ padding: 16 }}>
        <button
          type="button"
          className="bare-button"
          onClick={onExploreBrowse}
          style={{
            height: 48,
            padding: '0 16px',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            ...AppTypography.outfitBold,
            color: NetflixColors.textPrimary,
          }}
        >
          <Icon name="explore" variant="outlined" size={20} color={NetflixColors.textPrimary} />
          <span>Explore more in Browse</span>
        </button>
      </div>
    </div>
  );
}
