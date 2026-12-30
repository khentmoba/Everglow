// Determinate progress bar when `value` is given, otherwise a pure CSS
// GPU-composited indeterminate sweep (zero JS rAF loop, zero layout writes).
export function LinearProgress({
  value,
  height = 4,
  color,
  background = 'transparent',
  radius = 0,
}: {
  value?: number;
  height?: number;
  color: string;
  background?: string;
  radius?: number;
}) {
  const barStyle = {
    background: color,
    borderRadius: radius,
  };
  return (
    <div
      role="progressbar"
      style={{ position: 'relative', height, width: '100%', overflow: 'hidden', background, borderRadius: radius }}
    >
      {value != null ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            transformOrigin: 'left center',
            transform: `scaleX(${Math.min(1, Math.max(0, value))})`,
            ...barStyle,
          }}
        />
      ) : (
        <>
          <div className="eg-lp-bar eg-lp-bar1" style={barStyle} />
          <div className="eg-lp-bar eg-lp-bar2" style={barStyle} />
        </>
      )}
    </div>
  );
}
