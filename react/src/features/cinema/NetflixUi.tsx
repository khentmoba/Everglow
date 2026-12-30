// Port of lib/features/cinema/presentation/widgets/netflix/*.dart.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { Logger } from '../../core/system/logger';
import { useValue } from '../../core/system/store';
import { TvMode } from '../../core/system/tvMode';
import { useViewport } from '../../core/system/viewport';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { Align, boxShadow, lineHeight, linear } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { MediaSectionMenuButton } from '../../shared/widgets/shelf/MediaSectionMenuButton';
import { NetflixColors, TmdbImages, type MediaItem } from './cinemaTypes';
import { showNetflixTouchPreview } from './NetflixTouchPreview';
import { fetchMediaDetails } from './tmdbService';

const supportsOverflowAnchor =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('overflow-anchor', 'auto');

export interface NetflixNavLink {
  label: string;
  tab: number;
  browseOptionId?: string;
}

export interface NetflixMobileItem {
  label: string;
  icon: string;
  activeIcon: string;
  tab: number;
  browseOptionId?: string;
  isAnimeLink?: boolean;
}

/** Four links stay in the bar; everything after them lives in the "More" menu. */
export const CINEMA_PRIMARY_LINK_COUNT = 4;

/**
 * Single source for the Together-tab gate. Callers pass true while auth is
 * unresolved (persisted profile may belong to a previous couple user) as
 * well as for confirmed cinema-only guests, so the couple-framed tab never
 * flashes for family guests.
 */
export function hidesTogetherTab(isCinemaOnlyUser: boolean, authResolved = true): boolean {
  return isCinemaOnlyUser || !authResolved;
}

export function cinemaNavLinks(isCinemaOnlyUser: boolean, authResolved = true): NetflixNavLink[] {
  return [
    { label: 'Home', tab: 0 },
    { label: 'Movies', tab: 2, browseOptionId: 'collection-movies' },
    { label: 'TV Shows', tab: 2, browseOptionId: 'collection-tv' },
    { label: 'My List', tab: 3 },
    { label: 'Popular', tab: 2, browseOptionId: 'collection-new' },
    { label: 'Browse', tab: 2 },
    { label: 'Downloads', tab: 5 },
    ...(!hidesTogetherTab(isCinemaOnlyUser, authResolved) ? [{ label: 'Watch Together', tab: 4 }] : []),
    { label: 'Search', tab: 1 },
  ];
}

export function cinemaMobileNavItems(isCinemaOnlyUser: boolean, showDownloads = true, authResolved = true): NetflixMobileItem[] {
  const all: NetflixMobileItem[] = [
    { label: 'Home', icon: 'home', activeIcon: 'home', tab: 0 },
    { label: 'Movies', icon: 'movie', activeIcon: 'movie', tab: 2, browseOptionId: 'collection-movies' },
    { label: 'My List', icon: 'bookmark_border', activeIcon: 'bookmark', tab: 3 },
    { label: 'Downloads', icon: 'download_for_offline', activeIcon: 'download_for_offline', tab: 5 },
    { label: 'Search', icon: 'search', activeIcon: 'search', tab: 1 },
    hidesTogetherTab(isCinemaOnlyUser, authResolved)
      ? { label: 'Anime', icon: 'animation', activeIcon: 'animation', tab: 0, isAnimeLink: true }
      : { label: 'Together', icon: 'favorite_outline', activeIcon: 'favorite', tab: 4 },
  ];
  return showDownloads ? all : all.filter((i) => i.tab !== 5);
}

/** Poster width per breakpoint: phone, tablet, desktop (the row height follows it). */
export function rowCardWidth(isDesktop: boolean, vw: number): number {
  // Posters fill the row they are in: a 1440 screen should not end at 940.
  const hPad = isDesktop ? 48 : vw >= 700 ? 32 : 16;
  const count = isDesktop ? (vw >= 1440 ? 7 : 6) : vw >= 700 ? 4 : 3.2;
  const gap = 8;
  const width = (vw - hPad * 2 - gap * Math.ceil(count)) / count;
  return Math.round(Math.max(vw < 700 ? 112 : 148, Math.min(vw < 700 ? 136 : 216, width)));
}

export function NetflixPill({
  label,
  selected,
  onTap,
  paddingX = 14,
  muted = false,
}: {
  label: string;
  selected: boolean;
  onTap: () => void;
  paddingX?: number;
  /** My List filters: unselected text sits in the secondary tone, slightly larger. */
  muted?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const bg = selected ? NetflixColors.textPrimary : NetflixColors.surface;
  const fg = selected ? NetflixColors.background : muted ? NetflixColors.textSecondary : NetflixColors.textPrimary;
  const fontSize = muted ? 12.5 : 12;
  return (
    <button
      type="button"
      className="bare-button eg-press"
      aria-pressed={selected}
      onClick={onTap}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        flexShrink: 0,
        minWidth: 48,
        height: 48,
        padding: `0 ${paddingX}px`,
        boxSizing: 'border-box',
        borderRadius: 24,
        border: `1px solid ${selected ? NetflixColors.textPrimary : NetflixColors.hairline}`,
        background: hovered ? `linear-gradient(${withAlpha('#FFFFFF', 0.08)}, ${withAlpha('#FFFFFF', 0.08)}), ${bg}` : bg,
        ...(muted ? { display: 'flex', alignItems: 'center', justifyContent: 'center' } : {}),
        ...AppTypography.outfitHeading,
        fontSize,
        lineHeight: lineHeight(fontSize),
        color: fg,
        whiteSpace: 'nowrap',
      }}
    >
      {label}
    </button>
  );
}

/**
 * The big title every Cinema tab opens with (Browse, Search, My List):
 * the 22/20px heading under the top inset, then the caller's meta row.
 */
export function CinemaTabTitle({
  title,
  isDesktop,
  children,
}: {
  title: string;
  isDesktop: boolean;
  children?: React.ReactNode;
}) {
  return (
    <>
      <div
        style={{
          ...AppTypography.outfitHeading,
          fontSize: isDesktop ? 22 : 20,
          lineHeight: lineHeight(isDesktop ? 22 : 20),
          color: NetflixColors.textPrimary,
        }}
      >
        {title}
      </div>
      {children}
    </>
  );
}

/** M3 TextButton with `minimumSize: Size(48, 48)` and a white foreground; Browse and Search share it. */
export function CinemaTextButton({
  children,
  onPressed,
  background,
  disabled = false,
}: {
  children: string;
  onPressed: () => void;
  background?: string;
  disabled?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const fg = NetflixColors.textPrimary;
  const bg = background ?? 'transparent';
  return (
    <button
      type="button"
      className="bare-button"
      disabled={disabled}
      onClick={onPressed}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        minWidth: 48,
        height: 48,
        padding: '0 12px',
        borderRadius: 24,
        background: hovered && !disabled ? `linear-gradient(${withAlpha(fg, 0.08)}, ${withAlpha(fg, 0.08)}), ${bg}` : bg,
        ...AppTypography.labelLarge,
        lineHeight: lineHeight(14),
        color: disabled ? withAlpha(AppColors.petalWhite, 0.38) : fg,
      }}
    >
      {children}
    </button>
  );
}

