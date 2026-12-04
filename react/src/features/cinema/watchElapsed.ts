/** Latest timestamp of when a watch item was started, resumed, or updated. */
export function watchActivityDate(item: { addedAt: Date; progressUpdatedAt?: Date }): Date {
  if (!item.progressUpdatedAt) return item.addedAt;
  return item.progressUpdatedAt.getTime() > item.addedAt.getTime() ? item.progressUpdatedAt : item.addedAt;
}

/** Formats elapsed time since watching started or refreshed (e.g. "90 days ago"). */
export function formatWatchElapsed(startedAt: Date, now: Date = new Date()): string {
  const diffMs = Math.max(0, now.getTime() - startedAt.getTime());
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  return diffDays === 1 ? '1 day ago' : `${diffDays} days ago`;
}
