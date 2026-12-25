import { useRef } from 'react';
import { useValue, type ValueNotifier } from '../../core/system/store';
import { withAlpha } from '../../core/theme/colors';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { NetflixColors } from './cinemaTypes';
import { clockOf } from './NetflixUi';

export interface TvPlayerOverlayProps {
  visible: boolean;
  controlsFocused: boolean;
  title: string;
  subtitle?: string;
  providerName?: string;
  feedbackText: string | null;
  playbackPosition: ValueNotifier<{ position: number; duration: number }>;
  /** True only when no embedded player UI exists (offline local `<video>`). */
  showOfflineSeekbar?: boolean;
  /** True when the active player supports remote caption toggle (`c`). */
  supportsCaptions?: boolean;
  showEpisodes: boolean;
  nextEpisodeLabel?: string;
  showServerSwitcher: boolean;
  backLabel?: string;
  onPlayPause?: () => void;
  onSeekBack?: () => void;
  onSeekForward?: () => void;
  onToggleCaptions?: () => void;
  onShowEpisodes: () => void;
  onNextEpisode: () => void;
  onShowProviders: () => void;
  onBack: () => void;
  onControlFocusChange: (focused: boolean) => void;
  barRef: React.RefObject<HTMLDivElement | null>;
}

function TvActionButton({
  icon,
  label,
  primary = false,
  autoFocusTarget = false,
  onClick,
}: {
  icon: string;
  label: string;
  primary?: boolean;
  autoFocusTarget?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="bare-button"
      data-tv-autofocus={autoFocusTarget ? 'true' : undefined}
      onClick={onClick}
      style={{
        minHeight: 46,
        padding: '0 18px',
        borderRadius: 999,
        background: primary ? '#FFFFFF' : 'rgba(255, 255, 255, 0.14)',
        border: `1px solid ${primary ? '#FFFFFF' : 'rgba(255, 255, 255, 0.24)'}`,
        ...AppTypography.outfitHeading,
        color: primary ? '#080808' : '#FFFFFF',
        fontSize: 14,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      <Icon name={icon} size={20} color={primary ? '#080808' : '#FFFFFF'} />
      <span>{label}</span>
    </button>
  );
}

export function TvPlayerOverlay({
  visible,
  controlsFocused,
  title,
  subtitle,
  providerName,
  feedbackText,
  playbackPosition,
  showOfflineSeekbar = false,
  supportsCaptions = false,
  showEpisodes,
  nextEpisodeLabel,
  showServerSwitcher,
  backLabel = 'Back to Cinema',
  onPlayPause,
  onSeekBack,
  onSeekForward,
  onToggleCaptions,
  onShowEpisodes,
  onNextEpisode,
  onShowProviders,
  onBack,
  onControlFocusChange,
  barRef,
}: TvPlayerOverlayProps) {
  const { position, duration } = useValue(playbackPosition);
  const progress = duration > 0 ? Math.max(0, Math.min(1, position / duration)) : 0;
  const overlayRef = useRef<HTMLDivElement>(null);

  const firstAction = showOfflineSeekbar && onPlayPause
    ? 'play'
    : showEpisodes
      ? 'episodes'
      : nextEpisodeLabel
        ? 'next'
        : supportsCaptions && onToggleCaptions
          ? 'captions'
          : showServerSwitcher
            ? 'server'
            : 'back';

  return (
    <div
      ref={overlayRef}
      data-testid="tv-player-overlay"
      aria-hidden={!visible && !feedbackText}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10010,
        pointerEvents: 'none',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
      }}
    >
      {/* Compact top TV Quick Bar (opened only on D-pad Down/Up, never collides with the player's bottom seek bar) */}
      <div
        data-testid="tv-player-menu"
        data-visible={visible ? 'true' : 'false'}
        aria-hidden={!visible}
        style={{
          padding: '24px 48px 34px',
          background: 'linear-gradient(180deg, rgba(0,0,0,0.94) 0%, rgba(0,0,0,0.78) 70%, rgba(0,0,0,0) 100%)',
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          opacity: visible ? 1 : 0,
          visibility: visible ? 'visible' : 'hidden',
          transform: visible ? 'translateY(0)' : 'translateY(-12px)',
          transition: 'opacity 180ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
          pointerEvents: visible ? 'auto' : 'none',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 20 }}>
          <div style={{ minWidth: 0, display: 'flex', alignItems: 'baseline', gap: 14 }}>
            <div
              className="ellipsis"
              style={{
                ...AppTypography.cormorantBlackWhite,
                fontSize: 32,
                lineHeight: 1.1,
                textShadow: '0 2px 14px rgba(0,0,0,0.85)',
              }}
            >
              {title}
            </div>
            {subtitle && (
              <div
                className="ellipsis"
                style={{
                  ...AppTypography.outfitHeading,
                  fontSize: 14,
                  color: NetflixColors.textSecondary,
                  textShadow: '0 1px 8px rgba(0,0,0,0.85)',
                }}
              >
                {subtitle}
              </div>
            )}
          </div>
          {providerName && (
            <div
              style={{
                padding: '6px 14px',
                borderRadius: 999,
                background: 'rgba(18,18,22,0.82)',
                border: `1px solid ${withAlpha('#FFFFFF', 0.22)}`,
                ...AppTypography.outfitMedium,
                fontSize: 12.5,
                color: NetflixColors.textSecondary,
                flexShrink: 0,
              }}
            >
              {providerName}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16 }}>
          <div
            ref={barRef}
            data-tv-rail="true"
            role="toolbar"
            aria-label="TV Player Controls"
            onFocus={() => onControlFocusChange(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                onControlFocusChange(false);
              }
            }}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
              padding: '2px',
            }}
          >
            {showOfflineSeekbar && onPlayPause && (
              <>
                <TvActionButton
                  icon="play_arrow"
                  label="Play / Pause"
                  primary={firstAction === 'play'}
                  autoFocusTarget={firstAction === 'play'}
                  onClick={onPlayPause}
                />
                {onSeekBack && <TvActionButton icon="replay_10" label="-10s" onClick={onSeekBack} />}
                {onSeekForward && <TvActionButton icon="forward_10" label="+10s" onClick={onSeekForward} />}
              </>
            )}
            {showEpisodes && (
              <TvActionButton
                icon="format_list_numbered"
                label="Episodes"
                primary={firstAction === 'episodes'}
                autoFocusTarget={firstAction === 'episodes'}
                onClick={onShowEpisodes}
              />
            )}
            {nextEpisodeLabel && (
              <TvActionButton
                icon="skip_next"
                label={`Next · ${nextEpisodeLabel}`}
                primary={firstAction === 'next'}
                autoFocusTarget={firstAction === 'next'}
                onClick={onNextEpisode}
              />
            )}
            {supportsCaptions && onToggleCaptions && (
              <TvActionButton
                icon="closed_caption"
                label="Captions"
                primary={firstAction === 'captions'}
                autoFocusTarget={firstAction === 'captions'}
                onClick={onToggleCaptions}
              />
            )}
            {showServerSwitcher && (
              <TvActionButton
                icon="swap_horiz"
                label="Switch Server"
                primary={firstAction === 'server'}
                autoFocusTarget={firstAction === 'server'}
                onClick={onShowProviders}
              />
            )}
            <TvActionButton
              icon="arrow_back"
              label={backLabel}
              primary={firstAction === 'back'}
              autoFocusTarget={firstAction === 'back'}
              onClick={onBack}
            />
          </div>

          <div
            style={{
              ...AppTypography.outfitMedium,
              fontSize: 12.5,
              color: NetflixColors.textSecondary,
              whiteSpace: 'nowrap',
              flexShrink: 0,
            }}
          >
            {controlsFocused ? '← → Move · OK Select · ↑ Hide' : 'OK Play/Pause · ← → Seek · ↓ Menu · Back Exit'}
          </div>
        </div>
      </div>

      {/* Minimal floating seek/action pill shown while seeking without opening any second player */}
      {feedbackText && !visible && (
        <div
          data-testid="tv-player-feedback"
          style={{
            position: 'fixed',
            top: 28,
            left: '50%',
            transform: 'translateX(-50%)',
            pointerEvents: 'none',
          }}
        >
          <div
            role="status"
            className="tabular-nums"
            style={{
              padding: '10px 22px',
              borderRadius: 999,
              background: 'rgba(10, 10, 14, 0.86)',
              border: `1px solid ${withAlpha('#FFFFFF', 0.24)}`,
              boxShadow: '0 8px 28px rgba(0, 0, 0, 0.65)',
              ...AppTypography.outfitHeading,
              fontSize: 17,
              color: '#FFFFFF',
            }}
          >
            {feedbackText}
          </div>
        </div>
      )}

      {/* Offline-only single seek bar (embedded online players render their own built-in seek bar) */}
      {showOfflineSeekbar && visible && duration > 0 && (
        <div
          data-testid="tv-offline-seekbar"
          style={{
            padding: '36px 48px 30px',
            background: 'linear-gradient(0deg, rgba(0,0,0,0.92) 0%, rgba(0,0,0,0) 100%)',
            pointerEvents: 'none',
          }}
        >
          <div style={{ height: 6, borderRadius: 99, background: 'rgba(255,255,255,0.24)', overflow: 'hidden' }}>
            <div
              style={{
                height: '100%',
                width: `${Math.round(progress * 1000) / 10}%`,
                background: NetflixColors.accent,
                borderRadius: 99,
              }}
            />
          </div>
          <div
            className="tabular-nums"
            style={{
              marginTop: 8,
              display: 'flex',
              justifyContent: 'space-between',
              ...AppTypography.outfitBold,
              fontSize: 13.5,
              color: NetflixColors.textSecondary,
            }}
          >
            <span>{clockOf(position)}</span>
            <span>{clockOf(duration)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
