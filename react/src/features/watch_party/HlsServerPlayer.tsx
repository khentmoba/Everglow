import { useEffect, useRef, useState, type RefObject } from 'react';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { loadHlsConstructor, type HlsInstance } from './hlsLoader';
import type { WatchPartyRoom } from './watchPartyService';
import { resolveWatchPartyStream, type WatchPartyClock, type WatchPartyStream } from './watchPartySync';

export function HlsServerPlayer({
  room,
  clock,
  canControlRoom,
  onUserPlay,
  onUserPause,
  onUserSeek,
  onFallbackToEmbed,
  externalVideoRef,
}: {
  room: WatchPartyRoom;
  clock: WatchPartyClock;
  canControlRoom: boolean;
  onUserPlay: (seconds: number) => void;
  onUserPause: (seconds: number) => void;
  onUserSeek: (seconds: number) => void;
  onFallbackToEmbed: () => void;
  /** Lets the party page read the host's real playback clock to re-anchor a stale room. */
  externalVideoRef?: RefObject<HTMLVideoElement | null>;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const roomRef = useRef(room);
  roomRef.current = room;
  const suppressEventsUntil = useRef(0);
  const pendingSyncSeek = useRef<{ target: number; expiresAt: number } | null>(null);
  const needsTapToSyncRef = useRef(false);
  const [needsTapToSync, setNeedsTapToSync] = useState(false);
  const [stream, setStream] = useState<WatchPartyStream | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const syncSeek = (v: HTMLVideoElement, expected: number) => {
    const target = Number.isFinite(v.duration) && v.duration > 0 ? Math.min(expected, v.duration) : expected;
    suppressEventsUntil.current = Date.now() + 900;
    pendingSyncSeek.current = { target, expiresAt: Date.now() + 10_000 };
    try {
      v.currentTime = target;
    } catch {
      pendingSyncSeek.current = null;
    }
  };

  const trySyncPlay = (v: HTMLVideoElement) => {
    suppressEventsUntil.current = Date.now() + 900;
    const p = v.play();
    if (!p || typeof p.then !== 'function') return;
    void p.then(
      () => {
        needsTapToSyncRef.current = false;
        setNeedsTapToSync(false);
      },
      (err: unknown) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (roomRef.current.state !== 'playing') return;
        needsTapToSyncRef.current = true;
        setNeedsTapToSync(true);
      },
    );
  };

  const handleTapToSync = () => {
    const v = videoRef.current;
    if (!v) return;
    needsTapToSyncRef.current = false;
    setNeedsTapToSync(false);
    const expected = clock.expectedPosition(roomRef.current);
    if (Math.abs(v.currentTime - expected) > 1.0) {
      syncSeek(v, expected);
    }
    trySyncPlay(v);
  };

  // Includes server fields: a host switching server/type mid-room must
  // re-resolve the stream for the partner, not keep the old source.
  const mediaKey = `${room.isAnime ? 'a' : 'c'}:${room.mediaType}:${room.tmdbId}:${room.malId ?? ''}:${room.season ?? 1}:${room.episode ?? 1}:${room.serverType ?? ''}:${room.serverHost ?? ''}:${room.serverName ?? ''}:${room.title ?? ''}`;

  useEffect(() => {
    let alive = true;
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    setStream(null);
    needsTapToSyncRef.current = false;
    setNeedsTapToSync(false);
    void resolveWatchPartyStream(room, ctrl.signal)
      .then((s) => {
        if (!alive) return;
        setStream(s);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (!alive) return;
        const name = e instanceof Error ? e.name : '';
        const msg = e instanceof Error ? e.message : 'Stream could not be loaded';
        setError(name === 'TimeoutError' || msg === 'TimeoutError' ? 'Stream took too long to load — check your connection and tap retry' : msg);
        setLoading(false);
      });
    return () => {
      alive = false;
      ctrl.abort();
    };
    // room is read through mediaKey (now including server fields above).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaKey]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream) return;
    let alive = true;
    let hls: HlsInstance | null = null;
    let fatalCount = 0;
    const resetFatal = () => {
      fatalCount = 0;
      // A healthy stream playing behind a stale error card (e.g. a teardown
      // error fired while switching servers) must clear the card, or the
      // party stays wedged on "unavailable" until the media changes.
      setError(null);
    };
    video.addEventListener('playing', resetFatal);

    const nativeHls = Boolean(video.canPlayType('application/vnd.apple.mpegurl'));
    const hasMse =
      typeof window !== 'undefined' &&
      ('MediaSource' in window || 'ManagedMediaSource' in window);
    const attach = async () => {
      try {
        if (nativeHls && !hasMse) {
          video.src = stream.src;
          return;
        }
        const Hls = await loadHlsConstructor();
        if (!alive) return;
        if (Hls && Hls.isSupported()) {
          video.removeAttribute('src');
          hls = new Hls({ enableWorker: true, maxBufferLength: 30 });
          const inst = hls;
          const errTypes = Hls.ErrorTypes ?? {};
          inst.on(Hls.Events.ERROR, (_ev, data) => {
            if (!data?.fatal || !alive) return;
            fatalCount += 1;
            if (fatalCount <= 3) {
              try {
                if (data.type === errTypes.NETWORK_ERROR && typeof inst.startLoad === 'function') {
                  inst.startLoad();
                  return;
                }
                if (data.type === errTypes.MEDIA_ERROR && typeof inst.recoverMediaError === 'function') {
                  if (fatalCount === 2 && typeof inst.swapAudioCodec === 'function') inst.swapAudioCodec();
                  inst.recoverMediaError();
                  return;
                }
              } catch {
                // Fall through to terminal error UI.
              }
            }
            try {
              inst.destroy();
            } catch {
              // ignore
            }
            setError('Video playback failed on this browser — try Embed Sync.');
          });
          inst.loadSource(stream.src);
          inst.attachMedia(video);
        } else if (nativeHls) {
          video.src = stream.src;
        } else {
          setError('HLS playback is not supported on this browser — try Embed Sync.');
        }
      } catch {
        if (alive) setError('Video playback failed on this browser — try Embed Sync.');
      }
    };
    void attach();
    return () => {
      alive = false;
      video.removeEventListener('playing', resetFatal);
      if (hls) {
        try {
          hls.destroy();
        } catch {
          // ignore
        }
      }
      video.removeAttribute('src');
      video.load();
    };
  }, [stream]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !stream) return;
    const currentRoom = roomRef.current;
    const expected = clock.expectedPosition(currentRoom);
    if (!clock.isAnchorStale(currentRoom) && Math.abs(v.currentTime - expected) > 2.2) {
      syncSeek(v, expected);
    }
    if (currentRoom.state === 'playing' && v.paused) {
      trySyncPlay(v);
    } else if (currentRoom.state !== 'playing') {
      needsTapToSyncRef.current = false;
      setNeedsTapToSync(false);
      if (!v.paused) {
        suppressEventsUntil.current = Date.now() + 900;
        v.pause();
      }
    }
  }, [stream, room.state, room.currentTime, room.positionAt, room.updatedAt, clock]);

  useEffect(() => {
    if (!stream || room.state !== 'playing') return;
    // Same lifetime pattern as the party clock: the 5s sync interval only
    // exists while the tab is visible, so a backgrounded movie night does
    // not wake the CPU every few seconds. Resync happens on the next tick
    // after becoming visible again.
    const tick = () => {
      const v = videoRef.current;
      const cur = roomRef.current;
      if (!v || cur.state !== 'playing' || v.paused || v.seeking || v.readyState < 2) return;
      // Stale anchor: stay put. Only the host re-anchors (page-level 10s
      // tick); chasing a capped expectation would just drift the guest.
      if (clock.isAnchorStale(cur)) return;
      if (Date.now() < suppressEventsUntil.current) return;
      const expected = clock.expectedPosition(cur);
      if (Number.isFinite(v.duration) && v.duration > 0 && expected >= v.duration - 1) return;
      if (Math.abs(v.currentTime - expected) > 3.0) {
        syncSeek(v, expected);
      }
    };
    let id: number | null = null;
    const start = () => {
      if (id !== null || document.hidden) return;
      id = window.setInterval(tick, 5000);
    };
    const stop = () => {
      if (id !== null) {
        window.clearInterval(id);
        id = null;
      }
    };
    const onVisibility = () => {
      if (document.hidden) stop();
      else {
        start();
        tick();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    start();
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stop();
    };
  }, [stream, room.state, clock]);

  if (loading) {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          color: AppColors.petalWhite,
        }}
      >
        <Icon name="sync" size={28} color={AppColors.roseQuartz} />
        <div style={{ ...AppTypography.outfitMedium, fontSize: 13 }}>Resolving synced HLS stream…</div>
      </div>
    );
  }

  if (!stream) {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          padding: 20,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 10,
          textAlign: 'center',
        }}
      >
        <Icon name="error_outline" size={28} color={AppColors.warmAmber} />
        <div style={{ ...AppTypography.outfitBold, fontSize: 14, color: AppColors.petalWhite }}>
          Direct HLS stream unavailable
        </div>
        <div style={{ fontSize: 12, color: Derived.textMuted, maxWidth: 340 }}>
          {error ?? 'This title is not available on the direct HLS server.'}
        </div>
        {canControlRoom && (
        <button
          type="button"
          className="bare-button"
          onClick={onFallbackToEmbed}
          style={{
            marginTop: 4,
            padding: '8px 16px',
            borderRadius: 999,
            background: AppColors.deepRose,
            color: AppColors.petalWhite,
            ...AppTypography.outfitBold,
            fontSize: 12.5,
          }}
        >
          Switch to Embed Sync
        </button>
        )}
      </div>
    );
  }

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%' }}>
      <video
        ref={(el) => {
          videoRef.current = el;
          if (externalVideoRef) externalVideoRef.current = el;
        }}
        controls={canControlRoom || undefined}
        playsInline
        crossOrigin="anonymous"
        onLoadedMetadata={(e) => {
          const cur = roomRef.current;
          const expected = clock.expectedPosition(cur);
          if (expected > 1 && !clock.isAnchorStale(cur)) {
            syncSeek(e.currentTarget, expected);
          }
          if (cur.state === 'playing') {
            trySyncPlay(e.currentTarget);
          }
        }}
        onPlay={(e) => {
          if (needsTapToSyncRef.current || roomRef.current.state === 'playing') {
            needsTapToSyncRef.current = false;
            setNeedsTapToSync(false);
            const expected = clock.expectedPosition(roomRef.current);
            if (!clock.isAnchorStale(roomRef.current) && Math.abs(e.currentTarget.currentTime - expected) > 2.2) {
              syncSeek(e.currentTarget, expected);
            }
            return;
          }
          if (Date.now() < suppressEventsUntil.current) return;
          onUserPlay(e.currentTarget.currentTime);
        }}
        onPause={(e) => {
          if (roomRef.current.state !== 'playing') return;
          if (Date.now() < suppressEventsUntil.current) return;
          onUserPause(e.currentTarget.currentTime);
        }}
        onSeeked={(e) => {
          const now = Date.now();
          const pending = pendingSyncSeek.current;
          if (pending) {
            pendingSyncSeek.current = null;
            if (now < pending.expiresAt && Math.abs(e.currentTarget.currentTime - pending.target) <= 3.0) {
              return;
            }
          }
          if (now < suppressEventsUntil.current) return;
          onUserSeek(e.currentTarget.currentTime);
        }}
        onError={(e) => {
          const v = e.currentTarget;
          // MEDIA_ERR_ABORTED (1) fires during teardown/seek churn — src
          // swaps and removeAttribute + load() on switch drop readyState to
          // 0, and an autoplay-blocked guest never fires `playing` to clear
          // the card. While a stream is attached, aborts are churn, not
          // failure: real network/decode errors arrive as codes 2–4 or fatal
          // HLS errors and still surface the card.
          if (v.error?.code === 1 && stream) return;
          setError('Video playback failed on this browser — try Embed Sync.');
        }}
        style={{
          width: '100%',
          height: '100%',
          background: '#000',
          display: 'block',
          border: `1px solid ${withAlpha(AppColors.moonlight, 0.08)}`,
        }}
      >
        {stream.subtitles.map((sub, i) => (
          <track key={sub.url} kind="subtitles" src={sub.url} label={sub.label} default={i === 0} />
        ))}
      </video>
      {error && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: 6,
            background: withAlpha(AppColors.inkDeep, 0.92),
            padding: 20,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            textAlign: 'center',
          }}
        >
          <Icon name="error_outline" size={28} color={AppColors.warmAmber} />
          <div style={{ ...AppTypography.outfitBold, fontSize: 14, color: AppColors.petalWhite }}>
            Direct HLS stream unavailable
          </div>
          <div style={{ fontSize: 12, color: Derived.textMuted, maxWidth: 340 }}>{error}</div>
          {canControlRoom && (
            <button
              type="button"
              className="bare-button"
              onClick={onFallbackToEmbed}
              style={{
                marginTop: 4,
                padding: '8px 16px',
                borderRadius: 999,
                background: AppColors.deepRose,
                color: AppColors.petalWhite,
                ...AppTypography.outfitBold,
                fontSize: 12.5,
              }}
            >
              Switch to Embed Sync
            </button>
          )}
        </div>
      )}
      {needsTapToSync && room.state === 'playing' && (
        <button
          type="button"
          className="bare-button"
          aria-label="Tap to sync and play"
          onClick={handleTapToSync}
          style={{
            position: 'absolute',
            inset: 0,
            background: withAlpha(AppColors.inkDeep, 0.62),
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            cursor: 'pointer',
            zIndex: 5,
          }}
        >
          <div
            style={{
              width: 58,
              height: 58,
              borderRadius: '50%',
              background: AppColors.deepRose,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon name="play_arrow" size={32} color={AppColors.petalWhite} />
          </div>
          <div style={{ ...AppTypography.outfitBold, fontSize: 14, color: AppColors.petalWhite }}>
            Tap to sync &amp; play
          </div>
        </button>
      )}
    </div>
  );
}
