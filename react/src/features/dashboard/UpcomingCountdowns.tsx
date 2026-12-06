// Upcoming countdowns card for the Alive Today zone.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, letterSpacing, linear } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { readInstantSnapshot, writeInstantSnapshot } from '../../core/utils/liveSource';
import { CircularProgress } from '../../shared/widgets/CircularProgress';
import { Icon } from '../../shared/widgets/Icon';
import {
  CALENDAR_TYPE_EMOJI,
  calendarEventHue,
  calendarService,
  type CalendarEvent,
} from '../calendar/calendarService';
import { FeatureSection, SectionChevron, SectionPillLink } from './FeatureSection';
import { sharedDashboardSource } from './dashboardWarmup';

const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const formatEventDate = (d: Date) => `${DAYS_SHORT[d.getDay()]}, ${MONTHS_SHORT[d.getMonth()]} ${d.getDate()}`;

export function UpcomingCountdowns() {
  const navigate = useNavigate();
  const [events, setEvents] = useState<CalendarEvent[] | null>(() =>
    readInstantSnapshot<CalendarEvent[] | null>('dash:calendar:60', calendarService.cachedUpcoming),
  );
  const gotDataRef = useRef(events != null);
  const [loading, setLoading] = useState(() => events == null);
  const [hasError, setHasError] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let retries = 0;
    let timer = 0;
    let unsub: (() => void) | null = null;
    const handleFailure = () => {
      if (cancelled) return;
      if (retries < 3) {
        retries++;
        timer = window.setTimeout(subscribe, (1 + retries) * 1000);
      } else {
        setLoading(false);
        setHasError(true);
      }
    };
    const subscribe = () => {
      unsub?.();
      unsub = sharedDashboardSource('dash:calendar:60', () => calendarService.getUpcomingEvents(60))({
        data: (list) => {
          if (cancelled) return;
          gotDataRef.current = true;
          retries = 0;
          writeInstantSnapshot('dash:calendar:60', list);
          setEvents(list);
          setLoading(false);
          setHasError(false);
        },
        error: handleFailure,
        done: () => {
          if (!gotDataRef.current) handleFailure();
        },
      });
    };
    subscribe();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      unsub?.();
    };
  }, [retryKey]);

  const link = <SectionPillLink label="Calendar" hue={AppColors.warmAmber} onTap={() => navigate('/calendar')} />;

  if (!loading && (hasError || events == null)) {
    return (
      <FeatureSection
        icon="event"
        hue={AppColors.warmAmber}
        title="Coming Up"
        subtitle="could not load dates"
        trailing={link}
        onTap={() => navigate('/calendar')}
      >
        <button
          type="button"
          className="bare-button"
          onClick={(e) => {
            e.stopPropagation();
            setLoading(true);
            setHasError(false);
            setRetryKey((k) => k + 1);
          }}
          style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10 }}
        >
          <Icon name="refresh" size={18} color={AppColors.warmAmber} />
          <span style={{ ...AppTypography.outfitWhite, fontSize: 12.5, color: withAlpha(AppColors.petalWhite, 0.7), flex: 1 }}>
            Could not load upcoming dates — tap to retry.
          </span>
          <SectionChevron hue={AppColors.warmAmber} />
        </button>
      </FeatureSection>
    );
  }

  if (events == null) {
    return (
      <FeatureSection
        icon="event"
        hue={AppColors.warmAmber}
        title="Coming Up"
        subtitle="loading dates…"
        trailing={link}
        onTap={() => navigate('/calendar')}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <CircularProgress size={16} strokeWidth={2} color={AppColors.warmAmber} />
          <span style={{ ...AppTypography.outfitWhite, fontSize: 12.5, color: withAlpha(AppColors.petalWhite, 0.65) }}>
            Loading upcoming dates…
          </span>
        </div>
      </FeatureSection>
    );
  }

  const upcoming = events.slice(0, 6);
  return (
    <FeatureSection
      icon="event"
      hue={AppColors.warmAmber}
      title="Coming Up"
      subtitle={
        upcoming.length === 0
          ? 'no plans in the next 60 days'
          : `${upcoming.length} ${upcoming.length === 1 ? 'date' : 'dates'} on the horizon`
      }
      trailing={link}
      onTap={() => navigate('/calendar')}
    >
      {upcoming.length === 0 ? (
        <EmptyDatesCta />
      ) : (
        <div className="no-scrollbar" style={{ overflowX: 'auto', scrollSnapType: 'x proximity' }}>
          <div style={{ display: 'flex', gap: 10, width: 'max-content' }}>
            {upcoming.map((ev) => (
              <CountdownEventCard key={ev.id + ev.date.toISOString()} event={ev} />
            ))}
          </div>
        </div>
      )}
    </FeatureSection>
  );
}

