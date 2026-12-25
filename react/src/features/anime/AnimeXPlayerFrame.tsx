// Faithful port of animex_player_web.dart: the sandboxed embed frame, its
// postMessage bridge (progress, actions, content errors, wheel scroll), the
// direct-video fallback, and the YouTube trailer modal.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { AgentMode } from '../../core/agent/agentMode';
import { cachedMediaToken, useMediaToken } from '../../core/utils/mediaToken';
import { CircularProgress } from '../../shared/widgets/CircularProgress';
import { showDialog } from '../../shared/widgets/Dialogs';
import { isEditableTarget, resolveEverglowPlayerKey } from '../../shared/widgets/everglowPlayerKeys';
import { OfflineVideoHud } from '../../shared/widgets/OfflineVideoHud';
import type { AniSkipTimes } from './animexData';
import { fetchDetailsWithFallback } from './animexData';
import {
  buildSeekMessage,
  decodeInboundPlayerMessage,
  parseEmbedScrollDelta,
  PLAYER_MESSAGE_TYPES,
} from '../../shared/utils/playerProtocol';
import {
  ANIMEX_PROXY_ORIGIN,
  EmbedPolicy,
  isAnimeXProxyPlayerUrl,
  type VideasyProgress,
} from './animexWatchConfig';
import { AnimeXTokens, dmSansStyle } from './animeTokens';
import { AnimeXIconButton } from './AnimeUi';

const SANDBOX = 'allow-scripts allow-same-origin allow-forms allow-presentation allow-pointer-lock';
const ALLOW = 'autoplay *; fullscreen *; encrypted-media *; picture-in-picture *; accelerometer *; gyroscope *; clipboard-write *';

let fullscreenExitSettling = false;
export const isPlayerFullscreenActive = () => fullscreenExitSettling || document.fullscreenElement != null;
export function exitPlayerFullscreen() {
  if (document.fullscreenElement != null) void document.exitFullscreen();
}

function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let n = el?.parentElement ?? null; n; n = n.parentElement) {
    const oy = getComputedStyle(n).overflowY;
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n;
  }
  return null;
}

export interface AnimeXPlayerFrameProps {
  url: string;
  referrerPolicy?: string;
  onContentError?: () => void;
  onProgress?: (p: VideasyProgress) => void;
  seekSeconds?: number;
  skipTimes?: AniSkipTimes | null;
  nextToken?: string;
  nextIsSeason?: boolean;
  onNextEpisode?: () => void;
  autoAdvance?: boolean;
  onAudioChanged?: (audio: string) => void;
  onShowEpisodes?: () => void;
  onPlayerEpisodeChanged?: (season: number, episode: number) => void;
  sandbox?: boolean;
  title?: string;
  onAutoNextChanged?: (autoNext: boolean) => void;
  /** Fill 100% of the parent container without 16:9 boxing or rounded corners (TV fullscreen). */
  fullBleed?: boolean;
  /** Exposes a remote-key sender for TV fullscreen HUD controls. */
  remoteControlRef?: MutableRefObject<((key: string) => boolean) | null>;
}

function hasMediaTokenParam(url: string): boolean {
  try {
    return new URL(url).searchParams.has('t');
  } catch {
    return false;
  }
}

