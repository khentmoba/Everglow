// Ports of lib/core/perf/device_capability_web.dart and the
// `AppMotion.reduceAmbientMotion` check.
// The low-end check and the motion gate live in core/theme/motion.ts (the
// theme helper used across the app); this module keeps the viewport-object
// spelling and re-exports isLowEndDevice for existing callers.
import { reduceAmbientMotion as themeReduceAmbientMotion } from '../theme/motion';

export { isLowEndDevice } from '../theme/motion';

/** Ambient motion (petals, breathing glow) is off on phones and slow devices. */
export function reduceAmbientMotion(viewport: { width: number; height: number }): boolean {
  return themeReduceAmbientMotion(viewport.width, viewport.height);
}
