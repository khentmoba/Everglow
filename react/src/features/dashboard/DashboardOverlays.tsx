// Dashboard top command bar and bottom-right Motchi / Guardian dock.
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { loadNamedModule } from '../../core/router/routeChunks';
import { LazyTabBoundary } from '../../core/router/LazyTabBoundary';
import { useAuth } from '../../core/services/auth';
import { useValue } from '../../core/system/store';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { CssCurves, orZero } from '../../core/theme/motion';
import { insetBorder, linear, shadowLayer } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { Tooltip } from '../../shared/widgets/Tooltip';
import { EverglowGuardian } from '../guardian/EverglowGuardian';
import { guardianController } from '../guardian/guardianController';
import { MoodPicker } from '../heartbeat/MoodPicker';
import { moodController } from '../heartbeat/moodService';
import { PartnerStatusIndicator } from '../heartbeat/PartnerStatusIndicator';

// Creator modal chunk via loadNamedModule (reload-once recovery) + local
// boundary: a deploy-window 404 must not blank the dashboard.
const LazyCreatorModal = lazy(() => loadNamedModule(() => import('./CreatorModal'), 'CreatorModal'));

export const kTopActionsInset = 24;
export const kTopActionsSize = 44;
export const kTopActionsGap = 8;

const safeTop = 'var(--safe-top, env(safe-area-inset-top, 0px))';
const safeRight = 'var(--safe-right, env(safe-area-inset-right, 0px))';
const safeBottom = 'var(--safe-bottom, env(safe-area-inset-bottom, 0px))';
const safeLeft = 'var(--safe-left, env(safe-area-inset-left, 0px))';
const topActionsTop = `max(${kTopActionsInset}px, calc(${safeTop} + 8px))`;
export const kTopActionsReserveCss = `calc(${topActionsTop} + ${kTopActionsSize + 18}px)`;
const moodPromptTopCss = `calc(${topActionsTop} + ${kTopActionsSize + 12}px)`;

