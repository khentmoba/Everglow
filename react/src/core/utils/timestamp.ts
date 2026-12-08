export function timestampMillis(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object') {
    const v = value as { toMillis?: unknown; seconds?: unknown; nanoseconds?: unknown };
    if (typeof v.toMillis === 'function') {
      const ms = (v.toMillis as () => unknown).call(value);
      if (typeof ms === 'number' && Number.isFinite(ms)) return ms;
    }
    if (typeof v.seconds === 'number' && Number.isFinite(v.seconds)) {
      return v.seconds * 1000 + (typeof v.nanoseconds === 'number' ? Math.floor(v.nanoseconds / 1e6) : 0);
    }
  }
  return 0;
}
