// Editorial photo mosaic preview for the Places & Keepsakes zone.
import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { AppTypography } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { useAuth } from '../../core/services/auth';
import { useMediaToken } from '../../core/utils/mediaToken';
import { displayGalleryUrl, galleryService, type MemoryPhoto } from '../gallery/galleryService';
import { DASHBOARD_SNAPSHOT_KEYS, useDashboardSection } from './dashboardLive';
import { FeatureSection, SectionPillLink } from './FeatureSection';
import { preloadImage } from './dashboardWarmup';

export function GalleryPreview() {
  const navigate = useNavigate();
  // Re-render on token rotation so <img> URLs pick up a fresh ?t= token.
  useMediaToken();
  const me = useAuth().currentUser ?? 'none';
  const { data: photos, phase, retry } = useDashboardSection<MemoryPhoto[] | null>(
    DASHBOARD_SNAPSHOT_KEYS.gallery(me),
    () => galleryService.getRecentPhotos(6),
    null,
  );

  useEffect(() => {
    if (!photos) return;
    for (const p of photos.slice(0, 6)) {
      preloadImage(displayGalleryUrl(p.thumbUrl || p.imageUrl));
    }
  }, [photos]);

  return (
    <FeatureSection
      icon="photo_library"
      hue={AppColors.roseQuartz}
      title="Memory Gallery"
      subtitle={
        phase === 'error' && photos == null
          ? 'could not load photos'
          : photos == null
            ? 'loading photos…'
            : photos.length === 0
              ? phase === 'error'
                ? 'could not refresh photos'
                : 'no photos yet'
              : phase === 'error'
                ? 'showing last photos · could not refresh'
                : `${photos.length} recent ${photos.length === 1 ? 'memory' : 'memories'}`
      }
      trailing={<SectionPillLink label="Album" hue={AppColors.roseQuartz} onTap={() => navigate('/gallery')} />}
      onTap={() => navigate('/gallery')}
    >
      {phase === 'error' && photos == null ? (
        <button
          type="button"
          className="bare-button"
          onClick={(e) => {
            e.stopPropagation();
            retry();
          }}
          style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10 }}
        >
          <Icon name="refresh" size={18} color={AppColors.roseQuartz} />
          <span style={{ ...AppTypography.outfitWhite, fontSize: 12.5, color: withAlpha(AppColors.petalWhite, 0.7) }}>
            Could not load photos — tap to retry.
          </span>
        </button>
      ) : photos == null ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              style={{ width: '100%', aspectRatio: '4 / 3', borderRadius: AppRadius.sm, background: AppColors.shimmerBase }}
            />
          ))}
        </div>
      ) : photos.length === 0 ? (
        <div
          style={{
            padding: 16,
            borderRadius: AppRadius.md,
            background: withAlpha(AppColors.roseQuartz, 0.06),
            border: `1px dashed ${withAlpha(AppColors.roseQuartz, 0.25)}`,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}
        >
          <Icon name="add_circle_outline" size={20} color={AppColors.roseQuartz} />
          {phase === 'error' ? (
            <button
              type="button"
              className="bare-button"
              onClick={(e) => {
                e.stopPropagation();
                retry();
              }}
              style={{ display: 'flex', alignItems: 'center', gap: 8 }}
            >
              <Icon name="refresh" size={16} color={AppColors.roseQuartz} />
              <span style={{ ...AppTypography.outfitWhite, fontSize: 12.5, color: withAlpha(AppColors.petalWhite, 0.72) }}>
                Could not refresh photos — tap to retry.
              </span>
            </button>
          ) : (
            <span style={{ ...AppTypography.outfitWhite, fontSize: 12.5, color: withAlpha(AppColors.petalWhite, 0.72) }}>
              Add the first memory to the album
            </span>
          )}
        </div>
      ) : (
        <>
          {phase === 'error' && (
            <button
              type="button"
              className="bare-button"
              onClick={(e) => {
                e.stopPropagation();
                retry();
              }}
              style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}
            >
              <Icon name="refresh" size={16} color={AppColors.roseQuartz} />
              <span style={{ ...AppTypography.outfitWhite, fontSize: 12, color: withAlpha(AppColors.petalWhite, 0.7) }}>
                Could not refresh — tap to retry.
              </span>
            </button>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
            {photos.slice(0, 6).map((p) => (
            <div
              key={p.id}
              style={{
                position: 'relative',
                width: '100%',
                aspectRatio: photos.length <= 3 ? '3 / 4' : '4 / 3',
                borderRadius: AppRadius.sm,
                overflow: 'hidden',
                background: AppColors.velvet,
                border: `1px solid ${withAlpha(AppColors.moonlight, 0.12)}`,
              }}
            >
              <img
                src={displayGalleryUrl(p.thumbUrl || p.imageUrl)}
                alt={p.caption || 'Memory photo'}
                loading="lazy"
                decoding="async"
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            </div>
            ))}
          </div>
        </>
      )}
    </FeatureSection>
  );
}
