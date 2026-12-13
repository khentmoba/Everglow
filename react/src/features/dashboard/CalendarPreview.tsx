// Upcoming dates agenda card for the Places & Keepsakes zone.
import { useNavigate } from 'react-router';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, letterSpacing, linear } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { CircularProgress } from '../../shared/widgets/CircularProgress';
import { Icon } from '../../shared/widgets/Icon';
import { useAuth } from '../../core/services/auth';
import { calendarService, type CalendarEvent } from '../calendar/calendarService';
import { DASHBOARD_SNAPSHOT_KEYS, useDashboardSection } from './dashboardLive';
import { FeatureSection, SectionPillLink } from './FeatureSection';

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

export function CalendarPreview() {
  const navigate = useNavigate();
  const me = useAuth().currentUser ?? 'none';
  const { data: events, phase, retry } = useDashboardSection<CalendarEvent[] | null>(
    DASHBOARD_SNAPSHOT_KEYS.calendar(me),
    () => calendarService.getUpcomingEvents(60),
    calendarService.cachedUpcoming,
  );

  return (
    <FeatureSection
      icon="calendar_month"
      hue={AppColors.warmAmber}
      title="Upcoming Dates"
      subtitle={
        phase === 'error' && events == null
          ? 'could not load dates'
          : events == null
            ? 'loading dates…'
            : events.length === 0
              ? phase === 'error'
                ? 'could not refresh dates'
                : 'nothing on the calendar'
              : phase === 'error'
                ? 'showing saved dates · could not refresh'
                : `next ${events.length} ${events.length === 1 ? 'date' : 'dates'}`
      }
      trailing={<SectionPillLink label="Open" hue={AppColors.warmAmber} onTap={() => navigate('/calendar')} />}
      onTap={() => navigate('/calendar')}
    >
      {phase === 'error' && events == null ? (
        <button
          type="button"
          className="bare-button"
          onClick={(e) => {
            e.stopPropagation();
            retry();
          }}
          style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10 }}
        >
          <Icon name="refresh" size={18} color={AppColors.warmAmber} />
          <span style={{ ...AppTypography.outfitWhite, fontSize: 12.5, color: withAlpha(AppColors.petalWhite, 0.65) }}>
            Could not load dates — tap to retry.
          </span>
        </button>
      ) : events == null ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <CircularProgress size={16} strokeWidth={2} color={AppColors.warmAmber} />
          <span style={{ ...AppTypography.outfitWhite, fontSize: 12.5, color: withAlpha(AppColors.petalWhite, 0.65) }}>
            Loading upcoming dates…
          </span>
        </div>
      ) : events.length === 0 ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {phase === 'error' && (
            <button
              type="button"
              className="bare-button"
              onClick={(e) => {
                e.stopPropagation();
                retry();
              }}
              aria-label="Retry loading dates"
              style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}
            >
              <Icon name="refresh" size={16} color={AppColors.warmAmber} />
              <span style={{ ...AppTypography.outfitWhite, fontSize: 11.5, color: withAlpha(AppColors.petalWhite, 0.7) }}>
                Retry
              </span>
            </button>
          )}
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: 12,
              background: linear([withAlpha(AppColors.warmAmber, 0.22), withAlpha(AppColors.auroraRose, 0.12)], {
                begin: Align.topLeft,
                end: Align.bottomRight,
              }),
              border: `1px solid ${withAlpha(AppColors.warmAmber, 0.35)}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Icon name="favorite" size={18} color={AppColors.warmAmber} />
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ ...AppTypography.outfitBold, fontSize: 13 }}>No dates yet</div>
            <div style={{ ...AppTypography.outfitWhite, fontSize: 11.5, color: withAlpha(AppColors.petalWhite, 0.6) }}>
              Tap to plan something special
            </div>
          </div>
          <Icon name="add_circle_outline" size={20} color={AppColors.warmAmber} />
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
              <Icon name="refresh" size={16} color={AppColors.warmAmber} />
              <span style={{ ...AppTypography.outfitWhite, fontSize: 12, color: withAlpha(AppColors.petalWhite, 0.7) }}>
                Could not refresh — tap to retry.
              </span>
            </button>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {events.slice(0, 3).map((ev) => {
            const dayDiff = Math.max(0, Math.floor((ev.date.getTime() - Date.now()) / 86_400_000));
            const timeLabel = dayDiff === 0 ? 'Today' : dayDiff === 1 ? 'Tomorrow' : `In ${dayDiff}d`;
            const isSoon = dayDiff <= 1;
            return (
              <div
                key={ev.id + ev.date.toISOString()}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: '8px 10px',
                  borderRadius: AppRadius.md,
                  background: withAlpha(AppColors.moonlight, 0.04),
                  border: `1px solid ${withAlpha(AppColors.moonlight, 0.08)}`,
                }}
              >
                <div
                  style={{
                    width: 42,
                    padding: '4px 0',
                    borderRadius: 10,
                    background: linear([withAlpha(AppColors.warmAmber, 0.2), withAlpha(AppColors.auroraRose, 0.1)], {
                      begin: Align.topLeft,
                      end: Align.bottomRight,
                    }),
                    border: `1px solid ${withAlpha(AppColors.warmAmber, 0.34)}`,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    flexShrink: 0,
                  }}
                >
                  <span style={{ ...AppTypography.outfitBold, fontSize: 8, ...letterSpacing(1), color: AppColors.warmAmber }}>
                    {MONTHS[ev.date.getMonth()]}
                  </span>
                  <span className="tabular-nums" style={{ ...AppTypography.cormorantBoldWhite, fontSize: 17, lineHeight: 1.05 }}>
                    {ev.date.getDate()}
                  </span>
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    className="ellipsis"
                    style={{
                      ...AppTypography.outfitBold,
                      fontSize: 13,
                      color: AppColors.petalWhite,
                    }}
                  >
                    {ev.title}
                  </div>
                </div>
                <span
                  style={{
                    padding: '3px 8px',
                    borderRadius: 999,
                    background: isSoon ? withAlpha(AppColors.auroraRose, 0.18) : withAlpha(AppColors.moonlight, 0.07),
                    ...AppTypography.outfitBold,
                    fontSize: 10.5,
                    color: isSoon ? AppColors.auroraRose : withAlpha(AppColors.petalWhite, 0.72),
                    flexShrink: 0,
                  }}
                >
                  {timeLabel}
                </span>
              </div>
            );
            })}
          </div>
        </>
      )}
    </FeatureSection>
  );
}
