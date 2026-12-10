// Port of lib/features/chat/presentation/screens/sanctuary_chat_screen.dart,
// widgets/chat_bubble.dart and widgets/pulsing_heart_loader.dart.
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AgentMode } from '../../core/agent/agentMode';
import { useController } from '../../core/anim/controller';
import { useAuth } from '../../core/services/auth';
import { loadFirestore } from '../../core/services/firebaseApp';
import { Logger } from '../../core/system/logger';
import { AppColors, Derived, M3Scheme, withAlpha } from '../../core/theme/colors';
import { AppSpacing } from '../../core/theme/layout';
import { Curves, motionReduced, orZero } from '../../core/theme/motion';
import { lineHeight } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { copyTextToClipboard } from '../../shared/utils/clipboard';
import { displayNameFor } from '../../shared/utils/text';
import { useDraft } from '../../shared/utils/draft';
import { TextButton } from '../../shared/widgets/Dialogs';
import { EverglowBackground } from '../../shared/widgets/EverglowBackground';
import { EverglowFeatureHeader } from '../../shared/widgets/EverglowFeatureHeader';
import { FadeIn } from '../../shared/widgets/FadeIn';
import { Icon } from '../../shared/widgets/Icon';
import { PartnerPresenceIndicator } from '../../shared/widgets/PartnerPresenceIndicator';
import { Tooltip } from '../../shared/widgets/Tooltip';
import { chatService, type ChatMessage } from './chatService';

type AuthError = 'not_authenticated' | 'cinema_only' | 'not_couple_user';
type StreamState = { data: ChatMessage[] | null; error: unknown; done: boolean };

// content-visibility:auto rows unlock at their real height when scrolled
// near; without CSS scroll anchoring that expansion shifts the reading
// position, so browsers lacking overflow-anchor (e.g. iOS Safari) skip the
// guard entirely. Same feature check as MangaReaderPage.
const supportsOverflowAnchor =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('overflow-anchor', 'auto');

const isSameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** DateFormat('h:mm a'). */
function formatTime(d: Date): string {
  const h = d.getHours() % 12 === 0 ? 12 : d.getHours() % 12;
  return `${h}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
}

function dayLabel(date: Date): string {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diff = Math.round((today.getTime() - d.getTime()) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return `${WEEKDAYS[date.getDay()]}, ${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

function copyText(text: string) {
  void copyTextToClipboard(text, { snackOptions: { duration: 1000, background: AppColors.velvet } });
}

/**
 * An optimistic message disappears once its server copy arrives. Exact
 * clientId match first (immune to slow sends and clock skew); legacy
 * messages without one fall back to the nearest same sender+text copy
 * within 10 minutes.
 */
function mergeMessages(server: ChatMessage[], optimistic: ChatMessage[]): { merged: ChatMessage[]; remaining: ChatMessage[] } {
  if (optimistic.length === 0) return { merged: server, remaining: optimistic };
  const matched = new Set<string>();
  const remaining: ChatMessage[] = [];
  for (const opt of optimistic) {
    if (opt.isFailed) {
      remaining.push(opt);
      continue;
    }
    const clientId = opt.clientId ?? opt.id;
    let hit = server.find((srv) => !matched.has(srv.id) && srv.clientId != null && srv.clientId === clientId);
    if (!hit) {
      let bestDiff = 10 * 60_000;
      for (const srv of server) {
        if (matched.has(srv.id) || srv.sender !== opt.sender || srv.text !== opt.text) continue;
        const diff = Math.abs(srv.timestamp.getTime() - opt.timestamp.getTime());
        if (diff < bestDiff) {
          bestDiff = diff;
          hit = srv;
        }
      }
    }
    if (hit) matched.add(hit.id);
    else remaining.push(opt);
  }
  const merged = [...server, ...remaining].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
  return { merged, remaining: remaining.length === optimistic.length ? optimistic : remaining };
}

export function SanctuaryPage() {
  const auth = useAuth();
  const currentUser = auth.currentUser ?? 'unknown';
  const [text, setText, clearDraft] = useDraft('chat:sanctuary');
  const [optimistic, setOptimistic] = useState<ChatMessage[]>([]);
  const [authChecked, setAuthChecked] = useState(false);
  const [authError, setAuthError] = useState<AuthError | null>(null);
  const [connection, setConnection] = useState(0);
  const [stream, setStream] = useState<StreamState>({ data: null, error: null, done: false });
  const [olderMessages, setOlderMessages] = useState<ChatMessage[]>([]);
  const [olderExhausted, setOlderExhausted] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const scrollAnim = useRef(0);
  const nearBottomRef = useRef(true);
  const prevMessageCountRef = useRef(0);
  const prevLiveRef = useRef<ChatMessage[]>([]);
  // Bumped on every (re)connect so an in-flight older-page fetch from the
  // previous session can never apply its results after the reset.
  const olderGenerationRef = useRef(0);
  // scrollHeight captured at the moment an older page is applied, tied to the
  // exact ids being inserted: the layout effect consumes it only when those
  // ids actually appear, so appends during the fetch can't steal the anchor.
  const prependAnchorRef = useRef<{ height: number; ids: Set<string> } | null>(null);

  const checkAuthAndConnect = useCallback(() => {
    const fail = (e: AuthError) => {
      setAuthChecked(true);
      setAuthError(e);
    };
    if (!auth.hasActiveSession) return fail('not_authenticated');
    if (auth.isCinemaOnlyUser) return fail('cinema_only');
    if (!auth.isCoupleUser) return fail('not_couple_user');
    const uid = auth.uid;
    if (uid == null && !auth.isOfflineMode) return fail('not_authenticated');
    if (!AgentMode.isActive.value && !auth.isOfflineMode && uid != null) {
      void loadFirestore()
        .then(({ db, fs }) => fs.setDoc(fs.doc(db, 'users', uid), { username: auth.currentUser, updatedAt: fs.serverTimestamp() }, { merge: true }))
        .catch((e) => Logger.e('Sanctuary: failed to ensure user doc', e));
    }
    void auth.refreshPartnerLink();
    setAuthChecked(true);
    setAuthError(null);
    setConnection((c) => c + 1);
  }, [auth]);

  useEffect(() => {
    checkAuthAndConnect();
    // Like initState: checked once; Reset & Retry checks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (connection === 0) return;
    setStream({ data: null, error: null, done: false });
    setOlderMessages([]);
    setOlderExhausted(false);
    setOlderFailed(false);
    setLoadingOlder(false);
    prevMessageCountRef.current = 0;
    prevLiveRef.current = [];
    prependAnchorRef.current = null;
    olderGenerationRef.current += 1;
    return chatService.watchMessages()({
      data: (data) => {
        // Retain messages the live newest-50 window just evicted at its old
        // end (before the new seam, in doc order) into the older set — otherwise
        // once pages are loaded, seam messages end up in neither set and a
        // permanent gap opens. Middle-window removals aren't retained.
        const prevLive = prevLiveRef.current;
        prevLiveRef.current = data;
        if (prevLive.length > 0 && data.length > 0) {
          const newIds = new Set(data.map((m) => m.id));
          // Doc-order seam: everything before the new oldest message in the
          // previous window that vanished was evicted by the limit(50) window.
          // Index-based, not timestamp-based, so a same-millisecond neighbor
          // before the seam is retained too. (Seam doc absent from prevLive
          // falls back to the timestamp comparison.)
          const seamIndex = prevLive.findIndex((m) => m.id === data[0].id);
          const seamPrev =
            seamIndex >= 0
              ? prevLive.slice(0, seamIndex)
              : prevLive.filter((m) => m.timestamp.getTime() < data[0].timestamp.getTime());
          const evicted = seamPrev.filter((m) => !newIds.has(m.id));
          if (evicted.length > 0) {
            setOlderMessages((older) => {
              const ids = new Set(older.map((m) => m.id));
              const fresh = evicted.filter((m) => !ids.has(m.id));
              if (fresh.length === 0) return older;
              const merged = [...fresh, ...older].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
              // Same DOM bound as manual paging (see loadOlderMessages):
              // drop from the seam (newest end), never the freshly retained
              // rows at the oldest end, so backward paging still progresses.
              const MAX_OLDER = 300;
              if (merged.length <= MAX_OLDER) return merged;
              const excess = merged.length - MAX_OLDER;
              const freshIds = new Set(fresh.map((m) => m.id));
              let toDrop = excess;
              const kept: typeof merged = [];
              for (let i = 0; i < merged.length; i++) {
                if (toDrop > 0 && !freshIds.has(merged[i].id) && i >= merged.length - excess) {
                  toDrop--;
                  continue;
                }
                kept.push(merged[i]);
              }
              return kept.length === merged.length ? merged.slice(merged.length - MAX_OLDER) : kept;
            });
          }
        }
        setStream({ data, error: null, done: false });
      },
      error: (error) => setStream({ data: null, error, done: false }),
      done: () => setStream((s) => ({ ...s, done: true })),
    });
  }, [connection]);

  const resetAndRetry = async () => {
    setAuthChecked(false);
    setAuthError(null);
    if (auth.user) {
      const forced = await Promise.race([
        auth.user.getIdToken(true).then(() => true, () => false),
        new Promise<boolean>((resolve) => {
          window.setTimeout(() => resolve(false), 3000);
        }),
      ]);
      if (!forced) Logger.e('Token refresh failed or timed out');
    }
    checkAuthAndConnect();
  };

  const scrollToBottom = useCallback((animated = true) => {
    const el = list.current;
    if (!el) return;
    cancelAnimationFrame(scrollAnim.current);
    const target = el.scrollHeight - el.clientHeight;
    if (!animated || orZero(300) === 0) {
      el.scrollTop = target;
      return;
    }
    const from = el.scrollTop;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 300);
      el.scrollTop = from + (el.scrollHeight - el.clientHeight - from) * Curves.easeOut(t);
      if (t < 1) scrollAnim.current = requestAnimationFrame(step);
    };
    scrollAnim.current = requestAnimationFrame(step);
  }, []);
  useEffect(() => () => cancelAnimationFrame(scrollAnim.current), []);

  // Older pages fetched on demand sit before the live newest-50 window.
  const seenServerIds = new Set<string>();
  const serverAll = [...olderMessages, ...(stream.data ?? [])].filter((m) => {
    if (seenServerIds.has(m.id)) return false;
    seenServerIds.add(m.id);
    return true;
  });
  const { merged, remaining } = mergeMessages(serverAll, optimistic);
  const messages = merged.filter((m) => !(m.sender === 'System' && m.text === 'DIAGNOSTIC_CHECK'));
  useEffect(() => {
    if (remaining !== optimistic) setOptimistic(remaining);
  }, [remaining, optimistic]);

  const lastId = messages.length > 0 ? messages[messages.length - 1].id : '';
  useLayoutEffect(() => {
    if (messages.length === 0) return;
    // The anchored older page just landed: shift by the height delta and
    // stay put — never let the bottom-follow logic below hijack her reading
    // position. Until its ids appear, leave the anchor pending and run the
    // normal logic below (appends during the fetch keep their own behavior).
    const anchor = prependAnchorRef.current;
    if (anchor != null && messages.some((m) => anchor.ids.has(m.id))) {
      const el = list.current;
      if (el) el.scrollTop += el.scrollHeight - anchor.height;
      prependAnchorRef.current = null;
      prevMessageCountRef.current = messages.length;
      return;
    }
    const isFirstBatch = prevMessageCountRef.current === 0;
    prevMessageCountRef.current = messages.length;
    const last = messages[messages.length - 1];
    const isOwn = last.sender === currentUser;
    // Only follow the bottom when Clair is already there (or she just sent
    // the message); never hijack her position while she reads older chat.
    if (isFirstBatch || isOwn || nearBottomRef.current) {
      scrollToBottom();
    } else {
      const el = list.current;
      if (el && el.scrollHeight - el.clientHeight - el.scrollTop > 400) setShowScrollButton(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length, lastId]);

  const loadOlderMessages = async () => {
    const oldest = olderMessages[0] ?? stream.data?.[0];
    if (loadingOlder || !oldest) return;
    const generation = olderGenerationRef.current;
    setLoadingOlder(true);
    setOlderFailed(false);
    try {
      const page = await chatService.fetchOlderMessages(oldest, 50);
      // A reconnect during the fetch reset the session: discard this page.
      if (generation !== olderGenerationRef.current) return;
      if (page.length === 0) {
        setOlderExhausted(true);
        return;
      }
      setOlderExhausted(page.length < 50);
      const existing = new Set([...olderMessages.map((m) => m.id), ...(stream.data ?? []).map((m) => m.id)]);
      const fresh = page.filter((m) => !existing.has(m.id));
      if (fresh.length === 0) return;
      // Anchor now — at apply time, against the ids being inserted — not
      // before the await, where any append would consume it wrongly.
      const el = list.current;
      if (el) prependAnchorRef.current = { height: el.scrollHeight, ids: new Set(fresh.map((m) => m.id)) };
      setOlderMessages((prev) => {
        const ids = new Set(prev.map((m) => m.id));
        const add = fresh.filter((m) => !ids.has(m.id));
        if (add.length === 0) return prev;
        const merged = [...add, ...prev].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
        // Bound retained older history WITHOUT discarding the page just
        // fetched: every loaded page stays mounted as full DOM rows on iOS
        // Safari (no content-visibility guard there), so unbounded paging
        // gets jankier with each tap. When over the cap, drop rows from the
        // seam (newest end of the older set, where the live window overlaps)
        // instead of the oldest end — backward paging must always progress,
        // and dropping the fresh page here looped the same refetch forever.
        const MAX_OLDER = 300;
        if (merged.length <= MAX_OLDER) return merged;
        const excess = merged.length - MAX_OLDER;
        const addIds = new Set(add.map((m) => m.id));
        let dropped = 0;
        const kept: typeof merged = [];
        // Walk newest -> oldest, dropping non-fresh rows first.
        for (let i = merged.length - 1; i >= 0 && dropped < excess; i--) {
          if (!addIds.has(merged[i].id)) dropped++;
        }
        for (let i = 0; i < merged.length; i++) {
          if (dropped > 0 && !addIds.has(merged[i].id) && i >= merged.length - excess) {
            dropped--;
            continue;
          }
          kept.push(merged[i]);
        }
        return kept.length === merged.length ? merged.slice(merged.length - MAX_OLDER) : kept;
      });
    } catch (e) {
      if (generation !== olderGenerationRef.current) return;
      Logger.e('Sanctuary: loading older messages failed', e);
      setOlderFailed(true);
    } finally {
      if (generation === olderGenerationRef.current) setLoadingOlder(false);
    }
  };

  const markFailed = useCallback(
    (id: string, failed: boolean) =>
      setOptimistic((list) =>
        list.map((m) =>
          m.id === id
            ? { ...m, isFailed: failed, isOptimistic: !failed, ...(failed ? {} : { timestamp: new Date() }) }
            : m,
        ),
      ),
    [],
  );

  const dismissMessage = useCallback((id: string) => {
    setOptimistic((list) => list.filter((m) => m.id !== id));
  }, []);

  const sendMessage = () => {
    const words = text.trim();
    if (words === '') return;
    const tempId = `optimistic_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    setOptimistic((list) => [
      ...list,
      {
        id: tempId,
        clientId: tempId,
        sender: currentUser,
        senderUid: auth.uid ?? 'anonymous',
        text: words,
        timestamp: new Date(),
        isOptimistic: true,
      },
    ]);
    clearDraft();
    chatService.sendMessage(words, currentUser, auth.uid ?? 'anonymous', tempId).catch((e) => {
      Logger.e('Sanctuary send failed', e);
      markFailed(tempId, true);
    });
  };

  const retryMessage = useCallback(
    (msg: ChatMessage) => {
      markFailed(msg.id, false);
      chatService.sendMessage(msg.text, msg.sender, auth.uid ?? 'anonymous', msg.clientId ?? msg.id).catch((e) => {
        Logger.e('Sanctuary send failed', e);
        markFailed(msg.id, true);
      });
    },
    [auth.uid, markFailed],
  );

  const canSend = authChecked && authError == null && text.trim() !== '';
  // The live window is the newest 50; a full window means older history may
  // exist. Once a page has loaded, keep offering more until a short page
  // says the beginning has been reached.
  const showLoadOlder = !olderExhausted && messages.length > 0 && (olderMessages.length > 0 || (stream.data?.length ?? 0) >= 50);

  let body: ReactNode;
  if (!authChecked) {
    body = (
      <Centered>
        <PulsingHeartLoader />
        <div style={{ height: 20 }} />
        <div style={{ ...AppTypography.bodyLarge, lineHeight: lineHeight(16), color: AppColors.roseQuartz }}>
          Verifying access...
        </div>
      </Centered>
    );
  } else if (authError != null) {
    body = <AuthErrorState error={authError} onRetry={() => void resetAndRetry()} />;
  } else if (stream.done && stream.data == null && stream.error == null) {
    body = (
      <ErrorState
        icon="cloud_off"
        title="Sanctuary is taking too long to respond"
        subtitle="Check your connection and try again."
        onRetry={() => void resetAndRetry()}
      />
    );
  } else if (stream.data == null && stream.error == null) {
    body = (
      <Centered>
        <PulsingHeartLoader />
        <div style={{ height: 20 }} />
        <div style={{ ...AppTypography.bodyLarge, lineHeight: lineHeight(16), color: AppColors.roseQuartz }}>
          Opening our sanctuary...
        </div>
        <div style={{ height: 10 }} />
        <TextButton onPressed={() => void resetAndRetry()}>
          <span style={{ ...AppTypography.bodySmall, lineHeight: lineHeight(12.5), color: withAlpha(AppColors.roseQuartz, 0.6) }}>
            Taking too long? Tap to retry
          </span>
        </TextButton>
      </Centered>
    );
  } else if (stream.error != null) {
    const error = String(stream.error);
    let title = 'Something went wrong';
    let detail = error.length > 120 ? `${error.slice(0, 120)}...` : error;
    if (error.includes('permission-denied')) {
      title = 'Access requires a linked account';
      detail = 'Please log out and log back in to refresh your session.';
    } else if (error.includes('unavailable') || error.includes('deadline-exceeded')) {
      title = 'The sanctuary is temporarily unavailable';
      detail = 'Please check your connection and try again.';
    }
    body = <ErrorState icon="cloud_off" title={title} subtitle={detail} onRetry={() => void resetAndRetry()} />;
  } else if (messages.length === 0) {
    body = (
      <Centered>
        <FadeIn direction="up" duration={250}>
          <div style={{ padding: AppSpacing.x2, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            <div style={{ width: 80, height: 80, borderRadius: '50%', boxShadow: `0 0 32px 4px ${Derived.glowRose}` }}>
              <Icon name="favorite" size={80} color={AppColors.roseQuartz} />
            </div>
            <div style={{ height: 20 }} />
            <div style={{ ...AppTypography.titleLarge, lineHeight: lineHeight(22), color: AppColors.roseQuartz }}>
              Our sanctuary is empty...
            </div>
            <div style={{ height: 8 }} />
            <div style={{ ...AppTypography.bodyMedium, lineHeight: lineHeight(14), color: withAlpha(AppColors.roseQuartz, 0.6) }}>
              Send the first message to start blooming
            </div>
          </div>
        </FadeIn>
      </Centered>
    );
  } else {
    body = (
      <div
        ref={list}
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          const dist = el.scrollHeight - el.clientHeight - el.scrollTop;
          nearBottomRef.current = dist <= 120;
          const show = dist > 400;
          if (show !== showScrollButton) setShowScrollButton(show);
        }}
        className="no-scrollbar"
        style={{ position: 'absolute', inset: 0, overflowY: 'auto', padding: '20px 16px 24px', boxSizing: 'border-box' }}
      >
        {showLoadOlder && (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '2px 0 14px' }}>
            <button
              type="button"
              className="bare-button"
              disabled={loadingOlder}
              onClick={() => void loadOlderMessages()}
              style={{
                padding: '9px 16px',
                borderRadius: 999,
                background: AppColors.silk,
                border: `1px solid ${Derived.border}`,
                boxSizing: 'border-box',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                ...AppTypography.outfitBold,
                fontSize: 12.5,
                lineHeight: lineHeight(12.5),
                color: AppColors.roseQuartz,
                opacity: loadingOlder ? 0.6 : 1,
              }}
            >
              <Icon name="history" size={15} color={AppColors.roseQuartz} />
              {loadingOlder ? 'Loading older messages…' : olderFailed ? 'Try again — load older messages' : 'Load older messages'}
            </button>
          </div>
        )}
        {messages.map((message, index) => {
          const isMe = message.sender === currentUser;
          const prev = index > 0 ? messages[index - 1] : null;
          const isGrouped =
            prev != null && prev.sender === message.sender && message.timestamp.getTime() - prev.timestamp.getTime() < 5 * 60_000;
          const showDayHeader = prev == null || !isSameDay(message.timestamp, prev.timestamp);
          // Skip off-screen layout only outside the newest tail: at the tail,
          // Chromium measures skipped rows at the 80px placeholder, so
          // scroll-to-bottom lands short of the newest messages. Older rows
          // (including a just-prepended page) keep the guard from their first
          // render so their skipped size never flips after the anchor shift.
          const skipContent = supportsOverflowAnchor && index < messages.length - 20;
          return (
            <div
              key={message.id}
              style={skipContent ? { contentVisibility: 'auto', containIntrinsicSize: 'auto 80px' } : undefined}
            >
              {showDayHeader && <DayHeader date={message.timestamp} />}
              <div style={{ paddingTop: isGrouped ? 2 : 8 }}>
                <ChatBubble
                  message={message}
                  isMe={isMe}
                  showSender={!isGrouped}
                  onRetry={retryMessage}
                  onDismiss={dismissMessage}
                />
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden' }}>
      <EverglowBackground baseColor={AppColors.inkDeep} />
      <div
        style={{
          position: 'relative',
          height: '100%',
          maxWidth: 860,
          margin: '0 auto',
          padding:
            'var(--safe-top, env(safe-area-inset-top, 0px)) var(--safe-right, env(safe-area-inset-right, 0px)) var(--safe-bottom, env(safe-area-inset-bottom, 0px)) var(--safe-left, env(safe-area-inset-left, 0px))',
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <EverglowFeatureHeader
          title="Sanctuary"
          subtitle="our quiet corner"
          icon="favorite_border"
          hue={AppColors.auroraRose}
        />
        <div
          style={{
            padding: '2px 16px 12px',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px 12px',
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '5px 12px 5px 5px',
              borderRadius: 999,
              background: withAlpha(AppColors.moonlight, 0.06),
              border: `1px solid ${withAlpha(AppColors.moonlight, 0.1)}`,
            }}
          >
            <span
              aria-hidden
              style={{
                width: 26,
                height: 26,
                borderRadius: '50%',
                background: `linear-gradient(145deg, ${withAlpha(AppColors.auroraRose, 0.45)}, ${withAlpha(AppColors.deepRose, 0.2)})`,
                boxShadow: `inset 0 0 0 1px ${withAlpha(AppColors.auroraRose, 0.45)}`,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                ...AppTypography.cormorantBoldWhite,
                fontSize: 15,
                lineHeight: 1,
              }}
            >
              {auth.partnerName.charAt(0)}
            </span>
            <PartnerPresenceIndicator fontSize={12.5} />
          </div>
          <span style={{ ...AppTypography.handwrittenBody, fontSize: 18, lineHeight: 1.1, color: withAlpha(AppColors.blushGold, 0.85) }}>
            just the two of us
          </span>
        </div>
        <div style={{ position: 'relative', flex: 1, minHeight: 0 }}>
          {body}
          {showScrollButton && (
            <FadeInPlain duration={200} style={{ position: 'absolute', right: 8, bottom: 8 }}>
              <button
                type="button"
                className="bare-button"
                aria-label="Scroll to bottom"
                onClick={() => scrollToBottom()}
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: '50%',
                  background: Derived.surfaceGlass,
                  border: `1px solid ${Derived.border}`,
                  boxSizing: 'border-box',
                  boxShadow: `0 6px 16px ${withAlpha(AppColors.inkDeep, 0.25)}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Icon name="keyboard_arrow_down" size={20} color={Derived.textMuted} />
              </button>
            </FadeInPlain>
          )}
        </div>
        <InputArea text={text} onChange={setText} canSend={canSend} onSend={sendMessage} />
      </div>
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        textAlign: 'center',
      }}
    >
      {children}
    </div>
  );
}

