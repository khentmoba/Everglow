// Port of lib/features/dashboard/presentation/widgets/on_this_day_card.dart
// + lib/core/services/on_this_day_service.dart.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useOptimisticAuthPending } from '../../core/services/optimisticAuth';
import { Logger } from '../../core/system/logger';
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius, AppSpacing } from '../../core/theme/layout';
import { orZero } from '../../core/theme/motion';
import { Align, boxShadow, linear, lineHeight } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { readInstantSnapshot, writeInstantSnapshot } from '../../core/utils/liveSource';
import { useMediaToken } from '../../core/utils/mediaToken';
import { isoDay } from '../../shared/utils/text';

/**
 * True when today's key already holds a completed snapshot (even an empty
 * one) in the current shape. Snapshots written before `id` joined
 * OnThisDayMemory lack it; treating those as a cache miss refetches fresh
 * ids instead of rendering duplicate `source:undefined` keys all day.
 */
function hasTodaySnapshot(key: string): boolean {
  const snap = readInstantSnapshot<OnThisDayMemory[] | null>(key, null);
  return snap !== null && snap.every((m) => typeof m.id === 'string');
}
import { Icon } from '../../shared/widgets/Icon';
import { chatService } from '../chat/chatService';
import { TmdbImages } from '../cinema/cinemaTypes';
import { displayGalleryUrl, getPhotosFromThisDay } from '../gallery/galleryService';
import { FeatureSection, SectionChevron } from './FeatureSection';

type OnThisDaySource = 'gallery' | 'cinema' | 'chat';
type OnThisDayMemory = {
  source: OnThisDaySource;
  /** Stable source identity (photo/item/message id) for React keys; MemoryCard keeps image-failure state per card. */
  id: string;
  date: Date;
  title: string;
  subtitle: string;
  imageUrl?: string;
  posterUrl?: string;
};

type MemoriesResult = { list: OnThisDayMemory[]; complete: boolean };

/** `OnThisDayService.getAllMemories`: gallery, watch list and chat from today's date in past years, newest first. */
async function getAllMemories(): Promise<MemoriesResult> {
  try {
    const tmdb = await import('../cinema/tmdbService');
    // All-settled: one flaky source must not blank the whole card. Only a
    // total failure rethrows, so the caller keeps its cached snapshot
    // instead of mistaking failure for a genuine empty result.
    const settled = await Promise.allSettled([
      tmdb.getWatchListFromThisDay(),
      getPhotosFromThisDay(),
      chatService.getMessagesFromThisDay(),
    ]);
    const failed = settled.filter((r) => r.status === 'rejected');
    if (failed.length === settled.length) {
      throw (failed[0] as PromiseRejectedResult).reason;
    }
    for (const r of failed) {
      Logger.e('On This Day: one source failed, showing the rest', (r as PromiseRejectedResult).reason);
    }
    const items = settled[0].status === 'fulfilled' ? settled[0].value : [];
    const photos = settled[1].status === 'fulfilled' ? settled[1].value : [];
    const messages = settled[2].status === 'fulfilled' ? settled[2].value : [];
    const isWatchedItem = tmdb.isWatchedItem;
    const all: OnThisDayMemory[] = [
      ...photos.map((p) => ({
        source: 'gallery' as const,
        id: p.id,
        date: p.uploadedAt,
        title: p.caption.length > 0 ? p.caption : 'A photo memory',
        subtitle: 'Gallery photo',
        imageUrl: p.imageUrl,
      })),
      ...items.map((item) => ({
        source: 'cinema' as const,
        id: item.id,
        date: item.addedAt,
        title: item.title,
        subtitle: `You ${isWatchedItem(item) ? 'watched together' : 'added to your list'}`,
        posterUrl: item.posterPath,
      })),
      ...messages.slice(0, 3).map((m) => ({
        source: 'chat' as const,
        id: m.id,
        date: m.timestamp,
        title: m.text.length > 80 ? `${m.text.slice(0, 80)}...` : m.text,
        subtitle: `${m.sender} said`,
      })),
    ];
    return { list: all.sort((a, b) => b.date.getTime() - a.date.getTime()), complete: failed.length === 0 };
  } catch (e) {
    // Rethrow: returning [] here made a failure indistinguishable from a
    // genuine empty result, blanking the card and poisoning today's cache.
    throw e;
  }
}

const SOURCE_ICON: Record<OnThisDaySource, string> = {
  gallery: 'photo_library',
  cinema: 'local_movies',
  chat: 'chat_bubble',
};
const SOURCE_COLOR: Record<OnThisDaySource, string> = {
  gallery: AppColors.roseQuartz,
  cinema: AppColors.deepRose,
  chat: AppColors.softLavender,
};
const SOURCE_ROUTE: Record<OnThisDaySource, string> = {
  gallery: '/gallery',
  cinema: '/cinema',
  chat: '/sanctuary',
};

