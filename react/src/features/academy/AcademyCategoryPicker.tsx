import { useEffect, useRef, useState } from 'react';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius, AppSpacing } from '../../core/theme/layout';
import { AppMotion, CssCurves, interval, motionReduced, orZero } from '../../core/theme/motion';
import { letterSpacing, lineHeight, shadowLayer, type BoxShadow } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';

export type CategoryData = { label: string; icon: string; key: string };

export const ACADEMY_CATEGORIES: CategoryData[] = [
  { label: 'Engineering', icon: 'settings_suggest', key: 'engineering' },
  { label: 'Tourism', icon: 'public', key: 'tourism' },
  { label: 'Music', icon: 'music_note', key: 'music' },
  { label: 'General', icon: 'lightbulb', key: 'general' },
  { label: 'Cartoons', icon: 'face_retouching_natural', key: 'cartoons' },
  { label: 'Celebrities', icon: 'star', key: 'celebrities' },
  { label: 'Film', icon: 'movie', key: 'film' },
  { label: 'Books', icon: 'book', key: 'books' },
];

export function CategoryPickerSheet({
  allowTopic,
  onPick,
}: {
  allowTopic: boolean;
  onPick: (category: string, topic: string) => void;
}) {
  const [topic, setTopic] = useState('');
  const [focused, setFocused] = useState(false);
  // Entrance stagger writes transforms straight to the card DOM nodes
  // (no per-frame React state — CODING_STANDARDS), like DashboardLoadVeil.
  const cardRefs = useRef<Array<HTMLDivElement | null>>([]);
  const reducedMotion = motionReduced();

  useEffect(() => {
    if (reducedMotion) return;
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 500);
      cardRefs.current.forEach((el, i) => {
        if (!el) return;
        const from = Math.min(i * 0.06, 1);
        const v = interval(from, Math.min(from + 0.4, 1), AppMotion.easeOutExpo)(t);
        el.style.opacity = String(v);
        el.style.transform = `translateY(${(1 - v) * 15}%)`;
      });
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reducedMotion]);

  return (
    <div style={{ margin: '0 auto', maxWidth: 640, maxHeight: '100dvh', display: 'flex', flexDirection: 'column' }}>
      {/* The theme's M3 drag handle, drawn on the sheet's transparent surface. */}
      <div style={{ height: 48, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ width: 32, height: 4, borderRadius: 2, background: withAlpha(AppColors.moonlight, 0.35) }} />
      </div>
      <div
        className="no-scrollbar"
        style={{
          width: '100%',
          marginTop: AppSpacing.x5,
          minHeight: 0,
          overflowY: 'auto',
          padding: `0 ${AppSpacing.x3}px ${AppSpacing.x3}px`,
          background: AppColors.velvet,
          borderRadius: `${AppRadius.x3}px ${AppRadius.x3}px 0 0`,
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
        }}
      >
        <div
          style={{
            marginTop: AppSpacing.sm,
            width: 40,
            height: 4,
            flexShrink: 0,
            background: withAlpha(AppColors.moonlight, 0.3),
            borderRadius: AppRadius.full,
          }}
        />
        <div style={{ height: AppSpacing.lg, flexShrink: 0 }} />
        <span style={{ ...AppTypography.cormorantBold, fontSize: 26 }}>Choose Category</span>
        {allowTopic && (
          <>
            <div style={{ height: AppSpacing.sm, flexShrink: 0 }} />
            <label
              style={{
                alignSelf: 'stretch',
                height: 48,
                display: 'flex',
                alignItems: 'center',
                background: withAlpha(AppColors.moonlight, 0.07),
                borderRadius: AppRadius.lg,
                boxShadow: focused
                  ? `inset 0 0 0 1.4px ${AppColors.auroraGold}`
                  : `inset 0 0 0 1px ${withAlpha(AppColors.auroraGold, 0.25)}`,
                cursor: 'text',
                position: 'relative',
                flexShrink: 0,
              }}
            >
              <div
                style={{ width: 48, height: 48, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
              >
                <Icon name="auto_awesome" size={18} color={AppColors.auroraGold} />
              </div>
              {topic === '' && (
                <span
                  aria-hidden
                  style={{
                    position: 'absolute',
                    left: 48,
                    ...AppTypography.outfitWhite,
                    fontSize: 13,
                    lineHeight: lineHeight(13, 1.5),
                    ...letterSpacing(0.5),
                    color: withAlpha(AppColors.petalWhite, 0.4),
                    pointerEvents: 'none',
                  }}
                >
                  Ask Motchi about... (optional)
                </span>
              )}
              <input
                value={topic}
                maxLength={60}
                enterKeyHint="done"
                aria-label="Ask Motchi about... (optional)"
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onChange={(e) => setTopic(e.target.value)}
                style={{
                  ...AppTypography.outfitWhite,
                  fontSize: 14,
                  lineHeight: lineHeight(14, 1.5),
                  ...letterSpacing(0.5),
                  flex: 1,
                  minWidth: 0,
                  padding: `0 ${AppSpacing.lg}px 0 0`,
                  border: 'none',
                  outline: 'none', // ci:outline-none - input sits in focus-ring shell
                  background: 'transparent',
                  caretColor: AppColors.deepRose,
                }}
              />
            </label>
          </>
        )}
        <div style={{ height: AppSpacing.x2, flexShrink: 0 }} />
        <div
          style={{
            alignSelf: 'stretch',
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: AppSpacing.lg,
            flexShrink: 0,
          }}
        >
          {ACADEMY_CATEGORIES.map((c, i) => (
            <div
              key={c.key}
              ref={(el) => {
                cardRefs.current[i] = el;
              }}
              style={{
                aspectRatio: '1 / 0.85',
                opacity: reducedMotion ? 1 : 0,
                transform: reducedMotion ? undefined : 'translateY(15%)',
              }}
            >
              <CategoryCard data={c} onTap={() => onPick(c.key, topic.trim())} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function CategoryCard({ data, onTap }: { data: CategoryData; onTap: () => void }) {
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const ms = orZero(AppMotion.fast);
  const ease = CssCurves.easeOutStrong;
  // Flutter paints the shadow under the whole card, so the hover glow shows through its see-through fill.
  const layer = (shadow: BoxShadow, on: boolean) => (
    <div
      aria-hidden
      style={{ ...shadowLayer(shadow, { radius: AppRadius.lg }), opacity: on ? 1 : 0, transition: `opacity ${ms}ms ${ease}` }}
    />
  );
  return (
    <div
      style={{
        position: 'relative',
        height: '100%',
        transform: `scale(${pressed ? 0.96 : 1})`,
        transition: `transform ${ms}ms ${ease}`,
      }}
    >
      {layer({ blur: 8, offset: [0, 2], color: 'rgba(0,0,0,0.2)' }, !hovered)}
      {layer({ blur: 24, color: withAlpha(AppColors.deepRose, 0.35) }, hovered)}
      <button
        type="button"
        className="bare-button"
        aria-label={data.label}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => {
          setHovered(false);
          setPressed(false);
        }}
        onPointerDown={() => setPressed(true)}
        onPointerUp={() => {
          setPressed(false);
          onTap();
        }}
        onPointerCancel={() => setPressed(false)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onTap();
        }}
        style={{
          width: '100%',
          height: '100%',
          boxSizing: 'border-box',
          borderRadius: AppRadius.lg,
          background: hovered ? withAlpha(AppColors.moonlight, 0.15) : AppColors.twilight,
          border: `1px solid ${hovered ? withAlpha(AppColors.roseQuartz, 0.3) : withAlpha(AppColors.moonlight, 0.12)}`,
          position: 'relative',
          transition: `background ${ms}ms ${ease}, border-color ${ms}ms ${ease}`,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          cursor: 'pointer',
        }}
      >
        <div
          style={{
            padding: AppSpacing.sm,
            borderRadius: '50%',
            background: hovered ? withAlpha(AppColors.deepRose, 0.15) : withAlpha(AppColors.roseQuartz, 0.08),
            transition: `background ${ms}ms linear`,
            display: 'flex',
          }}
        >
          <Icon
            name={data.icon}
            variant="filled"
            size={26}
            color={hovered ? AppColors.roseQuartz : withAlpha(AppColors.roseQuartz, 0.7)}
          />
        </div>
        <div style={{ height: AppSpacing.sm }} />
        <span
          style={{
            ...AppTypography.outfitBold,
            fontSize: 13,
            color: hovered ? AppColors.petalWhite : withAlpha(AppColors.petalWhite, 0.85),
            textAlign: 'center',
          }}
        >
          {data.label}
        </span>
      </button>
    </div>
  );
}
