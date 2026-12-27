// Faithful port of animex_watch_page.dart (+ _sections, _widgets and the
// playlist / share sheets). State lives in one mutable object with a
// `setState` bump, the same shape as the Flutter State class.
import { useCallback, useEffect, useReducer, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useAuth } from '../../core/services/auth';
import { auth as firebaseAuth } from '../../core/services/firebaseApp';
import { OfflineIds, offlineMedia } from '../../core/services/offlineMedia';
import { useValue, ValueNotifier } from '../../core/system/store';
import { TvMode } from '../../core/system/tvMode';
import { useTvSpatialNav } from '../../core/system/tvSpatialNav';
import { useViewport } from '../../core/system/viewport';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { Logger } from '../../core/system/logger';
import { fetchBounded, getIdTokenBounded } from '../../core/utils/abortTimeout';
import { fetchAniZipMappings } from '../../shared/utils/catalogProxy';
import {
  createFailoverState,
  stepFailover,
  type FailoverReason,
  type FailoverState,
} from '../../shared/utils/playerFailover';
import { CircularProgress } from '../../shared/widgets/CircularProgress';
import { isDialogOpen, showModalBottomSheet, useDialogOpen } from '../../shared/widgets/Dialogs';
import { Icon } from '../../shared/widgets/Icon';
import { blankMediaItem, type MediaItem, TmdbImages } from '../cinema/cinemaTypes';
import { PlayerMemoryService } from '../cinema/playerServices';
import { fetchMediaDetails, getSavedProgress, searchMulti, updateProgress } from '../cinema/tmdbService';
import { TvPlayerOverlay } from '../cinema/TvPlayerOverlay';
import { SheetDragHandle } from '../cinema/VideoPlayerWidgets';
import { startWatchParty } from '../watch_party/StartWatchParty';
import { useOpenWatchPartyRoom } from '../watch_party/WatchPartyPage';
import {
  fetchDetailsWithFallback,
  fetchSkipTimes,
  mapTmdbAnimeDetails,
  mediaIsMovie,
  mediaPosterUrl,
  type AniListDetail,
  type AniListEpisode,
  type AniListSeason,
  type AniSkipTimes,
  type EpisodeSlots,
} from './animexData';
import { AnimexStores, playlistItemMatches, useAnimexStores, type AnimexPlaylistItem } from './animexStores';
import {
  buildEpisodeList,
  buildServers,
  defaultServerIndex,
  isAnimeXProxyPlayerUrl,
  isProviderErrorPage,
  mapPlayerEpisodeToMal,
  nextUp,
  normalizeServerName,
  pickTmdbFallbackId,
  resolveMappingsMalId,
  resolveProgressSeason,
  resolveResume,
  serverUrlFor,
  type AnimeServerOption,
  type VideasyProgress,
} from './animexWatchConfig';
import { AnimeXPlayerFrame, exitPlayerFullscreen, isPlayerFullscreenActive, showAnimexTrailer } from './AnimeXPlayerFrame';
import { DesktopEpisodesSidebar, MobileEpisodesSection, showEpisodeInfoSheet } from './AnimeXWatchEpisodes';
import { AgentMode } from '../../core/agent/agentMode';
import { AnimeXTokens, bebasStyle, dmSansStyle, interBodyStyle } from './animeTokens';
import { AnimeXFooter, AnimeXPosterRow, AnimeXPrimaryButton, AnimeXSectionHeader } from './AnimeUi';

const T = AnimeXTokens;
const WATCH_PAGE_MAX_WIDTH = 1400;
const PLAYER_MAX_HEIGHT = 560;
const PROBE_PROXY_URL = 'https://us-central1-everglow-1c6db.cloudfunctions.net/proxyFetchHtml';
const white = (a: number) => withAlpha('#FFFFFF', a);
const oneLine: CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const ymd = (d: Date) => `${d.getFullYear()}-${`${d.getMonth() + 1}`.padStart(2, '0')}-${`${d.getDate()}`.padStart(2, '0')}`;
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

export interface AnimexWatchController {
  watchItem: MediaItem;
  watchEpisode?: number;
  /** Open on the about section (the hero's "More Info" button). */
  focus?: 'info';
  closeDetail: () => void;
  openWatch: (item: MediaItem, episode?: number) => void;
  savedAnime: (item: MediaItem) => MediaItem | undefined;
  goHome: () => void;
  openDmca: () => void;
  /** Couple-only companion, offered from the watch page's overflow menu. */
  onMotchi?: () => void;
}

function animeItem(fields: Partial<MediaItem> & Pick<MediaItem, 'tmdbId' | 'title' | 'mediaType' | 'posterPath'>): MediaItem {
  return blankMediaItem({ ...fields, isAnime: true, source: 'jikan' });
}

const movieOrTv = (format: string) => (format.trim().toLowerCase() === 'movie' ? 'movie' : 'tv');

function seasonItem(s: AniListSeason, status = ''): MediaItem {
  return animeItem({
    tmdbId: s.malId ?? 0,
    title: s.title,
    mediaType: movieOrTv(s.format),
    posterPath: s.coverImageUrl,
    year: s.year != null && s.year > 0 ? `${s.year}` : '',
    status,
    anilistId: s.id,
    format: s.format,
    episodeCount: s.episodeCount,
  });
}

const watchingStatusFor = (u: string) =>
  u === 'khentsgdz' ? 'watching-khent' : u === 'clairjassen' ? 'watching-clair' : 'watching-self';
const watchedStatusFor = (u: string) =>
  u === 'khentsgdz' ? 'watched-khent' : u === 'clairjassen' ? 'watched-clair' : 'watched-self';

interface WatchState {
  skipTimes?: AniSkipTimes;
  startSeconds?: number;
  lastKnownPosition?: number;
  accountProgress?: MediaItem | null;
  playbackDuration?: number;
  lastWindowedMaxPlayerHeight?: number;
  ready: boolean;
  episodeChosen: boolean;
  playbackPosition?: number;
  detail?: AniListDetail | null;
  episodes: AniListEpisode[];
  selectedEpisode: number;
  playerEpisode: number;
  audio: string;
  serverIndex: number;
  progressThrottler?: number;
  hasUnsavedProgress: boolean;
  progressSave: Promise<void>;
  rememberedServer?: string;
  mappedAnilistId?: number;
  mappedTmdbId?: number;
  episodeSlots: EpisodeSlots;
  isFilm: boolean;
  servers: AnimeServerOption[];
  failedServerIndices: Set<number>;
  showErrorCard: boolean;
  probeSeq: number;
  retrySeq: number;
  offlineBlobUrl?: string;
  offlineErrorRetried: boolean;
  mounted: boolean;
}

