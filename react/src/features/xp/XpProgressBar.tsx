// Compact Level & XP ribbon for the dashboard.
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, letterSpacing, linear } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { XP_PER_LEVEL, xpIntoLevel, xpToNextLevel, type UserProgress } from './xpService';

export function XpProgressBar({ progress }: { progress: UserProgress }) {
  const currentLevelXp = xpIntoLevel(progress.xpTotal);
  const remaining = xpToNextLevel(progress.xpTotal);
  const pct = Math.max(0, Math.min(100, Math.round((currentLevelXp / XP_PER_LEVEL) * 100)));

  return (
    <div
      style={{
        position: 'relative',
        overflow: 'hidden',
        padding: '12px 16px',
        borderRadius: AppRadius.lg,
        border: `1px solid ${withAlpha(AppColors.moonlight, 0.12)}`,
        background: linear([withAlpha(AppColors.velvet, 0.65), withAlpha(AppColors.inkDeep, 0.78)], {
          begin: Align.topLeft,
          end: Align.bottomRight,
        }),
      }}
    >
      <div
        aria-hidden
        style={{
          position: 'absolute',
          top: 0,
          left: 20,
          right: 20,
          height: 1,
          background: linear([AppColors.transparent, withAlpha(AppColors.blushGold, 0.35), AppColors.transparent]),
          pointerEvents: 'none',
        }}
      />

      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div
          style={{
            padding: '4px 10px',
            borderRadius: 999,
            background: linear([AppColors.auroraRose, AppColors.deepRose]),
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            flexShrink: 0,
          }}
        >
          <Icon name="bolt" size={12} color={AppColors.petalWhite} />
          <span
            style={{
              ...AppTypography.outfitHeading,
              color: AppColors.petalWhite,
              fontSize: 10.5,
              fontWeight: 800,
              ...letterSpacing(1.2),
            }}
          >
            LVL {progress.level}
          </span>
        </div>

        <div
          style={{
            flex: 1,
            height: 7,
            borderRadius: 999,
            background: withAlpha(AppColors.moonlight, 0.1),
            overflow: 'hidden',
          }}
          role="progressbar"
          aria-valuenow={currentLevelXp}
          aria-valuemin={0}
          aria-valuemax={XP_PER_LEVEL}
          aria-label={`Level ${progress.level} progress`}
        >
          <div
            style={{
              height: '100%',
              width: `${Math.max(4, pct)}%`,
              borderRadius: 999,
              background: linear([AppColors.auroraRose, AppColors.auroraGold]),
              transition: 'width 700ms cubic-bezier(0.215, 0.61, 0.355, 1)',
            }}
          />
        </div>

        <div className="tabular-nums" style={{ display: 'flex', alignItems: 'baseline', gap: 6, flexShrink: 0 }}>
          <span style={{ ...AppTypography.outfitBold, fontSize: 12, color: AppColors.petalWhite }}>
            {currentLevelXp}/{XP_PER_LEVEL}
          </span>
          <span style={{ ...AppTypography.outfitWhite, fontSize: 10.5, color: withAlpha(AppColors.blushGold, 0.78) }}>
            {remaining} to L{progress.level + 1}
          </span>
        </div>
      </div>
    </div>
  );
}
