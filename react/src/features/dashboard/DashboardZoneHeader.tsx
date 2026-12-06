// Editorial zone header and balanced responsive 2-column grid pair.
import type { ReactNode } from 'react';
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppBreakpoint, AppSpacing } from '../../core/theme/layout';
import { linear } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';

export function DashboardZoneHeader({
  title,
  subtitle,
  icon,
  hue,
  trailing,
}: {
  title: string;
  subtitle: string;
  icon: string;
  hue: string;
  trailing?: ReactNode;
}) {
  const { width } = useViewport();
  const hPad = AppSpacing.pageH(width);
  return (
    <div style={{ padding: `36px ${hPad}px 14px` }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div
          style={{
            width: 34,
            height: 34,
            borderRadius: 11,
            background: linear([withAlpha(hue, 0.22), withAlpha(hue, 0.06)]),
            border: `1px solid ${withAlpha(hue, 0.3)}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <Icon name={icon} size={17} color={hue} />
        </div>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
          <h2
            style={{
              margin: 0,
              ...AppTypography.cormorantBoldWhite,
              fontSize: 28,
              lineHeight: 1.05,
              letterSpacing: -0.3,
            }}
          >
            {title}
          </h2>
          <span
            style={{
              ...AppTypography.handwrittenBody,
              fontSize: 17,
              lineHeight: 1.15,
              marginTop: 1,
              color: withAlpha(hue, 0.88),
            }}
          >
            {subtitle}
          </span>
        </div>
        {trailing}
      </div>
      <div
        aria-hidden
        style={{
          height: 1,
          marginTop: 12,
          background: linear([withAlpha(hue, 0.42), withAlpha(AppColors.moonlight, 0.08), AppColors.transparent], {
            stops: [0, 0.45, 1],
          }),
        }}
      />
    </div>
  );
}

export function DashboardPair({ left, right }: { left: ReactNode; right: ReactNode }) {
  const { width } = useViewport();
  const isWide = width >= AppBreakpoint.mobile;
  const hPad = AppSpacing.pageH(width);
  return (
    <div
      style={{
        padding: `0 ${hPad}px`,
        display: 'grid',
        gridTemplateColumns: isWide ? 'repeat(2, minmax(0, 1fr))' : 'minmax(0, 1fr)',
        gap: 14,
        alignItems: 'stretch',
      }}
    >
      <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>{left}</div>
      <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column' }}>{right}</div>
    </div>
  );
}
