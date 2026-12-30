// Everglow circular progress ring rendered with pure compositor-only CSS/SVG
// transform animation (keyframes live in styles.css — zero runtime <style>
// injection, zero stroke-dashoffset repaints, zero JS rAF loop).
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
  const clamped = value != null ? Math.max(0, Math.min(1, value)) : null;

  return (
    <svg
      width={outer}
      height={outer}
      viewBox={`0 0 ${outer} ${outer}`}
      className={clamped == null ? 'eg-cp-spin' : undefined}
      aria-hidden
      style={{
        margin: -strokeWidth,
        display: 'block',
        flexShrink: 0,
      }}
    >
      <circle
        cx={center}
        cy={center}
        r={radius}
        fill="none"
        stroke={color}
        strokeOpacity={0.18}
        strokeWidth={strokeWidth}
      />
      {clamped == null && (
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke={color}
          strokeOpacity={0.32}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          pathLength={1}
          strokeDasharray="0.46 1"
          strokeDashoffset={0.22}
        />
      )}
      {(clamped == null || clamped > 0) && (
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={strokeWidth}
          strokeLinecap={clamped == null ? 'round' : 'butt'}
          pathLength={1}
          transform={clamped != null ? `rotate(-90 ${center} ${center})` : undefined}
          strokeDasharray={clamped != null ? `${clamped} 1` : '0.26 1'}
          strokeDashoffset={0}
        />
      )}
    </svg>
  );
}
