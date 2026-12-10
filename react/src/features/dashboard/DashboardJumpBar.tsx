import { useState } from 'react';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { CssCurves, orZero } from '../../core/theme/motion';
import { linear } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { DASHBOARD_ZONES, type DashboardZoneDef, type DashboardZoneId } from './dashboardZones';

export function DashboardJumpBar({
  onJump,
  activeZone,
}: {
  onJump: (id: DashboardZoneId) => void;
  activeZone?: DashboardZoneId | null;
}) {
  return (
    <nav
      aria-label="Jump to zone"
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
        gap: 6,
        padding: 5,
        borderRadius: AppRadius.xl,
        background: withAlpha(AppColors.velvet, 0.56),
        border: `1px solid ${withAlpha(AppColors.moonlight, 0.1)}`,
      }}
    >
      {DASHBOARD_ZONES.map((it) => (
        <JumpChip key={it.id} item={it} active={activeZone === it.id} onJump={onJump} />
      ))}
    </nav>
  );
}

function JumpChip({
  item,
  active,
  onJump,
}: {
  item: DashboardZoneDef;
  active: boolean;
  onJump: (id: DashboardZoneId) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const lit = active || hovered;
  return (
    <button
      type="button"
      className="bare-button"
      aria-label={item.jumpAriaLabel}
      aria-current={active ? 'location' : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={() => onJump(item.id)}
      style={{
        minHeight: 44,
        padding: '8px 6px',
        borderRadius: AppRadius.md,
        background: active
          ? linear([withAlpha(item.hue, 0.24), withAlpha(item.hue, 0.1)])
          : hovered
            ? withAlpha(item.hue, 0.1)
            : 'transparent',
        boxShadow: active ? `inset 0 0 0 1px ${withAlpha(item.hue, 0.4)}` : 'none',
        transition: `background ${orZero(150)}ms ${CssCurves.easeOutStrong}, box-shadow ${orZero(150)}ms ${CssCurves.easeOutStrong}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        minWidth: 0,
      }}
    >
      <Icon name={item.jumpIcon} size={15} color={lit ? item.hue : withAlpha(item.hue, 0.72)} />
      <span
        style={{
          ...AppTypography.outfitBold,
          fontSize: 12,
          lineHeight: 1.1,
          color: lit ? AppColors.petalWhite : withAlpha(AppColors.petalWhite, 0.72),
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {item.jumpLabel}
      </span>
    </button>
  );
}
