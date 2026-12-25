// The Dashboard's media shelves: Watching Now, Cinema Vault, Anime Realm, Our Books, Mangacelestia, and Novels.
// Watching Now splits into per-owner rows with elapsed-time subtitles; the other shelves show one shared row with owner initials.
import { createContext, useContext, useMemo, type ComponentType, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppTypography } from '../../core/theme/typography';
import { just } from '../../core/utils/liveSource';
import { useMediaToken } from '../../core/utils/mediaToken';
import { Icon } from '../../shared/widgets/Icon';
import { EverglowMarquee } from '../../shared/widgets/EverglowMarquee';
import { formatWatchElapsed, watchActivityDate } from '../cinema/watchElapsed';
import {
  watchOurBooks,
  watchUserWatchList,
  type OurBooksItem,
  type WatchMediaItem,
} from '../cinema/watchlistService';
import {
  katanaCdnFallback,
  katanaChapterNumFromId,
  proxyKatanaImageUrl,
} from '../manga/katanaImageUrls';
import {
  watchKatanaBookmarks,
  type KatanaBookmark,
} from '../manga/katanaBookmarks';
import {
  watchNovelLibrary,
  watchNovelProgress,
  type NovelProgress,
  type NovelShelfItem,
} from '../novels/novelsService';
import { DASHBOARD_SNAPSHOT_KEYS, useDashboardSection } from './dashboardLive';
import { SHELF_ACCENTS, ShelfCard, ShelfHeader, type ShelfAccentKey, type ShelfOwner } from './ShelfWidgets';

const isSeriesCompleted = (m: WatchMediaItem) => {
  const isMovie = m.mediaType.trim().toLowerCase() !== 'tv' || m.format.trim().toLowerCase() === 'movie';
  return !isMovie && m.episodeCount != null && m.episodeCount > 1 && m.currentEpisode != null && m.currentEpisode >= m.episodeCount;
};
const isWatched = (m: WatchMediaItem) => m.status.toLowerCase().includes('watched') || isSeriesCompleted(m);
const isWatching = (m: WatchMediaItem) => !isWatched(m) && m.status.toLowerCase().includes('watching');
const isAnime = (m: WatchMediaItem) => m.isAnime || m.source === 'jikan';
const isCinema = (m: WatchMediaItem) => !isAnime(m);

const watchKey = (m: WatchMediaItem) =>
  m.anilistId && m.anilistId > 0
    ? `anilist:${m.anilistId}`
    : m.tmdbId > 0
      ? `${m.source}:${m.mediaType}:${m.tmdbId}`
      : m.title.trim().toLowerCase();

/** "khentsgdz" → "Khent", "clairjassen" → "Clair"; anyone else keeps their username. */
export function personName(userName: string): string {
  const lower = userName.toLowerCase();
  if (lower === 'khentsgdz') return 'Khent';
  if (lower === 'clairjassen') return 'Clair';
  return userName ? userName.charAt(0).toUpperCase() + userName.slice(1) : '';
}

const ownerColor = (userName: string) => (userName.toLowerCase() === 'clairjassen' ? AppColors.roseQuartz : AppColors.auroraTeal);

type Shared<T> = { key: string; item: T; owners: { user: string; item: T }[] };

/** Merges each person's list into one, keeping who has each title (first person's copy wins). */
function mergeByOwner<T>(lists: { user: string; items: T[] }[], keyOf: (t: T) => string): Shared<T>[] {
  const byKey = new Map<string, Shared<T>>();
  for (const { user, items } of lists) {
    if (!user) continue;
    for (const item of items) {
      const key = keyOf(item);
      const hit = byKey.get(key);
      if (!hit) byKey.set(key, { key, item, owners: [{ user, item }] });
      else if (!hit.owners.some((o) => o.user === user)) hit.owners.push({ user, item });
    }
  }
  return [...byKey.values()];
}

