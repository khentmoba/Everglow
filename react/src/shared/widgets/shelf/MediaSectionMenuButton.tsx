import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { prefetchRoute } from '../../../core/router/routeChunks';
import { useAuth } from '../../../core/services/auth';
import { AppColors, M3Scheme, withAlpha } from '../../../core/theme/colors';
import { AppTypography } from '../../../core/theme/typography';
import { Icon } from '../Icon';

const SURFACE = AppColors.inkDeep;
const HAIRLINE = withAlpha(M3Scheme.white70, 0.08);

export function MediaSectionMenuButton({ currentRoute }: { currentRoute: string }) {
  const navigate = useNavigate();
  const auth = useAuth();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <button
        type="button"
        className="bare-button eg-press"
        aria-label="Switch section"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{
          width: 44,
          height: 44,
          borderRadius: '50%',
          background: SURFACE,
          border: `1px solid ${HAIRLINE}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Icon name="apps" size={20} color={AppColors.petalWhite} />
      </button>
      {open && (
        <div
          className="eg-panel-enter"
          style={{
            position: 'absolute',
            right: 0,
            top: 48,
            minWidth: 180,
            borderRadius: 12,
            background: AppColors.inkDeep,
            border: `1px solid ${HAIRLINE}`,
            padding: 6,
            zIndex: 1200,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          {[
            ...(!auth.isCinemaOnlyUser ? ([['/dashboard', 'Dashboard', 'home']] as const) : []),
            ['/cinema', 'Cinema', 'movie'],
            ['/anime', 'Anime', 'animation'],
            ['/manga', 'Mangacelestia', 'auto_stories'],
            ['/books', 'Books', 'menu_book'],
            ['/novels', 'Novels', 'local_library'],
            ['/watch-party', 'Watch Party', 'live_tv'],
            ['/global-chat', 'Global Chat', 'forum'],
          ]
            .filter(([route]) => !auth.isCinemaOnlyUser || route !== '/novels')
            .map(([route, label, icon]) => (
            <button
              key={route}
              type="button"
              className="bare-button eg-press"
              onMouseEnter={() => prefetchRoute(route)}
              onTouchStart={() => prefetchRoute(route)}
              onClick={() => {
                setOpen(false);
                if (route !== currentRoute) void navigate(route);
              }}
              style={{
                padding: '10px 12px',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                color: AppColors.petalWhite,
                ...AppTypography.outfitWhite,
                fontSize: 13.5,
              }}
            >
              <Icon name={icon} variant="outlined" size={18} color={AppColors.petalWhite} />
              <span style={{ flex: 1, textAlign: 'left' }}>{label}</span>
              {route === currentRoute && <Icon name="check" size={16} color={AppColors.petalWhite} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