/** animate_do FadeIn: opacity 0→1 with easeOut. */
function FadeInPlain({
  duration = 500,
  delay = 0,
  children,
  style,
}: {
  duration?: number;
  delay?: number;
  children: ReactNode;
  style?: React.CSSProperties;
}) {
  const controller = useController(duration);
  useEffect(() => {
    const timer = window.setTimeout(() => void controller.forward(), delay);
    return () => window.clearTimeout(timer);
  }, [controller, delay]);
  return <div style={{ ...style, opacity: Curves.easeOut(controller.value) }}>{children}</div>;
}

/** PulsingHeartLoader: animate_do Pulse (1 → 1.5 → 1, easeOut halves, 1500ms, forever) and a late fade-in caption. */
function PulsingHeartLoader() {
  const reduced = motionReduced();
  const heartRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const heart = heartRef.current;
    if (reduced) {
      if (heart) heart.style.transform = '';
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      if (document.hidden) {
        raf = 0;
        return;
      }
      const t = ((now - start) % 1500) / 1500;
      const scale = t < 0.5 ? 1 + 0.5 * Curves.easeOut(t / 0.5) : 1.5 - 0.5 * Curves.easeOut((t - 0.5) / 0.5);
      if (heart) heart.style.transform = `scale(${scale})`;
      raf = requestAnimationFrame(tick);
    };
    const onVisibility = () => {
      if (document.hidden) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
      } else if (!raf) {
        raf = requestAnimationFrame(tick);
      }
    };
    if (!document.hidden) raf = requestAnimationFrame(tick);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisibility);
      if (heart) heart.style.transform = '';
    };
  }, [reduced]);
  const caption = (
    <div style={{ ...AppTypography.outfitWhite, lineHeight: lineHeight(14), color: AppColors.roseQuartz, letterSpacing: 0.5 }}>
      Opening our sanctuary...
    </div>
  );
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <div ref={heartRef}>
        <Icon name="favorite" size={60} color={AppColors.deepRose} />
      </div>
      <div style={{ height: 16 }} />
      {reduced ? caption : <FadeInPlain delay={500}>{caption}</FadeInPlain>}
    </div>
  );
}

