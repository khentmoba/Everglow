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
  supportsRemoteKeys: boolean;
  showEpisodes: boolean;
  nextEpisodeLabel?: string;
  showServerSwitcher: boolean;
  backLabel?: string;
  onPlayPause: () => void;
  onSeekBack: () => void;
  onSeekForward: () => void;
  onToggleCaptions: () => void;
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
        minHeight: 48,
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
  supportsRemoteKeys,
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

  return (
    <div
      ref={overlayRef}
      data-testid="tv-player-overlay"
      aria-hidden={!visible && !feedbackText}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10010,
        pointerEvents: visible ? 'auto' : 'none',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
      }}
    >
      {/* Top gradient + title */}
      <div
        style={{
          padding: '32px 48px 48px',
          background: 'linear-gradient(180deg, rgba(0,0,0,0.88) 0%, rgba(0,0,0,0.45) 55%, rgba(0,0,0,0) 100%)',
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 20,
          opacity: visible ? 1 : 0,
          transition: 'opacity 200ms ease',
          pointerEvents: 'none',
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div
            className="ellipsis"
            style={{
              ...AppTypography.cormorantBlackWhite,
              fontSize: 36,
              lineHeight: 1.1,
              textShadow: '0 2px 16px rgba(0,0,0,0.85)',
            }}
          >
            {title}
          </div>
          {subtitle && (
            <div
              style={{
                marginTop: 6,
                ...AppTypography.outfitHeading,
                fontSize: 15,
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
              padding: '7px 14px',
              borderRadius: 999,
              background: 'rgba(12,12,12,0.72)',
              border: `1px solid ${withAlpha('#FFFFFF', 0.2)}`,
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

      {/* Center feedback badge for remote presses */}
      <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', pointerEvents: 'none' }}>
        {feedbackText && (
          <div
            role="status"
            style={{
              padding: '12px 24px',
              borderRadius: 999,
              background: 'rgba(10, 10, 10, 0.84)',
              border: `1px solid ${withAlpha('#FFFFFF', 0.25)}`,
              boxShadow: '0 10px 30px rgba(0, 0, 0, 0.65)',
              ...AppTypography.outfitHeading,
              fontSize: 18,
              color: '#FFFFFF',
            }}
          >
            {feedbackText}
          </div>
        )}
      </div>

      {/* Bottom Netflix TV progress bar + remote action rail */}
      <div
        style={{
          padding: '54px 48px 34px',
          background: 'linear-gradient(0deg, rgba(0,0,0,0.94) 0%, rgba(0,0,0,0.68) 58%, rgba(0,0,0,0) 100%)',
          opacity: visible ? 1 : 0,
          transform: visible ? 'translateY(0)' : 'translateY(12px)',
          transition: 'opacity 200ms ease, transform 200ms cubic-bezier(0.22, 1, 0.36, 1)',
          pointerEvents: visible ? 'auto' : 'none',
        }}
      >
        {duration > 0 && (
          <div style={{ marginBottom: 18 }}>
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
              padding: '4px 2px',
            }}
          >
            {supportsRemoteKeys && (
              <>
                <TvActionButton icon="play_arrow" label="Play / Pause" primary autoFocusTarget onClick={onPlayPause} />
                <TvActionButton icon="replay_10" label="-10s" onClick={onSeekBack} />
                <TvActionButton icon="forward_10" label="+10s" onClick={onSeekForward} />
                <TvActionButton icon="closed_caption" label="Captions" onClick={onToggleCaptions} />
              </>
            )}
            {showEpisodes && (
              <TvActionButton
                icon="format_list_numbered"
                label="Episodes"
                autoFocusTarget={!supportsRemoteKeys}
                onClick={onShowEpisodes}
              />
            )}
            {nextEpisodeLabel && (
              <TvActionButton icon="skip_next" label={`Next · ${nextEpisodeLabel}`} onClick={onNextEpisode} />
            )}
            {showServerSwitcher && (
              <TvActionButton
                icon="swap_horiz"
                label="Switch Server"
                autoFocusTarget={!supportsRemoteKeys && !showEpisodes}
                onClick={onShowProviders}
              />
            )}
            <TvActionButton
              icon="arrow_back"
              label={backLabel}
              autoFocusTarget={!supportsRemoteKeys && !showEpisodes && !showServerSwitcher}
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
            {controlsFocused ? '← → Move · OK Select · ↑ Hide' : 'OK Play/Pause · ← → Seek · ↓ Controls · Back Exit'}
          </div>
        </div>
      </div>
    </div>
  );
}
