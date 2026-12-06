// Our Journal preview card for the Places & Keepsakes zone.
import { useNavigate } from 'react-router';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { AppTypography } from '../../core/theme/typography';
import { useInstantSource } from '../../core/utils/liveSource';
import { journalService, type JournalEntry } from '../journal/journalService';
import { DASHBOARD_SNAPSHOT_KEYS } from './dashboardLive';
import { FeatureSection, SectionPillLink } from './FeatureSection';

const HUE = AppColors.softLavender;

export function JournalPreview() {
  const navigate = useNavigate();
  const entries = useInstantSource<JournalEntry[] | null>(DASHBOARD_SNAPSHOT_KEYS.journal, () => journalService.watchPreview(12), [], null);

  const count = entries?.length ?? 0;
  const pinned = entries?.filter((e) => e.isPinned).length ?? 0;
  const totalWords = entries?.reduce((s, e) => s + e.wordCount, 0) ?? 0;
  const recent = entries?.slice(0, 3) ?? [];

  const subtitle = !entries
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
      {entries == null ? (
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
