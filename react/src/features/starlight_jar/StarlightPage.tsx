// Port of lib/features/starlight_jar/presentation/screens/starlight_page.dart.
import { useViewport } from '../../core/system/viewport';
import { AppColors } from '../../core/theme/colors';
import { EverglowBackground } from '../../shared/widgets/EverglowBackground';
import { StarlightJarWidget } from './StarlightJarWidget';

export function StarlightPage() {
  const viewport = useViewport();
  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden', background: AppColors.inkDeep }}>
      <div style={{ position: 'absolute', inset: 0 }}>
        <EverglowBackground
          baseColor={AppColors.inkDeep}
          size={[viewport.width, viewport.height]}
          glows={[
            { color: AppColors.auroraLilac, alignment: [-0.6, -0.9], size: 0.9, opacity: 0.14 },
            { color: AppColors.blushGold, alignment: [0.9, 0.8], size: 0.7, opacity: 0.1 },
          ]}
        />
      </div>
      <div className="no-scrollbar" style={{ position: 'relative', height: '100%', overflowY: 'auto', overflowX: 'hidden' }}>
        <div style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'calc(24px + env(safe-area-inset-bottom))' }}>
          <StarlightJarWidget />
        </div>
      </div>
    </div>
  );
}
