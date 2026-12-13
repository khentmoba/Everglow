// Our Journal preview card for the Places & Keepsakes zone.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { AppTypography } from '../../core/theme/typography';
import { useAuth } from '../../core/services/auth';
import { useInstantSource } from '../../core/utils/liveSource';
import { journalService, type JournalEntry } from '../journal/journalService';
import { DASHBOARD_SNAPSHOT_KEYS } from './dashboardLive';
import { FeatureSection, SectionPillLink } from './FeatureSection';

const HUE = AppColors.softLavender;

export function JournalPreview() {
  const me = useAuth().currentUser ?? 'none';
  const navigate = useNavigate();
  const [retryKey, setRetryKey] = useState(0);
  const [streamFailed, setStreamFailed] = useState(false);
  // onError + retryKey: a dead stream must surface as an error with retry,
  // not sit on "Loading…" forever (finding 3).
  const entries = useInstantSource<JournalEntry[] | null>(DASHBOARD_SNAPSHOT_KEYS.journal(me), () => journalService.watchPreview(12), [retryKey], null, () => setStreamFailed(true));
  // A stream that died after a snapshot landed must not read as fresh:
  // clear the failure flag when real data arrives, otherwise the card
  // shows a "couldn't refresh" hint over the saved entries (Letterbox pattern).
  useEffect(() => {
    if (entries != null) setStreamFailed(false);
  }, [entries]);

  const count = entries?.length ?? 0;
  const pinned = entries?.filter((e) => e.isPinned).length ?? 0;
  const totalWords = entries?.reduce((s, e) => s + e.wordCount, 0) ?? 0;
  const recent = entries?.slice(0, 3) ?? [];

  const subtitle = streamFailed && entries == null
    ? 'couldn’t load reflections'
    : streamFailed
      ? 'showing saved reflections · could not refresh'
      : !entries
        ? 'loading reflections…'
        : count === 0
          ? 'write your first memory'
          : `${count} ${count === 1 ? 'entry' : 'entries'}${pinned > 0 ? ` · ${pinned} pinned` : ''} · ${totalWords.toLocaleString()} words`;

  return (
    <FeatureSection
      icon="auto_stories"
      hue={HUE}
      title="Our Journal"
      subtitle={subtitle}
      trailing={<SectionPillLink label="Read" hue={HUE} onTap={() => navigate('/journal')} />}
      onTap={() => navigate('/journal')}
    >
      {streamFailed && entries != null && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          <span style={{ ...AppTypography.outfitMuted, fontSize: 12, flex: 1 }}>Showing saved entries — couldn’t refresh.</span>
          <button
            type="button"
            className="bare-button"
            onClick={(e) => {
              e.stopPropagation();
              setStreamFailed(false);
              setRetryKey((k) => k + 1);
            }}
            style={{ minHeight: 44, padding: '6px 14px', borderRadius: 999, background: withAlpha(HUE, 0.16), color: AppColors.petalWhite, ...AppTypography.outfitBold, fontSize: 12 }}
          >
            Retry
          </button>
        </div>
      )}
      {streamFailed && entries == null ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ ...AppTypography.outfitMuted, fontSize: 12, flex: 1 }}>Couldn’t load your journal.</span>
          <button
            type="button"
            className="bare-button"
            onClick={(e) => {
              // The card itself navigates on tap (FeatureSection onTap); a
              // retry must stay on the card, like SectionPillLink does.
              e.stopPropagation();
              setStreamFailed(false);
              setRetryKey((k) => k + 1);
            }}
            style={{ minHeight: 44, padding: '6px 14px', borderRadius: 999, background: withAlpha(HUE, 0.16), color: AppColors.petalWhite, ...AppTypography.outfitBold, fontSize: 12 }}
          >
            Retry
          </button>
        </div>
      ) : entries == null ? (
        <div style={{ ...AppTypography.outfitMuted, fontSize: 12 }}>Loading…</div>
      ) : recent.length === 0 ? (
        <div style={{ ...AppTypography.outfitMuted, fontSize: 12.5 }}>Write your first shared reflection</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {recent.map((e) => (
            <div
              key={e.id}
              style={{
                padding: '9px 11px',
                borderRadius: AppRadius.md,
                background: withAlpha(HUE, 0.07),
                border: `1px solid ${withAlpha(HUE, 0.16)}`,
              }}
            >
              <div className="ellipsis" style={{ ...AppTypography.outfitBold, fontSize: 12.5, color: AppColors.petalWhite }}>
                {e.title}
              </div>
              <div className="clamp-2" style={{ ...AppTypography.outfitWhite, fontSize: 11.5, color: withAlpha(AppColors.petalWhite, 0.65), marginTop: 2 }}>
                {e.content}
              </div>
            </div>
          ))}
        </div>
      )}
    </FeatureSection>
  );
}