function ErrorState({ icon, title, subtitle, onRetry }: { icon: string; title: string; subtitle: string; onRetry: () => void }) {
  return (
    <Centered>
      <FadeIn direction="up" duration={400}>
        <div style={{ padding: AppSpacing.x2, display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <Icon name={icon} size={64} color={withAlpha(AppColors.roseQuartz, 0.4)} />
          <div style={{ height: 20 }} />
          <div style={{ ...AppTypography.bodyLarge, lineHeight: lineHeight(16), color: AppColors.roseQuartz }}>{title}</div>
          <div style={{ height: 8 }} />
          <div style={{ ...AppTypography.bodySmall, lineHeight: lineHeight(12.5), color: withAlpha(AppColors.roseQuartz, 0.6) }}>
            {subtitle}
          </div>
          <div style={{ height: 16 }} />
          <TextButton onPressed={onRetry} color={AppColors.roseQuartz}>
            Reset &amp; Retry
          </TextButton>
        </div>
      </FadeIn>
    </Centered>
  );
}

function AuthErrorState({ error, onRetry }: { error: AuthError; onRetry: () => void }) {
  const info =
    error === 'not_authenticated'
      ? { icon: 'lock_outline', title: 'You need to sign in', detail: 'Please go back and sign in with your passcode.' }
      : error === 'cinema_only'
        ? {
            icon: 'movie_filter',
            title: 'Cinema-only access',
            detail: "Your account doesn't have access to Sanctuary Chat. This feature is for Khent and Clair only.",
          }
        : { icon: 'heart_broken', title: 'Access restricted', detail: 'Sanctuary Chat is only available to linked partners.' };
  return <ErrorState icon={info.icon} title={info.title} subtitle={info.detail} onRetry={onRetry} />;
}

function DayHeader({ date }: { date: Date }) {
  const line = <div style={{ flex: 1, height: 1, background: Derived.divider }} />;
  return (
    <div style={{ padding: '24px 0', display: 'flex', alignItems: 'center' }}>
      {line}
      <span
        style={{
          padding: '0 16px',
          ...AppTypography.bodySmall,
          fontSize: 12,
          lineHeight: lineHeight(12),
          color: Derived.textMuted,
        }}
      >
        {dayLabel(date)}
      </span>
      {line}
    </div>
  );
}

const ChatBubble = memo(function ChatBubble({
  message,
  isMe,
  showSender,
  onRetry,
  onDismiss,
}: {
  message: ChatMessage;
  isMe: boolean;
  showSender: boolean;
  onRetry: (message: ChatMessage) => void;
  onDismiss: (id: string) => void;
}) {
  const press = useRef(0);
  const timeStr = formatTime(message.timestamp);
  const cancelPress = () => clearTimeout(press.current);
  return (
    <div style={{ display: 'flex', justifyContent: isMe ? 'flex-end' : 'flex-start' }}>
      <div
        aria-label={isMe ? `You at ${timeStr}` : `${message.sender} at ${timeStr}`}
        style={{
          maxWidth: '84%',
          padding: '3px 0',
          display: 'flex',
          flexDirection: 'column',
          alignItems: isMe ? 'flex-end' : 'flex-start',
        }}
      >
        {!isMe && showSender && (
          <div
            style={{
              padding: '0 0 7px 16px',
              ...AppTypography.bodySmall,
              lineHeight: lineHeight(12.5),
              color: AppColors.blushGold,
              fontWeight: 600,
            }}
          >
            {displayNameFor(message.sender)}
          </div>
        )}
        <div
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse') return;
            cancelPress();
            press.current = window.setTimeout(() => copyText(message.text), 500);
          }}
          onPointerUp={cancelPress}
          onPointerCancel={cancelPress}
          onPointerMove={cancelPress}
          style={{
            padding: '12px 16px 5px',
            background: isMe ? AppColors.roseDepths : AppColors.silk,
            boxShadow: message.isFailed ? `inset 0 0 0 1px ${AppColors.error}` : undefined,
            borderRadius: isMe ? '20px 20px 5px 20px' : '20px 20px 20px 5px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            boxSizing: 'border-box',
            maxWidth: '100%',
          }}
        >
          <div
            style={{
              ...AppTypography.bodyMedium,
              color: AppColors.petalWhite,
              fontSize: 16,
              fontWeight: 500,
              lineHeight: lineHeight(16, 1.5),
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              userSelect: 'text',
              cursor: 'text',
            }}
          >
            {message.text}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center' }}>
            <span
              style={{
                ...AppTypography.bodySmall,
                fontSize: 11,
                lineHeight: lineHeight(11),
                color: isMe ? withAlpha(AppColors.petalWhite, 0.8) : Derived.textMedium,
              }}
            >
              {timeStr}
            </span>
            {message.isOptimistic && (
              <>
                <div style={{ width: 6 }} />
                <Tooltip message="Sending">
                  <Icon name="schedule" size={14} color={AppColors.roseQuartz} />
                </Tooltip>
              </>
            )}
            <MessageActions onCopy={() => copyText(message.text)} />
          </div>
        </div>
        {message.isFailed && (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ ...AppTypography.bodySmall, lineHeight: lineHeight(12.5), color: AppColors.error }}>Not sent</span>
            <TextButton onPressed={() => onRetry(message)}>Retry</TextButton>
            <TextButton onPressed={() => onDismiss(message.id)}>Delete</TextButton>
          </div>
        )}
      </div>
    </div>
  );
});