const owners = <T,>(s: Shared<T>): ShelfOwner[] => s.owners.map((o) => ({ name: personName(o.user), color: ownerColor(o.user) }));

function useCouple() {
  const auth = useAuth();
  const me = auth.currentUser ?? '';
  const partner = auth.isCoupleUser ? (auth.partnerUsername ?? '') : '';
  return { me, partner };
}

function ShelfRow({
  accent,
  label,
  emptyMessage,
  phase,
  retry,
  children,
}: {
  accent: ShelfAccentKey;
  label?: string;
  emptyMessage: string;
  phase?: 'loading' | 'ready' | 'error';
  retry?: () => void;
  children: ReactNode[];
}) {
  const a = SHELF_ACCENTS[accent];
  const failedNoData = phase === 'error' && children.length === 0;
  return (
    <div style={{ paddingTop: 14 }}>
      {label && (
        <div style={{ ...AppTypography.handwrittenBody, fontSize: 18, lineHeight: 1.1, color: withAlpha(a.color, 0.9), paddingBottom: 8 }}>
          {label}
        </div>
      )}
      {failedNoData ? (
        <button
          type="button"
          className="bare-button"
          onClick={retry}
          style={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '14px 16px',
            borderRadius: 14,
            border: `1px dashed ${withAlpha(a.color, 0.25)}`,
            textAlign: 'left',
          }}
        >
          <Icon name="refresh" size={18} color={a.color} />
          <span style={{ ...AppTypography.handwrittenBody, fontSize: 17, color: withAlpha(AppColors.petalWhite, 0.55) }}>
            Could not load — tap to retry.
          </span>
        </button>
      ) : children.length > 0 ? (
        <>
          {phase === 'error' && (
            <button
              type="button"
              className="bare-button"
              onClick={retry}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 10px',
                marginBottom: 8,
                borderRadius: 999,
                background: withAlpha(AppColors.inkDeep, 0.82),
                border: `1px solid ${withAlpha(a.color, 0.35)}`,
              }}
            >
              <Icon name="refresh" size={14} color={a.color} />
              <span style={{ ...AppTypography.handwrittenBody, fontSize: 14, lineHeight: 1, color: withAlpha(AppColors.petalWhite, 0.75) }}>
                Could not refresh all — tap to retry
              </span>
            </button>
          )}
          {/* 8 cards × 2 marquee sets = 16 mounted subtrees per row (was 32). */}
          <EverglowMarquee height={194}>{children.slice(0, 8)}</EverglowMarquee>
        </>
      ) : (
        <div
          style={{
            padding: '14px 16px',
            borderRadius: 14,
            border: `1px dashed ${withAlpha(a.color, 0.25)}`,
            ...AppTypography.handwrittenBody,
            fontSize: 17,
            color: withAlpha(AppColors.petalWhite, 0.55),
          }}
        >
          {emptyMessage}
        </div>
      )}
    </div>
  );
}

type WatchListsValue = {
  me: string;
  partner: string;
  mine: WatchMediaItem[];
  theirs: WatchMediaItem[];
  minePhase: 'loading' | 'ready' | 'error';
  theirsPhase: 'loading' | 'ready' | 'error';
  retryMine: () => void;
  retryTheirs: () => void;
};

const WatchListsContext = createContext<WatchListsValue | null>(null);

// The shelves render at most 16 cards per row, but four rows read this
// merged window (Watching Now, Cinema Vault, Anime Realm, Currently
// Watching), each filtered differently. The old 200/user window (400/user
// across the two arms below) kept older titles reachable at real read
// cost; 60/user keeps every visible row's 16 recent cards reachable while
// docs older than that ride the Cinema page's 500-doc stream instead.
const DASHBOARD_WATCHLIST_LIMIT = 60;

// Dashboard shelves render at most 16 cards per row and the preview counts
// reading+finished; 60 recent bookmarks/user keeps every visible row's
// cards reachable (the Manga page keeps the full 500 stream).
const DASHBOARD_MANGA_LIMIT = 60;

