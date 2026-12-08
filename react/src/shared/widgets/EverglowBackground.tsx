// Port of lib/shared/widgets/everglow/everglow_background.dart (glows only;
// rendered as a single layered CSS background so no oversized child divs are allocated).
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import type { Alignment } from '../../core/theme/paint';

export type RadialGlow = { color: string; alignment: Alignment; size?: number; opacity?: number };

export const defaultGlows: RadialGlow[] = [
  { color: AppColors.deepRose, alignment: [-0.7, -0.85], size: 0.8, opacity: 0.06 },
  { color: AppColors.softLavender, alignment: [0.85, 0.95], size: 0.7, opacity: 0.06 },
];

export function EverglowBackground({
  baseColor = AppColors.twilight,
  glows = defaultGlows,
  size,
}: {
  baseColor?: string;
  glows?: RadialGlow[];
  /** The painted box when it is not the viewport (glows are laid out against it). */
  size?: [number, number];
}) {
  const viewport = useViewport();
  const [width, height] = size ?? [viewport.width, viewport.height];
  const shortest = Math.min(width, height);
  const layers = glows.map((g) => {
    const r = Math.round((g.size ?? 0.8) * shortest);
    const cx = Math.round(((g.alignment[0] + 1) / 2) * width);
    const cy = Math.round(((g.alignment[1] + 1) / 2) * height);
    return `radial-gradient(circle ${r}px at ${cx}px ${cy}px, ${withAlpha(g.color, g.opacity ?? 0.15)}, ${withAlpha(g.color, 0)})`;
  });
  const background = layers.length > 0 ? `${layers.join(', ')}, ${baseColor}` : baseColor;
  return (
    <div
      style={{ position: 'absolute', inset: 0, background, pointerEvents: 'none', overflow: 'hidden' }}
      aria-hidden
    />
  );
}