export function DashboardOverlays() {
  const auth = useAuth();
  const navigate = useNavigate();
  const isMoodPromptVisible = useValue(guardianController.isMoodPromptVisible);
  const [creatorOpen, setCreatorOpen] = useState(false);

  useEffect(() => () => {
    guardianController.dismissMoodPrompt();
  }, []);

  return (
    <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      {/* Soft top edge fade so scrolled content glides cleanly behind the command bar */}
      <div
        aria-hidden
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: `calc(${topActionsTop} + ${kTopActionsSize + 24}px)`,
          background: `linear-gradient(180deg, ${withAlpha(AppColors.inkDeep, 0.94)} 0%, ${withAlpha(AppColors.inkDeep, 0.72)} 58%, transparent 100%)`,
          pointerEvents: 'none',
        }}
      />

      {/* Unified top command rail */}
      <div
        style={{
          position: 'absolute',
          top: topActionsTop,
          left: `calc(16px + ${safeLeft})`,
          right: `calc(16px + ${safeRight})`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          pointerEvents: 'none',
        }}
      >
        {/* Left: compact brand mark + Khent's creator tools */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, pointerEvents: 'auto' }}>
          <div
            style={{
              height: kTopActionsSize,
              padding: '0 12px 0 8px',
              borderRadius: 999,
              background: withAlpha(AppColors.velvet, 0.72),
              ...insetBorder(withAlpha(AppColors.moonlight, 0.14), 1),
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <img
              src="/images/logo.webp"
              alt=""
              decoding="async"
              aria-hidden
              width={26}
              height={26}
              style={{
                width: 26,
                height: 26,
                borderRadius: '50%',
                objectFit: 'cover',
                display: 'block',
                border: `1px solid ${withAlpha(AppColors.blushGold, 0.45)}`,
              }}
            />
            <span
              style={{
                ...AppTypography.cormorantBoldWhite,
                fontSize: 17,
                lineHeight: 1,
                letterSpacing: 0.2,
              }}
            >
              Everglow
            </span>
          </div>

          {auth.currentUser === 'khentsgdz' && (
            <CommandIconButton tooltip="Open creator tools" onTap={() => setCreatorOpen(true)}>
              <Icon name="tune" size={19} color={AppColors.blushGold} />
            </CommandIconButton>
          )}
        </div>

        {/* Right: Partner presence, Mood check-in, Canvas, Sanctuary chat */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: kTopActionsGap,
            pointerEvents: 'auto',
          }}
        >
          <PartnerStatusIndicator />
          <MoodToggleButton />
          <CommandIconButton tooltip="Open Everglow Canvas" onTap={() => navigate('/canvas')}>
            <Icon name="brush" size={19} color={AppColors.roseQuartz} />
          </CommandIconButton>
          <CommandIconButton tooltip="Open Sanctuary chat" filled onTap={() => navigate('/sanctuary')}>
            <Icon name="chat_bubble_outline" size={19} color={AppColors.petalWhite} />
          </CommandIconButton>
        </div>
      </div>

      {creatorOpen && (
        <div style={{ pointerEvents: 'auto' }}>
          <LazyTabBoundary label="Creator tools didn't load">
            <Suspense fallback={null}>
              <LazyCreatorModal onClose={() => setCreatorOpen(false)} />
            </Suspense>
          </LazyTabBoundary>
        </div>
      )}

      {isMoodPromptVisible && (
        <div style={{ position: 'absolute', top: moodPromptTopCss, right: `calc(16px + ${safeRight})`, pointerEvents: 'auto', zIndex: 20 }}>
          <MoodPicker />
        </div>
      )}

      {/* Bottom-right: Motchi companion + Guardian */}
      <div
        style={{
          position: 'absolute',
          bottom: `calc(18px + ${safeBottom})`,
          right: `calc(16px + ${safeRight})`,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-end',
          gap: 10,
          pointerEvents: 'auto',
        }}
      >
        <Tooltip message="Open Motchi AI assistant">
          <button
            type="button"
            className="bare-button"
            aria-label="Open Motchi AI assistant"
            onClick={() => navigate('/motchi')}
            style={{
              width: 46,
              height: 46,
              borderRadius: '50%',
              padding: 2,
              background: linear([withAlpha(AppColors.blushGold, 0.5), withAlpha(AppColors.deepRose, 0.5)]),
              boxShadow: `0 6px 18px ${withAlpha(AppColors.inkDeep, 0.55)}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <img
              src="/images/motchi_avatar.webp"
              alt="Motchi"
              decoding="async"
              width={42}
              height={42}
              style={{ width: 42, height: 42, borderRadius: '50%', objectFit: 'cover', display: 'block' }}
            />
          </button>
        </Tooltip>
        <EverglowGuardian />
      </div>
    </div>
  );
}

function MoodToggleButton() {
  const hasSubmitted = useValue(moodController.hasSubmittedToday);
  const isVisible = useValue(guardianController.isMoodPromptVisible);
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);

  const label = isVisible ? 'Dismiss mood picker' : 'Open mood picker';
  const tip = isVisible ? 'Dismiss mood picker' : hasSubmitted ? 'Update your check-in' : 'Open mood picker';

  return (
    <Tooltip message={tip}>
      <button
        type="button"
        className="bare-button"
        aria-label={label}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => {
          setHovered(false);
          setPressed(false);
        }}
        onPointerDown={() => setPressed(true)}
        onPointerUp={() => setPressed(false)}
        onPointerCancel={() => setPressed(false)}
        onClick={() => {
          if (isVisible) guardianController.dismissMoodPrompt();
          else guardianController.triggerMoodPrompt();
        }}
        style={{
          position: 'relative',
          width: kTopActionsSize,
          height: kTopActionsSize,
          borderRadius: '50%',
          background: isVisible
            ? withAlpha(AppColors.auroraRose, 0.24)
            : withAlpha(AppColors.velvet, hovered ? 0.88 : 0.72),
          ...insetBorder(
            isVisible
              ? withAlpha(AppColors.auroraRose, 0.75)
              : withAlpha(AppColors.blushGold, hovered ? 0.65 : 0.28),
            1.2,
          ),
          transform: `scale(${pressed ? 0.92 : hovered ? 1.05 : 1})`,
          transition: `transform ${orZero(150)}ms ${CssCurves.easeOutStrong}, background ${orZero(150)}ms ${CssCurves.easeOutStrong}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Icon name={isVisible ? 'favorite' : 'favorite_border'} size={20} color={AppColors.roseQuartz} />
      </button>
    </Tooltip>
  );
}

function CommandIconButton({
  children,
  onTap,
  tooltip,
  filled = false,
}: {
  children: ReactNode;
  onTap: () => void;
  tooltip: string;
  filled?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);

  return (
    <Tooltip message={tooltip}>
      <div style={{ position: 'relative', width: kTopActionsSize, height: kTopActionsSize }}>
        {filled && (
          <div
            style={shadowLayer({ color: withAlpha(AppColors.deepRose, 0.35), blur: 14, offset: [0, 4] }, { circle: true })}
            aria-hidden
          />
        )}
        <button
          type="button"
          className="bare-button"
          aria-label={tooltip}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => {
            setHovered(false);
            setPressed(false);
          }}
          onPointerDown={() => setPressed(true)}
          onPointerUp={() => setPressed(false)}
          onPointerCancel={() => setPressed(false)}
          onClick={onTap}
          style={{
            position: 'relative',
            width: kTopActionsSize,
            height: kTopActionsSize,
            borderRadius: '50%',
            background: filled
              ? linear([AppColors.auroraRose, AppColors.deepRose])
              : withAlpha(AppColors.velvet, hovered ? 0.88 : 0.72),
            ...insetBorder(
              filled
                ? withAlpha(AppColors.petalWhite, 0.25)
                : withAlpha(AppColors.blushGold, hovered ? 0.65 : 0.28),
              1.2,
            ),
            transform: `scale(${pressed ? 0.92 : hovered ? 1.05 : 1})`,
            transition: `transform ${orZero(150)}ms ${CssCurves.easeOutStrong}, background ${orZero(150)}ms ${CssCurves.easeOutStrong}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {children}
        </button>
      </div>
    </Tooltip>
  );
}