export function WatchListsProvider({ children }: { children: ReactNode }) {
  const { me, partner } = useCouple();
  const mineSection = useDashboardSection<WatchMediaItem[]>(
    DASHBOARD_SNAPSHOT_KEYS.watchlist(me || 'none', DASHBOARD_WATCHLIST_LIMIT),
    () => (me ? watchUserWatchList(me, DASHBOARD_WATCHLIST_LIMIT) : just([])),
    [],
  );
  const theirsSection = useDashboardSection<WatchMediaItem[]>(
    DASHBOARD_SNAPSHOT_KEYS.watchlist(partner || 'none', DASHBOARD_WATCHLIST_LIMIT),
    () => (partner ? watchUserWatchList(partner, DASHBOARD_WATCHLIST_LIMIT) : just([])),
    [],
  );
  const value = useMemo<WatchListsValue>(
    () => ({
      me,
      partner,
      mine: mineSection.data,
      theirs: theirsSection.data,
      minePhase: mineSection.phase,
      theirsPhase: theirsSection.phase,
      retryMine: mineSection.retry,
      retryTheirs: theirsSection.retry,
    }),
    [me, partner, mineSection.data, theirsSection.data, mineSection.phase, theirsSection.phase, mineSection.retry, theirsSection.retry],
  );
  return (
    <WatchListsContext.Provider value={value}>
      {children}
    </WatchListsContext.Provider>
  );
}

// Own subscriptions only when no provider is present. Hooks cannot be
// conditional, so split context-only vs own-subscription into two leaves:
// inside the provider the shelves consume context and subscribe once, in
// the provider; standalone they subscribe here, once per shelf.
function useOwnWatchLists(): WatchListsValue {
  const { me, partner } = useCouple();
  const ownMine = useDashboardSection<WatchMediaItem[]>(
    DASHBOARD_SNAPSHOT_KEYS.watchlist(me || 'none', DASHBOARD_WATCHLIST_LIMIT),
    () => (me ? watchUserWatchList(me, DASHBOARD_WATCHLIST_LIMIT) : just([])),
    [],
  );
  const ownTheirs = useDashboardSection<WatchMediaItem[]>(
    DASHBOARD_SNAPSHOT_KEYS.watchlist(partner || 'none', DASHBOARD_WATCHLIST_LIMIT),
    () => (partner ? watchUserWatchList(partner, DASHBOARD_WATCHLIST_LIMIT) : just([])),
    [],
  );
  return {
    me,
    partner,
    mine: ownMine.data,
    theirs: ownTheirs.data,
    minePhase: ownMine.phase,
    theirsPhase: ownTheirs.phase,
    retryMine: ownMine.retry,
    retryTheirs: ownTheirs.retry,
  };
}

function mergedWatchLists(data: WatchListsValue, keep: (m: WatchMediaItem) => boolean): Shared<WatchMediaItem>[] {
  return mergeByOwner(
    [
      { user: data.me, items: data.mine.filter(keep) },
      { user: data.partner, items: data.theirs.filter(keep) },
    ],
    watchKey,
  );
}

/** Single place deciding whether a title shows episode progress. */
const episodeInfo = (m: WatchMediaItem) =>
  m.currentEpisode != null && m.episodeCount != null && m.episodeCount > 1
    ? { label: `Ep ${m.currentEpisode} of ${m.episodeCount}`, progress: m.currentEpisode / m.episodeCount }
    : undefined;
const episodeLine = (m: WatchMediaItem) => episodeInfo(m)?.label;
const episodeProgress = (m: WatchMediaItem) => episodeInfo(m)?.progress;

function watchCards(list: Shared<WatchMediaItem>[], accent: ShelfAccentKey, onTap: () => void, withProgress = false) {
  return list.map((s) => {
    const info = withProgress && s.owners.length === 1 ? episodeInfo(s.item) : undefined;
    return (
      <ShelfCard
        key={s.key}
        accent={accent}
        imageUrl={s.item.posterUrl || s.item.backdropPath}
        title={s.item.title}
        subtitle={info?.label}
        progress={info?.progress}
        owners={owners(s)}
        onTap={onTap}
      />
    );
  });
}

