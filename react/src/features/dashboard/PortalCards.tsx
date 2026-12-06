// Compact editorial destination cards for Everglow Academy and Play Zone.
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, linear, shadowLayer } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';

export function AcademyPortalCard() {
  return (
    <PortalCard
      icon="school"
      title="Everglow Academy"
      subtitle="Study sessions, flashcards & focus timers"
      hue={AppColors.blushGold}
      route="/academy"
    />
  );
}

export function PlayZonePortalCard() {
  return (
    <PortalCard
      icon="sports_esports"
      title="Play Zone"
      subtitle="Chess, mini-games & friendly rivalry"
      hue={AppColors.auroraRose}
      route="/play-zone"
    />
  );
}

function PortalCard({
  icon,
  title,
  subtitle,
  hue,
  route,
}: {
  icon: string;
  title: string;
  subtitle: string;
  hue: string;
  route: string;
}) {
  const navigate = useNavigate();
  const [hovered, setHovered] = useState(false);

  return (
    <div style={{ position: 'relative', height: '100%' }}>
      <div
        style={shadowLayer({ color: withAlpha(AppColors.inkDeep, 0.32), blur: 16, offset: [0, 6] }, { radius: AppRadius.xl })}
        aria-hidden
      />
      <button
        type="button"
        className="bare-button"
        aria-label={title === 'Play Zone' ? 'Enter Play Zone' : `Enter ${title}`}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onClick={() => navigate(route)}
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          textAlign: 'left',
          padding: '16px 18px',
          borderRadius: AppRadius.xl,
          overflow: 'hidden',
          background: linear([withAlpha(hue, hovered ? 0.18 : 0.11), withAlpha(AppColors.velvet, 0.65), withAlpha(AppColors.inkDeep, 0.82)], {
            begin: Align.topLeft,
            end: Align.bottomRight,
          }),
          border: `1px solid ${withAlpha(hue, hovered ? 0.45 : 0.22)}`,
          transform: hovered ? 'translateY(-2px)' : undefined,
          transition: 'transform 160ms ease, border-color 160ms ease',
          display: 'flex',
          alignItems: 'center',
          gap: 14,
        }}
      >
        <div
          aria-hidden
          style={{
            position: 'absolute',
            top: 0,
            left: 22,
            right: 22,
            height: 1,
            background: linear([AppColors.transparent, withAlpha(hue, 0.48), AppColors.transparent]),
          }}
        />
        <div
          style={{
            width: 46,
            height: 46,
            borderRadius: 14,
            background: linear([withAlpha(hue, 0.28), withAlpha(hue, 0.08)]),
            border: `1px solid ${withAlpha(hue, 0.36)}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <Icon name={icon} size={24} color={hue} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ ...AppTypography.cormorantBoldWhite, fontSize: 22, lineHeight: 1.05 }}>{title}</div>
          <div style={{ ...AppTypography.outfitWhite, fontSize: 12, color: withAlpha(AppColors.petalWhite, 0.66), marginTop: 3 }}>
            {subtitle}
          </div>
        </div>
        <div
          style={{
            width: 32,
            height: 32,
            borderRadius: '50%',
            background: withAlpha(hue, hovered ? 0.24 : 0.12),
            border: `1px solid ${withAlpha(hue, 0.3)}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <Icon name="arrow_forward" size={16} color={hue} />
        </div>
      </button>
    </div>
  );
}