/** PopupMenuButton with one "Copy message" item: a 44px button in a 48px tap slot, an M3 menu over it. */
function MessageActions({ onCopy }: { onCopy: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const [hovered, setHovered] = useState(false);
  return (
    <>
      <Tooltip message="Message actions">
        <div style={{ width: 48, height: 48, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <button
            ref={button}
            type="button"
            className="bare-button"
            aria-label="Message actions"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onClick={() => {
              const r = button.current!.getBoundingClientRect();
              const left = Math.min(Math.max(8, r.left), window.innerWidth - 8 - 112);
              const top = Math.min(Math.max(8, r.top), window.innerHeight - 8 - 64);
              setMenu({ left, top });
            }}
            style={{
              width: 44,
              height: 44,
              borderRadius: '50%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: hovered ? withAlpha(AppColors.petalWhite, 0.08) : 'transparent',
            }}
          >
            <Icon name="more_horiz" size={18} color={withAlpha(AppColors.petalWhite, 0.8)} />
          </button>
        </div>
      </Tooltip>
      {menu &&
        createPortal(
          <div onClick={() => setMenu(null)} style={{ position: 'fixed', inset: 0, zIndex: 850 }}>
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                position: 'fixed',
                left: menu.left,
                top: menu.top,
                minWidth: 112,
                padding: '8px 0',
                borderRadius: 4,
                background: AppColors.velvet,
                boxShadow: '0 1px 3px rgba(0,0,0,0.3), 0 4px 8px 3px rgba(0,0,0,0.15)',
              }}
            >
              <button
                type="button"
                className="bare-button"
                onClick={() => {
                  setMenu(null);
                  onCopy();
                }}
                style={{
                  width: '100%',
                  height: 48,
                  padding: '0 12px',
                  display: 'flex',
                  alignItems: 'center',
                  ...AppTypography.labelLarge,
                  lineHeight: lineHeight(14),
                  color: M3Scheme.onSurface,
                  whiteSpace: 'nowrap',
                }}
              >
                Copy message
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

/** The input bar: a silk pill holding a 1–4 line field and IconButton.filled. */
function InputArea({
  text,
  onChange,
  canSend,
  onSend,
}: {
  text: string;
  onChange: (t: string) => void;
  canSend: boolean;
  onSend: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, 52), 4 * 24 + 28)}px`;
  }, [text]);
  return (
    <div style={{ padding: '8px 16px 16px' }}>
      <div
        style={{
          padding: 6,
          background: AppColors.silk,
          borderRadius: 28,
          border: `1px solid ${Derived.border}`,
          display: 'flex',
          alignItems: 'flex-end',
        }}
      >
        <textarea
          ref={field}
          value={text}
          maxLength={1000}
          rows={1}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Leave a little love..."
          className="money-input"
          style={
            {
              flex: 1,
              minWidth: 0,
              height: 52,
              padding: '14px 16px',
              boxSizing: 'border-box',
              background: 'transparent',
              border: 'none',
              resize: 'none',
              overflowY: 'auto',
              ...AppTypography.bodyMedium,
              fontSize: 16,
              lineHeight: '24px',
              letterSpacing: 0.5,
              color: Derived.textHigh,
              caretColor: AppColors.roseQuartz,
              '--hint-color': Derived.textMedium,
              '--hint-size': '14px',
            } as React.CSSProperties
          }
        />
        <Tooltip message="Send message">
          <button
            type="button"
            className="bare-button"
            aria-label="Send message"
            disabled={!canSend}
            onClick={onSend}
            style={{
              width: 48,
              height: 48,
              flexShrink: 0,
              borderRadius: '50%',
              background: canSend ? AppColors.roseDepths : withAlpha(AppColors.moonlight, 0.06),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon name="arrow_upward" size={24} color={canSend ? AppColors.petalWhite : Derived.textDisabled} />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

