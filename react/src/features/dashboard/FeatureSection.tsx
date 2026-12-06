// Unified night-velvet card shell for dashboard sections.
import { useState, type ReactNode } from 'react';
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { CssCurves, orZero, reduceAmbientMotion } from '../../core/theme/motion';
import { Align, linear, shadowLayer } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';

export function FeatureSection({
  icon,
  hue,
  title,
  subtitle,
  trailing,
  children,
  onTap,
  padding = 18,
}: {
  icon: string;
  hue: string;
  title: string;
  subtitle?: string;
  trailing?: ReactNode;
  children: ReactNode;
  onTap?: () => void;
  padding?: number;
}) {
  const { width, height } = useViewport();
  const reduceAmbient = reduceAmbientMotion(width, height);
  const [hovered, setHovered] = useState(false);

  const activeHover = hovered && !reduceAmbient;
  return (
    <div
      style={{
        position: 'relative',
        height: '100%',
        transform: activeHover && onTap ? 'translateY(-2px)' : undefined,
        transition: reduceAmbient ? undefined : `transform ${orZero(200)}ms ${CssCurves.easeOutStrong}`,
      }}
      onMouseEnter={() => !reduceAmbient && setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {!reduceAmbient && (
        <div
          style={shadowLayer(
            { color: withAlpha(AppColors.inkDeep, 0.34), blur: 18, offset: [0, 8] },
            { radius: AppRadius.xl },
          )}
          aria-hidden
        />
      )}
      <div
        onClick={onTap}
        style={{
          position: 'relative',
          height: '100%',
          overflow: 'hidden',
          background: linear([withAlpha(AppColors.velvet, 0.56), withAlpha(AppColors.inkDeep, 0.72)], {
            begin: Align.topLeft,
            end: Align.bottomRight,
          }),
          borderRadius: AppRadius.xl,
          border: `1px solid ${activeHover && onTap ? withAlpha(hue, 0.34) : withAlpha(AppColors.moonlight, 0.1)}`,
          cursor: onTap ? 'pointer' : undefined,
          transition: `border-color ${orZero(200)}ms ${CssCurves.easeOutStrong}`,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div
          aria-hidden
          style={{
            position: 'absolute',
            top: 0,
            left: 24,
            right: 24,
            height: 1,
            background: linear([AppColors.transparent, withAlpha(hue, activeHover ? 0.55 : 0.3), AppColors.transparent]),
            pointerEvents: 'none',
          }}
        />
        <div style={{ padding, flex: 1, display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
            <div
              style={{
                width: 36,
                height: 36,
                borderRadius: 11,
                background: linear([withAlpha(hue, 0.22), withAlpha(hue, 0.06)]),
                border: `1px solid ${withAlpha(hue, 0.28)}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Icon name={icon} size={18} color={hue} />
            </div>
            <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
              <span style={{ ...AppTypography.cormorantBoldWhite, fontSize: 21, lineHeight: 1.05 }}>{title}</span>
              {subtitle && (
                <span
                  style={{
                    ...AppTypography.outfitWhite,
                    fontSize: 11.5,
                    fontWeight: 500,
                    letterSpacing: 0.15,
                    color: withAlpha(AppColors.petalWhite, 0.58),
                    marginTop: 2,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    maxWidth: '100%',
                  }}
                >
                  {subtitle}
                </span>
              )}
            </div>
            {trailing}
          </div>
          <div style={{ height: 14 }} />
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }}>{children}</div>
        </div>
      </div>
    </div>
  );
}

export function SectionPillLink({
  label,
  onTap,
  hue = AppColors.blushGold,
}: {
  label: string;
  onTap: () => void;
  hue?: string;
}) {
  return (
    <button
      type="button"
      className="bare-button"
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onTap();
      }}
      style={{
        padding: '6px 11px',
        background: withAlpha(hue, 0.1),
        borderRadius: 999,
        border: `1px solid ${withAlpha(hue, 0.28)}`,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        flexShrink: 0,
      }}
    >
      <span style={{ ...AppTypography.outfitBold, fontSize: 11, color: hue }}>{label}</span>
      <Icon name="chevron_right" size={14} color={hue} />
    </button>
  );
}

export function SectionChevron({ hue = AppColors.blushGold }: { hue?: string }) {
  return (
    <div
      style={{
        width: 28,
        height: 28,
        borderRadius: '50%',
        background: withAlpha(hue, 0.1),
        border: `1px solid ${withAlpha(hue, 0.26)}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <Icon name="chevron_right" size={16} color={hue} />
    </div>
  );
}
