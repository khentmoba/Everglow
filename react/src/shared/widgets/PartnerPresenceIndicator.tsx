// Port of lib/shared/widgets/partner_presence_indicator.dart.
import { useState } from 'react';
import type { DocumentData, DocumentSnapshot, Timestamp } from 'firebase/firestore';
import { AgentMode } from '../../core/agent/agentMode';
import { useAuth } from '../../core/services/auth';
import { ONLINE_THRESHOLD_MS } from '../../core/services/presence';
import { loadFirestore } from '../../core/services/firebaseApp';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppTypography } from '../../core/theme/typography';
import { snapshots, just, lazySource, useSourceState, useVisibleInterval, withFirestoreTimeout, type Source } from '../../core/utils/liveSource';

type PresenceData = {
  isOnline: boolean;
  lastSeen?: Date;
};

function watchPartnerPresence(partnerUid: string): Source<PresenceData> {
  if (AgentMode.demo) {
    return just({ isOnline: false, lastSeen: undefined });
  }
  return withFirestoreTimeout(
    lazySource(async () => {
      const { db, fs } = await loadFirestore();
      const ref = fs.doc(db, 'presence', partnerUid);
      return snapshots<DocumentSnapshot<DocumentData>, PresenceData>(
        (next, err) => fs.onSnapshot(ref, next, err),
        (snap) => {
          if (!snap.exists()) return { isOnline: false };
          const data = snap.data() ?? {};
          const ls = data.lastSeen as Timestamp | undefined;
          const lastSeen = ls && typeof ls.toDate === 'function' ? ls.toDate() : undefined;
          return {
            isOnline: Boolean(data.isOnline),
            lastSeen,
          };
        },
      );
    }),
    { label: 'partner-presence', idleMs: 240_000 },
  );
}

function formatAgo(ms: number): string {
  const mins = Math.floor(ms / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export function PartnerPresenceIndicator({ fontSize = 10 }: { fontSize?: number }) {
  const auth = useAuth();
  const [now, setNow] = useState(() => Date.now());
  const partnerUid = auth.partnerUid;
  const partnerName = auth.partnerName;

  useVisibleInterval(() => setNow(Date.now()), 30_000, { onResume: true });

  const [retryKey, setRetryKey] = useState(0);
  const {
    value: presence,
    error: presenceError,
    loading: presenceLoading,
  } = useSourceState<PresenceData>(
    () => (partnerUid ? watchPartnerPresence(partnerUid) : just({ isOnline: false })),
    [partnerUid, retryKey],
    { isOnline: false },
  );

  if (!auth.isCoupleUser) return null;

  const mutedText = { ...AppTypography.outfitWhite, fontSize, color: withAlpha(AppColors.roseQuartz, 0.5), fontWeight: 400 };
  if (!partnerUid) return <span style={mutedText}>{partnerName} · linking...</span>;

  const dotBase = { width: 8, height: 8, borderRadius: '50%', flexShrink: 0 } as const;

  if (presenceError != null) {
    return (
      <button
        type="button"
        className="bare-button"
        onClick={() => setRetryKey((k) => k + 1)}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          padding: '2px 4px',
          ...AppTypography.outfitWhite,
          fontSize,
          color: withAlpha(AppColors.roseQuartz, 0.6),
          fontWeight: 400,
        }}
      >
        <span style={{ ...dotBase, background: withAlpha(AppColors.roseQuartz, 0.35) }} />
        Couldn’t tell if {partnerName} is online · retry
      </button>
    );
  }

  // Same threshold as isOnlineAt/Canvas: the heartbeat is 180s and hidden
  // tabs skip beats, so a 5min window flickered the partner offline while
  // Canvas and the server still considered them online.
  const freshOnline =
    presence.isOnline &&
    (!presenceLoading || !presence.lastSeen || now - presence.lastSeen.getTime() < ONLINE_THRESHOLD_MS);

  if (!freshOnline && !presence.lastSeen) return <span style={mutedText}>{partnerName} · not online yet</span>;

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span
        style={{
          ...dotBase,
          background: freshOnline ? AppColors.success : withAlpha(AppColors.roseQuartz, 0.6),
          boxShadow: freshOnline ? `0 0 6px ${withAlpha(AppColors.success, 0.7)}` : undefined,
        }}
      />
      <span
        style={{
          ...AppTypography.outfitWhite,
          fontSize,
          color: freshOnline ? AppColors.success : withAlpha(AppColors.roseQuartz, 0.85),
          fontWeight: 500,
        }}
      >
        {freshOnline ? `${partnerName} is active` : `Active ${formatAgo(now - presence.lastSeen!.getTime())} ago`}
      </span>
    </span>
  );
}
