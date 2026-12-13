// Bucket List preview card for the Places & Keepsakes zone.
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { linear } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { useInstantSource } from '../../core/utils/liveSource';
import { Icon } from '../../shared/widgets/Icon';
import { FeatureSection, SectionPillLink } from '../dashboard/FeatureSection';
import { bucketListService, type BucketItem } from './bucketListService';

const HUE = AppColors.blushGold;

export function BucketListPreview() {
  const navigate = useNavigate();
  const [retryKey, setRetryKey] = useState(0);
  const [streamFailed, setStreamFailed] = useState(false);
  // onError + retryKey: a dead stream must surface as an error with retry,
  // not sit on "Loading…" forever (finding 3).
  const items = useInstantSource<BucketItem[] | null>('dash:bucket:12', () => bucketListService.watchPreview(12), [retryKey], null, () => setStreamFailed(true));
  // Clear the failure flag when a fresh preview lands; until then the
  // stale banner below keeps saved wishes from reading as live.
  useEffect(() => {
    if (items != null) setStreamFailed(false);
  }, [items]);

  const completed = items ? items.filter((i) => i.status === 'completed').length : 0;
  const total = items ? items.length : 0;
  const progress = total > 0 ? completed / total : 0;
  const wishes = items ? items.filter((i) => i.status === 'wish').slice(0, 3) : [];

  const subtitle = streamFailed && items == null
    ? 'couldn’t load dreams'
    : streamFailed
      ? 'showing saved dreams · could not refresh'
      : !items
        ? 'loading dreams…'
        : total === 0
          ? 'plant your first star together'
          : completed > 0
            ? `${completed} of ${total} fulfilled · ${Math.round(progress * 100)}%`
            : `${total} ${total === 1 ? 'dream' : 'dreams'} wishing to come true`;

  return (
    <FeatureSection
      icon="auto_awesome"
      hue={HUE}
      title="Our Bucket List"
      subtitle={subtitle}
      trailing={<SectionPillLink label="Dreams" hue={HUE} onTap={() => navigate('/bucket-list')} />}
      onTap={() => navigate('/bucket-list')}
    >
      <div style={{ height: 5, borderRadius: 999, background: withAlpha(HUE, 0.12), overflow: 'hidden', marginBottom: 12 }}>
        <div
          style={{
            width: `${Math.max(progress > 0 ? 4 : 0, progress * 100).toFixed(1)}%`,
            height: '100%',
            background: linear([AppColors.auroraGold, AppColors.blushGold]),
            borderRadius: 999,
          }}
        />
      </div>

      {streamFailed && items != null && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <span style={{ ...AppTypography.outfitMuted, fontSize: 12, flex: 1 }}>Showing saved dreams — couldn’t refresh.</span>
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
      {streamFailed && items == null ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ ...AppTypography.outfitMuted, fontSize: 12, flex: 1 }}>Couldn’t load your bucket list.</span>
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
      ) : items == null ? (
        <div style={{ ...AppTypography.outfitMuted, fontSize: 12 }}>Loading…</div>
      ) : wishes.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {wishes.map((w) => (
            <div
              key={w.id}
              style={{
                padding: '9px 11px',
                borderRadius: AppRadius.md,
                background: withAlpha(HUE, 0.07),
                border: `1px solid ${withAlpha(HUE, 0.16)}`,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <Icon name="star_outline" size={15} color={HUE} />
              <span className="ellipsis" style={{ ...AppTypography.outfitBold, fontSize: 12.5, color: AppColors.petalWhite, flex: 1 }}>
                {w.title}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div
          style={{
            padding: '10px 0',
            textAlign: 'center',
            ...AppTypography.outfitWhite,
            fontSize: 12,
            color: withAlpha(AppColors.petalWhite, 0.6),
          }}
        >
          All wishes are becoming memories
        </div>
      )}
    </FeatureSection>
  );
}