export function AnimeXPlayerFrame(props: AnimeXPlayerFrameProps) {
  const { url: rawUrl, referrerPolicy = 'no-referrer', sandbox = true } = props;
  const mediaToken = useMediaToken();
  // Freeze the first token we ever see into state. Hourly rotations must not
  // change the iframe URL and restart playback; the embed's sealed segment
  // URLs carry it. A null-to-token transition (cold link) re-renders with
  // the token before the first load, so the frame mounts with ?t= attached.
  const [frozenToken, setFrozenToken] = useState<string | null>(null);
  useEffect(() => {
    if (mediaToken && !frozenToken) setFrozenToken(mediaToken);
  }, [mediaToken, frozenToken]);
  const url = useMemo(() => {
    if (!frozenToken || !isAnimeXProxyPlayerUrl(rawUrl)) return rawUrl;
    try {
      const u = new URL(rawUrl);
      u.searchParams.set('t', frozenToken);
      return u.toString();
    } catch {
      return rawUrl;
    }
  }, [rawUrl, frozenToken]);
  // Worker proxy URLs need the Firebase ID token in ?t=. On a cold deep link
  // the token may not be cached yet; render only the spinner until it lands
  // instead of loading the Worker unauthenticated (401 page, permanent
  // failover). Once a token exists, rotations do not remount the frame.
  const awaitingToken =
    !AgentMode.demo &&
    !frozenToken &&
    !cachedMediaToken() &&
    isAnimeXProxyPlayerUrl(url) &&
    !url.startsWith('blob:') &&
    !hasMediaTokenParam(url);
  const hostRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const contentError = useRef(false);
  const latest = useRef(props);
  latest.current = props;
  const loadedRef = useRef(false);
  const lastAppliedSeekRef = useRef<string | null>(null);

  const isDirectVideo = url.endsWith('.mp4') || url.endsWith('.webm') || url.startsWith('blob:') || url.startsWith('offline:');
  const sandboxed = sandbox && EmbedPolicy.sandboxAllowed(url);
  const referrer = EmbedPolicy.referrerFor(url, referrerPolicy);

  useLayoutEffect(() => {
    loadedRef.current = false;
    contentError.current = false;
    lastAppliedSeekRef.current = null;
    setLoaded(false);
  }, [url]);

  const applyEmbedScroll = (dy: number) => {
    if (document.fullscreenElement != null) return;
    const sc = scrollParent(hostRef.current);
    if (!sc) return;
    const next = Math.min(Math.max(sc.scrollTop + dy, 0), sc.scrollHeight - sc.clientHeight);
    if (next !== sc.scrollTop) sc.scrollTop = next;
  };

  const post = (msg: unknown) => iframeRef.current?.contentWindow?.postMessage(msg, ANIMEX_PROXY_ORIGIN);

  const sendSeek = () => {
    const seconds = latest.current.seekSeconds;
    if (!loadedRef.current || seconds == null || seconds < 0 || !isAnimeXProxyPlayerUrl(latest.current.url)) return;
    post(buildSeekMessage(seconds));
  };

  const applyDirectVideoSeek = () => {
    const video = videoRef.current;
    const p = latest.current;
    if (!video || !isDirectVideo) return;
    const seconds = p.seekSeconds;
    if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return;
    if (video.readyState < 1) return;
    const key = `${p.url}|${seconds}`;
    if (lastAppliedSeekRef.current === key) return;
    lastAppliedSeekRef.current = key;
    try {
      const target =
        Number.isFinite(video.duration) && video.duration > 0
          ? Math.min(seconds, Math.max(0, video.duration - 1))
          : seconds;
      video.currentTime = target;
    } catch {
      // Ignore seek errors on unready media elements.
    }
  };

  const sendPlayerState = () => {
    if (!loadedRef.current || !isAnimeXProxyPlayerUrl(latest.current.url)) return;
    const { skipTimes, nextToken, nextIsSeason, autoAdvance, title } = latest.current;
    const op = skipTimes?.opening;
    const ed = skipTimes?.ending;
    const cleanTitle = title?.trim();
    post({
      type: PLAYER_MESSAGE_TYPES.playerState,
      ...(op ? { op: [op.start, op.end] } : {}),
      ...(ed ? { ed: [ed.start, ed.end] } : {}),
      next: nextToken ?? null,
      nextKind: nextIsSeason ? 'season' : 'episode',
      autoNext: autoAdvance ?? true,
      ...(cleanTitle ? { title: cleanTitle } : {}),
    });
  };

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      const p = latest.current;
      if (!frame?.contentWindow || event.source !== frame.contentWindow) return;
      const isProxy = isAnimeXProxyPlayerUrl(p.url);
      let expectedEpisode: number | undefined;
      if (isProxy) {
        try {
          const parsedEp = Number.parseInt(new URL(p.url).searchParams.get('ep') ?? '', 10);
          if (Number.isFinite(parsedEp)) expectedEpisode = parsedEp;
        } catch {
          // Ignore malformed frame URL.
        }
      }
      const msg = decodeInboundPlayerMessage({
        origin: event.origin,
        frameUrl: p.url,
        data: event.data,
        allowEverglowProgress: isProxy && event.origin === ANIMEX_PROXY_ORIGIN,
        requireEpisode: true,
        expectedEpisode,
        allowEverglowControls: true,
        allowContentError: true,
        allowCinesrcEpisode: true,
      });
      if (!msg) return;
      switch (msg.kind) {
        case 'scroll':
          applyEmbedScroll(msg.deltaY);
          break;
        case 'progress':
          p.onProgress?.({
            positionSeconds: msg.positionSeconds,
            durationSeconds: msg.durationSeconds,
            episode: msg.episode,
          });
          break;
        case 'action':
          if (msg.action === 'next-episode') p.onNextEpisode?.();
          else if (msg.action === 'episodes') p.onShowEpisodes?.();
          else if (msg.action === 'audio' && msg.audio) p.onAudioChanged?.(msg.audio);
          break;
        case 'pref':
          p.onAutoNextChanged?.(msg.value);
          break;
        case 'episode-changed':
          p.onPlayerEpisodeChanged?.(msg.season, msg.episode);
          break;
        case 'content-error':
          if (!contentError.current) {
            contentError.current = true;
            p.onContentError?.();
          }
          break;
      }
    };
    let settle: number | undefined;
    const onFullscreen = () => {
      window.clearTimeout(settle);
      if (document.fullscreenElement != null) {
        fullscreenExitSettling = false;
      } else {
        fullscreenExitSettling = true;
        settle = window.setTimeout(() => (fullscreenExitSettling = false), 260);
      }
    };
    window.addEventListener('message', onMessage);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => {
      window.clearTimeout(settle);
      fullscreenExitSettling = false;
      window.removeEventListener('message', onMessage);
      document.removeEventListener('fullscreenchange', onFullscreen);
    };
  }, []);

  useEffect(() => {
    sendSeek();
    applyDirectVideoSeek();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.seekSeconds, isDirectVideo, url]);
  useEffect(() => {
    sendPlayerState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.skipTimes, props.nextToken, props.nextIsSeason, props.autoAdvance, props.title]);

  useEffect(() => {
    const ref = props.remoteControlRef;
    if (!ref) return;
    ref.current = (key: string) => {
      if (isDirectVideo && videoRef.current) {
        const v = videoRef.current;
        if (key === ' ') {
          if (v.paused) void v.play().catch(() => undefined);
          else v.pause();
          return true;
        }
        if (key === 'ArrowLeft') {
          v.currentTime = Math.max(0, v.currentTime - 10);
          return true;
        }
        if (key === 'ArrowRight') {
          const dur = Number.isFinite(v.duration) ? v.duration : v.currentTime + 10;
          v.currentTime = Math.min(dur, v.currentTime + 10);
          return true;
        }
        return false;
      }
      if (!isAnimeXProxyPlayerUrl(url)) return false;
      try {
        iframeRef.current?.contentWindow?.postMessage({ type: 'everglow-key', key }, ANIMEX_PROXY_ORIGIN);
        return true;
      } catch {
        return false;
      }
    };
    return () => {
      ref.current = null;
    };
  }, [isDirectVideo, props.remoteControlRef, url]);

  useEffect(() => {
    if (props.fullBleed || isDirectVideo || !isAnimeXProxyPlayerUrl(url)) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      const key = resolveEverglowPlayerKey(event.key);
      if (!key) return;
      try {
        iframeRef.current?.contentWindow?.postMessage({ type: 'everglow-key', key }, ANIMEX_PROXY_ORIGIN);
        event.preventDefault();
      } catch {
        // Detached frames drop forwarded shortcuts.
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isDirectVideo, props.fullBleed, url]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onWheel = (ev: WheelEvent) => {
      const dy = parseEmbedScrollDelta({ type: 'everglow-embed-scroll', deltaY: ev.deltaY, deltaMode: ev.deltaMode });
      if (dy != null) applyEmbedScroll(dy);
    };
    v.addEventListener('wheel', onWheel);
    return () => v.removeEventListener('wheel', onWheel);
  }, [isDirectVideo]);

  const onLoad = () => {
    loadedRef.current = true;
    setLoaded(true);
    sendSeek();
    sendPlayerState();
  };

  return (
    <div
      ref={hostRef}
      style={
        props.fullBleed
          ? {
              position: 'relative',
              width: '100%',
              height: '100%',
              background: '#000',
              overflow: 'hidden',
            }
          : {
              position: 'relative',
              width: '100%',
              aspectRatio: '16 / 9',
              background: '#000',
              borderRadius: AnimeXTokens.radiusLg,
              overflow: 'hidden',
            }
      }
    >
      {awaitingToken ? null : isDirectVideo ? (
        <video
          ref={(el) => {
            videoRef.current = el;
            setVideoEl((prev) => (prev === el ? prev : el));
          }}
          src={url}
          controls={false}
          autoPlay
          playsInline
          onLoadedMetadata={() => applyDirectVideoSeek()}
          onLoadedData={() => setLoaded(true)}
          onTimeUpdate={(ev) => {
            const v = ev.currentTarget;
            props.onProgress?.({ positionSeconds: v.currentTime, durationSeconds: Number.isFinite(v.duration) ? v.duration : 0 });
          }}
          onEnded={() => {
            if (props.autoAdvance ?? true) props.onNextEpisode?.();
          }}
          onError={() => {
            setLoaded(true);
            contentError.current = true;
            props.onContentError?.();
          }}
          style={{ border: 'none', width: '100%', height: '100%', background: '#000', display: 'block' }}
        />
      ) : (
        <iframe
          ref={iframeRef}
          key={`${sandboxed}`}
          src={url}
          title="Player"
          tabIndex={props.fullBleed ? -1 : undefined}
          allow={ALLOW}
          allowFullScreen
          referrerPolicy={referrer as React.HTMLAttributeReferrerPolicy}
          sandbox={sandboxed ? SANDBOX : undefined}
          onLoad={onLoad}
          style={{ border: 'none', width: '100%', height: '100%', display: 'block' }}
        />
      )}
      {isDirectVideo && loaded && videoEl && !contentError.current && (
        <OfflineVideoHud
          video={videoEl}
          host={hostRef.current}
          title={props.title}
          nextLabel={props.nextToken}
          onNextEpisode={props.onNextEpisode}
          onShowEpisodes={props.onShowEpisodes}
          accentColor={AnimeXTokens.accent}
        />
      )}
      {!loaded && (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none' }}>
          <CircularProgress size={26} strokeWidth={2.5} color={AnimeXTokens.accent} />
        </div>
      )}
    </div>
  );
}

