// Port of lib/features/dashboard/presentation/widgets/shelf_widgets.dart.
import { memo, useEffect, useRef, useState } from 'react';
import { useMediaToken } from '../../core/utils/mediaToken';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { Align, letterSpacing, linear } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { NovelColors } from '../novels/novelTypes';

export type ShelfAccentKey = 'cinema' | 'anime' | 'books' | 'manga' | 'novels' | 'gallery';

export type ShelfAccent = {
  label: string;
  color: string;
  glow: string;
  icon: string;
};

export const SHELF_ACCENTS: Record<ShelfAccentKey, ShelfAccent> = {
  cinema: { label: 'Cinema', color: AppColors.roseQuartz, glow: AppColors.deepRose, icon: 'local_movies' },
  anime: { label: 'Anime', color: AppColors.softLavender, glow: '#8E5DA0', icon: 'auto_awesome' },
  books: { label: 'Books', color: AppColors.warmAmber, glow: '#B87800', icon: 'menu_book' },
  manga: { label: 'Manga', color: '#E8B4BC', glow: '#AD1457', icon: 'import_contacts' },
  novels: { label: 'Novels', color: NovelColors.persimmon, glow: '#96391F', icon: 'local_library' },
  gallery: { label: 'Gallery', color: AppColors.roseQuartz, glow: '#880E4F', icon: 'photo_library' },
};

export type ShelfOwner = { name: string; color: string };