export function watchingSubtitle(item: WatchMediaItem, now: Date = new Date()): string {
  const elapsed = formatWatchElapsed(watchActivityDate(item), now);
  const ep = episodeLine(item);
  return ep ? `${ep} · ${elapsed}` : elapsed;
}

function ownerWatchingCards(items: WatchMediaItem[], onTap: () => void) {
  return items.map((m) => (
    <ShelfCard
      key={`${m.userName}:${watchKey(m)}`}
      accent="cinema"
      imageUrl={m.posterUrl || m.backdropPath}
      title={m.title}
      subtitle={watchingSubtitle(m)}
      progress={episodeProgress(m)}
      onTap={onTap}
    />
  ));
}

const byRecentWatchActivity = (a: WatchMediaItem, b: WatchMediaItem) =>
  watchActivityDate(b).getTime() - watchActivityDate(a).getTime();

/**
 * Renders a shelf inner component with provider data when present, or with
 * its own subscriptions otherwise. Hooks cannot be conditional, so the
 * own-subscription render lives in a separate leaf (see useOwnWatchLists).
 */
function withWatchLists(Inner: ComponentType<{ data: WatchListsValue }>) {
  return function ShelfWithWatchLists() {
    const shared = useContext(WatchListsContext);
    return shared ? <Inner data={shared} /> : <OwnWatchLists Inner={Inner} />;
  };
}

function OwnWatchLists({ Inner }: { Inner: ComponentType<{ data: WatchListsValue }> }) {
  const data = useOwnWatchLists();
  return <Inner data={data} />;
}

export const CurrentlyWatchingPreview = withWatchLists(CurrentlyWatchingPreviewInner);

function CurrentlyWatchingPreviewInner({ data }: { data: WatchListsValue }) {
  const navigate = useNavigate();
  const { me, partner, mine, theirs, minePhase, theirsPhase, retryMine, retryTheirs } = data;
  const myWatching = useMemo(() => mine.filter((m) => isCinema(m) && isWatching(m)).sort(byRecentWatchActivity), [mine]);
  const partnerWatching = useMemo(
    () => (partner ? theirs.filter((m) => isCinema(m) && isWatching(m)).sort(byRecentWatchActivity) : []),
    [partner, theirs],
  );
  const open = () => navigate('/cinema');
  const count = myWatching.length + partnerWatching.length;
  return (
    <div data-shelf="watching-now" style={{ padding: '0 24px' }}>
      <ShelfHeader accent="cinema" title="Watching Now" itemCount={count} tagline="on our screens right now" onViewAll={open} />
      <ShelfRow
        accent="cinema"
        label={partner ? personName(me) || 'Mine' : undefined}
        emptyMessage="Nothing playing right now."
        phase={minePhase}
        retry={retryMine}
      >
        {ownerWatchingCards(myWatching, open)}
      </ShelfRow>
      {partner && (
        <ShelfRow
          accent="cinema"
          label={personName(partner) || 'Partner'}
          emptyMessage="Nothing playing right now."
          phase={theirsPhase}
          retry={retryTheirs}
        >
          {ownerWatchingCards(partnerWatching, open)}
        </ShelfRow>
      )}
    </div>
  );
}

export const CinemaPreview = withWatchLists(CinemaPreviewInner);

