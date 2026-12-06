// Editorial Watch Together card matching the night-velvet & rose dashboard system.
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, letterSpacing, linear, shadowLayer } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';

export function WatchPartyCard() {
  const navigate = useNavigate();
  const [hovered, setHovered] = useState(false);

  return (
    <div style={{ position: 'relative', height: '100%' }}>
      <div
        style={shadowLayer({ color: withAlpha(AppColors.inkDeep, 0.36), blur: 18, offset: [0, 8] }, { radius: AppRadius.xl })}
        aria-hidden
      />
      <button
        type="button"
        className="bare-button"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onClick={() => navigate('/watch-party')}
        style={{
          position: 'relative',
          width: '100%',
          height: '100%',
          textAlign: 'left',
          borderRadius: AppRadius.xl,
          overflow: 'hidden',
          padding: 18,
          background: linear(
            [withAlpha(AppColors.deepRose, 0.42), withAlpha(AppColors.velvet, 0.78), withAlpha(AppColors.inkDeep, 0.88)],
            { begin: Align.topLeft, end: Align.bottomRight, stops: [0, 0.52, 1] },
          ),
          border: `1px solid ${withAlpha(AppColors.auroraRose, hovered ? 0.56 : 0.32)}`,
          transform: hovered ? 'translateY(-2px)' : undefined,
          transition: 'transform 180ms ease, border-color 180ms ease',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          gap: 14,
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
            background: linear([AppColors.transparent, withAlpha(AppColors.auroraRose, 0.6), AppColors.transparent]),
          }}
        />

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 12,
                background: linear([AppColors.auroraRose, AppColors.deepRose]),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Icon name="live_tv" size={20} color={AppColors.petalWhite} />
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <span style={{ ...AppTypography.cormorantBoldWhite, fontSize: 22, lineHeight: 1.05 }}>Watch Together</span>
                <span
                  style={{
                    padding: '2px 7px',
                    borderRadius: 999,
                    background: withAlpha(AppColors.auroraRose, 0.22),
                    border: `1px solid ${withAlpha(AppColors.auroraRose, 0.45)}`,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <span style={{ width: 5, height: 5, borderRadius: '50%', background: AppColors.auroraRose }} />
                  <span style={{ ...AppTypography.outfitHeading, fontSize: 8.5, ...letterSpacing(0.9), color: AppColors.petalWhite }}>
                    LIVE
                  </span>
                </span>
              </div>
              <div style={{ ...AppTypography.outfitWhite, fontSize: 12, color: withAlpha(AppColors.petalWhite, 0.72), marginTop: 2 }}>
                Movie night in real time — press play together.
              </div>
            </div>
          </div>

          <div
            style={{
              width: 34,
              height: 34,
              borderRadius: '50%',
              background: hovered ? AppColors.auroraRose : withAlpha(AppColors.petalWhite, 0.1),
              border: `1px solid ${withAlpha(AppColors.petalWhite, 0.2)}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              transition: 'background-color 180ms ease',
            }}
          >
            <Icon name="arrow_forward" size={18} color={AppColors.petalWhite} />
          </div>
        </div>
      </button>
    </div>
  );
}