/** 1:43:00 — the same clock the resume sheet shows. */
export function clockOf(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

const DETAIL_CACHE_MAX = 60;
const cinemaDetailCache = new Map<string, Record<string, unknown>>();
clearOnLogout(cinemaDetailCache);
let closeActiveCinemaPreview: (() => void) | null = null;

function prefetchCinemaDetails(item: MediaItem): Promise<Record<string, unknown>> {
  const key = `${item.tmdbId}:${item.mediaType}`;
  const cached = cinemaDetailCache.get(key);
  if (cached) return Promise.resolve(cached);
  return fetchMediaDetails(item.tmdbId, item.mediaType).then((d) => {
    // A blank or failed lookup must not stick: a single hiccup would leave this
    // title's preview empty for the rest of the session.
    if (!d || Object.keys(d).length === 0) return {};
    setBoundedCache(cinemaDetailCache, key, d, DETAIL_CACHE_MAX);
    return d;
  }).catch(() => ({}));
}

function findScrollableAncestor(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node && node !== document.body && node !== document.documentElement) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function NetflixHoverPreview({
  item,
  anchor,
  inList,
  onClose,
  onTap,
  onPlay,
  onToggleList,
  onPointerEnter,
  onPointerLeave,
  onWheel,
}: {
  item: MediaItem;
  anchor: DOMRect;
  inList: boolean;
  onClose: () => void;
  onTap: () => void;
  onPlay?: (item: MediaItem) => void;
  onToggleList?: (item: MediaItem, add: boolean) => Promise<boolean>;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
  onWheel: (e: React.WheelEvent<HTMLDivElement>) => void;
}) {
  const key = `${item.tmdbId}:${item.mediaType}`;
  const [details, setDetails] = useState<Record<string, unknown> | null>(() => cinemaDetailCache.get(key) ?? null);
  const [listed, setListed] = useState(inList);
  const togglePendingRef = useRef(false);

  useEffect(() => {
    setListed(inList);
  }, [inList]);

  useEffect(() => {
    if (cinemaDetailCache.has(key)) {
      setDetails(cinemaDetailCache.get(key)!);
      return;
    }
    let alive = true;
    void prefetchCinemaDetails(item).then((d) => {
      if (alive) setDetails(d);
    });
    return () => {
      alive = false;
    };
  }, [key, item]);

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const width = Math.min(340, Math.max(290, Math.round(vw * 0.25)));
  const estHeight = Math.round(width * 0.5625 + 215);
  const margin = 12;
  const left = Math.max(margin, Math.min(vw - width - margin, anchor.left + anchor.width / 2 - width / 2));
  // Sit beside the tile, never on it: below when there is room, else above, so
  // the row heading and the tile itself stay readable.
  const below = anchor.bottom + 10;
  const above = anchor.top - estHeight - 10;
  // Prefer below; flip above only when the card lands on screen without
  // covering the row it came from; otherwise cover the tile's own row centre
  // instead of jumping half a screen up over the hero.
  const top =
    below + estHeight <= vh - margin
      ? below
      : above >= margin && above + estHeight <= anchor.top + 2
        ? above
        : Math.max(margin, Math.min(vh - estHeight - margin, anchor.top + anchor.height / 2 - estHeight / 2));

  const backdropPath =
    item.backdropPath || (typeof details?.backdrop_path === 'string' ? details.backdrop_path : '');
  const backdropUrl = backdropPath ? TmdbImages.backdropFor(backdropPath) : TmdbImages.cardFor(item.posterPath);
  const voteAvg = typeof details?.vote_average === 'number' ? details.vote_average : (item.score ?? 0);
  const releaseDate = String(details?.release_date ?? details?.first_air_date ?? '');
  const year = item.year || (releaseDate.length >= 4 ? releaseDate.slice(0, 4) : '');
  const runtimeRaw =
    typeof details?.runtime === 'number'
      ? details.runtime
      : Array.isArray(details?.episode_run_time) && typeof details.episode_run_time[0] === 'number'
        ? details.episode_run_time[0]
        : null;
  const runtime =
    runtimeRaw && runtimeRaw > 0
      ? runtimeRaw >= 60
        ? `${Math.floor(runtimeRaw / 60)}h ${runtimeRaw % 60}m`
        : `${runtimeRaw}m`
      : null;
  const seasons = typeof details?.number_of_seasons === 'number' ? details.number_of_seasons : null;
  const seriesInfo = item.mediaType === 'tv' && seasons && seasons > 0 ? `${seasons} Season${seasons === 1 ? '' : 's'}` : null;
  const rawGenres =
    item.genres.length > 0
      ? item.genres
      : Array.isArray(details?.genres)
        ? details.genres.map((g) => String((g as Record<string, unknown>)?.name ?? '')).filter(Boolean)
        : [];
  // A continue-watching title says where it stopped, here too.
  const resumeFraction =
    (item.currentTimestamp ?? 0) > 0 && (item.durationSeconds ?? 0) > 0
      ? (item.currentTimestamp ?? 0) / (item.durationSeconds ?? 1)
      : null;
  const synopsis =
    item.synopsis ||
    (typeof details?.overview === 'string' && details.overview.trim() ? details.overview.trim() : '') ||
    `${item.mediaType === 'movie' ? 'Movie' : 'Series'}${year ? ` from ${year}` : ''}. Click for details, episodes, cast and more.`;

  return createPortal(
    <div
      data-testid="cinema-hover-preview"
      onMouseEnter={onPointerEnter}
      onMouseLeave={onPointerLeave}
      onWheel={onWheel}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
        onTap();
      }}
      style={{
        position: 'fixed',
        left,
        top,
        width,
        zIndex: 1300,
        borderRadius: 12,
        overflow: 'hidden',
        background: NetflixColors.surfaceElevated,
        border: `1px solid ${NetflixColors.hairline}`,
        boxShadow: '0 20px 44px rgba(0, 0, 0, 0.78)',
        cursor: 'pointer',
        animation: 'shelf-entrance 180ms cubic-bezier(0.22, 1, 0.36, 1) both',
      }}
    >
      <div style={{ position: 'relative', width: '100%', aspectRatio: '16 / 9', background: NetflixColors.surface }}>
        {backdropUrl && (
          <img
            src={backdropUrl}
            alt={item.title}
            loading="lazy"
            decoding="async"
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        )}
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background: linear(['rgba(0,0,0,0)', 'rgba(24,24,24,0.92)'], {
              begin: Align.topCenter,
              end: Align.bottomCenter,
              stops: [0.35, 1],
            }),
          }}
        />
        <div
          className="clamp-2"
          style={{
            position: 'absolute',
            left: 14,
            right: 14,
            bottom: 10,
            ...AppTypography.cormorantBold,
            fontSize: 20,
            lineHeight: 1.1,
            color: '#FFFFFF',
            textShadow: '0 2px 8px rgba(0,0,0,0.8)',
          }}
        >
          {item.title}
        </div>
      </div>

      <div style={{ padding: '12px 14px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button
            type="button"
            className="bare-button"
            aria-label={`Play ${item.title}`}
            title="Play"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
              if (onPlay) onPlay(item);
              else onTap();
            }}
            style={{
              width: 44,
              height: 44,
              borderRadius: '50%',
              background: '#FFFFFF',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon name="play_arrow" size={20} color="#000000" />
          </button>
          {onToggleList && (
            <button
              type="button"
              className="bare-button"
              aria-label={listed ? 'Remove from My List' : 'Add to My List'}
              title={listed ? 'Remove from My List' : 'Add to My List'}
              onClick={(e) => {
                e.stopPropagation();
                // One toggle at a time: a second tap mid-write would let the
                // first failure's revert invert the final state.
                if (togglePendingRef.current) return;
                togglePendingRef.current = true;
                const next = !listed;
                setListed(next);
                void onToggleList(item, next)
                  .then(
                    (ok) => {
                      if (!ok) setListed(!next);
                    },
                    () => setListed(!next),
                  )
                  .finally(() => {
                    togglePendingRef.current = false;
                  });
              }}
              style={{
                width: 44,
                height: 44,
                borderRadius: '50%',
                background: 'rgba(42,42,42,0.8)',
                border: '1.5px solid rgba(255,255,255,0.45)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Icon name={listed ? 'check' : 'add'} size={18} color="#FFFFFF" />
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button
            type="button"
            className="bare-button"
            aria-label={`More info for ${item.title}`}
            title="More info"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
              onTap();
            }}
            style={{
              width: 44,
              height: 44,
              borderRadius: '50%',
              background: 'rgba(42,42,42,0.8)',
              border: '1.5px solid rgba(255,255,255,0.45)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon name="expand_more" size={20} color="#FFFFFF" />
          </button>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px' }}>
          {voteAvg > 0 && (
            <span style={{ ...AppTypography.outfitBold, fontSize: 12, color: 'rgba(255,255,255,0.9)' }}>
              {`TMDB ${voteAvg.toFixed(1)}`}
            </span>
          )}
          {year && <span style={{ ...AppTypography.outfitMedium, fontSize: 12, color: NetflixColors.textSecondary }}>{year}</span>}
          {(seriesInfo || runtime) && (
            <span style={{ ...AppTypography.outfitMedium, fontSize: 12, color: NetflixColors.textSecondary }}>
              {seriesInfo ?? runtime}
            </span>
          )}
          <span
            style={{
              padding: '1px 5px',
              border: '1px solid rgba(255,255,255,0.4)',
              borderRadius: 3,
              ...AppTypography.outfitBold,
              fontSize: 9.5,
              color: NetflixColors.textSecondary,
            }}
          >
            HD
          </span>
        </div>

        {rawGenres.length > 0 && (
          <div className="ellipsis" style={{ ...AppTypography.outfitMedium, fontSize: 11.5, color: '#FFFFFF' }}>
            {rawGenres.slice(0, 3).join('  •  ')}
          </div>
        )}

        <div className="clamp-3" style={{ ...AppTypography.bodySmall, fontSize: 11.5, lineHeight: 1.4, color: NetflixColors.textSecondary }}>
          {synopsis}
        </div>

        {resumeFraction != null && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ height: 3, borderRadius: 2, background: 'rgba(255,255,255,0.25)', overflow: 'hidden' }}>
              <div
                style={{
                  height: '100%',
                  width: `${Math.round(Math.max(0, Math.min(1, resumeFraction)) * 100)}%`,
                  background: NetflixColors.accent,
                }}
              />
            </div>
            <span style={{ ...AppTypography.outfitMedium, fontSize: 11.5, color: 'rgba(255,255,255,0.75)' }}>
              {`Left off at ${clockOf(item.currentTimestamp ?? 0)}`}
            </span>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

// Memoized: rails re-render on every watchlist progress heartbeat; without
// this every visible poster reconciled on each tick.
export const NetflixPosterCard = memo(function NetflixPosterCard({
  item,
  onTap,
  onPlay,
  onRestart,
  onToggleList,
  isInList,
  progress,
  rank,
  compact = false,
  isDesktop = false,
  height,
  progressLabel,
  caption = false,
  contentVisibility = false,
  onFocusItem,
}: {
  item: MediaItem;
  onTap: () => void;
  onPlay?: (item: MediaItem) => void;
  onRestart?: (item: MediaItem) => void;
  onToggleList?: (item: MediaItem, add: boolean) => Promise<boolean>;
  isInList?: (item: MediaItem) => boolean;
  progress?: number | null;
  /** "1h 4m left" under the progress bar. */
  progressLabel?: string | null;
  rank?: number;
  compact?: boolean;
  isDesktop?: boolean;
  /** The row's height: Flutter's horizontal ListView stretches every card to it. */
  height?: number;
  /** Name the title under the art: a grid of posters alone cannot confirm a match. */
  caption?: boolean;
  /** Skip offscreen paint/layout in long poster grids; the card owns its own shadow/transform. */
  contentVisibility?: boolean;
  onFocusItem?: (item: MediaItem) => void;
}) {
  const { width: vw } = useViewport();
  const isTv = useValue(TvMode.isTvMode);
  const desktopCapable = !isTv && (isDesktop || vw >= 1024);
  const [hovered, setHovered] = useState(false);
  const [previewRect, setPreviewRect] = useState<DOMRect | null>(null);
  const posterCandidates = useMemo(() => {
    const urls = [TmdbImages.cardFor(item.posterPath), TmdbImages.backdropFor(item.backdropPath)].filter(Boolean);
    return [...new Set(urls)];
  }, [item.posterPath, item.backdropPath]);
  const posterKey = posterCandidates.join('|');
  const [posterState, setPosterState] = useState({ key: posterKey, step: 0 });
  const posterStep = posterState.key === posterKey ? posterState.step : 0;
  const cardRef = useRef<HTMLButtonElement>(null);
  const showTimerRef = useRef<number | undefined>(undefined);
  const hideTimerRef = useRef<number | undefined>(undefined);
  const touchTimerRef = useRef<number | undefined>(undefined);
  const touchOriginRef = useRef<{ x: number; y: number } | null>(null);
  const longPressedRef = useRef(false);
  const posterUrl = posterCandidates[posterStep] ?? '';
  const cardWidth = compact ? undefined : rowCardWidth(isDesktop, vw);

  const closePreview = useCallback(() => {
    window.clearTimeout(showTimerRef.current);
    window.clearTimeout(hideTimerRef.current);
    setHovered(false);
    setPreviewRect(null);
  }, []);

  useEffect(() => {
    if (!hovered && !previewRect) return;
    const onScrollOrWheel = () => closePreview();
    window.addEventListener('scroll', onScrollOrWheel, { capture: true, passive: true });
    window.addEventListener('wheel', onScrollOrWheel, { capture: true, passive: true });
    return () => {
      window.removeEventListener('scroll', onScrollOrWheel, { capture: true });
      window.removeEventListener('wheel', onScrollOrWheel, { capture: true });
    };
  }, [hovered, previewRect, closePreview]);

  useEffect(() => {
    return () => {
      window.clearTimeout(showTimerRef.current);
      window.clearTimeout(hideTimerRef.current);
      window.clearTimeout(touchTimerRef.current);
    };
  }, []);

  const clearLongPress = () => {
    window.clearTimeout(touchTimerRef.current);
    touchOriginRef.current = null;
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLButtonElement>) => {
    const t = e.touches[0];
    if (!t) return;
    longPressedRef.current = false;
    touchOriginRef.current = { x: t.clientX, y: t.clientY };
    window.clearTimeout(touchTimerRef.current);
    touchTimerRef.current = window.setTimeout(() => {
      longPressedRef.current = true;
      void showNetflixTouchPreview({
        item,
        inList: isInList?.(item) ?? false,
        onTap,
        onPlay: onPlay ? () => onPlay(item) : undefined,
        onRestart: onRestart ? () => onRestart(item) : undefined,
        onToggleList: onToggleList ? (add) => onToggleList(item, add) : undefined,
      });
    }, 480);
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLButtonElement>) => {
    const origin = touchOriginRef.current;
    const t = e.touches[0];
    if (!origin || !t) return;
    if (Math.hypot(t.clientX - origin.x, t.clientY - origin.y) > 10) {
      clearLongPress();
    }
  };

  const handleEnter = () => {
    window.clearTimeout(hideTimerRef.current);
    setHovered(true);
    if (!desktopCapable) return;
    void prefetchCinemaDetails(item);
    window.clearTimeout(showTimerRef.current);
    showTimerRef.current = window.setTimeout(() => {
      const rect = cardRef.current?.getBoundingClientRect();
      if (!rect) return;
      if (closeActiveCinemaPreview && closeActiveCinemaPreview !== closePreview) {
        closeActiveCinemaPreview();
      }
      closeActiveCinemaPreview = closePreview;
      setPreviewRect(rect);
    }, 260);
  };

  const handleLeave = () => {
    window.clearTimeout(showTimerRef.current);
    setHovered(false);
    hideTimerRef.current = window.setTimeout(() => {
      setPreviewRect(null);
    }, 90);
  };

  const posterBox = (
    <button
      ref={cardRef}
      type="button"
      className="bare-button tv-poster-card"
      aria-label={`Details for ${item.title}`}
      onFocus={() => onFocusItem?.(item)}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={clearLongPress}
      onTouchCancel={clearLongPress}
      onClick={() => {
        if (longPressedRef.current) {
          longPressedRef.current = false;
          return;
        }
        closePreview();
        onTap();
      }}
      style={{
        position: 'relative',
        width: cardWidth ?? '100%',
        ...(height != null ? { height } : { aspectRatio: '2 / 3' }),
        borderRadius: 6,
        overflow: 'hidden',
        background: NetflixColors.surfaceElevated,
        boxShadow: boxShadow([
          hovered && desktopCapable
            ? { offset: [0, 14], blur: 24, color: 'rgba(0,0,0,0.65)' }
            : { offset: [0, 4], blur: 10, color: 'rgba(0,0,0,0.45)' },
        ]),
        transform: hovered && desktopCapable ? 'scale(1.04)' : 'scale(1)',
        transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        ...(contentVisibility && supportsOverflowAnchor ? { contentVisibility: 'auto', containIntrinsicSize: 'auto 220px' } : {}),
      }}
    >
      {posterUrl ? (
        <img
          src={posterUrl}
          alt={item.title}
          loading="lazy"
          decoding="async"
          onError={() => setPosterState((prev) => ({ key: posterKey, step: (prev.key === posterKey ? prev.step : 0) + 1 }))}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      ) : (
        <div
          style={{
            padding: 10,
            width: '100%',
            height: '100%',
            boxSizing: 'border-box',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            textAlign: 'center',
            background: linear(['#1C1C1C', '#111111'], { begin: Align.topLeft, end: Align.bottomRight }),
          }}
        >
          <Icon name="movie" size={18} color="rgba(255,255,255,0.35)" />
          <span
            className="clamp-3"
            style={{
              ...AppTypography.cormorantBold,
              fontSize: 14,
              lineHeight: 1.15,
              color: 'rgba(255,255,255,0.82)',
            }}
          >
            {item.title}
          </span>
          <span style={{ ...AppTypography.outfitHeading, fontSize: 8, letterSpacing: '0.8px', color: 'rgba(255,255,255,0.4)' }}>
            EVERGLOW CINEMA
          </span>
        </div>
      )}
      {hovered && desktopCapable && <div style={{ position: 'absolute', inset: 0, background: NetflixColors.hoverScrim }} />}
      {previewRect && (
        <NetflixHoverPreview
          item={item}
          anchor={previewRect}
          inList={isInList?.(item) ?? false}
          onClose={closePreview}
          onTap={onTap}
          onPlay={onPlay}
          onToggleList={onToggleList}
          onPointerEnter={() => window.clearTimeout(hideTimerRef.current)}
          onPointerLeave={handleLeave}
          onWheel={(e) => {
            closePreview();
            const scroller = findScrollableAncestor(cardRef.current);
            if (scroller) {
              const scaleY = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? (scroller.clientHeight || 600) : 1;
              const scaleX = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? (scroller.clientWidth || 600) : 1;
              scroller.scrollBy({ top: e.deltaY * scaleY, left: e.deltaX * scaleX });
            }
          }}
        />
      )}
      {item.remindMe && (
        <div
          style={{
            position: 'absolute',
            top: 6,
            left: 6,
            width: 26,
            height: 26,
            borderRadius: '50%',
            background: NetflixColors.accent,
            boxShadow: '0 2px 8px rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon name="notifications" size={14} color="#FFFFFF" />
        </div>
      )}
      {isTv && !caption && (
        <div
          className="tv-poster-focus-caption"
          aria-hidden
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            padding: progressLabel && progress != null ? '26px 8px 30px' : '22px 8px 10px',
            background: 'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.88) 68%, rgba(0,0,0,0.96) 100%)',
            textAlign: 'left',
            pointerEvents: 'none',
          }}
        >
          <div
            className="clamp-2"
            style={{
              ...AppTypography.outfitHeading,
              fontSize: 12.5,
              lineHeight: 1.2,
              color: NetflixColors.textPrimary,
              textShadow: '0 1px 4px rgba(0,0,0,0.9)',
            }}
          >
            {item.title}
          </div>
          {item.year && !(progressLabel && progress != null) && (
            <div style={{ ...AppTypography.outfitMedium, fontSize: 10.5, color: NetflixColors.textSecondary, marginTop: 2 }}>
              {item.year}
            </div>
          )}
        </div>
      )}
      {progress != null && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            height: 3,
            background: 'rgba(255,255,255,0.25)',
          }}
        >
          <div
            style={{
              height: '100%',
              width: `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%`,
              background: NetflixColors.accent,
            }}
          />
        </div>
      )}
      {progressLabel && progress != null && (
        <span
          style={{
            position: 'absolute',
            left: 6,
            bottom: 8,
            padding: '2px 6px',
            borderRadius: 4,
            background: 'rgba(0,0,0,0.72)',
            ...AppTypography.outfitBold,
            fontSize: 10.5,
            color: NetflixColors.textPrimary,
          }}
        >
          {progressLabel}
        </span>
      )}
    </button>
  );

  // A caption under the art, used by the grids where a poster is the only
  // identification (search, browse, my list).
  const withCaption = (inner: React.ReactNode) =>
    caption ? (
      <div style={{ width: '100%', minWidth: 0 }}>
        {inner}
        <div
          style={{
            paddingTop: 6,
            display: 'flex',
            ...AppTypography.outfitWhite,
            fontSize: 11.5,
            lineHeight: '15px',
            color: NetflixColors.textSecondary,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
          }}
        >
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.title}</span>
          {item.year ? <span style={{ flexShrink: 0 }}>{`· ${item.year}`}</span> : null}
        </div>
      </div>
    ) : (
      inner
    );

  if (rank == null) return withCaption(posterBox);

  const posterW = cardWidth ?? 118;
  const boxHeight = height ?? posterW * 1.5;
  const digits = String(rank);
  // Outfit Black advances at a 200px font, in px.
  const textWidth = [...digits].reduce((w, c) => w + (outfitBlackDigit[c] ?? 580) * 0.2 + 0.25, 0);
  const overlap = Math.round(posterW * 0.08);
  const maxSlot = Math.round(posterW * (digits.length > 1 ? 0.72 : 0.56));
  const targetScale = (boxHeight * 0.72) / 200;
  const scale = Math.min(targetScale, (maxSlot + overlap - 4) / textWidth);
  const slotWidth = Math.max(Math.round(posterW * 0.32), Math.ceil(textWidth * scale - overlap) + 4);
  const boxWidth = posterW + slotWidth;
  return (
    <div style={{ position: 'relative', width: boxWidth, height: boxHeight, flexShrink: 0 }}>
      <div
        aria-hidden
        style={{
          position: 'absolute',
          right: posterW - overlap,
          bottom: 0,
          width: textWidth,
          height: 200,
          transform: `scale(${scale})`,
          transformOrigin: 'bottom right',
          fontFamily: 'Outfit, sans-serif',
          fontSize: 200,
          fontWeight: 900,
          lineHeight: '200px',
          letterSpacing: 0.25,
          whiteSpace: 'nowrap',
          // A soft glass numeral: a thick outline turned this into a grey slab.
          color: 'rgba(255,255,255,0.2)',
          userSelect: 'none',
          pointerEvents: 'none',
        }}
      >
        {rank}
      </div>
      <div style={{ position: 'absolute', right: 0, top: 0, bottom: 0 }}>{posterBox}</div>
    </div>
  );
});

// Outfit Black digit advances (units per em 1000).
const outfitBlackDigit: Record<string, number> = {
  '0': 676,
  '1': 401,
  '2': 587,
  '3': 578,
  '4': 618,
  '5': 575,
  '6': 584,
  '7': 532,
  '8': 576,
  '9': 584,
};

export function NetflixRow({
  title,
  reason,
  items,
  ranked = false,
  rankOf,
  onTapItem,
  onPlayItem,
  onRestartItem,
  onToggleListItem,
  onOptionsItem,
  isInList,
  progress,
  progressLabel,
  isDesktop = false,
  onFocusItem,
}: {
  title: string;
  /** One plain line under the title: why these titles are here. */
  reason?: string;
  items: MediaItem[];
  ranked?: boolean;
  /** The title's real place in the Top 10, not its index in this filtered row. */
  rankOf?: (item: MediaItem) => number | null;
  onTapItem: (item: MediaItem) => void;
  onPlayItem?: (item: MediaItem) => void;
  onRestartItem?: (item: MediaItem) => void;
  onToggleListItem?: (item: MediaItem, add: boolean) => Promise<boolean>;
  onOptionsItem?: (item: MediaItem) => void;
  isInList?: (item: MediaItem) => boolean;
  /** 0..1 resume position, drawn as the red hairline Netflix puts on a tile. */
  progress?: (item: MediaItem) => number | null;
  progressLabel?: (item: MediaItem) => string | null;
  isDesktop?: boolean;
  onFocusItem?: (item: MediaItem) => void;
}) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const { width: rowViewport } = useViewport();
  const isTv = useValue(TvMode.isTvMode);
  const [edges, setEdges] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = scrollerRef.current;
    if (!el) return;
    // An arrow on a rail that fits is a promise the row cannot keep, so the
    // threshold is half a card: less than that is a rounding artefact.
    const slack = 40;
    const next = {
      left: el.scrollLeft > 8,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - slack,
    };
    // Same two booleans means nothing changed on screen. A fresh object here made
    // every rail re-render its posters on each scroll tick and resize callback.
    setEdges((prev) => (prev.left === next.left && prev.right === next.right ? prev : next));
  }, []);
  useEffect(() => {
    measure();
    const el = scrollerRef.current;
    if (!el) return;
    el.addEventListener('scroll', measure, { passive: true });
    // Posters arrive after first paint and change scrollWidth.
    el.addEventListener('load', measure, true);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      el.removeEventListener('scroll', measure);
      el.removeEventListener('load', measure, true);
      ro.disconnect();
    };
  }, [measure, items.length, rowViewport]);
  if (items.length === 0) return null;

  const hPad = isDesktop ? 48 : rowViewport >= 700 ? 32 : 16;
  const rowHeight = rowCardWidth(isDesktop, rowViewport) * 1.5 + 6;
  const scrollBy = (dx: number) => {
    scrollerRef.current?.scrollBy({ left: dx, behavior: 'smooth' });
  };

  return (
    <section>
      <div style={{ padding: `26px ${hPad}px 12px` }}>
        <h3
          style={{
            margin: 0,
            ...AppTypography.outfitHeading,
            fontSize: isDesktop ? 20 : 17,
            letterSpacing: 0,
            color: NetflixColors.textPrimary,
          }}
        >
          {title}
        </h3>
        {reason && (
          <div style={{ marginTop: 2, ...AppTypography.outfitWhite, fontSize: 12.5, color: NetflixColors.textSecondary }}>
            {reason}
          </div>
        )}
      </div>
      <div style={{ position: 'relative' }}>
        <div
          ref={scrollerRef}
          data-tv-rail="true"
          className="no-scrollbar"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: isTv ? 16 : 8,
            height: rowHeight + (isTv ? 42 : 16),
            padding: `${isTv ? 20 : 8}px ${hPad}px`,
            overflowX: 'auto',
            overflowY: 'hidden',
          }}
        >
          {items.map((item, idx) => (
            <div key={`${item.mediaType}:${item.tmdbId}:${idx}`} style={{ flexShrink: 0, position: 'relative' }}>
              <NetflixPosterCard
                item={item}
                // A numeral is the title's real place or it is absent: falling back
                // to the row index invents a ranking the row does not hold.
                rank={ranked ? (rankOf?.(item) ?? undefined) : undefined}
                isDesktop={isDesktop}
                height={rowHeight}
                progress={progress?.(item) ?? null}
                progressLabel={progressLabel?.(item) ?? null}
                onTap={() => onTapItem(item)}
                onPlay={onPlayItem}
                onRestart={onRestartItem}
                onToggleList={onToggleListItem}
                isInList={isInList}
                onFocusItem={onFocusItem}
              />
              {onOptionsItem && !isTv && (
                <button
                  type="button"
                  className="bare-button"
                  aria-label={`Resume options for ${item.title}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOptionsItem(item);
                  }}
                  style={{
                    position: 'absolute',
                    right: 2,
                    top: 2,
                    width: 44,
                    height: 44,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <span
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: '50%',
                      background: 'rgba(0,0,0,0.72)',
                      border: '1px solid rgba(255,255,255,0.4)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Icon name="more_horiz" size={16} color="#FFFFFF" />
                  </span>
                </button>
              )}
            </div>
          ))}
          {/* Trailing room so the last poster or its numeral is not sliced. */}
          <div style={{ flex: `0 0 ${hPad}px`, flexShrink: 0 }} />
        </div>
        {!isTv && (isDesktop || rowViewport >= 700) &&
          (edges.left || edges.right) &&
          (['left', 'right'] as const).map((dir) => (
            <button
              key={dir}
              type="button"
              className="bare-button"
              aria-label={dir === 'left' ? 'Scroll left' : 'Scroll right'}
              onClick={() => scrollBy(dir === 'left' ? -540 : 540)}
              style={{
                position: 'absolute',
                [dir]: 6,
                top: '42%',
                width: 44,
                height: 44,
                borderRadius: '50%',
                background: 'rgba(0,0,0,0.6)',
                display: edges[dir] ? 'flex' : 'none',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Icon name={dir === 'left' ? 'chevron_left' : 'chevron_right'} size={22} color="#FFFFFF" />
            </button>
          ))}
      </div>
    </section>
  );
}

export function NetflixBillboard({
  items,
  isDesktop,
  viewportHeight,
  rankOf,
  resumeOf,
  inListOf,
  onToggleList,
  onPlay,
  onInfo,
}: {
  items: MediaItem[];
  isDesktop: boolean;
  viewportHeight: number;
  /** Real position in the Top 10 row, or null when the title is not ranked. */
  rankOf?: (item: MediaItem) => number | null;
  /** Saved place in seconds, when this title is mid-watch. */
  resumeOf?: (item: MediaItem) => number | null;
  inListOf?: (item: MediaItem) => boolean;
  onToggleList?: (item: MediaItem, add: boolean) => Promise<boolean>;
  onPlay: (item: MediaItem) => void;
  onInfo: (item: MediaItem) => void;
}) {
  const { width: boardViewport } = useViewport();
  const isTv = useValue(TvMode.isTvMode);
  const [index, setIndex] = useState(0);
  const safeIndex = items.length === 0 ? 0 : index % items.length;
  const item = items[safeIndex];
  // Depend on the identity primitives, not the item object: watchlist
  // snapshots mint fresh objects per emission, and refetching hero details
  // (uncached) on every progress write would flicker the billboard.
  const tmdbId = item?.tmdbId;
  const mediaType = item?.mediaType;
  const slideKey = `${mediaType ?? ''}:${tmdbId ?? ''}`;
  const [detailsState, setDetailsState] = useState<{ key: string; data: Record<string, unknown> | null }>({ key: '', data: null });
  const [imgState, setImgState] = useState({ key: slideKey, step: 0 });
  const details = detailsState.key === slideKey ? detailsState.data : null;
  const imgStep = imgState.key === slideKey ? imgState.step : 0;

  useEffect(() => {
    if (tmdbId == null) return;
    let alive = true;
    void fetchMediaDetails(tmdbId, mediaType)
      .then((d) => {
        if (alive) setDetailsState({ key: slideKey, data: d });
      })
      .catch((e) => {
        if (alive) Logger.e('Cinema hero details fetch failed', e);
      });
    return () => {
      alive = false;
    };
  }, [tmdbId, mediaType, slideKey]);

  const itemBackdrop = item?.backdropPath ?? '';
  const itemPoster = item?.posterPath ?? '';
  const detailBackdrop = typeof details?.backdrop_path === 'string' ? details.backdrop_path : '';
  const detailPoster = typeof details?.poster_path === 'string' ? details.poster_path : '';
  const backdropCandidates = useMemo(() => {
    const urls = [
      itemBackdrop ? TmdbImages.backdropFor(itemBackdrop) : '',
      itemPoster ? TmdbImages.posterFor(itemPoster) : '',
      detailBackdrop ? TmdbImages.backdropFor(detailBackdrop) : '',
      detailPoster ? TmdbImages.posterFor(detailPoster) : '',
    ].filter(Boolean);
    return [...new Set(urls)];
  }, [itemBackdrop, itemPoster, detailBackdrop, detailPoster]);

  if (!item) return null;
  const h = isTv ? 410 : isDesktop ? 560 : Math.max(380, Math.min(540, Math.round(viewportHeight * 0.58)));
  const backdropUrl = backdropCandidates[imgStep] ?? '';
  const voteAverage = typeof details?.vote_average === 'number' ? details.vote_average : (item.score ?? 0);
  const runtimeNum = typeof details?.runtime === 'number' ? details.runtime : null;
  const synopsis = typeof details?.overview === 'string' && details.overview ? details.overview : item.synopsis;
  const hPad = isDesktop ? 48 : boardViewport >= 700 ? 32 : 16;
  const topTenRank = rankOf?.(item) ?? null;
  const inList = inListOf?.(item) ?? false;

  return (
    <div style={{ position: 'relative', height: h, width: '100%', overflow: 'hidden', background: NetflixColors.surface }}>
      {backdropUrl ? (
        <img
          src={backdropUrl}
          alt={item.title}
          fetchPriority="high"
          decoding="async"
          onError={() => setImgState((prev) => ({ key: slideKey, step: (prev.key === slideKey ? prev.step : 0) + 1 }))}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      ) : (
        <div style={{ width: '100%', height: '100%', background: NetflixColors.surface }} />
      )}

      <div
        aria-hidden
        style={{
          position: 'absolute',
          inset: 0,
          background: linear(['#00000000', '#00000000', '#33080808', NetflixColors.background], {
            begin: Align.topCenter,
            end: Align.bottomCenter,
            stops: [0, 0.42, 0.72, 1],
          }),
          pointerEvents: 'none',
        }}
      />
      <div
        aria-hidden
        style={{
          position: 'absolute',
          inset: 0,
          background: linear(['rgba(8,8,8,0.7)', 'rgba(8,8,8,0.35)', '#00000000'], {
            begin: Align.centerLeft,
            end: Align.centerRight,
            stops: [0, 0.35, 0.75],
          }),
          pointerEvents: 'none',
        }}
      />

      <div style={{ position: 'absolute', left: hPad, right: hPad, bottom: 54, maxWidth: boardViewport >= 700 ? 620 : undefined }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 10px' }}>
          {topTenRank != null && (
            <span
              style={{
                padding: '3px 8px',
                background: NetflixColors.accent,
                borderRadius: 4,
                ...AppTypography.outfitHeading,
                fontSize: 11,
                color: '#FFFFFF',
              }}
            >
              {`#${topTenRank} in Top 10`}
            </span>
          )}
          {voteAverage > 0 && (
            <span style={{ ...AppTypography.outfitHeading, fontSize: 14, color: NetflixColors.textSecondary }}>
              {`TMDB ${voteAverage.toFixed(1)}`}
            </span>
          )}
          {item.year && (
            <span style={{ ...AppTypography.outfitMedium, fontSize: 13, color: 'rgba(255,255,255,0.85)' }}>{item.year}</span>
          )}
          {runtimeNum != null && (
            <span style={{ ...AppTypography.outfitMedium, fontSize: 13, color: 'rgba(255,255,255,0.85)' }}>
              {`${Math.floor(runtimeNum / 60)}h ${runtimeNum % 60}m`}
            </span>
          )}
          {item.mediaType === 'movie' ? (
            <span
              style={{
                padding: '2px 6px',
                border: '1px solid rgba(255,255,255,0.7)',
                borderRadius: 3,
                ...AppTypography.outfitHeading,
                fontSize: 10,
                letterSpacing: '0.5px',
              }}
            >
              HD
            </span>
          ) : (
            <span style={{ ...AppTypography.outfitMedium, fontSize: 13, color: 'rgba(255,255,255,0.85)' }}>Series</span>
          )}
        </div>

        <div style={{ height: 12 }} />

        <h2
          className="clamp-2"
          style={{
            margin: 0,
            ...AppTypography.cormorantBlack,
            fontSize: isDesktop ? 46 : 32,
            lineHeight: 1.02,
            letterSpacing: '0.2px',
            color: NetflixColors.textPrimary,
            textShadow: '0 0 18px rgba(0,0,0,0.67)',
          }}
        >
          {item.title}
        </h2>

        {synopsis && (
          <p
            className={isDesktop ? 'clamp-3' : 'clamp-2'}
            style={{
              margin: isDesktop ? '14px 0 0' : '10px 0 0',
              ...AppTypography.outfitMuted,
              fontSize: isDesktop ? 14.5 : 13,
              color: NetflixColors.textSecondary,
              lineHeight: 1.4,
              textShadow: '0 0 10px rgba(0,0,0,0.6)',
            }}
          >
            {synopsis}
          </p>
        )}

        <div style={{ height: isDesktop ? 22 : 18 }} />

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 12px' }}>
          <button
            type="button"
            className="bare-button"
            data-tv-autofocus="true"
            onClick={() => onPlay(item)}
            style={{
              minHeight: 48,
              padding: `12px ${isDesktop ? 26 : 18}px`,
              borderRadius: 6,
              background: NetflixColors.textPrimary,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              ...AppTypography.outfitHeading,
              color: NetflixColors.background,
              fontSize: isDesktop ? 15 : 13.5,
            }}
          >
            <Icon name="play_arrow" size={isDesktop ? 20 : 18} color={NetflixColors.background} />
            {/* The rail below says "1h 4m left" for this title: Play would be a lie. */}
            <span>{(resumeOf?.(item) ?? 0) > 0 ? 'Resume' : 'Play'}</span>
          </button>
          <button
            type="button"
            className="bare-button"
            onClick={() => onInfo(item)}
            style={{
              minHeight: 48,
              padding: `12px ${isDesktop ? 26 : 18}px`,
              borderRadius: 6,
              background: 'rgba(255, 255, 255, 0.2)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              ...AppTypography.outfitHeading,
              color: NetflixColors.textPrimary,
              fontSize: isDesktop ? 15 : 13.5,
            }}
          >
            <Icon name="info_outline" size={isDesktop ? 20 : 18} color={NetflixColors.textPrimary} />
            <span>More Info</span>
          </button>
          {onToggleList && (
            <button
              type="button"
              className="bare-button"
              aria-pressed={inList}
              aria-label={inList ? 'In My List' : 'Add to My List'}
              onClick={() => {
                void onToggleList(item, !inList).catch((e) => Logger.e('Cinema: list update failed', e));
              }}
              style={{
                minWidth: 48,
                minHeight: 48,
                height: 48,
                padding: isDesktop ? '0 20px' : 0,
                width: isDesktop ? undefined : 48,
                borderRadius: isDesktop ? 6 : 24,
                boxSizing: 'border-box',
                background: 'rgba(255, 255, 255, 0.2)',
                border: `1.5px solid ${inList ? NetflixColors.accent : 'rgba(255,255,255,0.55)'}`,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                ...AppTypography.outfitHeading,
                color: NetflixColors.textPrimary,
                fontSize: 15,
              }}
            >
              <Icon name={inList ? 'check' : 'add'} size={isDesktop ? 22 : 20} color={inList ? NetflixColors.accent : NetflixColors.textPrimary} />
              {isDesktop && <span>My List</span>}
            </button>
          )}
        </div>
      </div>

      {items.length > 1 && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 6,
            display: 'flex',
            justifyContent: 'center',
            gap: 0,
          }}
        >
          {items.map((_, i) => {
            const active = i === safeIndex;
            return (
              <button
                key={i}
                type="button"
                className="bare-button"
                data-tv-skip="true"
                aria-label={`Slide ${i + 1}`}
                onClick={() => setIndex(i)}
                style={{
                  // The only way to change the hero on touch, so it clears 44.
                  width: 44,
                  height: 44,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <div
                  style={{
                    width: active ? 18 : 6,
                    height: 6,
                    borderRadius: 3,
                    background: active ? NetflixColors.accent : 'rgba(255,255,255,0.35)',
                    transition: 'width 300ms ease, background-color 300ms ease',
                  }}
                />
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function NetflixBottomNav({
  currentIndex,
  items,
  onSelect,
  onAnimeTap,
}: {
  currentIndex: number;
  items: NetflixMobileItem[];
  onSelect: (tab: number, browseOptionId?: string) => void;
  onAnimeTap: () => void;
}) {
  return (
    <nav
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: 0,
        zIndex: 30,
        background: NetflixColors.background,
        borderTop: `1px solid ${NetflixColors.hairline}`,
        height: 'calc(62px + env(safe-area-inset-bottom, 0px))',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        display: 'flex',
      }}
    >
      {items.map((item) => {
        const active = !item.isAnimeLink && item.tab === currentIndex;
        const color = active ? '#FFFFFF' : 'rgba(255,255,255,0.55)';
        return (
          <button
            key={item.label}
            type="button"
            className="bare-button eg-press"
            onClick={() => (item.isAnimeLink ? onAnimeTap() : onSelect(item.tab, item.browseOptionId))}
            style={{
              flex: 1,
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 3,
            }}
          >
            <span key={active ? 'on' : 'off'} className={active ? 'eg-nav-pop' : undefined} style={{ display: 'inline-flex' }}>
              <Icon name={active ? item.activeIcon : item.icon} variant={active ? 'round' : 'outlined'} size={23} color={color} />
            </span>
            <span
              style={{
                ...AppTypography.outfitHeading,
                fontSize: 10.5,
                color,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                maxWidth: '100%',
              }}
            >
              {item.label}
            </span>
          </button>
        );
      })}
    </nav>
  );
}

export function NetflixCinemaTopBar({
  currentIndex,
  currentBrowseId,
  links,
  scrolled,
  userName,
  showAnime,
  onSelect,
  onAnimeTap,
  onDashboardTap,
  onLogout,
}: {
  currentIndex: number;
  currentBrowseId?: string | null;
  links: NetflixNavLink[];
  scrolled: boolean;
  userName: string;
  showAnime: boolean;
  onSelect: (tab: number, browseOptionId?: string) => void;
  onAnimeTap: () => void;
  onDashboardTap?: () => void;
  onLogout: () => void;
}) {
  const navigate = useNavigate();
  const { width: barViewport } = useViewport();
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const letter = (userName || '?')[0].toUpperCase();
  const primary = links.slice(0, CINEMA_PRIMARY_LINK_COUNT);
  const more = links.slice(CINEMA_PRIMARY_LINK_COUNT).filter((l) => l.tab !== 1);
  const search = links.find((l) => l.tab === 1);
  // When the menu holds the current page, the bar says which page that is
  // instead of a bare "More" that hides where you are.
  const activeMore = more.find(
    (l) => l.tab === currentIndex && (l.browseOptionId ? l.browseOptionId === currentBrowseId : !currentBrowseId),
  );
  const moreActive = activeMore != null;
  const hPad = barViewport >= 1024 ? 48 : 24;

  return (
    <header
      style={{
        height: 'calc(56px + env(safe-area-inset-top, 0px))',
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingLeft: `calc(${hPad}px + env(safe-area-inset-left, 0px))`,
        paddingRight: `calc(${hPad}px + env(safe-area-inset-right, 0px))`,
        // Over a photo, white links on nothing measured 2.0–4.2:1. The scrim is the
        // fix, not a heavier font: it gives every link the same ground.
        background: scrolled
          ? 'rgba(8,8,8,0.94)'
          : 'linear-gradient(180deg, rgba(0,0,0,0.78) 0%, rgba(0,0,0,0.42) 62%, rgba(0,0,0,0) 100%)',
        boxShadow: scrolled ? '0 6px 20px rgba(0,0,0,0.55)' : 'none',
        transition: 'background 220ms ease, box-shadow 220ms ease',
        display: 'flex',
        alignItems: 'center',
      }}
    >
      <button
        type="button"
        className="bare-button"
        onClick={onDashboardTap}
        style={{
          padding: '6px 6px',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 10,
          cursor: onDashboardTap ? 'pointer' : 'default',
        }}
      >
        <div
          style={{
            width: 30,
            height: 30,
            borderRadius: '50%',
            background: NetflixColors.accent,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon name="favorite" size={17} color="#FFFFFF" />
        </div>
        <span style={{ ...AppTypography.outfitHeading, fontSize: 18, color: '#FFFFFF' }}>Everglow</span>
        <span style={{ ...AppTypography.outfitHeading, fontSize: 11, color: NetflixColors.accent, letterSpacing: '1.2px' }}>
          CINEMA
        </span>
      </button>

      <div style={{ width: barViewport >= 1024 ? 30 : 18 }} />

      <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: barViewport >= 1024 ? 22 : 16, overflow: 'hidden' }}>
        {primary.map((l) => {
          const active =
            l.tab === currentIndex && (l.browseOptionId ? l.browseOptionId === currentBrowseId : !currentBrowseId);
          return (
            <button
              key={l.label}
              type="button"
              className="bare-button"
              onClick={() => onSelect(l.tab, l.browseOptionId)}
              style={{
                ...AppTypography.outfitHeading,
                fontSize: 14,
                color: active ? '#FFFFFF' : 'rgba(255,255,255,0.7)',
                whiteSpace: 'nowrap',
                // A tablet is a touch screen: the link needs a 44px lane.
                display: 'flex',
                alignItems: 'center',
                minHeight: 44,
                padding: '0 2px',
                // White text alone was 255 vs 228: the current link also gets a mark.
                boxShadow: active ? `inset 0 -2px 0 ${NetflixColors.accent}` : undefined,
              }}
            >
              {l.label}
            </button>
          );
        })}
        {more.length > 0 && (
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className="bare-button"
              aria-label="More destinations"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((v) => !v)}
              style={{
                ...AppTypography.outfitHeading,
                fontSize: 14,
                color: moreActive || moreOpen ? '#FFFFFF' : 'rgba(255,255,255,0.7)',
                whiteSpace: 'nowrap',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                minHeight: 44,
                boxShadow: moreActive && !moreOpen ? `inset 0 -2px 0 ${NetflixColors.accent}` : undefined,
              }}
            >
              {activeMore && !moreOpen ? activeMore.label : 'More'}
              <Icon name="expand_more" size={16} color={moreActive || moreOpen ? '#FFFFFF' : 'rgba(255,255,255,0.86)'} />
            </button>
            {moreOpen && (
              <div
                style={{
                  position: 'absolute',
                  left: 0,
                  top: 34,
                  minWidth: 180,
                  borderRadius: 10,
                  background: NetflixColors.surfaceElevated,
                  border: `1px solid ${NetflixColors.hairline}`,
                  padding: 6,
                  zIndex: 1200,
                  display: 'flex',
                  flexDirection: 'column',
                  boxShadow: '0 12px 30px rgba(0,0,0,0.45)',
                }}
              >
                {more.map((l) => (
                  <button
                    key={l.label}
                    type="button"
                    className="bare-button"
                    onClick={() => {
                      setMoreOpen(false);
                      onSelect(l.tab, l.browseOptionId);
                    }}
                    style={{ padding: '9px 12px', textAlign: 'left', ...AppTypography.outfitWhite, fontSize: 13 }}
                  >
                    {l.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {search && (
        <button
          type="button"
          className="bare-button"
          aria-label="Search"
          onClick={() => onSelect(search.tab)}
          style={{
            width: 44,
            height: 44,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginRight: 6,
          }}
        >
          <Icon name="search" size={20} color={currentIndex === 1 ? '#FFFFFF' : 'rgba(255,255,255,0.8)'} />
        </button>
      )}

      {showAnime && <MediaSectionMenuButton currentRoute="/cinema" />}

      <div style={{ position: 'relative' }}>
        <button
          type="button"
          className="bare-button"
          aria-label="Account menu"
          onClick={() => setMenuOpen((v) => !v)}
          style={{
            width: 44,
            height: 44,
            borderRadius: '50%',
            background: 'rgba(255,255,255,0.08)',
            border: `1px solid ${NetflixColors.hairline}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            ...AppTypography.outfitHeading,
            fontSize: 13,
          }}
        >
          {letter}
        </button>
        {menuOpen && (
          <div
            style={{
              position: 'absolute',
              right: 0,
              top: 40,
              minWidth: 160,
              borderRadius: 10,
              background: NetflixColors.surfaceElevated,
              border: `1px solid ${NetflixColors.hairline}`,
              padding: 6,
              zIndex: 1200,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            {(
              [
                ...(onDashboardTap ? ([['Dashboard', onDashboardTap]] as const) : []),
                ['Anime', onAnimeTap],
                ['Mangacelestia', () => void navigate('/manga')],
                ['Books', () => void navigate('/books')],
                ...(onDashboardTap ? ([['Novels', () => void navigate('/novels')]] as const) : []),
                ['Watch Party', () => void navigate('/watch-party')],
                ['Global Chat', () => void navigate('/global-chat')],
                ['Logout', onLogout],
              ] as Array<[string, () => void]>
            ).map(([label, action]) => (
              <button
                key={label}
                type="button"
                className="bare-button"
                onClick={() => {
                  setMenuOpen(false);
                  action();
                }}
                style={{ padding: '8px 12px', textAlign: 'left', ...AppTypography.outfitWhite, fontSize: 13 }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
    </header>
  );
}

export { MediaSectionMenuButton };
