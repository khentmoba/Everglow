import { useState } from 'react';
import { displayNameFor } from '../../core/services/auth';
import { withAlpha } from '../../core/theme/colors';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { NetflixColors } from './cinemaTypes';

export interface TvRailItem {
  id: string;
  label: string;
  icon: string;
  active: boolean;
  onSelect: () => void;
}

export function CinemaTvRail({
  userName,
  items,
  worldLabel = 'EVERGLOW CINEMA',
  onLogout,
  onExitTvMode,
}: {
  userName: string;
  items: TvRailItem[];
  worldLabel?: string;
  onLogout: () => void;
  onExitTvMode: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const displayName = displayNameFor(userName);
  const initial = (displayName || '?')[0].toUpperCase();

  return (
    <>
      {expanded && (
        <div
          aria-hidden
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 55,
            background: 'linear-gradient(90deg, rgba(8,8,8,0.88) 0%, rgba(8,8,8,0.52) 320px, rgba(8,8,8,0) 560px)',
            pointerEvents: 'none',
          }}
        />
      )}
      <nav
        aria-label="Cinema TV Navigation"
        data-tv-sidebar="true"
        onFocus={() => setExpanded(true)}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setExpanded(false);
          }
        }}
        onMouseEnter={() => setExpanded(true)}
        onMouseLeave={() => {
          if (!document.activeElement || !document.activeElement.closest('[data-tv-sidebar="true"]')) {
            setExpanded(false);
          }
        }}
        style={{
          position: 'fixed',
          top: 0,
          bottom: 0,
          left: 0,
          width: expanded ? 236 : 76,
          zIndex: 60,
          background: expanded
            ? 'linear-gradient(180deg, rgba(10,10,10,0.97) 0%, rgba(8,8,8,0.98) 100%)'
            : 'linear-gradient(180deg, rgba(10,10,10,0.92) 0%, rgba(8,8,8,0.92) 100%)',
          borderRight: `1px solid ${expanded ? withAlpha('#FFFFFF', 0.16) : NetflixColors.hairline}`,
          boxShadow: expanded ? '18px 0 44px rgba(0,0,0,0.78)' : '4px 0 20px rgba(0,0,0,0.45)',
          transition: 'width 180ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 180ms ease',
          display: 'flex',
          flexDirection: 'column',
          padding: '22px 8px 20px',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            padding: '4px 10px 20px',
            minHeight: 44,
            flexShrink: 0,
          }}
        >
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: 8,
              background: NetflixColors.accent,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              ...AppTypography.outfitHeading,
              fontSize: 18,
              color: '#FFFFFF',
              boxShadow: '0 4px 14px rgba(229,9,20,0.45)',
            }}
          >
            {initial}
          </div>
          {expanded && (
            <div style={{ minWidth: 0, overflow: 'hidden' }}>
              <div
                className="ellipsis"
                style={{ ...AppTypography.outfitHeading, fontSize: 15, color: NetflixColors.textPrimary }}
              >
                {displayName}
              </div>
              <div
                style={{
                  ...AppTypography.outfitHeading,
                  fontSize: 10,
                  letterSpacing: '1.3px',
                  color: NetflixColors.accent,
                }}
              >
                {worldLabel}
              </div>
            </div>
          )}
        </div>

        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            padding: '4px 4px',
            overflowY: 'auto',
            overflowX: 'hidden',
          }}
          className="no-scrollbar"
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className="bare-button tv-sidebar-item"
              aria-label={item.label}
              aria-current={item.active ? 'page' : undefined}
              onClick={() => {
                item.onSelect();
                setExpanded(false);
              }}
              style={{
                position: 'relative',
                width: '100%',
                minHeight: 48,
                padding: '0 14px',
                borderRadius: 10,
                background: item.active ? withAlpha('#FFFFFF', 0.11) : 'transparent',
                color: item.active ? NetflixColors.textPrimary : NetflixColors.textSecondary,
                display: 'flex',
                alignItems: 'center',
                gap: 14,
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {item.active && (
                <span
                  aria-hidden
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 10,
                    bottom: 10,
                    width: 3.5,
                    borderRadius: 99,
                    background: NetflixColors.accent,
                  }}
                />
              )}
              <Icon
                name={item.icon}
                size={24}
                color={item.active ? NetflixColors.textPrimary : NetflixColors.textSecondary}
              />
              {expanded && (
                <span
                  style={{
                    ...AppTypography.outfitHeading,
                    fontSize: 15,
                    color: item.active ? NetflixColors.textPrimary : NetflixColors.textSecondary,
                  }}
                >
                  {item.label}
                </span>
              )}
            </button>
          ))}
        </div>

        <div
          style={{
            padding: '12px 4px 0',
            borderTop: `1px solid ${NetflixColors.hairline}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            className="bare-button tv-sidebar-item"
            aria-label="Sign out"
            onClick={onLogout}
            style={{
              width: '100%',
              minHeight: 44,
              padding: '0 14px',
              borderRadius: 10,
              color: NetflixColors.textSecondary,
              display: 'flex',
              alignItems: 'center',
              gap: 14,
              whiteSpace: 'nowrap',
            }}
          >
            <Icon name="logout" size={22} color={NetflixColors.textSecondary} />
            {expanded && (
              <span style={{ ...AppTypography.outfitBold, fontSize: 14, color: NetflixColors.textSecondary }}>
                Switch Account
              </span>
            )}
          </button>
          <button
            type="button"
            className="bare-button tv-sidebar-item"
            aria-label="Exit TV Mode"
            onClick={onExitTvMode}
            style={{
              width: '100%',
              minHeight: 44,
              padding: '0 14px',
              borderRadius: 10,
              color: NetflixColors.textMuted,
              display: 'flex',
              alignItems: 'center',
              gap: 14,
              whiteSpace: 'nowrap',
            }}
          >
            <Icon name="tv_off" size={20} color={NetflixColors.textMuted} />
            {expanded && (
              <span style={{ ...AppTypography.outfitMedium, fontSize: 13, color: NetflixColors.textMuted }}>
                Exit TV Mode
              </span>
            )}
          </button>
        </div>
      </nav>
    </>
  );
}
