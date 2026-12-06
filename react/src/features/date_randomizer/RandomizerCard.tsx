// Compact editorial Date Roulette card for the Sound & Screen zone.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius, AppSpacing } from '../../core/theme/layout';
import { Align, linear, shadowLayer } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { dateIdeaService } from './dateIdeaService';

export function RandomizerCard() {
  const { width } = useViewport();
  const hPad = AppSpacing.pageH(width);
  const [useAI, setUseAI] = useState(false);
  const [spinning, setSpinning] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    void dateIdeaService.initialize();
  }, []);

  const handleSpin = async () => {
    if (spinning) return;
    setSpinning(true);
    try {
      const delayPromise = new Promise((resolve) => window.setTimeout(resolve, 1400));
      const aiPromise = useAI ? dateIdeaService.generateAiIdea() : Promise.resolve(null);
      await dateIdeaService.initialize();
      const [, aiIdea] = await Promise.all([delayPromise, aiPromise]);
      const chosen = aiIdea ?? dateIdeaService.getRandomIdea();
      if (chosen) setPicked(chosen.title);
    } finally {
      setSpinning(false);
    }
  };

  return (
    <div style={{ padding: `0 ${hPad}px`, position: 'relative' }}>
      <div
        style={shadowLayer({ color: withAlpha(AppColors.inkDeep, 0.34), blur: 18, offset: [0, 8] }, { radius: AppRadius.xl })}
        aria-hidden
      />
      <div
        style={{
          position: 'relative',
          overflow: 'hidden',
          padding: '18px 20px',
          borderRadius: AppRadius.xl,
          border: `1px solid ${withAlpha(AppColors.moonlight, 0.1)}`,
          background: linear([withAlpha(AppColors.velvet, 0.58), withAlpha(AppColors.inkDeep, 0.74)], {
            begin: Align.topLeft,
            end: Align.bottomRight,
          }),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          flexWrap: 'wrap',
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
            background: linear([AppColors.transparent, withAlpha(AppColors.auroraGold, 0.45), AppColors.transparent]),
          }}
        />

        <div style={{ flex: '1 1 200px', minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 6 }}>
          <span style={{ ...AppTypography.cormorantBoldWhite, fontSize: 23, lineHeight: 1.05 }}>Digital Roulette</span>
          <span style={{ ...AppTypography.outfitWhite, fontSize: 12.5, color: withAlpha(AppColors.petalWhite, 0.66) }}>
            Can&apos;t decide? Spin for a spontaneous date idea.
          </span>
          <button
            type="button"
            className="bare-button"
            onClick={() => setUseAI((v) => !v)}
            style={{
              marginTop: 4,
              padding: '5px 12px',
              borderRadius: 999,
              background: useAI ? withAlpha(AppColors.auroraGold, 0.18) : withAlpha(AppColors.moonlight, 0.07),
              border: `1px solid ${useAI ? withAlpha(AppColors.auroraGold, 0.56) : withAlpha(AppColors.moonlight, 0.18)}`,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Icon
              name={useAI ? 'auto_awesome' : 'shuffle'}
              size={13}
              color={useAI ? AppColors.auroraGold : withAlpha(AppColors.petalWhite, 0.72)}
            />
            <span
              style={{
                ...AppTypography.outfitBold,
                fontSize: 11,
                color: useAI ? AppColors.auroraGold : withAlpha(AppColors.petalWhite, 0.82),
              }}
            >
              {useAI ? 'AI Powered' : 'Random'}
            </span>
          </button>
        </div>

        <div style={{ position: 'relative', width: 88, height: 88, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
          <div
            style={{
              position: 'absolute',
              inset: 0,
              borderRadius: '50%',
              background: `conic-gradient(${AppColors.deepRose}, ${AppColors.auroraGold}, ${AppColors.softLavender}, ${AppColors.deepRose})`,
              padding: 3,
              transform: spinning ? 'rotate(720deg)' : 'rotate(0deg)',
              transition: spinning ? 'transform 1.4s cubic-bezier(0.22, 1, 0.36, 1)' : undefined,
            }}
          >
            <div style={{ width: '100%', height: '100%', borderRadius: '50%', background: AppColors.inkDeep }} />
          </div>
          <button
            type="button"
            className="bare-button"
            aria-label="Spin date roulette"
            onClick={() => void handleSpin()}
            style={{
              position: 'relative',
              width: 60,
              height: 60,
              borderRadius: '50%',
              background: linear([AppColors.deepRose, AppColors.auroraRose]),
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 1,
              boxShadow: `0 4px 14px ${withAlpha(AppColors.deepRose, 0.42)}`,
            }}
          >
            <Icon name="favorite" size={20} color={AppColors.petalWhite} />
            <span style={{ ...AppTypography.outfitBold, fontSize: 9.5, color: AppColors.petalWhite }}>
              {spinning ? '…' : 'Spin'}
            </span>
          </button>
        </div>
      </div>

      {picked &&
        createPortal(
          <div
            onClick={() => setPicked(null)}
            style={{
              position: 'fixed',
              inset: 0,
              background: withAlpha(AppColors.inkDeep, 0.72),
              zIndex: 1100,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 20,
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: 380,
                padding: 28,
                borderRadius: 24,
                background: linear([AppColors.velvet, AppColors.inkDeep]),
                border: `1px solid ${withAlpha(AppColors.blushGold, 0.3)}`,
                boxShadow: `0 16px 40px ${withAlpha(AppColors.inkDeep, 0.65)}`,
                textAlign: 'center',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'center' }}>
                <Icon name="favorite" size={40} color={AppColors.auroraRose} />
              </div>
              <div style={{ ...AppTypography.handwrittenBody, fontSize: 22, color: AppColors.blushGold, marginTop: 14 }}>
                You should...
              </div>
              <div style={{ ...AppTypography.cormorantBoldWhite, fontSize: 28, lineHeight: 1.18, marginTop: 10 }}>
                {picked}
              </div>
              <button
                type="button"
                className="bare-button"
                onClick={() => setPicked(null)}
                style={{
                  margin: '24px auto 0',
                  padding: '12px 36px',
                  borderRadius: 999,
                  background: linear([AppColors.auroraRose, AppColors.deepRose]),
                  ...AppTypography.outfitBold,
                  fontSize: 15,
                  color: AppColors.petalWhite,
                }}
              >
                Perfect!
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