function CinemaPreviewInner({ data }: { data: WatchListsValue }) {
  const navigate = useNavigate();
  const { minePhase, theirsPhase, retryMine, retryTheirs } = data;
  const watched = useMemo(() => mergedWatchLists(data, (m) => isCinema(m) && isWatched(m)), [data]);
  const failed = minePhase === 'error' || theirsPhase === 'error';
  const retry = () => {
    if (minePhase === 'error') retryMine();
    if (theirsPhase === 'error') retryTheirs();
  };
  return (
    <div data-shelf="cinema-vault" style={{ padding: '0 24px' }}>
      <ShelfHeader accent="cinema" title="Cinema Vault" itemCount={watched.length} tagline="every film we've finished" onViewAll={() => navigate('/cinema')} />
      <ShelfRow accent="cinema" emptyMessage="No watched titles yet." phase={failed ? 'error' : undefined} retry={retry}>
        {watchCards(watched, 'cinema', () => navigate('/cinema'))}
      </ShelfRow>
    </div>
  );
}

export const AnimePreview = withWatchLists(AnimePreviewInner);

function AnimePreviewInner({ data }: { data: WatchListsValue }) {
  const navigate = useNavigate();
  const { minePhase, theirsPhase, retryMine, retryTheirs } = data;
  const watching = useMemo(() => mergedWatchLists(data, (m) => isAnime(m) && isWatching(m)), [data]);
  const done = useMemo(() => mergedWatchLists(data, (m) => isAnime(m) && isWatched(m)), [data]);
  const open = () => navigate('/anime');
  const failed = minePhase === 'error' || theirsPhase === 'error';
  const retry = () => {
    if (minePhase === 'error') retryMine();
    if (theirsPhase === 'error') retryTheirs();
  };
  return (
    <div style={{ padding: '0 24px' }}>
      <ShelfHeader accent="anime" title="Anime Realm" itemCount={watching.length + done.length} tagline="episodes and endings" onViewAll={open} />
      <ShelfRow accent="anime" label="watching now" emptyMessage="No anime playing right now." phase={failed ? 'error' : undefined} retry={retry}>
        {watchCards(watching, 'anime', open, true)}
      </ShelfRow>
      <ShelfRow accent="anime" label="finished" emptyMessage="No finished anime yet." phase={failed ? 'error' : undefined} retry={retry}>
        {watchCards(done, 'anime', open)}
      </ShelfRow>
    </div>
  );
}

export function BooksPreview() {
  const navigate = useNavigate();
  const { me, partner } = useCouple();
  const { data: items, phase, retry } = useDashboardSection<OurBooksItem[]>(DASHBOARD_SNAPSHOT_KEYS.ourBooks(me || 'none'), () => watchOurBooks(24), []);
  const shelf = mergeByOwner(
    [
      { user: me, items: items.filter((b) => b.addedBy === me) },
      { user: partner, items: items.filter((b) => b.addedBy === partner) },
    ],
    (b) => b.id,
  );
  const others = items.filter((b) => b.addedBy !== me && b.addedBy !== partner);
  return (
    <div style={{ padding: '0 24px' }}>
      <ShelfHeader accent="books" title="Our Books" itemCount={items.length} tagline="pages we picked for each other" onViewAll={() => navigate('/books')} />
      <ShelfRow accent="books" emptyMessage="No books added yet." phase={phase} retry={retry}>
        {[
          ...shelf.map((s) => (
            <ShelfCard key={s.key} accent="books" imageUrl={s.item.coverUrl} title={s.item.title} owners={owners(s)} onTap={() => navigate('/books')} />
          )),
          ...others.map((b) => (
            <ShelfCard key={b.id} accent="books" imageUrl={b.coverUrl} title={b.title} onTap={() => navigate('/books')} />
          )),
        ]}
      </ShelfRow>
    </div>
  );
}

/** The chapter a bookmark stopped at, as a number when the chapter id carries one. */
export function chapterLabel(b: KatanaBookmark): string {
  const num = katanaChapterNumFromId(b.lastReadChapterId);
  if (num) return `Ch ${num}`;
  return b.lastReadChapterTitle || 'Started';
}

const shortDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export function MangaPreview() {
  const navigate = useNavigate();
  const { me, partner } = useCouple();
  const mediaToken = useMediaToken();
  const mineSection = useDashboardSection<KatanaBookmark[]>(
    DASHBOARD_SNAPSHOT_KEYS.manga(me || 'none', DASHBOARD_MANGA_LIMIT),
    () => (me ? watchKatanaBookmarks(me, DASHBOARD_MANGA_LIMIT) : just([])),
    [],
  );
  const theirsSection = useDashboardSection<KatanaBookmark[]>(
    DASHBOARD_SNAPSHOT_KEYS.manga(partner || 'none', DASHBOARD_MANGA_LIMIT),
    () => (partner ? watchKatanaBookmarks(partner, DASHBOARD_MANGA_LIMIT) : just([])),
    [],
  );
  const mine = mineSection.data;
  const theirs = theirsSection.data;
  const mangaFailed = mineSection.phase === 'error' || theirsSection.phase === 'error';
  const mangaRetry = () => {
    if (mineSection.phase === 'error') mineSection.retry();
    if (theirsSection.phase === 'error') theirsSection.retry();
  };
  const reading = (b: KatanaBookmark) => b.finishedAt == null && b.lastReadChapterId !== '';
  const finished = (b: KatanaBookmark) => b.finishedAt != null;
  const slug = (b: KatanaBookmark) => b.slug;
  const readingShelf = mergeByOwner(
    [
      { user: me, items: mine.filter(reading) },
      { user: partner, items: theirs.filter(reading) },
    ],
    slug,
  );
  const finishedShelf = mergeByOwner(
    [
      { user: me, items: mine.filter(finished) },
      { user: partner, items: theirs.filter(finished) },
    ],
    slug,
  );
  const open = () => navigate('/manga');
  return (
    <div data-shelf="mangacelestia" style={{ padding: '0 24px' }}>
      <ShelfHeader
        accent="manga"
        title="Mangacelestia"
        itemCount={readingShelf.length + finishedShelf.length}
        tagline="where each of us is reading"
        onViewAll={open}
      />
      <ShelfRow
        accent="manga"
        label="reading now"
        emptyMessage="Nothing on the reading shelf yet."
        phase={mangaFailed ? 'error' : undefined}
        retry={mangaRetry}
      >
        {readingShelf.map((s, idx) => (
          <ShelfCard
            key={s.key}
            accent="manga"
            imageUrl={proxyKatanaImageUrl(s.item.coverUrl)}
            fallbackSrc={(step) => proxyKatanaImageUrl(katanaCdnFallback(s.item.coverUrl, step))}
            priority={idx < 6}
            deferFallback={!mediaToken}
            title={s.item.title}
            subtitle={
              s.owners.length === 1
                ? chapterLabel(s.item)
                : s.owners.map((o) => `${personName(o.user)} ${chapterLabel(o.item).replace('Ch ', 'ch ')}`).join(' · ')
            }
            owners={owners(s)}
            onTap={open}
          />
        ))}
      </ShelfRow>
      <ShelfRow
        accent="manga"
        label="finished reading"
        emptyMessage="Read a finished series to the last page and it lands here."
        phase={mangaFailed ? 'error' : undefined}
        retry={mangaRetry}
      >
        {finishedShelf.map((s, idx) => (
          <ShelfCard
            key={s.key}
            accent="manga"
            imageUrl={proxyKatanaImageUrl(s.item.coverUrl)}
            fallbackSrc={(step) => proxyKatanaImageUrl(katanaCdnFallback(s.item.coverUrl, step))}
            priority={idx < 6}
            deferFallback={!mediaToken}
            title={s.item.title}
            subtitle={`finished ${shortDate(s.owners[0].item.finishedAt ?? new Date())}`}
            topBadge="Completed"
            owners={owners(s)}
            progress={1}
            onTap={open}
          />
        ))}
      </ShelfRow>
    </div>
  );
}

const novelChapterLabel = (p: NovelProgress): string =>
  p.chapterN > 0 ? `Ch ${p.chapterN}` : p.chapterTitle || 'Reading';