export async function showAnimexTrailer(o: { youtubeId?: string; anilistId?: number; malId?: number; title: string }) {
  let trailerId = o.youtubeId;
  if (!trailerId && (o.anilistId != null || o.malId != null)) {
    const detail = await fetchDetailsWithFallback({ anilistId: o.anilistId, malId: o.malId });
    trailerId = detail?.trailerYoutubeId;
  }
  if (!trailerId) return;
  const id = trailerId;
  await showDialog<void>((close) => <AnimeXTrailerModal title={o.title} youtubeId={id} onClose={() => close(null)} />, {
    barrierColor: 'rgba(0, 0, 0, 0.878)',
    insetPadding: '24px',
  });
}

export function AnimeXTrailerModal({ title, youtubeId, onClose }: { title: string; youtubeId: string; onClose: () => void }) {
  const url = `https://www.youtube.com/embed/${encodeURIComponent(youtubeId)}?autoplay=1&rel=0&color=white`;
  return (
    <div
      style={{
        width: '100%',
        maxWidth: 880,
        maxHeight: '100%',
        overflowY: 'auto',
        background: AnimeXTokens.surface,
        borderRadius: AnimeXTokens.radius2xl,
        border: `1px solid ${AnimeXTokens.border}`,
        boxSizing: 'border-box',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', padding: '14px 12px 14px 18px' }}>
        <div
          style={{
            ...dmSansStyle({ size: 14, color: AnimeXTokens.textSecondary }),
            flex: 1,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {title} — Official Trailer
        </div>
        <AnimeXIconButton icon="close" tooltip="Close" onClick={onClose} />
      </div>
      <div style={{ padding: '0 18px 18px' }}>
        <AnimeXPlayerFrame url={url} referrerPolicy="strict-origin-when-cross-origin" sandbox={false} />
      </div>
    </div>
  );
}
