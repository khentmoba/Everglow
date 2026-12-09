// Port of lib/features/dashboard/presentation/widgets/xp_progress_section.dart.
import { useEffect, useState } from 'react';
import { Logger } from '../../core/system/logger';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppTypography } from '../../core/theme/typography';
import { readInstantSnapshot, writeInstantSnapshot } from '../../core/utils/liveSource';
import { Icon } from '../../shared/widgets/Icon';
import { XpProgressBar } from './XpProgressBar';
import { xpService, type UserProgress } from './xpService';

const zero = (uid: string): UserProgress => ({
  uid,
  xpTotal: 0,
  level: 1,
  streak: 0,
  lastActivity: new Date(),
});

export function XpProgressSection({ uid }: { uid: string | null }) {
  const [progress, setProgress] = useState<UserProgress | null>(() =>
    uid ? readInstantSnapshot<UserProgress>(`dash:xp:${uid}`, zero(uid)) : null,
  );
  const [hasError, setHasError] = useState(false);
  const [gotLiveData, setGotLiveData] = useState(false);
  const [attemptKey, setAttemptKey] = useState(0);

  useEffect(() => {
    if (!uid) {
      setProgress(null);
      setHasError(false);
      setGotLiveData(false);
      return;
    }
    setProgress(readInstantSnapshot<UserProgress>(`dash:xp:${uid}`, zero(uid)));
    setHasError(false);
    setGotLiveData(false);
    let cancelled = false;
    // watchProgress already retries internally (25s first-event budget ×
    // attempts + backoff + online re-attach via withFirestoreTimeout), so
    // this section must NOT retry again on top: a dead stream would burn the
    // wrapper's full budget three more times before hasError showed.
    // Terminal error only sets hasError; the seeded zero progress keeps the
    // ribbon rendering — unless no live data ever arrived, in which case the
    // error card below takes over so Clair can retry.
    const unsub = xpService.watchProgress(uid)({
      data: (data) => {
        if (cancelled) return;
        if (data) {
          writeInstantSnapshot(`dash:xp:${uid}`, data);
          setProgress(data);
          setHasError(false);
          setGotLiveData(true);
        }
      },
      error: (e) => {
        if (cancelled) return;
        Logger.e('[XpProgressSection] watchProgress error', e);
        setHasError(true);
      },
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [uid, attemptKey]);

  if (!uid) return null;
  if (hasError && !gotLiveData) {
    return (
      <div
        style={{
          height: 92,
          padding: '12px 16px',
          background: withAlpha(AppColors.velvet, 0.82),
          borderRadius: 24,
          border: `1px solid ${withAlpha(AppColors.moonlight, 0.1)}`,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <Icon name="cloud_off" size={20} color={withAlpha(AppColors.roseQuartz, 0.5)} />
        <div style={{ flex: 1 }}>
          <div style={{ ...AppTypography.outfitWhite, color: withAlpha(AppColors.petalWhite, 0.85), fontSize: 12.5, fontWeight: 600 }}>
            Couldn&apos;t load XP
          </div>
          <div style={{ ...AppTypography.outfitWhite, color: withAlpha(AppColors.petalWhite, 0.5), fontSize: 11 }}>
            Check connection and retry
          </div>
        </div>
        <button
          type="button"
          className="bare-button"
          onClick={() => setAttemptKey((k) => k + 1)}
          style={{
            padding: '7px 12px',
            borderRadius: 999,
            background: withAlpha(AppColors.deepRose, 0.22),
            border: `1px solid ${withAlpha(AppColors.deepRose, 0.35)}`,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <Icon name="refresh" size={14} color={AppColors.petalWhite} />
          <span style={{ ...AppTypography.outfitBold, fontSize: 12, color: AppColors.petalWhite }}>Retry</span>
        </button>
      </div>
    );
  }
  return <XpProgressBar progress={progress ?? zero(uid)} />;
}
