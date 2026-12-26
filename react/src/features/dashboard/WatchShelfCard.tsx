// Dashboard watch-list cover card with backdrop fallback and lazy TMDB recovery.
// Only cards whose stored posterUrl and backdropPath are both missing or fail
// to load hit TMDB (e.g. when TMDB rotates a pre-release poster hash).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clearOnLogout, setBoundedCache } from '../../core/utils/boundedCache';
import type { WatchMediaItem } from '../cinema/watchlistService';
import { ShelfCard, resolveTmdbCardUrl, type ShelfAccentKey, type ShelfOwner } from './ShelfWidgets';

const TMDB_COVER_CACHE_MAX = 100;
const tmdbCoverCache = new Map<string, string[]>();
const tmdbCoverInFlight = new Map<string, Promise<string[]>>();
clearOnLogout(tmdbCoverCache, tmdbCoverInFlight);

function isTmdbBacked(item: WatchMediaItem): boolean {
  const anime = item.isAnime || item.source === 'jikan';
  return !anime && item.tmdbId > 0 && (!item.source || item.source === 'tmdb');
}

function dedupeResolvedUrls(raws: string[]): string[] {
  const out: string[] = [];
  for (const raw of raws) {
    const resolved = resolveTmdbCardUrl(raw);
    if (resolved && !out.includes(resolved)) out.push(resolved);
  }
  return out;
}

function resolveFreshTmdbCovers(tmdbId: number, mediaType: string): Promise<string[]> {
  const mt = mediaType.trim().toLowerCase() === 'tv' ? 'tv' : 'movie';
  const key = `${mt}:${tmdbId}`;
  const cached = tmdbCoverCache.get(key);
  if (cached) return Promise.resolve(cached);
  const pending = tmdbCoverInFlight.get(key);
  if (pending) return pending;
  const task = import('../cinema/tmdbService')
    .then(({ fetchMediaDetails }) => fetchMediaDetails(tmdbId, mt))
    .then((details) => {
      const urls = dedupeResolvedUrls([
        typeof details?.poster_path === 'string' ? details.poster_path : '',
        typeof details?.backdrop_path === 'string' ? details.backdrop_path : '',
      ]);
      setBoundedCache(tmdbCoverCache, key, urls, TMDB_COVER_CACHE_MAX);
      return urls;
    })
    .catch(() => [] as string[])
    .finally(() => {
      tmdbCoverInFlight.delete(key);
    });
  tmdbCoverInFlight.set(key, task);
  return task;
}

export function WatchShelfCard({
  item,
  accent,
  subtitle,
  progress,
  owners,
  onTap,
}: {
  item: WatchMediaItem;
  accent: ShelfAccentKey;
  subtitle?: string;
  progress?: number;
  owners?: ShelfOwner[];
  onTap: () => void;
}) {
  const localUrls = useMemo(
    () => dedupeResolvedUrls([item.posterUrl, item.backdropPath]),
    [item.posterUrl, item.backdropPath],
  );
  const canRecover = isTmdbBacked(item);
  const [freshUrls, setFreshUrls] = useState<string[]>([]);
  const [exhausted, setExhausted] = useState(false);
  const aliveRef = useRef(true);
  const triedKeyRef = useRef('');
  const recoveryKey = `${item.mediaType}:${item.tmdbId}:${localUrls.join('|')}`;

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const triggerRecovery = useCallback(() => {
    if (!canRecover || triedKeyRef.current === recoveryKey) return;
    triedKeyRef.current = recoveryKey;
    void resolveFreshTmdbCovers(item.tmdbId, item.mediaType).then((urls) => {
      if (!aliveRef.current || triedKeyRef.current !== recoveryKey) return;
      const unseen = urls.filter((u) => !localUrls.includes(u));
      if (unseen.length > 0) setFreshUrls(unseen);
    });
  }, [canRecover, recoveryKey, item.tmdbId, item.mediaType, localUrls]);

  useEffect(() => {
    setExhausted(false);
    setFreshUrls([]);
  }, [recoveryKey]);

  useEffect(() => {
    if (localUrls.length > 0 || !canRecover) return;
    triggerRecovery();
  }, [localUrls.length, canRecover, triggerRecovery]);

  const handleExhausted = useCallback(() => {
    setExhausted(true);
    triggerRecovery();
  }, [triggerRecovery]);

  const activeUrls = exhausted && freshUrls.length > 0 ? freshUrls : localUrls.length > 0 ? localUrls : freshUrls;
  const primary = activeUrls[0] ?? '';
  const fallbackSrc = activeUrls.length > 1 ? (step: number) => activeUrls[step] ?? '' : undefined;

  return (
    <ShelfCard
      accent={accent}
      imageUrl={primary}
      fallbackSrc={fallbackSrc}
      onExhausted={canRecover ? handleExhausted : undefined}
      title={item.title}
      subtitle={subtitle}
      progress={progress}
      owners={owners}
      onTap={onTap}
    />
  );
}