export function AnimeXWatchPage({ controller }: { controller: AnimexWatchController }) {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  const stores = useAnimexStores();
  const auth = useAuth();
  const openRoom = useOpenWatchPartyRoom();
  const { width, height } = useViewport();
  const scrollRef = useRef<HTMLDivElement>(null);
  const episodesRef = useRef<HTMLDivElement>(null);
  const ctl = useRef(controller);
  ctl.current = controller;
  const owner = useRef(auth.currentUser ?? '');

  const item = useRef(controller.watchItem).current;
  const historyKey =
    item.source === 'tmdb' ? `animex-tmdb-${item.mediaType}-${item.tmdbId}` : `animex-${item.anilistId ?? item.tmdbId}`;

  const s = useRef<WatchState>(null as unknown as WatchState);
  if (s.current == null) {
    const episode = resolveResume({
      item,
      saved: controller.savedAnime(item),
      local: AnimexStores.findHistory(historyKey),
      requestedEpisode: controller.watchEpisode,
    }).episode;
    const init: WatchState = {
      ready: false,
      episodeChosen: false,
      episodes: [],
      selectedEpisode: episode,
      playerEpisode: episode,
      audio: 'sub',
      serverIndex: 0,
      hasUnsavedProgress: false,
      progressSave: Promise.resolve(),
      episodeSlots: new Map(),
      isFilm: mediaIsMovie(item),
      servers: [],
      failedServerIndices: new Set(),
      showErrorCard: false,
      probeSeq: 0,
      retrySeq: 0,
      offlineErrorRetried: false,
      mounted: true,
    };
    s.current = init;
  }
  const st = s.current;
  const [slowStart, setSlowStart] = useState(false);
  const [upNextLeft, setUpNextLeft] = useState(0);
  const playerWatchRef = useRef(0);
  const setState = (fn?: () => void) => {
    fn?.();
    if (st.mounted) bump();
  };

  // --- derived ---
  const malId = () => st.detail?.malId ?? (item.source === 'tmdb' ? 0 : item.tmdbId);
  const anilistId = item.anilistId;
  const memoryKey = () =>
    item.source === 'tmdb'
      ? PlayerMemoryService.cinemaKey({ id: item.tmdbId, mediaType: item.mediaType, isAnime: false })
      : PlayerMemoryService.animexKey({ anilistId, malId: malId() });
  const histKey = () => (item.source === 'tmdb' ? historyKey : `animex-${anilistId ?? malId()}`);
  const seasons = () => st.detail?.seasons ?? [];
  const nextSeason = (): AniListSeason | undefined => {
    const list = seasons();
    if (list.length <= 1) return undefined;
    const index = list.findIndex((x) => x.isCurrent);
    return index >= 0 && index < list.length - 1 ? list[index + 1] : undefined;
  };
  const activeEpisode = () => st.episodes.find((e) => e.number === st.selectedEpisode);
  const activeEpisodeTitle = () => {
    if (stores.hideSpoilers) return `Episode ${st.selectedEpisode}`;
    const t = activeEpisode()?.title;
    return t ? t : `Episode ${st.selectedEpisode}`;
  };
  const titleFor = (japanese: boolean) => {
    if (japanese) {
      const native = st.detail?.titleNative ?? '';
      if (native) return native;
    }
    const english = st.detail?.titleEnglish ?? '';
    return english ? english : item.title;
  };
  const displayTitle = titleFor(stores.titleJapanese);
  const currentUserName = () => (auth.currentUser === owner.current ? owner.current : '');
  const currentServer = () =>
    st.serverIndex >= 0 && st.serverIndex < st.servers.length ? st.servers[st.serverIndex] : undefined;
  const nextUpInfo = () =>
    nextUp({
      isFilm: st.isFilm,
      selectedEpisode: st.selectedEpisode,
      episodeCount: st.episodes.length,
      hasNextSeason: nextSeason() != null,
    });

  const playerUrl = () => {
    if (st.offlineBlobUrl) return st.offlineBlobUrl;
    if (!st.ready || !st.servers.length) return '';
    let current: AnimeServerOption | undefined;
    if (st.serverIndex >= 0 && st.serverIndex < st.servers.length && st.servers[st.serverIndex]!.available) {
      current = st.servers[st.serverIndex];
    } else {
      current = st.servers.find((x) => x.available);
    }
    if (!current) return '';
    return serverUrlFor(current, st.playerEpisode, st.audio, st.startSeconds);
  };

  const filmFor = (detail?: AniListDetail | null) => {
    if (mediaIsMovie(item)) return true;
    if (!detail) return false;
    if (detail.format === 'MOVIE') return true;
    const eps = detail.episodeCount ?? item.episodeCount ?? 0;
    return eps === 1 && (detail.duration ?? 0) >= 60;
  };

  const makeServers = (o: { mappedAnilistId?: number; mappedMalId?: number } = {}) =>
    buildServers({
      anilistId: anilistId ?? o.mappedAnilistId ?? st.mappedAnilistId,
      malId: o.mappedMalId ?? malId(),
      tmdbId: st.mappedTmdbId,
      episodeSlots: st.episodeSlots,
      isMovie: st.isFilm,
    });

  const makeEpisodes = (detail?: AniListDetail | null, aniZipEpisodes?: Map<number, Record<string, unknown>>) =>
    buildEpisodeList({ detail, fallbackEpisodeCount: item.episodeCount, aniZipEpisodes });

  // --- actions ---
  const checkOfflinePlayback = async () => {
    // Snapshot synchronously: after the await below, the old episode's
    // still-mounted <video> can repopulate st.playbackPosition during an
    // episode switch, and the new episode must not inherit its timestamp.
    const livePositionAtEntry = st.playbackPosition;
    const animeId = item.anilistId ?? item.tmdbId;
    offlineMedia.init();
    let offlineItem = offlineMedia.getItem(OfflineIds.animeEpisodeId(animeId, st.playerEpisode));
    if (!offlineItem && item.tmdbId > 0)
      offlineItem = offlineMedia.getItem(OfflineIds.animeEpisodeId(item.tmdbId, st.playerEpisode));
    if (offlineItem && offlineItem.status === 'completed') {
      const url = await offlineMedia.getPlayableUrl(offlineItem);
      if (!st.mounted) {
        offlineMedia.revokeBlobUrl(url);
        return;
      }
      if (url) {
        st.offlineErrorRetried = false;
        const prev = st.offlineBlobUrl;
        const savedOfflinePos =
          offlineItem.lastPositionSeconds != null && offlineItem.lastPositionSeconds > 0
            ? offlineItem.lastPositionSeconds
            : undefined;
        setState(() => {
          st.offlineBlobUrl = url;
          // Mirror the cinema retry: seek to the live position, not the
          // mount-time start (st.startSeconds never advances on its own).
          // Use the entry snapshot: the old episode's <video> can repopulate
          // st.playbackPosition during the await on an episode switch.
          if (livePositionAtEntry != null) {
            st.startSeconds = Math.round(livePositionAtEntry);
          } else if (st.startSeconds == null && savedOfflinePos != null) {
            st.startSeconds = savedOfflinePos;
          }
        });
        // Release the previous claim (identical deduped URL included).
        if (prev) offlineMedia.revokeBlobUrl(prev);
        return;
      }
    }
    if (st.offlineBlobUrl) {
      const prev = st.offlineBlobUrl;
      setState(() => (st.offlineBlobUrl = undefined));
      offlineMedia.revokeBlobUrl(prev);
    }
  };

  const fetchSkips = async () => {
    const mal = malId();
    const episode = st.selectedEpisode;
    if (mal <= 0) return;
    const times = await fetchSkipTimes(mal, episode);
    if (!st.mounted || st.selectedEpisode !== episode) return;
    setState(() => (st.skipTimes = times ?? undefined));
  };

  const recordHistory = (episode: number) => {
    if (item.source === 'tmdb') return;
    AnimexStores.recordWatch({
      key: histKey(),
      anilistId,
      malId: malId(),
      title: item.title,
      coverUrl: mediaPosterUrl(item),
      episode,
      totalEpisodes: st.detail?.episodeCount ?? item.episodeCount ?? 0,
    });
  };

  const saveWatchProgress = (o: { episode?: number; positionSeconds?: number } = {}) => {
    const userName = currentUserName();
    if (!userName || (!st.hasUnsavedProgress && o.episode == null)) return;
    st.hasUnsavedProgress = false;
    const ep = o.episode ?? st.selectedEpisode;
    const pos = o.positionSeconds ?? st.lastKnownPosition;
    const duration = st.playbackDuration != null ? Math.round(st.playbackDuration) : undefined;
    const effectiveTmdbId =
      (st.accountProgress?.tmdbId ?? 0) > 0 ? st.accountProgress!.tmdbId : item.tmdbId > 0 ? item.tmdbId : (anilistId ?? 0);
    if (effectiveTmdbId <= 0) return;
    const mediaItem = animeItem({
      tmdbId: effectiveTmdbId,
      title: item.title,
      mediaType: item.mediaType || 'tv',
      posterPath: item.posterPath || mediaPosterUrl(item),
      backdropPath: item.backdropPath,
      year: item.year,
      status: watchingStatusFor(userName),
      userName,
      source: item.source || 'jikan',
      anilistId: anilistId ?? st.accountProgress?.anilistId,
      synopsis: item.synopsis,
      episodeCount: item.episodeCount ?? st.detail?.episodeCount,
      airingStatus: item.airingStatus,
      format: item.format,
      studio: item.studio,
      genres: item.genres,
    });
    const isMovie = mediaIsMovie(mediaItem);
    const total = mediaItem.episodeCount;
    const hitsFinale = !isMovie && total != null && total > 1 && ep >= total;
    const status = hitsFinale ? watchedStatusFor(userName) : watchingStatusFor(userName);
    const season = resolveProgressSeason({ isMovie, title: mediaItem.title, episode: ep, episodeSlots: st.episodeSlots });
    st.progressSave = st.progressSave.then(() =>
      updateProgress(mediaItem, userName, {
        season,
        episode: isMovie ? undefined : ep,
        timestamp: pos != null ? Math.round(pos) : undefined,
        durationSeconds: duration,
        status,
      }).catch((e) => Logger.e('AnimeX: progress save failed', e)),
    );
  };

  const scheduleProgressSave = () => {
    if (st.progressThrottler != null) return;
    st.progressThrottler = window.setTimeout(() => {
      st.progressThrottler = undefined;
      if (st.mounted && st.ready) saveWatchProgress();
    }, 15000);
  };
  const cancelThrottle = () => {
    window.clearTimeout(st.progressThrottler);
    st.progressThrottler = undefined;
  };

  const onPlayerProgress = (p: VideasyProgress) => {
    if (!st.mounted || !st.ready) return;
    if (p.episode != null && p.episode !== st.selectedEpisode) return;
    st.playbackPosition = p.positionSeconds;
    st.lastKnownPosition = p.positionSeconds;
    st.playbackDuration = p.durationSeconds;
    st.hasUnsavedProgress = true;
    playerWatchRef.current = p.positionSeconds;
    if (p.positionSeconds > 0) setSlowStart(false);
    const left =
      p.durationSeconds > 0 && p.positionSeconds > 0
        ? Math.ceil(p.durationSeconds - p.positionSeconds)
        : 0;
    setUpNextLeft(left > 0 && left <= 20 ? left : 0);
    scheduleProgressSave();
  };

  const availableServerIndices = (): number[] =>
    st.servers.map((x, i) => (x.available ? i : -1)).filter((i) => i >= 0);

  const currentFailoverState = (): FailoverState<number> => ({
    ...createFailoverState(availableServerIndices(), st.serverIndex),
    failed: new Set(st.failedServerIndices),
    showingError: st.showErrorCard,
  });

  const syncFailedIndices = (next: FailoverState<number>) => {
    st.failedServerIndices.clear();
    for (const idx of next.failed) st.failedServerIndices.add(idx);
  };

  type ProbeOutcome = { kind: 'ok'; body: string } | { kind: 'http-error' } | { kind: 'network-error' };

  const fetchProbeOutcome = async (url: string): Promise<ProbeOutcome> => {
    const get = async (u: string, ms: number): Promise<ProbeOutcome> => {
      const headers: Record<string, string> = {};
      if (u.startsWith(PROBE_PROXY_URL)) {
        const token = await getIdTokenBounded(firebaseAuth.currentUser, Math.min(3000, ms));
        if (token) headers.Authorization = `Bearer ${token}`;
      }
      const resp = await fetchBounded(u, { headers }, ms);
      if (resp.status !== 200) return { kind: 'http-error' };
      return { kind: 'ok', body: await resp.text() };
    };
    try {
      return await get(url, 14000);
    } catch {
      try {
        return await get(`${PROBE_PROXY_URL}?url=${encodeURIComponent(url)}`, 12000);
      } catch (e) {
        Logger.e(`AnimeX: server probe proxy fallback failed for ${url}`, e);
      }
      return { kind: 'network-error' };
    }
  };

  const persistServer = (index: number) => {
    if (index < 0 || index >= st.servers.length) return;
    PlayerMemoryService.save(memoryKey(), { server: st.servers[index]!.name });
  };

  const handleContentError = (reason: FailoverReason = 'content-error') => {
    if (!st.mounted) return;
    // Offline blob URLs can be evicted by the registry cap while playing.
    // Re-resolve once (fresh URL) before treating it as a content failure.
    if (st.offlineBlobUrl && !st.offlineErrorRetried) {
      st.offlineErrorRetried = true;
      void checkOfflinePlayback();
      return;
    }
    const { state } = stepFailover(currentFailoverState(), { type: 'failed', reason });
    syncFailedIndices(state);
    setState(() => (st.showErrorCard = state.showingError));
  };

  const resumeStartForSwitch = () =>
    st.playbackPosition != null
      ? Math.round(st.playbackPosition)
      : currentServer()?.supportsResume && st.playerEpisode === st.selectedEpisode
        ? st.startSeconds
        : undefined;

  const handleRetry = async () => {
    const { state } = stepFailover(currentFailoverState(), { type: 'retry' });
    syncFailedIndices(state);
    setSlowStart(false);
    setState(() => {
      st.showErrorCard = false;
      st.retrySeq += 1;
      st.serverIndex = state.current ?? st.serverIndex;
      st.startSeconds = st.playbackPosition != null ? Math.round(st.playbackPosition) : st.startSeconds;
    });
    await probeCurrentServer();
  };

  const handleTryAnotherServer = () => {
    if (!st.mounted) return;
    const { state, action } = stepFailover(currentFailoverState(), { type: 'try-another' });
    if (action.type === 'switch') {
      const nextStart = resumeStartForSwitch();
      syncFailedIndices(state);
      setState(() => {
        st.serverIndex = action.provider;
        st.startSeconds = nextStart;
        st.playbackPosition = undefined;
        st.playerEpisode = st.selectedEpisode;
        st.showErrorCard = false;
      });
      persistServer(action.provider);
      void probeCurrentServer();
    } else if (action.type === 'retry') {
      void handleRetry();
    }
  };

  const probeCurrentServer = async () => {
    const url = playerUrl();
    if (!url || url.startsWith('blob:') || isAnimeXProxyPlayerUrl(url)) return;
    const seq = ++st.probeSeq;
    try {
      const outcome = await fetchProbeOutcome(url);
      if (!st.mounted || seq !== st.probeSeq || url !== playerUrl()) return;
      if (outcome.kind === 'http-error') {
        handleContentError('http-error');
      } else if (outcome.kind === 'ok' && isProviderErrorPage(outcome.body)) {
        handleContentError('probe-error-page');
      }
    } catch {
      // Network errors are ambiguous; leave the iframe up.
    }
  };

  const selectServer = (index: number) => {
    if (!st.ready) return;
    const { state } = stepFailover(currentFailoverState(), { type: 'user-picked', provider: index });
    const nextStart = resumeStartForSwitch();
    syncFailedIndices(state);
    setState(() => {
      st.serverIndex = index;
      st.startSeconds = nextStart;
      st.playbackPosition = undefined;
      st.playerEpisode = st.selectedEpisode;
      st.showErrorCard = false;
    });
    persistServer(index);
    void probeCurrentServer();
  };

  const setAudio = (a: string) => {
    if (!st.ready || (a !== 'sub' && a !== 'dub') || a === st.audio) return;
    setState(() => {
      st.audio = a;
      st.startSeconds =
        st.playbackPosition != null
          ? Math.round(st.playbackPosition)
          : st.playerEpisode === st.selectedEpisode
            ? st.startSeconds
            : undefined;
      st.playbackPosition = undefined;
      st.playerEpisode = st.selectedEpisode;
    });
    PlayerMemoryService.save(memoryKey(), { audio: a });
    st.failedServerIndices.clear();
    st.showErrorCard = false;
    void probeCurrentServer();
  };

  const resetForNewEpisode = () => {
    st.failedServerIndices.clear();
    st.showErrorCard = false;
    st.skipTimes = undefined;
    st.startSeconds = undefined;
    st.playbackPosition = undefined;
    st.lastKnownPosition = undefined;
    st.playbackDuration = undefined;
    cancelThrottle();
    void checkOfflinePlayback();
  };

  const selectEpisode = (episode: number) => {
    st.episodeChosen = true;
    if (st.selectedEpisode === episode) return;
    setState(() => {
      st.selectedEpisode = episode;
      st.playerEpisode = episode;
    });
    resetForNewEpisode();
    recordHistory(episode);
    if (st.ready) saveWatchProgress({ episode, positionSeconds: 0 });
    void fetchSkips();
    void probeCurrentServer();
    // The player scrolls away on a phone; choosing an episode has to bring it
    // back, or she is listening to a screen she cannot see.
    scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const stepEpisode = (delta: number) => {
    const next = clamp(st.selectedEpisode + delta, 1, st.episodes.length);
    if (next !== st.selectedEpisode) selectEpisode(next);
  };

  const onPlayerEpisodeChanged = (tmdbSeason: number, tmdbEpisode: number) => {
    if (!st.mounted || !st.episodes.length) return;
    if (currentServer()?.name !== 'CineSrc') return;
    const mapped = mapPlayerEpisodeToMal({
      tmdbSeason,
      tmdbEpisode,
      episodeSlots: st.episodeSlots,
      episodeCount: st.episodes.length,
    });
    if (mapped == null || mapped === st.selectedEpisode) return;
    setState(() => (st.selectedEpisode = mapped));
    const loadedStart = st.startSeconds;
    resetForNewEpisode();
    st.startSeconds = loadedStart;
    recordHistory(mapped);
    saveWatchProgress({ episode: mapped, positionSeconds: 0 });
    void fetchSkips();
  };

  const openSeason = (season: AniListSeason) => {
    if (season.isCurrent) return;
    ctl.current.openWatch(seasonItem(season));
  };

  const openEpisodeInfo = (ep: AniListEpisode) => {
    if (!st.ready) return;
    showEpisodeInfoSheet({
      episode: ep,
      animeTitle: displayTitle,
      fallbackPoster: mediaPosterUrl(item),
      isPlaying: ep.number === st.selectedEpisode,
      hideSpoilers: AnimexStores.hideSpoilers && ep.number >= st.selectedEpisode,
      onPlay: () => selectEpisode(ep.number),
    });
  };

  const showEpisodes = () => {
    const wasFullscreen = isPlayerFullscreenActive();
    exitPlayerFullscreen();
    window.setTimeout(
      () => {
        const target = episodesRef.current;
        const scroller = scrollRef.current;
        if (!target || !scroller) return;
        const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
        scroller.scrollTo({ top, behavior: 'smooth' });
      },
      wasFullscreen ? 350 : 0,
    );
  };

  const startAnimeWatchParty = async () => {
    const mal = malId();
    if (mal <= 0) return;
    await startWatchParty(
      {
        tmdbId: mal,
        malId: mal,
        mediaType: st.isFilm ? 'movie' : 'tv',
        isAnime: true,
        season: 1,
        episode: st.isFilm ? 1 : st.selectedEpisode,
        episodeCount: st.episodes.length ? st.episodes.length : undefined,
        title: displayTitle,
        posterPath: item.posterPath,
      },
      openRoom,
    );
  };

  // --- loading ---
  const searchTmdbFallback = async (detail?: AniListDetail | null): Promise<number | undefined> => {
    const candidates = [...(detail ? [detail.titleEnglish, detail.titleRomaji, detail.titleNative] : []), item.title];
    const isFilm = filmFor(detail);
    const seen = new Set<string>();
    for (const candidate of candidates) {
      const q = candidate.trim();
      if (!q || seen.has(q)) continue;
      seen.add(q);
      let results: MediaItem[];
      try {
        results = (await searchMulti(q)).results;
      } catch {
        return undefined;
      }
      if (!results.length) continue;
      const hit = pickTmdbFallbackId({ results, title: q, year: item.year, isMovie: isFilm });
      if (hit != null) return hit;
    }
    return undefined;
  };

  const load = async () => {
    if (item.source === 'tmdb') {
      const data = await fetchMediaDetails(item.tmdbId, item.mediaType);
      if (!st.mounted) return;
      const mapped = mapTmdbAnimeDetails(item, data ?? {});
      st.mappedTmdbId = item.tmdbId;
      st.episodeSlots = mapped.slots;
      st.isFilm = mediaIsMovie(item);
      setState(() => {
        st.detail = mapped.detail;
        st.episodes = makeEpisodes(mapped.detail);
        st.servers = makeServers();
        st.serverIndex = defaultServerIndex(st.servers, st.rememberedServer);
      });
      return;
    }
    const mal = malId();
    if (mal <= 0 && anilistId == null) return;
    const detail = await fetchDetailsWithFallback({ anilistId, malId: mal });
    let mappedAnilistId: number | undefined;
    let mappedTmdbId: number | undefined;
    const mappingsMalId = resolveMappingsMalId(detail?.malId, malId());
    let episodeSlots: EpisodeSlots = new Map();
    let aniZipEpisodes = new Map<number, Record<string, unknown>>();
    const toId = (raw: unknown) => {
      if (typeof raw === 'number' && raw > 0) return Math.trunc(raw);
      if (typeof raw === 'string' && raw) {
        const parsed = Number.parseInt(raw, 10);
        if (parsed > 0) return parsed;
      }
      return undefined;
    };
    try {
      let mappings = mappingsMalId > 0 ? await fetchAniZipMappings({ malId: mappingsMalId }) : null;
      mappings ??= await fetchAniZipMappings({ anilistId: anilistId ?? detail?.id ?? 0 });
      const mapped = mappings?.mappings as Record<string, unknown> | undefined;
      mappedAnilistId = toId(mapped?.anilist_id);
      mappedTmdbId = toId(mapped?.themoviedb_id);
      const rawEpisodes = mappings?.episodes as Record<string, unknown> | undefined;
      if (rawEpisodes && Object.keys(rawEpisodes).length) {
        const parsedMap = new Map<number, Record<string, unknown>>();
        const parsedSlots: EpisodeSlots = new Map();
        for (const [key, value] of Object.entries(rawEpisodes)) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
          const n = Number.parseInt(key, 10);
          if (Number.isNaN(n)) continue;
          const v = value as Record<string, unknown>;
          parsedMap.set(n, v);
          const season = typeof v.seasonNumber === 'number' ? Math.trunc(v.seasonNumber) : undefined;
          const episodeNo = typeof v.episodeNumber === 'number' ? Math.trunc(v.episodeNumber) : undefined;
          if (season != null && season > 0 && episodeNo != null && episodeNo > 0)
            parsedSlots.set(n, { season, episode: episodeNo });
        }
        aniZipEpisodes = parsedMap;
        episodeSlots = parsedSlots;
      }
    } catch (e) {
      Logger.e(`AnimeX: aniZip mappings fetch failed for ${detail?.titleEnglish}`, e);
    }
    mappedTmdbId ??= await searchTmdbFallback(detail);
    st.mappedAnilistId = mappedAnilistId;
    st.mappedTmdbId = mappedTmdbId;
    st.episodeSlots = episodeSlots;
    st.isFilm = filmFor(detail);
    if (!st.mounted) return;
    const nextServers = makeServers({ mappedAnilistId, mappedMalId: mappingsMalId });
    setState(() => {
      st.detail = detail;
      st.episodes = makeEpisodes(detail, aniZipEpisodes);
      st.servers = nextServers;
      st.serverIndex = defaultServerIndex(nextServers, st.rememberedServer);
    });
  };

  const restoreMemory = async () => {
    const memory = PlayerMemoryService.load(memoryKey());
    let saved: MediaItem | null | undefined;
    if (currentUserName()) {
      saved = await getSavedProgress(item.tmdbId, owner.current, { source: item.source, mediaType: item.mediaType });
      saved ??= ctl.current.savedAnime(item);
    }
    if (!st.mounted || (auth.currentUser != null && !currentUserName())) return;
    st.accountProgress = saved;
    if (!st.episodeChosen) {
      const resume = resolveResume({
        item,
        saved,
        local: AnimexStores.findHistory(histKey()),
        requestedEpisode: ctl.current.watchEpisode,
      });
      st.selectedEpisode = resume.episode;
      st.playerEpisode = resume.episode;
      st.startSeconds = resume.seconds;
      st.hasUnsavedProgress = false;
      st.lastKnownPosition = resume.seconds;
      st.playbackPosition = undefined;
      st.playbackDuration = (saved ?? item).durationSeconds;
    }
    const audio = memory.audio ?? '';
    if ((audio === 'sub' || audio === 'dub') && audio !== st.audio) setState(() => (st.audio = audio));
    if (memory.server) {
      const normalized = normalizeServerName(memory.server);
      st.rememberedServer = normalized;
      const index = st.servers.findIndex((x) => x.available && x.name === normalized);
      if (index !== -1 && index !== st.serverIndex && st.mounted) setState(() => (st.serverIndex = index));
    }
  };

  const initialize = async () => {
    try {
      await Promise.all([load(), restoreMemory()]);
    } catch (e) {
      Logger.e('AnimeX: watch initialization failed', e);
    }
    if (!st.mounted) return;
    await checkOfflinePlayback();
    if (st.episodes.length) {
      const knownCount = st.detail?.episodeCount ?? item.episodeCount;
      const episode = knownCount != null && knownCount > 0 ? clamp(st.selectedEpisode, 1, knownCount) : st.selectedEpisode;
      if (episode > st.episodes.length) {
        const extra: AniListEpisode[] = [];
        for (let n = st.episodes.length + 1; n <= episode; n++) extra.push({ number: n });
        st.episodes = [...st.episodes, ...extra];
      }
      if (episode !== st.selectedEpisode) {
        st.startSeconds = undefined;
        st.playbackPosition = undefined;
      }
      st.selectedEpisode = episode;
      st.playerEpisode = episode;
    }
    setState(() => (st.ready = true));
    void fetchSkips();
    recordHistory(st.selectedEpisode);
    void probeCurrentServer();
  };

  const latest = useRef({ saveWatchProgress, cancelThrottle });
  latest.current = { saveWatchProgress, cancelThrottle };

  useEffect(() => {
    st.mounted = true;
    st.servers = makeServers();
    st.serverIndex = defaultServerIndex(st.servers);
    st.episodes = makeEpisodes(null);
    bump();
    void initialize();
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        latest.current.cancelThrottle();
        if (st.ready) latest.current.saveWatchProgress();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      latest.current.cancelThrottle();
      if (st.ready) latest.current.saveWatchProgress();
      st.mounted = false;
      offlineMedia.revokeBlobUrl(st.offlineBlobUrl);
      st.offlineBlobUrl = undefined;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- layout ---
  const isDesktop = width >= 1200;
  const isCompactPage = width < 700;
  const phone = width < 600;
  // Reserve room for the title, servers, recovery strip and prefs: a desktop
  // player that eats the whole fold hides prev/next, which is the binge controls.
  const maxPlayerHeight = clamp(height - (width < 700 ? 280 : 350), 240, PLAYER_MAX_HEIGHT);
  if (!isPlayerFullscreenActive() || st.lastWindowedMaxPlayerHeight == null) st.lastWindowedMaxPlayerHeight = maxPlayerHeight;
  const contentWidth = clamp(width - 48, 0, WATCH_PAGE_MAX_WIDTH);
  const sidebarHeight = clamp(((contentWidth - 20 - 380) * 9) / 16, 0, maxPlayerHeight);
  const animeId = item.anilistId ?? item.tmdbId;
  const fallbackPoster = mediaPosterUrl(item);
  const detail = st.detail;
  const canWatchTogether = auth.isCoupleUser;

  const episodesProps = {
    episodes: st.episodes,
    selectedEpisode: st.selectedEpisode,
    airing: (st.detail?.airingStatus ?? '').toUpperCase() === 'RELEASING' || (st.detail?.nextAiringAt ?? 0) > 0,
    animeTitle: displayTitle,
    animeId,
    fallbackPoster,
    onSelectEpisode: selectEpisode,
    onShowInfo: openEpisodeInfo,
    isBroken: st.showErrorCard || (AgentMode.isActive.value && new URLSearchParams(window.location.search).get('playerError') === '1'),
    seasons: seasons(),
    onSelectSeason: openSeason,
    nextSeason: nextSeason(),
  };

  const url = playerUrl();
  const next = nextUpInfo();

  // The recovery card is normally driven by a real failed probe. Agent sessions
  // can ask for it with &playerError=1 so a proof shot is reproducible.
  const agentParams = AgentMode.isActive.value ? new URLSearchParams(window.location.search) : null;
  const forceContentError = agentParams?.get('playerError') === '1';
  const contentError = st.showErrorCard || forceContentError;
  // Proof shots of the end-of-episode card need a timeline already near the end.
  // Applied after mount so it never influences which episode opens.
  const agentStartAt = Number(agentParams?.get('startAt') ?? '') || 0;

  // One failure, one card. A dead probe and a source that never starts used to
  // say different things; they are the same problem to her.
  const errorCard = (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        padding: '0 24px',
        boxSizing: 'border-box',
        background: '#08070D',
        textAlign: 'center',
      }}
    >
      <Icon name="warning_amber" size={28} color={T.textSecondary} />
      <div style={dmSansStyle({ size: 15.5, color: T.textPrimary, weight: 700 })}>This episode isn't playing</div>
      <div style={{ ...dmSansStyle({ size: 12.5, color: T.textSecondary, height: 1.45 }), maxWidth: 300 }}>
        No server answered just now.
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', marginTop: 6 }}>
        <AnimeXPrimaryButton label="Try another server" icon="swap_horiz" onClick={handleTryAnotherServer} />
        {next && !next.isSeason && (
          <button
            type="button"
            className="bare-button"
            onClick={() => stepEpisode(1)}
            style={{
              minHeight: 40,
              padding: '0 14px',
              borderRadius: 999,
              border: `1px solid ${T.borderStrong}`,
              background: white(0.08),
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Icon name="skip_next" size={15} color={T.textPrimary} />
            <span style={dmSansStyle({ size: 12, color: T.textPrimary, weight: 700 })}>
              Skip to Episode {st.selectedEpisode + 1}
            </span>
          </button>
        )}
      </div>
    </div>
  );
  const player = !st.ready ? (
    <div style={{ position: 'relative', width: '100%', aspectRatio: '16 / 9' }}>
      {TmdbImages.backdropOf(item.backdropPath, true) && (
        <img
          src={TmdbImages.backdropOf(item.backdropPath, true)}
          alt=""
          decoding="async"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: 0.3 }}
        />
      )}
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <CircularProgress size={36} strokeWidth={4} color={T.accent} />
      </div>
    </div>
  ) : contentError || !url ? (
    <div
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: '16 / 9',
        borderRadius: phone ? 0 : T.radiusLg,
        overflow: 'hidden',
        border: phone ? 'none' : `1px solid ${T.border}`,
      }}
    >
      {errorCard}
    </div>
  ) : (
    <AnimeXPlayerFrame
      key={`player-${url}-${st.retrySeq}`}
      url={url}
      title={`${displayTitle} · Episode ${st.selectedEpisode}`}
      onContentError={handleContentError}
      onProgress={onPlayerProgress}
      seekSeconds={st.offlineBlobUrl ? st.startSeconds : undefined}
      skipTimes={stores.skipIntro ? st.skipTimes : null}
      nextToken={next?.token}
      nextIsSeason={next?.isSeason ?? false}
      autoAdvance={stores.autoNext}
      onAutoNextChanged={(v) => AnimexStores.setAutoNext(v)}
      onNextEpisode={() => {
        if (st.selectedEpisode < st.episodes.length) stepEpisode(1);
        else {
          const ns = nextSeason();
          if (ns) openSeason(ns);
        }
      }}
      onAudioChanged={setAudio}
      onShowEpisodes={showEpisodes}
      onPlayerEpisodeChanged={onPlayerEpisodeChanged}
    />
  );

  // A source that never starts must not be a silent dead end: after 9s with no
  // playback, say so and offer the two ways out. The clock is measured against
  // a mount time, so re-renders and server switches cannot reset it.
  const reportsProgress = Boolean(st.offlineBlobUrl) || Boolean(currentServer()?.supportsResume);
  playerWatchRef.current = st.playbackPosition ?? 0;
  useEffect(() => {
    setSlowStart(false);
    if (!st.ready || !url || !reportsProgress) return;
    // Visible-only elapsed: hiding the tab pauses playback, so hidden time
    // must not count toward the 9s budget (hide at +5s, return at +65s must
    // not instantly report slow-start).
    let accumulated = 0;
    let segmentStart: number | null = null;
    let timer = 0;
    const stopWatching = () => {
      window.clearInterval(timer);
      timer = 0;
    };
    // Returns true once the watch is over (playing, or slow-start reported).
    const checkProgress = (): boolean => {
      if (playerWatchRef.current > 0) {
        stopWatching();
        setSlowStart(false);
        return true;
      }
      segmentStart ??= Date.now();
      if (accumulated + (Date.now() - segmentStart) >= 9000) {
        stopWatching();
        setSlowStart(true);
        return true;
      }
      return false;
    };
    const startWatching = () => {
      if (timer || document.hidden) return;
      timer = window.setInterval(checkProgress, 1000);
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (segmentStart != null) {
          accumulated += Date.now() - segmentStart;
          segmentStart = null;
        }
        stopWatching();
      } else if (!checkProgress()) startWatching();
    };
    startWatching();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopWatching();
      document.removeEventListener('visibilitychange', onVisibility);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st.selectedEpisode, st.serverIndex, st.audio, url, reportsProgress, Boolean(st.ready)]);
  // The last stretch of an episode is the one moment a binge needs a control on
  // the video itself. Driven by the real timeline, never by a decorative timer.
  const [upNextDismissed, setUpNextDismissed] = useState(false);
  useEffect(() => {
    setUpNextDismissed(false);
    setUpNextLeft(0);
  }, [st.selectedEpisode]);
  const playedSeconds = st.playbackPosition ?? 0;
  const totalSeconds = st.playbackDuration ?? 0;
  const computedLeft = totalSeconds > 0 && playedSeconds > 0 ? Math.ceil(totalSeconds - playedSeconds) : 0;
  const secondsLeft = upNextLeft > 0 ? upNextLeft : computedLeft;
  const nextEpisode = st.episodes.find((e) => e.number === st.selectedEpisode + 1);
  const showUpNext =
    Boolean(next) &&
    !st.showErrorCard &&
    !contentError &&
    !upNextDismissed &&
    secondsLeft > 0 &&
    secondsLeft <= 20;
  useEffect(() => {
    if (!agentStartAt || !st.ready) return;
    const id = window.setTimeout(() => {
      setState(() => {
        st.playbackDuration = agentStartAt + 12;
        st.playbackPosition = agentStartAt;
      });
    }, 1500);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st.ready, agentStartAt]);
  // Real playback clears the message for good, including when it starts late.
  const playingNow = (st.playbackPosition ?? 0) > 0;
  useEffect(() => {
    if (playingNow) setSlowStart(false);
  }, [playingNow]);
  const upNextCard = (compact: boolean) => {
    if (!showUpNext || !next) return null;
    const btnSize = compact ? 44 : 48;
    return (
      <div
        style={
          compact
            ? {
                margin: '8px 16px 0',
                padding: 8,
                borderRadius: T.radiusCard,
                background: T.surfaceRaised,
                border: `1px solid ${T.borderStrong}`,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }
            : {
                position: 'absolute',
                left: 14,
                right: 14,
                bottom: 112,
                padding: 8,
                boxSizing: 'border-box',
                borderRadius: T.radiusCard,
                background: 'rgba(8,7,13,0.94)',
                border: `1px solid ${T.borderStrong}`,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }
        }
      >
        {nextEpisode?.thumbnail && (
          <div
            style={{
              width: compact ? 84 : 104,
              aspectRatio: '16 / 9',
              flexShrink: 0,
              borderRadius: 8,
              overflow: 'hidden',
              ...(compact ? {} : { background: T.surfaceRaised }),
            }}
          >
            <img src={nextEpisode.thumbnail} alt="" loading="lazy" decoding="async" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          </div>
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={dmSansStyle({ size: 12, color: T.textPrimary, weight: 700, ...(compact ? {} : { letterSpacing: 0.3 }) })}>
            Up next · in {secondsLeft}s
          </div>
          <div style={{ ...dmSansStyle({ size: 13, color: T.textPrimary, weight: 700 }), ...oneLine }}>
            {next.isSeason ? 'Next season' : `Episode ${st.selectedEpisode + 1}`}
            {!compact && !next.isSeason && nextEpisode?.duration ? (
              <span style={dmSansStyle({ size: 12, color: T.textSecondary, weight: 600 })}>
                {` · ${nextEpisode.duration} min`}
              </span>
            ) : null}
          </div>
          {!compact && !next.isSeason && nextEpisode?.title && !stores.hideSpoilers && (
            <div
              style={{
                ...dmSansStyle({ size: 11.5, color: T.textSecondary, weight: 600 }),
                display: '-webkit-box',
                WebkitLineClamp: 2,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              }}
            >
              {nextEpisode.title}
            </div>
          )}
        </div>
        <button
          type="button"
          className="bare-button"
          onClick={() => (next.isSeason ? openSeason(nextSeason()!) : stepEpisode(1))}
          style={{
            minHeight: btnSize,
            flexShrink: 0,
            padding: compact ? '0 14px' : '0 16px',
            borderRadius: 999,
            background: T.accent,
            border: 'none',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <Icon name="play_arrow" size={15} color="#FFFFFF" />
          <span style={dmSansStyle({ size: 12.5, color: '#FFFFFF', weight: 700 })}>Watch now</span>
        </button>
        <button
          type="button"
          className="bare-button"
          aria-label="Cancel auto next"
          onClick={() => {
            setUpNextDismissed(true);
            AnimexStores.setAutoNext(false);
          }}
          style={{
            width: btnSize,
            height: btnSize,
            flexShrink: 0,
            borderRadius: 999,
            border: `1px solid ${T.borderStrong}`,
            background: white(0.06),
            display: 'grid',
            placeItems: 'center',
          }}
        >
          <Icon name="close" size={18} color={T.textPrimary} />
        </button>
      </div>
    );
  };

  // A centered box capped at maxHeight that keeps 16:9 (ConstrainedBox around AspectRatio).
  const playerBox = (
    <div style={{ display: 'flex', justifyContent: 'center' }}>
      <div
        style={{
          width: '100%',
          position: 'relative',
          // A phone is a theatre: the video runs edge to edge (no 24px gutters).
          maxWidth: phone ? undefined : (st.lastWindowedMaxPlayerHeight * 16) / 9,
        }}
      >
        {player}
        {slowStart && !contentError && <div style={{ position: 'absolute', inset: 0 }}>{errorCard}</div>}
        {!phone && upNextCard(false)}
      </div>
    </div>
  );

  const ep = activeEpisode();

  const failedNote = (() => {
    if (contentError || slowStart || !st.failedServerIndices.size) return '';
    const failed = [...st.failedServerIndices].filter((i) => i >= 0 && i < st.servers.length).map((i) => st.servers[i]!.name);
    if (!failed.length) return '';
    const names = failed.join(', ');
    const current = currentServer()?.name;
    return current == null
      ? `${names} didn't load for this episode.`
      : `${names} didn't load for this episode, so we switched to ${current}.`;
  })();

  const isLastEpisode = st.selectedEpisode >= st.episodes.length;
  const ns = nextSeason();
  const hasNextSeason = isLastEpisode && ns != null;


  // Source and the two playback switches used to sit under the player as three
  // more chips. They are settings, not steps, so they live behind one button.
  const showControlsSheet = () => {
    void showModalBottomSheet<void>((close) => (
      <PlaybackControlsSheet
        servers={st.servers}
        serverIndex={st.serverIndex}
        failedServerIndices={st.failedServerIndices}
        onSelectServer={(i) => {
          close(null);
          selectServer(i);
        }}
        onRetry={() => {
          close(null);
          void handleRetry();
        }}
      />
    ));
  };

  // Phone: player pinned while the episode list scrolls under it, then one
  // compact band of controls. The old layout stacked six bands (heading, meta,
  // server wall, audio, toggles, prev/next) before a single episode.
  const playerColumn = phone ? (
    <div>
      <div style={{ position: 'sticky', top: 0, zIndex: 20, background: T.bg }}>{playerBox}</div>
      {upNextCard(true)}
      <div style={{ padding: '10px 16px 0' }}>
        {st.ready && (
          <>
            <div style={{ ...dmSansStyle({ size: 17, color: T.textPrimary, weight: 700, height: 1.25 }), ...oneLine }}>
              {activeEpisodeTitle()}
            </div>
            <div style={{ height: 3 }} />
            <div style={{ ...dmSansStyle({ size: 12, color: T.textSecondary }), ...oneLine }}>
              {[
                ep?.duration != null && ep.duration > 0 ? `${ep.duration} min` : '',
                ep?.airedAt ? `Aired ${ymd(ep.airedAt)}` : '',
                seasons().length > 1 ? seasons().find((x) => x.isCurrent)?.label ?? seasons().find((x) => x.isCurrent)?.title ?? '' : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </>
        )}
        <div style={{ height: 10 }} />
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            className="bare-button anx-step-btn"
            aria-label="Previous episode"
            disabled={st.selectedEpisode <= 1}
            onClick={() => stepEpisode(-1)}
            style={{
              ...episodeStepButtonStyle({ enabled: st.selectedEpisode > 1 }),
              flexShrink: 0,
              width: 44,
              height: 44,
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <Icon name="skip_previous" size={18} color={st.selectedEpisode > 1 ? T.textPrimary : T.textMuted} />
          </button>
          <EpisodeStepButton
            label={hasNextSeason ? 'Next season' : 'Next episode'}
            icon="skip_next"
            primary={!showUpNext && !contentError}
            enabled={!isLastEpisode || hasNextSeason}
            onTap={hasNextSeason ? () => openSeason(ns!) : () => stepEpisode(1)}
            fill
          />
          <button
            type="button"
            className="bare-button"
            aria-label="Playback settings"
            onClick={showControlsSheet}
            style={{
              flexShrink: 0,
              width: 44,
              height: 44,
              boxSizing: 'border-box',
              borderRadius: T.radiusPill,
              background: white(0.05),
              border: `1px solid ${T.border}`,
              display: 'grid',
              placeItems: 'center',
            }}
          >
            <Icon name="tune" size={18} color={T.textPrimary} />
          </button>
        </div>
        {failedNote && (
          <>
            <div style={{ height: 8 }} />
            <div style={dmSansStyle({ size: 12, color: T.textSecondary, height: 1.4 })}>{failedNote}</div>
          </>
        )}
      </div>
    </div>
  ) : (
    <div>
      {playerBox}
      {st.ready && (
        <>
          <div style={{ height: isCompactPage ? 8 : 12 }} />
          <div style={dmSansStyle({ size: 18, color: T.textPrimary, weight: 700, height: 1.25 })}>{activeEpisodeTitle()}</div>
          <div style={{ height: 4 }} />
          <div style={{ display: 'flex', alignItems: 'center', whiteSpace: 'pre' }}>
            {ep?.duration != null && ep.duration > 0 && (
              <span style={dmSansStyle({ size: 12, color: T.textSecondary })}>{ep.duration} min</span>
            )}
            {ep?.airedAt && (
              <>
                <span style={dmSansStyle({ size: 11, color: T.textMuted })}>{'  •  '}</span>
                <span style={dmSansStyle({ size: 12, color: T.textSecondary })}>{ymd(ep.airedAt)}</span>
              </>
            )}
          </div>
        </>
      )}
      <div style={{ height: isCompactPage ? 8 : 10 }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <EpisodeStepButton label="Prev episode" enabled={st.selectedEpisode > 1} onTap={() => stepEpisode(-1)} />
        <EpisodeStepButton
          label={hasNextSeason ? 'Next season' : 'Next episode'}
          icon="skip_next"
          // While the end card offers "Watch now", this page-level twin steps
          // back so the same action is not two identical primary buttons.
          primary={!showUpNext && !contentError}
          enabled={!isLastEpisode || hasNextSeason}
          onTap={hasNextSeason ? () => openSeason(ns!) : () => stepEpisode(1)}
        />
        <div style={{ flex: 1, minWidth: 8 }} />
        <button
          type="button"
          className="bare-button"
          aria-label="Playback settings"
          onClick={showControlsSheet}
          style={{
            minHeight: 44,
            padding: '0 14px',
            boxSizing: 'border-box',
            borderRadius: T.radiusPill,
            background: white(0.05),
            border: `1px solid ${T.border}`,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
          }}
        >
          <Icon name="tune" size={16} color={T.textPrimary} />
          <span style={dmSansStyle({ size: 12.5, color: T.textPrimary, weight: 700 })}>
            Server · {currentServer()?.name ?? 'none'}
          </span>
        </button>
      </div>
      {failedNote && (
        <>
          <div style={{ height: 10 }} />
          <div style={dmSansStyle({ size: 12, color: T.textSecondary })}>{failedNote}</div>
        </>
      )}

    </div>
  );

  const pageBox: CSSProperties = { maxWidth: WATCH_PAGE_MAX_WIDTH, margin: '0 auto', padding: '0 24px' };
  const playerSection = isDesktop ? (
    <div style={{ ...pageBox, display: 'flex', alignItems: 'flex-start' }}>
      <div style={{ flex: 1, minWidth: 0 }}>{playerColumn}</div>
      <div style={{ width: 20, flexShrink: 0 }} />
      <div style={{ width: 430, height: sidebarHeight, flexShrink: 0 }}>
        {st.ready && <DesktopEpisodesSidebar {...episodesProps} />}
      </div>
    </div>
  ) : phone ? (
    <div>
      {playerColumn}
      {st.ready && (
        <>
          <div style={{ height: 22 }} />
          <div ref={episodesRef} style={{ padding: '0 16px' }}>
            <MobileEpisodesSection {...episodesProps} />
          </div>
        </>
      )}
    </div>
  ) : (
    <div style={pageBox}>
      {playerColumn}
      {st.ready && (
        <>
          <div style={{ height: 24 }} />
          <div ref={episodesRef}>
            <MobileEpisodesSection {...episodesProps} />
          </div>
        </>
      )}
    </div>
  );

  const seasonIds = new Set(seasons().map((x) => x.id));
  const seasonMalIds = new Set(seasons().flatMap((x) => (x.malId != null ? [x.malId] : [])));
  const relations = (detail?.relations ?? [])
    .filter((r) => !seasonIds.has(r.id) && (r.malId == null || !seasonMalIds.has(r.malId)))
    .map((r) =>
      animeItem({
        tmdbId: r.malId ?? 0,
        title: r.title,
        mediaType: movieOrTv(r.format),
        posterPath: r.coverImageUrl,
        anilistId: r.id,
        format: r.format,
      }),
    );
  const recs = (detail?.recommendations ?? []).map((r) =>
    animeItem({ tmdbId: r.malId ?? 0, title: r.title, mediaType: 'tv', posterPath: r.coverImageUrl, anilistId: r.id }),
  );
  const open = (it: MediaItem) => ctl.current.openWatch(it);
  const section = (icon: string, title: string, items: MediaItem[]) => (
    <>
      <div style={{ height: 32 }} />
      <div>
        <div style={{ padding: '0 24px' }}>
          <AnimeXSectionHeader icon={icon} title={title} />
        </div>
        <AnimeXPosterRow items={items} cardWidth={T.rowPosterWidthDesktop} onSelect={open} />
      </div>
    </>
  );
  const infoTitle = detail ? (stores.titleJapanese ? detail.titleNative || item.title : detail.titleEnglish || item.title) : '';
  const infoRef = useRef<HTMLDivElement>(null);

  // The hero's "More Info" opens this page: land on the about block, not on a
  // player she did not ask to start.
  useEffect(() => {
    if (ctl.current.focus !== 'info') return;
    const t = window.setTimeout(() => {
      const el = infoRef.current;
      const scroller = scrollRef.current;
      if (!el || !scroller) return;
      scroller.scrollTo({ top: Math.max(0, el.offsetTop - 12), behavior: 'smooth' });
    }, 600);
    return () => window.clearTimeout(t);
  }, []);

  const shareTitle = titleFor(AnimexStores.titleJapanese);
  const trailerAction =
    detail?.trailerYoutubeId != null
      ? () => void showAnimexTrailer({ youtubeId: detail.trailerYoutubeId!, anilistId, malId: malId(), title: displayTitle })
      : undefined;
  const moreActions = [
    trailerAction
      ? { icon: 'play_circle_outline', label: 'Play trailer', onTap: trailerAction }
      : null,
    { icon: 'bookmark_add', label: 'Save to a playlist', onTap: () => showPlaylistSheet(item) },
    canWatchTogether && malId() > 0
      ? { icon: 'favorite', label: 'Watch together', onTap: () => void startAnimeWatchParty() }
      : null,
    { icon: 'ios_share', label: 'Share', onTap: () => showShareSheet(shareTitle, detail?.siteUrl) },
    { icon: 'refresh', label: 'Retry this server', onTap: () => void handleRetry() },
    ctl.current.onMotchi
      ? { icon: 'pets', label: 'Chat with Motchi', onTap: () => ctl.current.onMotchi?.() }
      : null,
  ].filter(Boolean) as { icon: string; label: string; onTap: () => void }[];

  const isTvMode = useValue(TvMode.isTvMode);
  const tvRootRef = useRef<HTMLDivElement | null>(null);
  const tvBarRef = useRef<HTMLDivElement | null>(null);
  const tvRemoteRef = useRef<((key: string) => boolean) | null>(null);
  const [tvPlaybackPosition] = useState(() => new ValueNotifier<{ position: number; duration: number }>({ position: 0, duration: 0 }));
  const [tvHudVisible, setTvHudVisible] = useState(false);
  const [tvControlsFocused, setTvControlsFocused] = useState(false);
  const [tvFeedback, setTvFeedback] = useState<string | null>(null);
  const tvHudTimerRef = useRef<number | null>(null);
  const tvFeedbackTimerRef = useRef<number | null>(null);
  const tvHudVisibleRef = useRef(tvHudVisible);
  tvHudVisibleRef.current = tvHudVisible;
  const tvControlsFocusedRef = useRef(tvControlsFocused);
  tvControlsFocusedRef.current = tvControlsFocused;

  const clearTvHudTimer = useCallback(() => {
    if (tvHudTimerRef.current != null) {
      window.clearTimeout(tvHudTimerRef.current);
      tvHudTimerRef.current = null;
    }
  }, []);

  const hideTvHud = useCallback(() => {
    clearTvHudTimer();
    setTvHudVisible(false);
    setTvControlsFocused(false);
    if (document.activeElement instanceof HTMLElement && tvBarRef.current?.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }, [clearTvHudTimer]);

  const wakeTvHud = useCallback(
    (focusControls = false) => {
      clearTvHudTimer();
      setTvHudVisible(true);
      if (focusControls) {
        setTvControlsFocused(true);
        window.requestAnimationFrame(() => {
          const bar = tvBarRef.current;
          if (!bar) return;
          const target =
            bar.querySelector<HTMLElement>('[data-tv-autofocus="true"]') ?? bar.querySelector<HTMLElement>('button');
          target?.focus();
        });
      }
      tvHudTimerRef.current = window.setTimeout(() => {
        if (!isDialogOpen()) hideTvHud();
      }, 5000);
    },
    [clearTvHudTimer, hideTvHud],
  );

  const flashTvFeedback = useCallback((label: string) => {
    if (tvFeedbackTimerRef.current != null) window.clearTimeout(tvFeedbackTimerRef.current);
    setTvFeedback(label);
    tvFeedbackTimerRef.current = window.setTimeout(() => {
      tvFeedbackTimerRef.current = null;
      setTvFeedback(null);
    }, 1400);
  }, []);

  const showTvEpisodesSheet = () => {
    if (st.isFilm || st.episodes.length === 0) return;
    hideTvHud();
    void showModalBottomSheet<number>((close) => (
      <div
        style={{
          maxWidth: 680,
          margin: '0 auto',
          background: T.surface,
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          borderTop: `1px solid ${T.border}`,
          padding: '16px 22px 28px',
          maxHeight: '76dvh',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={bebasStyle({ size: 24, color: T.textPrimary })}>{`${displayTitle} · Episodes`}</div>
          <div style={dmSansStyle({ size: 12.5, color: T.textSecondary })}>Press Back to close</div>
        </div>
        <div
          className="no-scrollbar"
          style={{
            overflowY: 'auto',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(112px, 1fr))',
            gap: 10,
            padding: '4px 2px',
          }}
        >
          {st.episodes.map((ep) => {
            const active = ep.number === st.selectedEpisode;
            return (
              <button
                key={ep.number}
                type="button"
                className="bare-button"
                data-tv-autofocus={active ? 'true' : undefined}
                onClick={() => close(ep.number)}
                style={{
                  minHeight: 52,
                  padding: '8px 10px',
                  borderRadius: 10,
                  background: active ? T.accent : T.surfaceRaised,
                  border: `1px solid ${active ? '#FFFFFF' : T.border}`,
                  color: '#FFFFFF',
                  ...dmSansStyle({ size: 13.5, weight: 700, color: '#FFFFFF' }),
                  textAlign: 'center',
                }}
              >
                {`EP ${ep.number}`}
              </button>
            );
          })}
        </div>
      </div>
    )).then((picked) => {
      if (typeof picked === 'number') selectEpisode(picked);
    });
  };

  const showTvServerSheet = () => {
    hideTvHud();
    void showModalBottomSheet<{ serverIdx?: number; audio?: 'sub' | 'dub' }>((close) => (
      <div
        style={{
          maxWidth: 560,
          margin: '0 auto',
          background: T.surface,
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          borderTop: `1px solid ${T.border}`,
          padding: '16px 22px 28px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
        }}
      >
        <div style={bebasStyle({ size: 24, color: T.textPrimary })}>Server & Audio</div>
        <div style={{ display: 'flex', gap: 10 }}>
          {(['sub', 'dub'] as const).map((a) => {
            const active = st.audio === a;
            return (
              <button
                key={a}
                type="button"
                className="bare-button"
                onClick={() => close({ audio: a })}
                style={{
                  flex: 1,
                  minHeight: 46,
                  borderRadius: 10,
                  background: active ? T.accent : T.surfaceRaised,
                  border: `1px solid ${active ? '#FFFFFF' : T.border}`,
                  ...dmSansStyle({ size: 14, weight: 700, color: '#FFFFFF' }),
                  textAlign: 'center',
                }}
              >
                {a === 'sub' ? 'SUB (Japanese)' : 'DUB (English)'}
              </button>
            );
          })}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {st.servers.map((srv, idx) => {
            if (!srv.available) return null;
            const active = idx === st.serverIndex;
            return (
              <button
                key={srv.name}
                type="button"
                className="bare-button"
                data-tv-autofocus={active ? 'true' : undefined}
                onClick={() => close({ serverIdx: idx })}
                style={{
                  width: '100%',
                  minHeight: 48,
                  padding: '10px 14px',
                  borderRadius: 10,
                  background: active ? withAlpha(T.accent, 0.24) : T.surfaceRaised,
                  border: `1px solid ${active ? T.accent : T.border}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  ...dmSansStyle({ size: 14, weight: 700, color: '#FFFFFF' }),
                }}
              >
                <span>{srv.name}</span>
                {active && <Icon name="check" size={18} color={T.accent} />}
              </button>
            );
          })}
        </div>
      </div>
    )).then((picked) => {
      if (!picked) return;
      if (picked.audio) setAudio(picked.audio);
      if (typeof picked.serverIdx === 'number') selectServer(picked.serverIdx);
    });
  };

  useEffect(() => {
    if (!isTvMode) return;
    return () => {
      clearTvHudTimer();
      if (tvFeedbackTimerRef.current != null) window.clearTimeout(tvFeedbackTimerRef.current);
    };
  }, [isTvMode, clearTvHudTimer]);

  useEffect(() => {
    if (!isTvMode) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isDialogOpen()) return;
      const dir = TvMode.arrowDirection(event);
      const controlsActive =
        tvControlsFocusedRef.current ||
        (document.activeElement instanceof HTMLElement && Boolean(tvBarRef.current?.contains(document.activeElement)));

      if (TvMode.isBackEvent(event)) {
        event.preventDefault();
        if (tvHudVisibleRef.current || controlsActive) hideTvHud();
        else ctl.current.closeDetail();
        return;
      }

      if (controlsActive) {
        if (dir === 'up') {
          event.preventDefault();
          hideTvHud();
          return;
        }
        if (dir === 'left' || dir === 'right' || TvMode.isSelectEvent(event)) {
          wakeTvHud(false);
        }
        return;
      }

      if (dir === 'down' || dir === 'up') {
        event.preventDefault();
        wakeTvHud(true);
        return;
      }
      if (dir === 'left' || event.key === 'MediaRewind') {
        event.preventDefault();
        if (tvRemoteRef.current?.('ArrowLeft')) flashTvFeedback('-10s');
        return;
      }
      if (dir === 'right' || event.key === 'MediaFastForward') {
        event.preventDefault();
        if (tvRemoteRef.current?.('ArrowRight')) flashTvFeedback('+10s');
        return;
      }
      if (
        TvMode.isSelectEvent(event) ||
        event.key === 'MediaPlayPause' ||
        event.key === 'MediaPlay' ||
        event.key === 'MediaPause'
      ) {
        event.preventDefault();
        if (tvRemoteRef.current?.(' ')) flashTvFeedback('Play / Pause');
        return;
      }
      if (event.key === 'MediaTrackNext') {
        event.preventDefault();
        if (st.selectedEpisode < st.episodes.length) {
          flashTvFeedback('Next Episode');
          stepEpisode(1);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTvMode, hideTvHud, wakeTvHud, flashTvFeedback]);

  const dialogOpen = useDialogOpen();
  useTvSpatialNav({
    enabled: isTvMode && (tvControlsFocused || !url || dialogOpen),
    scopeRef: tvRootRef,
  });

  if (isTvMode) {
    const srvName = currentServer()?.name;
    const hasNext = st.selectedEpisode < st.episodes.length || Boolean(nextSeason());
    const nextLbl =
      st.selectedEpisode < st.episodes.length
        ? `EP ${st.selectedEpisode + 1}`
        : nextSeason()
          ? 'Next Season'
          : undefined;
    return (
      <div
        ref={tvRootRef}
        data-testid="anime-tv-fullscreen-player"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 9999,
          background: '#000',
          overflow: 'hidden',
          cursor: !tvHudVisible ? 'none' : undefined,
        }}
      >
        {!st.ready ? (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <CircularProgress size={32} strokeWidth={3} color={T.accent} />
          </div>
        ) : !url ? (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 32 }}>
            {errorCard}
          </div>
        ) : (
          <AnimeXPlayerFrame
            key={`player-${url}-${st.retrySeq}`}
            url={url}
            fullBleed
            remoteControlRef={tvRemoteRef}
            title={`${displayTitle} · Episode ${st.selectedEpisode}`}
            onContentError={handleContentError}
            onProgress={(p) => {
              tvPlaybackPosition.value = { position: p.positionSeconds, duration: p.durationSeconds };
              onPlayerProgress(p);
            }}
            seekSeconds={st.offlineBlobUrl ? st.startSeconds : undefined}
            skipTimes={stores.skipIntro ? st.skipTimes : null}
            nextToken={next?.token}
            nextIsSeason={next?.isSeason ?? false}
            autoAdvance={stores.autoNext}
            onAutoNextChanged={(v) => AnimexStores.setAutoNext(v)}
            onNextEpisode={() => {
              if (st.selectedEpisode < st.episodes.length) stepEpisode(1);
              else {
                const ns = nextSeason();
                if (ns) openSeason(ns);
              }
            }}
            onAudioChanged={setAudio}
            onShowEpisodes={showTvEpisodesSheet}
            onPlayerEpisodeChanged={onPlayerEpisodeChanged}
          />
        )}
        <TvPlayerOverlay
          visible={tvHudVisible}
          controlsFocused={tvControlsFocused}
          title={displayTitle}
          subtitle={
            st.isFilm
              ? st.audio.toUpperCase()
              : `Episode ${st.selectedEpisode}${activeEpisodeTitle() !== `Episode ${st.selectedEpisode}` ? ` · ${activeEpisodeTitle()}` : ''} · ${st.audio.toUpperCase()}`
          }
          providerName={st.offlineBlobUrl ? 'Offline' : srvName}
          feedbackText={tvFeedback}
          playbackPosition={tvPlaybackPosition}
          showOfflineSeekbar={Boolean(st.offlineBlobUrl)}
          supportsCaptions={isAnimeXProxyPlayerUrl(url)}
          showEpisodes={!st.isFilm && st.episodes.length > 0}
          nextEpisodeLabel={hasNext ? nextLbl : undefined}
          showServerSwitcher={st.servers.some((s) => s.available)}
          backLabel="Back to Anime"
          onPlayPause={() => {
            if (tvRemoteRef.current?.(' ')) flashTvFeedback('Play / Pause');
            hideTvHud();
          }}
          onSeekBack={() => {
            if (tvRemoteRef.current?.('ArrowLeft')) flashTvFeedback('-10s');
          }}
          onSeekForward={() => {
            if (tvRemoteRef.current?.('ArrowRight')) flashTvFeedback('+10s');
          }}
          onToggleCaptions={() => {
            if (tvRemoteRef.current?.('c')) flashTvFeedback('Captions');
            hideTvHud();
          }}
          onShowEpisodes={() => {
            hideTvHud();
            showTvEpisodesSheet();
          }}
          onNextEpisode={() => {
            hideTvHud();
            flashTvFeedback('Next Episode');
            if (st.selectedEpisode < st.episodes.length) stepEpisode(1);
            else {
              const ns = nextSeason();
              if (ns) openSeason(ns);
            }
          }}
          onShowProviders={() => {
            hideTvHud();
            showTvServerSheet();
          }}
          onBack={() => ctl.current.closeDetail()}
          onControlFocusChange={setTvControlsFocused}
          barRef={tvBarRef}
        />
      </div>
    );
  }

  return (
    <div ref={scrollRef} style={{ height: '100%', overflowY: 'auto', overscrollBehavior: 'contain' }}>
      <div style={{ paddingBottom: 64, willChange: 'transform' }}>
        <TopBar
          title={displayTitle}
          subtitle={`Episode ${st.selectedEpisode}${activeEpisodeTitle() !== `Episode ${st.selectedEpisode}` ? ` • ${activeEpisodeTitle()}` : ''}`}
          onBack={() => ctl.current.closeDetail()}
          onTrailer={trailerAction}
          onBookmark={() => showPlaylistSheet(item)}
          onWatchTogether={canWatchTogether && malId() > 0 ? () => void startAnimeWatchParty() : undefined}
          onShare={() => showShareSheet(shareTitle, detail?.siteUrl)}
          overflowActions={phone ? moreActions : undefined}
        />
        <div style={{ height: phone ? 8 : 12 }} />
        {playerSection}
        <div style={{ height: phone ? 20 : 32 }} />
        {detail && (
          <div style={pageBox} ref={infoRef}>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div style={bebasStyle({ size: 30, color: T.textPrimary })}>{infoTitle}</div>
              {nextAiringChip(detail, Date.now())}
            </div>
            <div style={{ height: 8 }} />
            {detail.synopsis && <div style={{ ...interBodyStyle({ size: 13.5, height: 1.65 }), whiteSpace: 'pre-wrap' }}>{detail.synopsis}</div>}
            <div style={{ height: 16 }} />
            <div style={{ display: 'flex', flexWrap: 'wrap', columnGap: 24, rowGap: 12 }}>
              <InfoItem label="Studios" value={detail.studios.length ? detail.studios.slice(0, 2).join(', ') : '—'} />
              <InfoItem label="Airing" value={detail.airingStatus || '—'} />
              <InfoItem label="Duration" value={detail.duration != null ? `${detail.duration} min` : '—'} />
              <InfoItem label="Genres" value={detail.genres.length ? detail.genres.slice(0, 3).join(', ') : '—'} />
            </div>
          </div>
        )}
        {detail &&
          seasons().length > 1 &&
          section(
            'layers',
            'Seasons & Sequels',
            seasons().map((x) => seasonItem(x, x.isCurrent ? 'Playing' : '')),
          )}
        {detail && detail.relations.length > 0 && relations.length > 0 && section('link', 'Related', relations)}
        {detail && detail.relations.length > 0 && relations.length === 0 && <div style={{ height: 32 }} />}
        {detail && recs.length > 0 && section('auto_awesome', 'Recommended Anime', recs)}
        <div style={{ height: 32 }} />
        <AnimeXFooter onGoHome={() => ctl.current.goHome()} onOpenDmca={() => ctl.current.openDmca()} />
      </div>
    </div>
  );
}

// ---------- widgets ----------

function SquareButton({ icon, onTap, label }: { icon: string; onTap: () => void; label: string }) {
  return (
    <button
      type="button"
      className="bare-button"
      aria-label={label}
      onClick={onTap}
      style={{
        width: 36,
        height: 36,
        flexShrink: 0,
        boxSizing: 'border-box',
        background: white(0.06),
        borderRadius: T.radiusSm,
        border: `1px solid ${T.border}`,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Icon name={icon} size={17} color={T.textPrimary} />
    </button>
  );
}

function TopBar({
  title,
  subtitle,
  onBack,
  onTrailer,
  onBookmark,
  onWatchTogether,
  onShare,
  overflowActions,
}: {
  title: string;
  subtitle: string;
  onBack: () => void;
  onTrailer?: () => void;
  onBookmark: () => void;
  onWatchTogether?: () => void;
  onShare: () => void;
  /** Phone: one ⋯ button instead of four controls eating the title. */
  overflowActions?: { icon: string; label: string; onTap: () => void }[];
}) {
  const compact = Boolean(overflowActions?.length);
  return (
    <div style={{ padding: compact ? '8px 12px' : '10px 20px', display: 'flex', alignItems: 'center' }}>
      <button
        type="button"
        className="bare-button"
        aria-label="Back"
        onClick={onBack}
        style={{
          width: 44,
          height: 44,
          flexShrink: 0,
          boxSizing: 'border-box',
          background: 'rgba(10, 10, 15, 0.6)',
          borderRadius: T.radiusLg,
          border: `1px solid ${T.borderStrong}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Icon name="arrow_back_ios_new" size={17} color="#FFFFFF" />
      </button>
      <div style={{ width: 12, flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ ...dmSansStyle({ size: 15, color: T.textPrimary, weight: 700 }), ...oneLine }}>{title}</div>
        <div style={{ ...dmSansStyle({ size: 11.5, color: T.textSecondary }), ...oneLine }}>{subtitle}</div>
      </div>
      <div style={{ width: 8, flexShrink: 0 }} />
      {compact ? (
        <button
          type="button"
          className="bare-button"
          aria-label="More actions"
          onClick={() =>
            void showModalBottomSheet<void>((close) => (
              <div style={sheetBox}>
                <SheetDragHandle />
                <div style={{ alignSelf: 'stretch', minHeight: 0, overflowY: 'auto', padding: '0 12px 20px' }}>
                  {overflowActions!.map((a) => (
                    <button
                      key={a.label}
                      type="button"
                      className="bare-button"
                      onClick={() => {
                        close(null);
                        a.onTap();
                      }}
                      style={{
                        width: '100%',
                        minHeight: 52,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 14,
                        padding: '0 8px',
                        borderBottom: `1px solid ${T.border}`,
                      }}
                    >
                      <Icon name={a.icon} size={19} color={T.textSecondary} />
                      <span style={dmSansStyle({ size: 14, color: T.textPrimary, weight: 600 })}>{a.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            ))
          }
          style={{
            width: 44,
            height: 44,
            flexShrink: 0,
            boxSizing: 'border-box',
            borderRadius: T.radiusLg,
            border: `1px solid ${T.borderStrong}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon name="more_horiz" size={20} color={T.textPrimary} />
        </button>
      ) : (
        <>
          {onTrailer && (
            <button
              type="button"
              className="bare-button"
              onClick={onTrailer}
              style={{
                flexShrink: 0,
                padding: '7px 10px',
                background: white(0.06),
                borderRadius: T.radiusSm,
                border: `1px solid ${T.border}`,
                display: 'flex',
                alignItems: 'center',
              }}
            >
              <Icon name="play_circle_outline" size={15} color={T.textPrimary} />
              <div style={{ width: 5 }} />
              <span style={dmSansStyle({ size: 11.5, color: T.textPrimary, weight: 600 })}>Trailer</span>
            </button>
          )}
          <div style={{ width: 8, flexShrink: 0 }} />
          <SquareButton icon="bookmark_add_outlined" label="Save to playlist" onTap={onBookmark} />
          <div style={{ width: 8, flexShrink: 0 }} />
          {onWatchTogether && (
            <>
              <button
                type="button"
                className="bare-button"
                aria-label="Watch Together"
                title="Watch Together"
                onClick={onWatchTogether}
                style={{
                  width: 44,
                  height: 44,
                  flexShrink: 0,
                  boxSizing: 'border-box',
                  borderRadius: T.radiusLg,
                  background: withAlpha(AppColors.deepRose, 0.16),
                  border: `1px solid ${withAlpha(AppColors.deepRose, 0.55)}`,
                  display: 'grid',
                  placeItems: 'center',
                }}
              >
                <Icon name="favorite" size={18} color={AppColors.roseQuartz} />
              </button>
              <div style={{ width: 8, flexShrink: 0 }} />
            </>
          )}
          <SquareButton icon="ios_share" label="Share" onTap={onShare} />
        </>
      )}
    </div>
  );
}



/** "Next episode in 2d 4h" — the one next-air fact Anikura puts on this page. */
function nextAiringChip(detail: AniListDetail, now: number) {
  if (detail.airingStatus && !/RELEASING|AIRING/i.test(detail.airingStatus)) return null;
  if (!detail.nextAiringAt || !detail.nextAiringEpisode) return null;
  const ms = detail.nextAiringAt * 1000 - now;
  if (ms <= 0) return null;
  const mins = Math.floor(ms / 60000);
  const days = Math.floor(mins / 1440);
  const hours = Math.floor((mins % 1440) / 60);
  const left = days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${mins % 60}m` : `${mins}m`;
  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '5px 10px',
        borderRadius: T.radiusPill ?? 999,
        background: withAlpha(T.accent, 0.16),
        border: `1px solid ${withAlpha(T.accent, 0.4)}`,
      }}
    >
      <Icon name="schedule" size={13} color={T.accentText} />
      <span style={dmSansStyle({ size: 11.5, color: T.accentText, weight: 700 })}>
        Episode {detail.nextAiringEpisode} in {left}
      </span>
    </div>
  );
}

function InfoItem({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ width: 150 }}>
      <div style={dmSansStyle({ size: 10.5, color: T.textMuted, weight: 700, letterSpacing: 0.08 })}>{label}</div>
      <div style={{ height: 4 }} />
      <div
        style={{
          ...dmSansStyle({ size: 13, color: T.textPrimary, weight: 600 }),
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        }}
      >
        {value}
      </div>
    </div>
  );
}

function episodeStepButtonStyle({ primary, enabled }: { primary?: boolean; enabled: boolean }): CSSProperties {
  const isPop = Boolean(primary && enabled);
  return {
    boxSizing: 'border-box',
    borderRadius: T.radiusSm,
    background: isPop ? '#FFFFFF' : enabled ? T.surface : 'transparent',
    border: isPop ? 'none' : `1px solid ${enabled ? T.borderStrong : T.border}`,
    cursor: enabled ? 'pointer' : 'default',
    '--anx-step-shadow': isPop ? T.accent : white(0.16),
  } as CSSProperties;
}

function EpisodeStepButton({
  label,
  enabled,
  onTap,
  icon,
  primary,
  fill,
}: {
  label: string;
  enabled: boolean;
  onTap: () => void;
  icon?: string;
  /** The next episode is the action of this page; it stays filled at every width. */
  primary?: boolean;
  fill?: boolean;
}) {
  const isPop = Boolean(primary && enabled);
  const fg = isPop ? T.bg : enabled ? T.textPrimary : T.textMuted;
  return (
    <button
      type="button"
      className="bare-button anx-step-btn"
      disabled={!enabled}
      onClick={enabled ? onTap : undefined}
      style={{
        ...episodeStepButtonStyle({ primary, enabled }),
        ...(fill ? { flex: 1, minWidth: 0, justifyContent: 'center' } : {}),
        minHeight: 44,
        padding: fill ? '0 14px' : primary ? '0 18px' : '8px 14px',
        display: 'inline-flex',
        alignItems: 'center',
      }}
    >
      {icon && (
        <>
          <Icon name={icon} size={fill ? 18 : 15} color={fg} />
          <div style={{ width: 6 }} />
        </>
      )}
      <span
        style={dmSansStyle({
          size: fill ? 13 : 12,
          color: fg,
          weight: 700,
        })}
      >
        {label}
      </span>
    </button>
  );
}

// ---------- sheets ----------

const sheetBox: CSSProperties = {
  background: T.surfaceRaised,
  border: `1px solid ${T.border}`,
  borderBottom: 'none',
  borderRadius: '20px 20px 0 0',
  width: '100%',
  maxWidth: 640,
  maxHeight: 'calc(100dvh * 9 / 16)',
  margin: '0 auto',
  boxSizing: 'border-box',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  paddingBottom: 'env(safe-area-inset-bottom, 0px)',
};

function PlaybackControlsSheet({
  servers,
  serverIndex,
  failedServerIndices,
  onSelectServer,
  onRetry,
}: {
  servers: AnimeServerOption[];
  serverIndex: number;
  failedServerIndices: Set<number>;
  onSelectServer: (index: number) => void;
  onRetry: () => void;
}) {
  const stores = useAnimexStores();
  return (
    <div style={sheetBox}>
      <SheetDragHandle />
      <div style={{ alignSelf: 'stretch', minHeight: 0, overflowY: 'auto', padding: '0 20px 20px' }}>
        <div style={dmSansStyle({ size: 16, color: T.textPrimary, weight: 800 })}>Playback</div>
        <div style={{ height: 12 }} />
        <div style={dmSansStyle({ size: 11.5, color: T.textSecondary, weight: 700, letterSpacing: 0.4 })}>SOURCE</div>
        <div style={{ height: 8 }} />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {servers.map((srv, i) => {
            const on = i === serverIndex;
            const failed = failedServerIndices.has(i);
            return (
              <button
                key={`${srv.name}-${i}`}
                type="button"
                className="bare-button"
                onClick={() => onSelectServer(i)}
                style={{
                  minHeight: 44,
                  padding: '0 14px',
                  borderRadius: T.radiusPill,
                  background: on ? withAlpha(T.accent, 0.9) : white(0.06),
                  border: `1px solid ${on ? withAlpha(T.accent, 0.9) : T.border}`,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  opacity: failed && !on ? 0.55 : 1,
                }}
              >
                <span style={dmSansStyle({ size: 12.5, color: on ? '#FFFFFF' : T.textPrimary, weight: 700 })}>
                  {srv.name}
                </span>
                {srv.tag && (
                  <span style={dmSansStyle({ size: 9.5, color: on ? 'rgba(255,255,255,0.8)' : T.textSecondary, weight: 700 })}>
                    {srv.tag}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div style={{ height: 14 }} />
        <button
          type="button"
          className="bare-button"
          role="switch"
          aria-checked={stores.autoNext}
          onClick={() => {
            AnimexStores.setAutoNext(!stores.autoNext);
          }}
          style={{
            width: '100%',
            minHeight: 52,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            borderTop: `1px solid ${T.border}`,
          }}
        >
          <span style={dmSansStyle({ size: 14, color: T.textPrimary, weight: 600 })}>Auto next episode</span>
          <Icon
            name={stores.autoNext ? 'toggle_on' : 'toggle_off'}
            size={26}
            color={stores.autoNext ? T.accentText : T.textSecondary}
          />
        </button>
        <button
          type="button"
          className="bare-button"
          role="switch"
          aria-checked={stores.skipIntro}
          onClick={() => {
            AnimexStores.setSkipIntro(!stores.skipIntro);
          }}
          style={{
            width: '100%',
            minHeight: 52,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            borderTop: `1px solid ${T.border}`,
          }}
        >
          <span style={dmSansStyle({ size: 14, color: T.textPrimary, weight: 600 })}>Skip intro</span>
          <Icon
            name={stores.skipIntro ? 'toggle_on' : 'toggle_off'}
            size={26}
            color={stores.skipIntro ? T.accentText : T.textSecondary}
          />
        </button>
        <div style={{ height: 8 }} />
        <button
          type="button"
          className="bare-button"
          onClick={onRetry}
          style={{
            width: '100%',
            minHeight: 52,
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            borderTop: `1px solid ${T.border}`,
          }}
        >
          <Icon name="refresh" size={19} color={T.textSecondary} />
          <span style={dmSansStyle({ size: 14, color: T.textPrimary, weight: 600 })}>Retry this server</span>
        </button>
      </div>
    </div>
  );
}

function SheetHandle() {
  return (
    <>
      <SheetDragHandle />
      <div style={{ height: 12, flexShrink: 0 }} />
      <div style={{ width: 36, height: 4, borderRadius: 2, background: T.textMuted, flexShrink: 0 }} />
    </>
  );
}

function ListTileRow({
  leading,
  title,
  trailing,
  onTap,
}: {
  leading: ReactNode;
  title: string;
  trailing?: ReactNode;
  onTap: () => void;
}) {
  return (
    <div
      onClick={onTap}
      style={{
        alignSelf: 'stretch',
        minHeight: 56,
        padding: '0 24px 0 16px',
        display: 'flex',
        alignItems: 'center',
        cursor: 'pointer',
        flexShrink: 0,
      }}
    >
      {leading}
      <div style={{ width: 16 }} />
      <div style={{ flex: 1, minWidth: 0, ...dmSansStyle({ size: 14, color: T.textPrimary, weight: 600 }) }}>{title}</div>
      {trailing && (
        <>
          <div style={{ width: 16 }} />
          {trailing}
        </>
      )}
    </div>
  );
}

function playlistEntry(item: MediaItem): AnimexPlaylistItem {
  return {
    source: item.source,
    anilistId: item.anilistId,
    malId: item.tmdbId,
    title: item.title,
    coverUrl: mediaPosterUrl(item),
    year: item.year,
    format: item.format,
  };
}

function PlaylistSheet({ item, close }: { item: MediaItem; close: () => void }) {
  useAnimexStores();
  const playlists = AnimexStores.playlists;
  return (
    <div style={sheetBox}>
      <SheetHandle />
      <div style={{ alignSelf: 'stretch', padding: '16px 20px 8px', display: 'flex', alignItems: 'center', flexShrink: 0 }}>
        <div style={{ flex: 1, ...dmSansStyle({ size: 16, color: T.textPrimary, weight: 700 }) }}>Save to Playlist</div>
        <AnimeXPrimaryButton
          label="New"
          icon="add"
          onClick={() => {
            const playlist = AnimexStores.createPlaylist(`Playlist ${playlists.length + 1}`, 'star');
            AnimexStores.addToPlaylist(playlist.id, playlistEntry(item));
            close();
          }}
        />
      </div>
      {playlists.length === 0 ? (
        <div style={{ padding: 24, ...dmSansStyle({ size: 13, color: T.textSecondary }) }}>No playlists yet</div>
      ) : (
        <div style={{ alignSelf: 'stretch', minHeight: 0, overflowY: 'auto' }}>
          {playlists.map((p) => {
            const has = p.items.some((i) => playlistItemMatches(i, item));
            return (
              <ListTileRow
                key={p.id}
                leading={<span style={{ fontSize: 20 }}>{p.emoji || '★'}</span>}
                title={p.name}
                trailing={
                  <Icon name={has ? 'check_circle' : 'radio_button_unchecked'} size={20} color={has ? T.success : T.textMuted} />
                }
                onTap={() => {
                  const entry = playlistEntry(item);
                  if (has) AnimexStores.removePlaylistEntry(p.id, entry);
                  else AnimexStores.addToPlaylist(p.id, entry);
                  close();
                }}
              />
            );
          })}
        </div>
      )}
      <div style={{ height: 8, flexShrink: 0 }} />
    </div>
  );
}

function showPlaylistSheet(item: MediaItem) {
  void showModalBottomSheet<void>((close) => <PlaylistSheet item={item} close={() => close(null)} />);
}

function showShareSheet(title: string, siteUrl?: string) {
  const url = siteUrl ?? 'https://everglow-1c6db.web.app/anime';
  const text = `Watching ${title} on Everglow`;
  const u = encodeURIComponent(url);
  const t = encodeURIComponent(text);
  const targets: [string, string, string][] = [
    ['Telegram', 'send', `https://t.me/share/url?url=${u}&text=${t}`],
    ['WhatsApp', 'chat_bubble_outline', `https://wa.me/?text=${t}%20${u}`],
    ['X / Twitter', 'alternate_email', `https://twitter.com/intent/tweet?url=${u}&text=${t}`],
    ['Reddit', 'forum_outlined', `https://reddit.com/submit?url=${u}&title=${t}`],
  ];
  void showModalBottomSheet<void>((close) => (
    <div style={sheetBox}>
      <SheetHandle />
      <div
        style={{
          alignSelf: 'stretch',
          padding: '16px 20px 8px',
          flexShrink: 0,
          ...dmSansStyle({ size: 16, color: T.textPrimary, weight: 700 }),
        }}
      >
        Share
      </div>
      <div style={{ alignSelf: 'stretch', minHeight: 0, overflowY: 'auto' }}>
        {targets.map(([label, icon, link]) => (
          <ListTileRow
            key={label}
            leading={<Icon name={icon} size={20} color={T.textPrimary} />}
            title={label}
            onTap={() => {
              window.open(link, '_blank', 'noopener,noreferrer');
              close(null);
            }}
          />
        ))}
      </div>
      <div style={{ height: 8, flexShrink: 0 }} />
    </div>
  ));
}
