// Port of lib/features/watch_party/presentation/widgets/watch_party_episode_picker_sheet.dart.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useViewport } from '../../core/system/viewport';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { boxShadow, linear, lineHeight } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { showModalBottomSheet } from '../../shared/widgets/Dialogs';
import { Icon } from '../../shared/widgets/Icon';

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function EpisodeSheetFrame({ children }: { children: ReactNode }) {
  return (
    <div style={{ maxWidth: 640, margin: '0 auto' }}>
      <div style={{ height: 48, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: 32, height: 4, borderRadius: 2, background: withAlpha(AppColors.moonlight, 0.35) }} />
      </div>
      {children}
    </div>
  );
}

const sheetBox = {
  background: AppColors.inkDeep,
  borderRadius: '24px 24px 0 0',
  borderTop: `1.5px solid ${withAlpha(AppColors.moonlight, 0.2)}`,
  boxSizing: 'border-box' as const,
  display: 'flex',
  flexDirection: 'column' as const,
};

/** Opens `WatchPartyEpisodePickerSheet`; resolves with the season and episode, or null. */
export function showEpisodePicker(opts: { title: string; isAnime: boolean; maxEpisodes?: number; maxSeasons?: number }) {
  return showModalBottomSheet<{ season: number; episode: number }>((close) => (
    <EpisodeSheetFrame>
      <EpisodePickerSheet {...opts} onConfirm={(season, episode) => close({ season, episode })} onClose={() => close(null)} />
    </EpisodeSheetFrame>
  ));
}

function EpisodePickerSheet({
  title,
  isAnime,
  maxSeasons = 20,
  maxEpisodes: maxEpisodesRaw = 24,
  onConfirm,
  onClose,
}: {
  title: string;
  isAnime: boolean;
  maxSeasons?: number;
  maxEpisodes?: number;
  onConfirm: (season: number, episode: number) => void;
  onClose: () => void;
}) {
  const { height } = useViewport();
  const maxEpisodes = clamp(maxEpisodesRaw, 1, 2000);
  const [season, setSeason] = useState(1);
  const [episode, setEpisode] = useState(1);
  const label = (text: string) => (
    <div style={{ ...AppTypography.outfitHeading, color: AppColors.petalWhite, fontSize: 13, lineHeight: lineHeight(13) }}>
      {text}
    </div>
  );
  return (
    <div style={{ ...sheetBox, height: clamp(height * 0.86, 380, 720), padding: '14px 20px 20px' }}>
      <div
        style={{ width: 44, height: 4, margin: '0 auto', borderRadius: 2, background: withAlpha(AppColors.petalWhite, 0.22) }}
      />
      <div style={{ height: 14 }} />
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ ...AppTypography.outfitHeading, color: AppColors.petalWhite, fontSize: 18, lineHeight: lineHeight(18) }}>
            Pick an episode
          </div>
          <div style={{ height: 2 }} />
          <div
            style={{
              ...AppTypography.outfitMuted,
              color: AppColors.mutedPurple,
              fontSize: 12,
              lineHeight: lineHeight(12),
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {title}
          </div>
        </div>
        <button
          type="button"
          className="bare-button"
          aria-label="Close"
          onClick={onClose}
          style={{ width: 48, height: 48, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%' }}
        >
          <Icon name="close" size={20} color={AppColors.petalWhite} />
        </button>
      </div>
      <div style={{ height: 12 }} />
      {!isAnime && (
        <>
          {label('Season')}
          <div style={{ height: 6 }} />
          <div
            style={{
              padding: '2px 8px',
              background: AppColors.shimmerBase,
              borderRadius: 12,
              border: `1px solid ${withAlpha(AppColors.moonlight, 0.12)}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
            }}
          >
            <StepButton icon="remove_circle_outline" enabled={season > 1} onTap={() => setSeason(season - 1)} />
            <span
              style={{ ...AppTypography.outfitHeading, color: AppColors.petalWhite, fontSize: 17, lineHeight: lineHeight(17) }}
            >
              {season}
            </span>
            <StepButton icon="add_circle_outline" enabled={season < maxSeasons} onTap={() => setSeason(season + 1)} />
          </div>
          <div style={{ height: 14 }} />
        </>
      )}
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <div style={{ flex: 1 }}>{label('Episode')}</div>
        <span style={{ ...AppTypography.outfitHeading, color: AppColors.roseQuartz, fontSize: 12, lineHeight: lineHeight(12) }}>
          S{season} E{episode}
        </span>
      </div>
      <div style={{ height: 8 }} />
      <div className="no-scrollbar" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
        <EpisodeGrid count={maxEpisodes} active={episode} onPick={setEpisode} />
      </div>
      <div style={{ height: 10 }} />
      <button
        type="button"
        className="bare-button"
        onClick={() => onConfirm(season, episode)}
        style={{
          height: 48,
          flexShrink: 0,
          borderRadius: AppRadius.full,
          background: linear([AppColors.auroraRose, AppColors.deepRose]),
          boxShadow: boxShadow([{ color: withAlpha(AppColors.deepRose, 0.4), blur: 12, offset: [0, 4] }]),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Icon name="play_arrow" size={20} color="#FFFFFF" />
        <div style={{ width: 6 }} />
        <span style={{ ...AppTypography.outfitHeading, color: '#FFFFFF', fontSize: 14, lineHeight: lineHeight(14) }}>
          {isAnime ? `Watch episode ${episode}` : `Watch S${season} E${episode}`}
        </span>
      </button>
    </div>
  );
}

/** SliverGridDelegateWithMaxCrossAxisExtent(58, spacing 8, aspect 1.35). */
function EpisodeGrid({ count, active, onPick }: { count: number; active: number; onPick: (n: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const cols = Math.max(1, Math.ceil(width / (58 + 8)));
  const cell = (width - (cols - 1) * 8) / cols;
  return (
    <div
      ref={ref}
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gridAutoRows: cell > 0 ? cell / 1.35 : 40,
        gap: 8,
        paddingBottom: 8,
      }}
    >
      {Array.from({ length: count }, (_, i) => {
        const n = i + 1;
        const on = n === active;
        return (
          <button
            key={n}
            type="button"
            className="bare-button"
            aria-label={`Episode ${n}`}
            aria-pressed={on}
            onClick={() => onPick(n)}
            style={{
              borderRadius: AppRadius.xs,
              background: on ? withAlpha(AppColors.deepRose, 0.85) : AppColors.shimmerBase,
              border: `1px solid ${on ? AppColors.roseQuartz : withAlpha(AppColors.moonlight, 0.14)}`,
              boxSizing: 'border-box',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              ...AppTypography.outfitHeading,
              fontSize: 13,
              color: on ? AppColors.petalWhite : Derived.textMedium,
            }}
          >
            {n}
          </button>
        );
      })}
    </div>
  );
}

function StepButton({ icon, enabled, onTap }: { icon: string; enabled: boolean; onTap: () => void }) {
  return (
    <button
      type="button"
      className="bare-button"
      disabled={!enabled}
      onClick={onTap}
      style={{ width: 48, height: 48, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%' }}
    >
      <Icon name={icon} size={24} color={enabled ? AppColors.petalWhite : withAlpha(AppColors.petalWhite, 0.2)} />
    </button>
  );
}
