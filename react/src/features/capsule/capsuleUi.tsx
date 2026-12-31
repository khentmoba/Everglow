// Shared styles and small building blocks for the couple-only Memory Capsule tabs.
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, insetBorder, linear } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';

export const inputStyle = {
  width: '100%',
  boxSizing: 'border-box' as const,
  padding: '10px 12px',
  borderRadius: AppRadius.md,
  background: withAlpha(AppColors.inkDeep, 0.72),
  border: `1px solid ${withAlpha(AppColors.moonlight, 0.18)}`,
  color: AppColors.petalWhite,
  fontFamily: Fonts.body,
  fontSize: 13.5,
  outline: 'none',
};

export const cardStyle = (accent: string) => ({
  padding: '16px',
  borderRadius: AppRadius.xl,
  background: linear([withAlpha(AppColors.plum, 0.56), withAlpha(AppColors.inkDeep, 0.84)], {
    begin: Align.topLeft,
    end: Align.bottomRight,
  }),
  ...insetBorder(withAlpha(accent, 0.34), 1),
});

export const primaryBtnStyle = (disabled: boolean) => ({
  width: '100%',
  padding: '11px 16px',
  borderRadius: AppRadius.lg,
  background: linear([AppColors.deepRose, AppColors.auroraRose], {
    begin: Align.centerLeft,
    end: Align.centerRight,
  }),
  ...insetBorder(withAlpha(AppColors.blushGold, 0.48), 1),
  color: AppColors.petalWhite,
  fontFamily: Fonts.body,
  fontSize: 13.5,
  fontWeight: 700,
  cursor: disabled ? 'default' : 'pointer',
  opacity: disabled ? 0.6 : 1,
});

export const chipBtnStyle = (accent: string, disabled = false) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  padding: '6px 10px',
  borderRadius: AppRadius.full,
  background: withAlpha(accent, 0.12),
  ...insetBorder(withAlpha(accent, 0.34), 1),
  fontFamily: Fonts.body,
  fontSize: 12,
  fontWeight: 600,
  color: AppColors.petalWhite,
  cursor: disabled ? 'default' : 'pointer',
  opacity: disabled ? 0.5 : 1,
});

export function FieldLabel({ children }: { children: string }) {
  return (
    <div
      style={{
        fontFamily: Fonts.body,
        fontSize: 11,
        fontWeight: 700,
        letterSpacing: 0.7,
        textTransform: 'uppercase',
        color: AppColors.blushGold,
        marginBottom: 6,
      }}
    >
      {children}
    </div>
  );
}