export function NovelsPreview() {
  const navigate = useNavigate();
  const { me, partner } = useCouple();
  const shelfSection = useDashboardSection<NovelShelfItem[]>(
    DASHBOARD_SNAPSHOT_KEYS.novelLibrary(me || 'none'),
    () => watchNovelLibrary(),
    [],
  );
  const mineSection = useDashboardSection<NovelProgress[]>(
    DASHBOARD_SNAPSHOT_KEYS.novelProgress(me || 'none'),
    () => (me ? watchNovelProgress(me) : just([])),
    [],
  );
  const theirsSection = useDashboardSection<NovelProgress[]>(
    DASHBOARD_SNAPSHOT_KEYS.novelProgress(partner || 'none'),
    () => (partner ? watchNovelProgress(partner) : just([])),
    [],
  );

  const failed = shelfSection.phase === 'error' || mineSection.phase === 'error' || theirsSection.phase === 'error';
  const retry = () => {
    if (shelfSection.phase === 'error') shelfSection.retry();
    if (mineSection.phase === 'error') mineSection.retry();
    if (theirsSection.phase === 'error') theirsSection.retry();
  };

  const readingShelf = mergeByOwner(
    [
      { user: me, items: mineSection.data },
      { user: partner, items: theirsSection.data },
    ],
    (p) => p.key,
  );
  const readingKeys = new Set(readingShelf.map((s) => s.key));
  const shelfCoverByKey = new Map(shelfSection.data.filter((item) => item.coverUrl).map((item) => [item.key, item.coverUrl]));
  const savedOnly = shelfSection.data.filter((item) => !readingKeys.has(item.key));
  const savedShelf = mergeByOwner(
    [
      { user: me, items: savedOnly.filter((b) => b.addedBy === me) },
      { user: partner, items: savedOnly.filter((b) => b.addedBy === partner) },
    ],
    (b) => b.key,
  );
  const otherSaved = savedOnly.filter((b) => b.addedBy !== me && b.addedBy !== partner);
  const totalCount = readingShelf.length + savedOnly.length;

  return (
    <div data-shelf="novels" style={{ padding: '0 24px' }}>
      <ShelfHeader
        accent="novels"
        title="Novels"
        itemCount={totalCount}
        tagline="serial chapters we're reading"
        onViewAll={() => navigate('/novels')}
      />
      <ShelfRow
        accent="novels"
        emptyMessage="No novels on the shelf yet."
        phase={failed ? 'error' : undefined}
        retry={retry}
      >
        {[
          ...readingShelf.map((s) => (
            <ShelfCard
              key={s.key}
              accent="novels"
              imageUrl={s.item.coverUrl || shelfCoverByKey.get(s.key) || ''}
              title={s.item.title}
              subtitle={
                s.owners.length === 1
                  ? novelChapterLabel(s.item)
                  : s.owners
                      .map((o) => `${personName(o.user)} ${novelChapterLabel(o.item).replace('Ch ', 'ch ')}`)
                      .join(' · ')
              }
              owners={owners(s)}
              progress={s.item.percent > 0 ? s.item.percent : undefined}
              onTap={() => navigate(`/novels/detail?key=${encodeURIComponent(s.key)}`)}
            />
          )),
          ...savedShelf.map((s) => (
            <ShelfCard
              key={s.key}
              accent="novels"
              imageUrl={s.item.coverUrl}
              title={s.item.title}
              owners={owners(s)}
              onTap={() => navigate(`/novels/detail?key=${encodeURIComponent(s.key)}`)}
            />
          )),
          ...otherSaved.map((item) => (
            <ShelfCard
              key={item.key}
              accent="novels"
              imageUrl={item.coverUrl}
              title={item.title}
              onTap={() => navigate(`/novels/detail?key=${encodeURIComponent(item.key)}`)}
            />
          )),
        ]}
      </ShelfRow>
    </div>
  );
}