function todayCacheKey(): string {
  return `dash:on-this-day:${isoDay(new Date())}`;
}

// One in-flight scan shared across mounts: navigating away/back mid-flight
// must not start a second full set of reads. Keyed by day so a scan that
// straddles midnight is never written under the new day's cache key. The
// underlying reads are each bounded (25s), so no outer race is needed.
let inFlightMemories: { key: string; promise: Promise<MemoriesResult> } | null = null;
function loadAllMemoriesShared(key: string): Promise<MemoriesResult> {
  if (!inFlightMemories || inFlightMemories.key !== key) {
    const promise = getAllMemories().finally(() => {
      if (inFlightMemories?.promise === promise) inFlightMemories = null;
    });
    inFlightMemories = { key, promise };
  }
  return inFlightMemories.promise;
}

export function OnThisDayCard() {
  const navigate = useNavigate();
  const authPending = useOptimisticAuthPending();
  const { width } = useViewport();
  const hPad = AppSpacing.pageH(width);
  const [memories, setMemories] = useState<OnThisDayMemory[]>(() => {
    const snap = readInstantSnapshot<OnThisDayMemory[]>(todayCacheKey(), []);
    // Old-shape snapshot (no string id): ignore it; the mount effect refetches.
    return snap.every((m) => typeof m.id === 'string') ? snap : [];
  });
  const [revealed, setRevealed] = useState(() => memories.length > 0);

  useEffect(() => {
    if (authPending) return;
    let alive = true;
    const key = todayCacheKey();
    // A completed same-day snapshot (including a genuinely empty one) does not
    // need a refetch: the underlying reads are the expensive part (watchlist
    // fallback scan). Gate on presence, not length, so empty days are not
    // rescanned on every dashboard visit.
    if (hasTodaySnapshot(key)) return;
    void loadAllMemoriesShared(key)
      .then((result) => {
        if (!alive) return;
        // A scan that started under yesterday's key must not write today's snapshot.
        if (todayCacheKey() !== key) return;
        const { list, complete } = result;
        // Partial results are shown today but never pinned as today's
        // snapshot: the mount gate treats a non-empty snapshot as complete
        // and would otherwise hide the failed source until tomorrow.
        if (complete) writeInstantSnapshot(key, list);
        setMemories(list);
        if (list.length > 0) requestAnimationFrame(() => alive && setRevealed(true));
      })
      .catch((e) => {
        if (alive) Logger.e('Error fetching on-this-day memories; keeping cached memories', e);
      });
    return () => {
      alive = false;
    };
  }, [authPending]);

  if (memories.length === 0) return null;

  return (
    <div style={{ padding: `0 ${hPad}px 14px` }}>
      <FeatureSection
        icon="history"
        hue={AppColors.blushGold}
        title="On This Day"
        subtitle={`${memories.length} ${memories.length === 1 ? 'memory' : 'memories'} from the past`}
        trailing={<SectionChevron />}
      >
        <div className="no-scrollbar" style={{ overflowX: 'auto', height: 168 }}>
          <div style={{ display: 'flex', height: '100%', width: 'max-content' }}>
            {memories.map((m, i) => {
              // Interval(delay/800, 1, easeOutCubic) on an 800ms controller.
              const delay = Math.min(i * 100, 600);
              return (
                <div
                  // Stable identity, not index: the list re-sorts/rebuilds on
                  // load, and MemoryCard holds image-failure state — index keys
                  // would pin a broken-poster placeholder to the wrong memory.
                  key={`${m.source}:${m.id}`}
                  style={{
                    paddingRight: 12,
                    opacity: revealed ? 1 : 0,
                    transform: `translateY(${revealed ? 0 : 20}px)`,
                    transition: `opacity ${orZero(800 - delay)}ms cubic-bezier(0.33, 1, 0.68, 1) ${orZero(delay)}ms, transform ${orZero(800 - delay)}ms cubic-bezier(0.33, 1, 0.68, 1) ${orZero(delay)}ms`,
                  }}
                >
                  <MemoryCard memory={m} onTap={() => navigate(SOURCE_ROUTE[m.source])} />
                </div>
              );
            })}
          </div>
        </div>
      </FeatureSection>
    </div>
  );
}