export function resolveTmdbCardUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed || ['null', 'undefined', 'false', 'none', 'nan'].includes(trimmed.toLowerCase())) return '';
  if (trimmed.startsWith('http') || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return trimmed;
  if (trimmed.startsWith('assets/')) return `/${trimmed.slice('assets/'.length)}`;
  // Local app paths include a directory segment (/images/demo/poster-1.jpg);
  // single-segment paths like /abc123.jpg are raw TMDB image paths.
  if (trimmed.startsWith('/') && trimmed.indexOf('/', 1) !== -1) return trimmed;
  return `https://image.tmdb.org/t/p/w342${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

export function ShelfHeader({
  accent,
  title,
  itemCount,
  tagline,
  onViewAll,
}: {
  accent: ShelfAccentKey;
  title: string;
  itemCount: number;
  /** A handwritten line under the title; replaces the title count. */
  tagline?: string;
  onViewAll: () => void;
}) {
  const a = SHELF_ACCENTS[accent];
  const [hovered, setHovered] = useState(false);

  return (
    <div style={{ display: 'flex', alignItems: 'center' }}>
      <div
        style={{
          width: 42,
          height: 42,
          borderRadius: 12,
          background: linear([withAlpha(a.color, 0.22), withAlpha(a.glow, 0.14), withAlpha(a.glow, 0.04)], {
            begin: Align.topLeft,
            end: Align.bottomRight,
            stops: [0, 0.6, 1],
            size: [42, 42],
          }),
          border: `1px solid ${withAlpha(a.color, 0.32)}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <Icon name={a.icon} variant="outlined" size={20} color={a.color} />
      </div>
      <div style={{ width: 12 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <span
            style={{
              ...AppTypography.cormorantBold,
              fontSize: 27,
              lineHeight: 0.95,
              letterSpacing: -0.2,
              color: AppColors.petalWhite,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {title}
          </span>
        </div>
        <div style={{ height: 4 }} />
        {tagline != null ? (
          <div className="ellipsis" style={{ ...AppTypography.handwrittenBody, fontSize: 16, lineHeight: 1.1, color: withAlpha(a.color, 0.85) }}>
            {tagline}
          </div>
        ) : (
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <div style={{ width: 18, height: 1, background: linear([withAlpha(a.color, 0), withAlpha(a.color, 0.55)]) }} />
          <div style={{ width: 7 }} />
          <span
            style={{
              ...AppTypography.outfitWhite,
              fontSize: 10.5,
              fontWeight: 600,
              color: withAlpha(AppColors.petalWhite, 0.48),
              ...letterSpacing(1.0),
            }}
          >
            {itemCount === 0 ? 'curated together' : `${itemCount} ${itemCount === 1 ? 'title' : 'titles'}  •  shared`}
          </span>
        </div>
        )}
      </div>

      <button
        type="button"
        className="bare-button"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onClick={onViewAll}
        style={{
          padding: '7px 13px',
          borderRadius: 999,
          background: hovered ? withAlpha(a.color, 0.16) : withAlpha(AppColors.moonlight, 0.07),
          border: `1px solid ${withAlpha(a.color, hovered ? 0.55 : 0.32)}`,
          display: 'inline-flex',
          alignItems: 'center',
        }}
      >
        <span
          style={{
            ...AppTypography.outfitBold,
            fontSize: 11.5,
            color: hovered ? AppColors.petalWhite : withAlpha(a.color, 0.95),
            letterSpacing: 0.5,
          }}
        >
          View All
        </span>
        <div style={{ width: hovered ? 4 : 2 }} />
        <Icon name="arrow_forward" size={14} color={a.color} />
      </button>
    </div>
  );
}

// Memoized: shelf rails re-emit on every watchlist progress heartbeat, and
// without this every card reconciled on each tick.
export const ShelfCard = memo(function ShelfCard({
  accent,
  imageUrl,
  fallbackSrc,
  title,
  subtitle,
  topBadge,
  owners,
  progress,
  priority = false,
  deferFallback = false,
  onExhausted,
  onTap,
}: {
  accent: ShelfAccentKey;
  imageUrl: string;
  /** Optional fallback URL resolver (step 1..5) invoked when the primary image fails to load. */
  fallbackSrc?: (step: number) => string;
  /** Called once when the primary image and all fallback steps fail to load. */
  onExhausted?: () => void;
  title: string;
  subtitle?: string;
  topBadge?: string;
  /** Initials of whose shelf this title is on, shown as small marks in the corner. */
  owners?: ShelfOwner[];
  /** 0 to 1; draws a thin progress line along the bottom. */
  progress?: number;
  /** Eagerly fetch above-the-fold cards instead of deferring behind lazy loading. */
  priority?: boolean;
  /** Hold fallback retries while auth token is still hydrating so SW cache hits paint immediately without burning 401 retries. */
  deferFallback?: boolean;
  onTap?: () => void;
}) {
  const a = SHELF_ACCENTS[accent];
  const [hovered, setHovered] = useState(false);
  // Token rotation must only reset cards whose image actually failed: healthy
  // covers keep working via the SW-canonicalized cache key, and resetting
  // every card on each hourly rotation flickered the whole rail.
  const mediaToken = useMediaToken();
  const prevTokenRef = useRef(mediaToken);
  const failedRef = useRef(false);
  const baseSrc = resolveTmdbCardUrl(imageUrl);
  const [imgState, setImgState] = useState<{ base: string; step: number; failed: boolean }>({
    base: baseSrc,
    step: 0,
    failed: false,
  });
  // A cover that 401d during token hydration (or exhausted its fallback
  // steps) must recover when the token lands — mirrors MangaUi's reset.
  // Only failed/stepped cards reset; healthy cards keep their cached image.
  useEffect(() => {
    if (prevTokenRef.current === mediaToken) return;
    prevTokenRef.current = mediaToken;
    if (!failedRef.current) return;
    setImgState((prev) => (prev.failed || prev.step > 0 ? { base: resolveTmdbCardUrl(imageUrl), step: 0, failed: false } : prev));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaToken]);
  const active = imgState.base === baseSrc ? imgState : { base: baseSrc, step: 0, failed: false };
  const src = active.step > 0 && fallbackSrc ? resolveTmdbCardUrl(fallbackSrc(active.step)) : baseSrc;

  return (
    <button
      type="button"
      className="bare-button"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={onTap}
      style={{
        position: 'relative',
        width: 128,
        height: 186,
        borderRadius: 16,
        overflow: 'hidden',
        border: `1px solid ${hovered && onTap ? withAlpha(a.color, 0.52) : withAlpha(AppColors.petalWhite, 0.1)}`,
        background: AppColors.velvet,
        transform: hovered && onTap ? 'translateY(-6px) scale(1.03)' : undefined,
        transition: 'transform 260ms cubic-bezier(0.215, 0.61, 0.355, 1)',
        flexShrink: 0,
      }}
    >
      {src && !active.failed ? (
        <img
          src={src}
          alt={title}
          referrerPolicy="no-referrer"
          crossOrigin={
            src.includes('proxyMangaKatana') ||
            src.includes('proxyMangaImage') ||
            src.includes('proxyMangaKakalotImage') ||
            src.includes('proxyScanlation')
              ? 'anonymous'
              : undefined
          }
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          fetchPriority={priority ? 'high' : 'auto'}
          onError={() => {
            if (deferFallback) return;
            failedRef.current = true;
            const nextStep = active.step + 1;
            const nextUrl = fallbackSrc && active.step < 5 ? resolveTmdbCardUrl(fallbackSrc(nextStep)) : '';
            if (nextUrl && nextUrl !== src) {
              setImgState({ base: baseSrc, step: nextStep, failed: false });
            } else {
              setImgState({ base: baseSrc, step: active.step, failed: true });
              onExhausted?.();
            }
          }}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      ) : (
        <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Icon name={a.icon} size={28} color={withAlpha(a.color, 0.45)} />
        </div>
      )}
      {topBadge && (
        <div
          style={{
            position: 'absolute',
            top: 8,
            left: 8,
            padding: '2px 7px',
            borderRadius: 999,
            background: withAlpha(AppColors.inkDeep, 0.78),
            border: `1px solid ${withAlpha(a.color, 0.45)}`,
            ...AppTypography.outfitBold,
            fontSize: 9,
            color: a.color,
          }}
        >
          {topBadge}
        </div>
      )}
      {owners && owners.length > 0 && (
        <div style={{ position: 'absolute', top: 8, right: 8, display: 'flex', gap: 4 }}>
          {owners.map((o) => (
            <span
              key={o.name}
              title={o.name}
              aria-label={o.name}
              style={{
                width: 22,
                height: 22,
                borderRadius: '50%',
                background: o.color,
                border: `1.5px solid ${withAlpha(AppColors.inkDeep, 0.85)}`,
                boxShadow: `0 2px 6px ${withAlpha(AppColors.inkDeep, 0.5)}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                ...AppTypography.outfitBold,
                fontSize: 10.5,
                color: AppColors.inkDeep,
              }}
            >
              {o.name.charAt(0).toUpperCase()}
            </span>
          ))}
        </div>
      )}
      {progress != null && (
        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, background: withAlpha(AppColors.petalWhite, 0.12), zIndex: 1 }}>
          <div style={{ width: `${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%`, height: '100%', background: a.color }} />
        </div>
      )}
      {(title || subtitle) && (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            padding: '22px 8px 8px',
            background: linear([AppColors.transparent, withAlpha(AppColors.inkDeep, 0.92)], {
              begin: Align.topCenter,
              end: Align.bottomCenter,
            }),
            textAlign: 'left',
          }}
        >
          {title && (
            <div className="clamp-2" style={{ ...AppTypography.outfitBold, fontSize: 11.5, color: AppColors.petalWhite }}>
              {title}
            </div>
          )}
          {subtitle && (
            <div style={{ ...AppTypography.outfitWhite, fontSize: 9.5, color: withAlpha(a.color, 0.9), marginTop: 2 }}>
              {subtitle}
            </div>
          )}
        </div>
      )}
    </button>
  );
});
