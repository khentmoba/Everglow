// Couple-only Dashboard entry banner for Everglow 2026 Wrapped.
// Performs zero Firestore reads on mount — Wrapped data loads only when opened.
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { prefetchRoute } from '../../core/router/routeChunks';
import { useAuth } from '../../core/services/auth';
import { useViewport } from '../../core/system/viewport';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { CssCurves, reduceAmbientMotion } from '../../core/theme/motion';
import { Align, insetBorder, linear } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';

export function WrappedDashboardCard() {
  const auth = useAuth();
  const navigate = useNavigate();
  const { width, height } = useViewport();
  const reduceAmbient = reduceAmbientMotion(width, height);
  const [hovered, setHovered] = useState(false);

  if (!auth.isCoupleUser) return null;

  const activeHover = hovered && !reduceAmbient;

  return (
    <button
      type="button"
      className="bare-button"
      aria-label="Open Everglow 2026 Wrapped"
      onMouseEnter={() => {
        prefetchRoute('/wrapped');
        if (!reduceAmbient) setHovered(true);
      }}
      onFocus={() => prefetchRoute('/wrapped')}
      onTouchStart={() => prefetchRoute('/wrapped')}
      onMouseLeave={() => setHovered(false)}
      onClick={() => navigate('/wrapped')}
      style={{
        position: 'relative',
        overflow: 'hidden',
        width: '100%',
        padding: '15px 16px',
        borderRadius: AppRadius.xl,
        background: linear(
          [
            withAlpha(AppColors.deepRose, activeHover ? 0.36 : 0.26),
            withAlpha(AppColors.plum, activeHover ? 0.76 : 0.64),
            withAlpha(AppColors.auroraGold, activeHover ? 0.22 : 0.14),
          ],
          { begin: Align.topLeft, end: Align.bottomRight, stops: [0, 0.58, 1] },
        ),
        ...insetBorder(withAlpha(activeHover ? AppColors.auroraGold : AppColors.blushGold, activeHover ? 0.6 : 0.4), 1),
        boxShadow: `0 10px 28px ${withAlpha(AppColors.deepRose, 0.2)}`,
        display: 'flex',
        alignItems: 'center',
        gap: 14,
        textAlign: 'left',
        cursor: 'pointer',
        transform: reduceAmbient ? undefined : `translateY(${activeHover ? -2 : 0}px)`,
        transition: `transform 180ms ${CssCurves.easeOutStrong}, box-shadow 180ms ${CssCurves.easeOutStrong}`,
      }}
    >
      <style>{`
        @keyframes wrapped-card-sheen {
          0% { transform: translate3d(-140%, 0, 0) skewX(-22deg); }
          50%, 100% { transform: translate3d(260%, 0, 0) skewX(-22deg); }
        }
        @media (prefers-reduced-motion: reduce) {
          .wrapped-card-sheen-bar { animation: none !important; }
        }
      `}</style>
      {!reduceAmbient && (
        <span
          aria-hidden
          className="wrapped-card-sheen-bar"
          style={{
            position: 'absolute',
            top: '-20%',
            bottom: '-20%',
            left: 0,
            width: '36%',
            background: linear([withAlpha(AppColors.petalWhite, 0), withAlpha(AppColors.auroraGold, 0.16), withAlpha(AppColors.petalWhite, 0)]),
            pointerEvents: 'none',
            animation: 'wrapped-card-sheen 5.2s ease-in-out infinite',
          }}
        />
      )}

      <div
        style={{
          position: 'relative',
          width: 48,
          height: 48,
          borderRadius: '50%',
          background: withAlpha(AppColors.inkDeep, 0.65),
          ...insetBorder(withAlpha(AppColors.blushGold, 0.58), 1.5),
          boxShadow: `0 0 16px ${withAlpha(AppColors.auroraRose, 0.35)}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          overflow: 'hidden',
        }}
      >
        <img
          src="/images/motchi_avatar.webp"
          alt=""
          decoding="async"
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      </div>

      <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            fontFamily: Fonts.body,
            fontSize: 10.5,
            fontWeight: 700,
            letterSpacing: 1.1,
            textTransform: 'uppercase',
            color: AppColors.blushGold,
            marginBottom: 2,
          }}
        >
          <Icon name="auto_awesome" size={12} color={AppColors.auroraGold} />
          Ready to unwrap
        </div>
        <div
          style={{
            fontFamily: Fonts.display,
            fontSize: 23,
            fontWeight: 700,
            lineHeight: 1.1,
            color: AppColors.petalWhite,
          }}
        >
          Everglow 2026 Wrapped
        </div>
        <div
          style={{
            fontFamily: Fonts.body,
            fontSize: 12.5,
            color: Derived.textMedium,
            marginTop: 2,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          Our 2026 in movies, music, chats &amp; photos
        </div>
      </div>

      <div
        style={{
          position: 'relative',
          width: 36,
          height: 36,
          borderRadius: '50%',
          background: withAlpha(AppColors.auroraGold, 0.16),
          ...insetBorder(withAlpha(AppColors.blushGold, 0.35), 1),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <Icon name="play_arrow" size={20} color={AppColors.blushGold} />
      </div>
    </button>
  );
}