function resolveMemoryGalleryUrl(raw: string): string {
  if (!raw) return '';
  if (raw.includes('proxyGalleryImage')) {
    try {
      const inner = new URL(raw).searchParams.get('url');
      if (inner) return displayGalleryUrl(inner, true);
    } catch {
      // fall through
    }
  }
  return displayGalleryUrl(raw, true);
}

function resolveMemoryPosterUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('http') || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return trimmed;
  if (trimmed.startsWith('assets/')) return `/${trimmed.slice('assets/'.length)}`;
  if (trimmed.startsWith('/') && trimmed.indexOf('/', 1) !== -1) return trimmed;
  return `${TmdbImages.poster}${trimmed.startsWith('/') ? '' : '/'}${trimmed}`;
}

function MemoryCard({ memory, onTap }: { memory: OnThisDayMemory; onTap: () => void }) {
  const mediaToken = useMediaToken();
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [failedState, setFailedState] = useState<{ key: string; failed: boolean }>({ key: '', failed: false });
  const yearsAgo = new Date().getFullYear() - memory.date.getFullYear();
  const galleryUrl = memory.imageUrl ? resolveMemoryGalleryUrl(memory.imageUrl) : '';
  const poster = memory.posterUrl ? resolveMemoryPosterUrl(memory.posterUrl) : '';
  const url = galleryUrl || poster;
  const imgKey = `${url}|${mediaToken ?? ''}`;
  const failed = failedState.key === imgKey && failedState.failed;
  const hasImage = !!url;
  const icon = SOURCE_ICON[memory.source];
  const color = SOURCE_COLOR[memory.source];
  const scale = pressed ? 0.96 : hovered ? 1.04 : 1;
  return (
    <div
      role="button"
      tabIndex={0}
      onPointerEnter={(e) => e.pointerType === 'mouse' && setHovered(true)}
      onPointerLeave={() => {
        setHovered(false);
        setPressed(false);
      }}
      onPointerDown={() => setPressed(true)}
      onPointerUp={() => setPressed(false)}
      onClick={onTap}
      onKeyDown={(e) => e.key === 'Enter' && onTap()}
      style={{
        width: 150,
        height: '100%',
        boxSizing: 'border-box',
        borderRadius: AppRadius.lg,
        background: linear([withAlpha(AppColors.moonlight, 0.16), withAlpha(AppColors.inkDeep, 0.5)], {
          begin: Align.topLeft,
          end: Align.bottomRight,
        }),
        border: `1px solid ${hovered ? withAlpha(AppColors.blushGold, 0.55) : withAlpha(AppColors.blushGold, 0.18)}`,
        boxShadow: hovered ? boxShadow([{ color: withAlpha(AppColors.blushGold, 0.18), blur: 16, offset: [0, 6] }]) : 'none',
        transformOrigin: '0 0',
        transform: `translateY(${hovered ? -4 : 0}px) scale(${scale})`,
        transition: `transform ${orZero(200)}ms ease-out, border-color ${orZero(200)}ms ease-out, box-shadow ${orZero(200)}ms ease-out`,
        cursor: 'pointer',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div style={{ height: 86, width: 150, position: 'relative', flexShrink: 0 }}>
        {hasImage && !failed ? (
          <>
            <img
              src={url}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => {
                if (!mediaToken && url.includes('proxyGalleryImage')) return;
                setFailedState({ key: imgKey, failed: true });
              }}
              style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }}
            />
            <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(transparent, rgba(0,0,0,0.45))' }} />
          </>
        ) : (
          <CardPlaceholder icon={icon} color={color} />
        )}
      </div>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          padding: '8px 10px',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div
          className="clamp-2"
          style={{
            ...AppTypography.outfitBold,
            fontSize: 11,
            lineHeight: lineHeight(11, 1.2),
            color: AppColors.petalWhite,
          }}
        >
          {memory.title}
        </div>
        <div style={{ flex: 1 }} />
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <Icon name={icon} size={10} color={withAlpha(color, 0.8)} />
          <div style={{ width: 4 }} />
          <span
            style={{
              flex: 1,
              minWidth: 0,
              ...AppTypography.outfitWhite,
              fontSize: 9,
              lineHeight: lineHeight(9),
              color: withAlpha(AppColors.blushGold, 0.85),
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {yearsAgo} {yearsAgo === 1 ? 'year' : 'years'} ago
          </span>
        </div>
      </div>
    </div>
  );
}

function CardPlaceholder({ icon, color }: { icon: string; color: string }) {
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        background: linear([AppColors.velvet, AppColors.twilight, withAlpha(color, 0.2)], {
          begin: Align.topLeft,
          end: Align.bottomRight,
        }),
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Icon name={icon} size={24} color={withAlpha(color, 0.6)} />
    </div>
  );
}
