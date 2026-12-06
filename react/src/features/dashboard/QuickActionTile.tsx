import { useState } from 'react';
import { useNavigate } from 'react-router';
import { prefetchRoute } from '../../core/router/routeChunks';
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { CssCurves, reduceAmbientMotion } from '../../core/theme/motion';
import { linear } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';

export type QuickAction = {
  label: string;
  caption?: string;
  icon: string;
  route: string;
  hue: string;
};

export function QuickActionTile({ action, badge = 0 }: { action: QuickAction; badge?: number }) {
  const navigate = useNavigate();
  const { width, height } = useViewport();
  const reduceAmbient = reduceAmbientMotion(width, height);
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);

  const activeHover = hovered && !reduceAmbient;
  const activePress = pressed && !reduceAmbient;

  return (
    <button
      type="button"
      className="bare-button"
      aria-label={badge > 0 ? `${action.label}, ${badge} new` : action.label}
      onMouseEnter={() => {
        prefetchRoute(action.route);
        if (!reduceAmbient) setHovered(true);
      }}
      onFocus={() => prefetchRoute(action.route)}
      onTouchStart={() => prefetchRoute(action.route)}
      onMouseLeave={() => {
        setHovered(false);
        setPressed(false);
      }}
      onPointerDown={() => !reduceAmbient && setPressed(true)}
      onPointerUp={() => setPressed(false)}
      onPointerCancel={() => setPressed(false)}
      onClick={() => navigate(action.route)}
      style={{
        position: 'relative',
        width: '100%',
        padding: '12px 6px 10px',
        borderRadius: AppRadius.lg,
        background: linear([
          withAlpha(action.hue, activeHover ? 0.16 : 0.08),
          withAlpha(AppColors.velvet, activeHover ? 0.62 : 0.44),
        ]),
        border: `1px solid ${withAlpha(activeHover ? action.hue : AppColors.moonlight, activeHover ? 0.36 : 0.09)}`,
        transform: reduceAmbient ? undefined : `translateY(${activeHover ? -2 : 0}px) scale(${activePress ? 0.96 : 1})`,
        transition: `transform 160ms ${CssCurves.easeOutStrong}, background 160ms ${CssCurves.easeOutStrong}, border-color 160ms ${CssCurves.easeOutStrong}`,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 7,
        minWidth: 0,
      }}
    >
      <div
        style={{
          position: 'relative',
          width: 40,
          height: 40,
          borderRadius: 12,
          background: linear([withAlpha(action.hue, 0.24), withAlpha(action.hue, 0.08)]),
          border: `1px solid ${withAlpha(action.hue, 0.28)}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Icon name={action.icon} size={20} color={action.hue} />
        {badge > 0 && (
          <span
            aria-hidden
            style={{
              position: 'absolute',
              top: -6,
              right: -7,
              minWidth: 18,
              height: 18,
              padding: '0 5px',
              boxSizing: 'border-box',
              borderRadius: 999,
              background: AppColors.deepRose,
              boxShadow: `0 0 0 2px ${AppColors.inkDeep}`,
              ...AppTypography.outfitBold,
              fontSize: 10,
              lineHeight: '18px',
              textAlign: 'center',
              color: AppColors.petalWhite,
            }}
          >
            {badge > 9 ? '9+' : badge}
          </span>
        )}
      </div>

      <span
        style={{
          ...AppTypography.outfitBold,
          fontSize: 12,
          lineHeight: 1.15,
          color: withAlpha(AppColors.petalWhite, hovered ? 1 : 0.92),
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          maxWidth: '100%',
        }}
      >
        {action.label}
      </span>
    </button>
  );
}