function EmptyDatesCta() {
  return (
    <div
      style={{
        padding: 14,
        borderRadius: AppRadius.lg,
        border: `1px solid ${withAlpha(AppColors.warmAmber, 0.24)}`,
        background: linear([withAlpha(AppColors.warmAmber, 0.12), withAlpha(AppColors.inkDeep, 0.35)], {
          begin: Align.topLeft,
          end: Align.bottomRight,
        }),
        display: 'flex',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <div
        style={{
          width: 44,
          height: 44,
          borderRadius: 13,
          background: linear([AppColors.auroraGold, AppColors.warmAmber]),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
        }}
      >
        <Icon name="calendar_month" size={22} color={AppColors.inkDeep} />
      </div>
      <div style={{ flex: 1 }}>
        <div style={{ ...AppTypography.cormorantBoldWhite, fontSize: 18 }}>Nothing on the horizon</div>
        <div style={{ ...AppTypography.outfitWhite, fontSize: 12, color: withAlpha(AppColors.petalWhite, 0.65), marginTop: 2 }}>
          Plan the next date together
        </div>
      </div>
      <SectionChevron hue={AppColors.warmAmber} />
    </div>
  );
}

function CountdownEventCard({ event }: { event: CalendarEvent }) {
  const [hovered, setHovered] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const hue = calendarEventHue(event.type);
  const emoji = CALENDAR_TYPE_EMOJI[event.type] ?? '📌';

  useEffect(() => {
    let id = 0;
    const sync = () => setNow(new Date());
    const start = () => {
      if (id || document.hidden) return;
      id = window.setInterval(sync, 60_000);
    };
    const stop = () => {
      if (!id) return;
      clearInterval(id);
      id = 0;
    };
    const onVis = () => {
      if (document.hidden) {
        stop();
      } else {
        sync();
        start();
      }
    };
    start();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  const diffMs = Math.max(0, event.date.getTime() - now.getTime());
  const days = Math.floor(diffMs / 86_400_000);
  const hours = Math.floor(diffMs / 3_600_000) % 24;
  const minutes = Math.floor(diffMs / 60_000) % 60;
  const totalHours = Math.floor(diffMs / 3_600_000);
  const isImminent = totalHours >= 0 && totalHours < 48;
  const urgencyLabel = totalHours < 24 ? (totalHours < 1 ? 'NOW' : 'TODAY') : days === 1 ? 'TOMORROW' : null;
  const fraction = Math.max(0.04, Math.min(1, 1 - diffMs / (60 * 86_400_000)));

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        position: 'relative',
        width: 244,
        scrollSnapAlign: 'start',
        borderRadius: AppRadius.lg,
        overflow: 'hidden',
        padding: 14,
        border: `1px solid ${withAlpha(hue, hovered ? 0.5 : 0.24)}`,
        background: linear([withAlpha(hue, 0.16), withAlpha(AppColors.inkDeep, 0.72)], {
          begin: Align.topLeft,
          end: Align.bottomRight,
        }),
        transform: hovered ? 'translateY(-2px)' : undefined,
        transition: 'transform 160ms cubic-bezier(0.23, 1, 0.32, 1), border-color 160ms ease',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <div
          style={{
            width: 38,
            height: 38,
            borderRadius: 11,
            background: withAlpha(hue, 0.18),
            border: `1px solid ${withAlpha(hue, 0.34)}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 17,
            flexShrink: 0,
          }}
        >
          {emoji}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            className="clamp-2"
            style={{
              ...AppTypography.cormorantBoldWhite,
              fontSize: 18,
              lineHeight: 1.1,
            }}
          >
            {event.title}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
            <span style={{ ...AppTypography.outfitBold, fontSize: 10.5, color: withAlpha(AppColors.petalWhite, 0.74) }}>
              {formatEventDate(event.date)}
            </span>
            {isImminent && urgencyLabel && (
              <span
                style={{
                  padding: '2px 6px',
                  borderRadius: 999,
                  background: hue,
                  ...AppTypography.outfitHeading,
                  fontSize: 8.5,
                  ...letterSpacing(0.8),
                  color: AppColors.inkDeep,
                }}
              >
                {urgencyLabel}
              </span>
            )}
          </div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 6 }}>
        <TimeCapsule value={days} label="days" hue={hue} emphasized />
        <TimeCapsule value={hours} label="hrs" hue={hue} />
        <TimeCapsule value={minutes} label="min" hue={hue} />
      </div>

      <div style={{ height: 4, borderRadius: 999, background: withAlpha(AppColors.moonlight, 0.1), overflow: 'hidden' }}>
        <div
          style={{
            width: `${(fraction * 100).toFixed(1)}%`,
            height: '100%',
            borderRadius: 999,
            background: linear(days <= 1 ? [hue, AppColors.auroraRose] : [hue, AppColors.blushGold]),
          }}
        />
      </div>
    </div>
  );
}

function TimeCapsule({
  value,
  label,
  hue,
  emphasized = false,
}: {
  value: number;
  label: string;
  hue: string;
  emphasized?: boolean;
}) {
  return (
    <div
      style={{
        padding: '7px 4px',
        borderRadius: 10,
        background: emphasized ? withAlpha(AppColors.petalWhite, 0.08) : withAlpha(hue, 0.08),
        border: `1px solid ${emphasized ? withAlpha(AppColors.petalWhite, 0.14) : withAlpha(hue, 0.18)}`,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
      }}
    >
      <span
        className="tabular-nums"
        style={{
          ...AppTypography.outfitHeading,
          fontSize: 16,
          lineHeight: 1,
          color: AppColors.petalWhite,
        }}
      >
        {String(value).padStart(2, '0')}
      </span>
      <span
        style={{
          ...AppTypography.outfitBold,
          fontSize: 8,
          ...letterSpacing(1.1),
          marginTop: 2,
          color: emphasized ? AppColors.blushGold : withAlpha(hue, 0.88),
        }}
      >
        {label.toUpperCase()}
      </span>
    </div>
  );
}
