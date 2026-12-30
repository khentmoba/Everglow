// Material 3 indeterminate CircularProgressIndicator rendered with GPU-composited
// CSS/SVG animations (zero canvas allocation, zero JS rAF loop per frame).
import { useMemo } from 'react';

const STYLE_ID = 'eg-circular-progress-keyframes';

function ensureKeyframes() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
@keyframes eg-cp-rotate {
  0% { transform: rotate(-90deg); }
  100% { transform: rotate(270deg); }
}
@keyframes eg-cp-dash {
  0% { stroke-dashoffset: 0; stroke-dasharray: 0.08 1; }
  50% { stroke-dashoffset: -0.25; stroke-dasharray: 0.72 1; }
  100% { stroke-dashoffset: -1; stroke-dasharray: 0.08 1; }
}`;
  document.head.appendChild(style);
}

/** `value` (0..1) draws Flutter's determinate arc (butt caps) instead of spinning. */
export function CircularProgress({
  size,
  strokeWidth,
  color,
  value,
}: {
  size: number;
  strokeWidth: number;
  color: string;
  value?: number | null;
}) {
  const outer = size + strokeWidth * 2;
  const radius = size / 2;
  const center = outer / 2;

  useMemo(() => {
    if (value == null) ensureKeyframes();
  }, [value]);

  const clamped = value != null ? Math.max(0, Math.min(1, value)) : null;

  return (
    <svg
      width={outer}
      height={outer}
      viewBox={`0 0 ${outer} ${outer}`}
      aria-hidden
      style={{
        margin: -strokeWidth,
        display: 'block',
        ...(clamped == null ? { animation: 'eg-cp-rotate 2222ms linear infinite', willChange: 'transform' } : {}),
      }}
    >
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap={clamped == null ? 'square' : 'butt'}
        pathLength={1}
        transform={clamped != null ? `rotate(-90 ${center} ${center})` : undefined}
        strokeDasharray={clamped != null ? `${clamped} 1` : undefined}
        strokeDashoffset={0}
        style={
          clamped == null
            ? { animation: 'eg-cp-dash 1333ms cubic-bezier(0.4, 0, 0.2, 1) infinite' }
            : undefined
        }
      />
    </svg>
  );
}
