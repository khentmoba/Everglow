// Opening chapter slides for Everglow 2026 Wrapped: cover, time, and chat.
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, insetBorder, linear } from '../../core/theme/paint';
import { AppTypography, Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import type { Wrapped2026Data } from './wrappedMetrics';
import { Beat, CountUp, Eyebrow, fmtNum, GlassPanel, MonthlyWaveChart, MotchiCameo, StatPill } from './wrappedUi';

export function CoverSlide({ data, onStart }: { data: Wrapped2026Data; onStart: () => void }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, justifyContent: 'center', flex: 1 }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center', gap: 12 }}>
        {/* Rotating orbital emblem */}
        <Beat delay={40} variant="pop">
          <div style={{ position: 'relative', width: 108, height: 108, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div
              className="wrapped-heart-ring"
              aria-hidden
              style={{
                position: 'absolute',
                inset: -4,
                borderRadius: '50%',
                border: `1.5px solid ${withAlpha(AppColors.auroraRose, 0.55)}`,
              }}
            />
            <div
              className="wrapped-spin-slow"
              aria-hidden
              style={{
                position: 'absolute',
                inset: 2,
                borderRadius: '50%',
                border: `1px dashed ${withAlpha(AppColors.blushGold, 0.45)}`,
              }}
            >
              <span
                style={{
                  position: 'absolute',
                  top: -4,
                  left: '50%',
                  width: 7,
                  height: 7,
                  marginLeft: -3.5,
                  borderRadius: '50%',
                  background: AppColors.auroraGold,
                  boxShadow: `0 0 10px ${AppColors.auroraGold}`,
                }}
              />
            </div>
            <div
              style={{
                width: 82,
                height: 82,
                borderRadius: '50%',
                padding: 6,
                background: linear(
                  [withAlpha(AppColors.auroraRose, 0.36), withAlpha(AppColors.auroraGold, 0.24), withAlpha(AppColors.inkDeep, 0.92)],
                  { begin: Align.topLeft, end: Align.bottomRight },
                ),
                ...insetBorder(withAlpha(AppColors.blushGold, 0.6), 1.5),
                boxShadow: `0 0 28px ${withAlpha(AppColors.deepRose, 0.45)}`,
              }}
            >
              <img
                src="/images/logo.webp"
                alt="Everglow"
                decoding="async"
                style={{ width: '100%', height: '100%', borderRadius: '50%', objectFit: 'cover', display: 'block' }}
              />
            </div>
          </div>
        </Beat>

        <Beat delay={120}>
          <div
            style={{
              fontFamily: Fonts.body,
              fontSize: 11.5,
              fontWeight: 700,
              letterSpacing: 2.4,
              textTransform: 'uppercase',
              color: AppColors.blushGold,
            }}
          >
            Khent &amp; Clair · {data.year}
          </div>
        </Beat>

        <Beat delay={190}>
          <h1
            style={{
              ...AppTypography.cormorantBoldWhite,
              margin: 0,
              fontSize: 48,
              lineHeight: 0.98,
              letterSpacing: 0.4,
            }}
          >
            Everglow
            <br />
            <span
              className="wrapped-text-glow"
              data-text="2026 Wrapped"
              style={{
                backgroundImage: `linear-gradient(90deg, ${AppColors.roseQuartz}, ${AppColors.auroraGold}, ${AppColors.auroraRose}, ${AppColors.roseQuartz})`,
              }}
            >
              2026 Wrapped
            </span>
          </h1>
        </Beat>

        <Beat delay={270}>
          <div style={{ fontFamily: Fonts.script, fontSize: 27, color: AppColors.blushGold, lineHeight: 1.2 }}>
            Our very first year together
          </div>
        </Beat>

        <Beat delay={340}>
          <p
            style={{
              ...AppTypography.bodyMedium,
              margin: 0,
              maxWidth: 315,
              lineHeight: 1.52,
              color: Derived.textMedium,
            }}
          >
            From February 14 when our story began, to September 26 when we made it official — every late-night chat,
            movie, song, and tiny spark we kept in Everglow.
          </p>
        </Beat>

        <Beat delay={420} variant="pop">
          <button
            type="button"
            className="bare-button"
            onClick={(e) => {
              e.stopPropagation();
              onStart();
            }}
            style={{
              position: 'relative',
              overflow: 'hidden',
              marginTop: 4,
              padding: '12px 24px',
              borderRadius: AppRadius.full,
              background: linear([AppColors.deepRose, AppColors.auroraRose], {
                begin: Align.centerLeft,
                end: Align.centerRight,
              }),
              ...insetBorder(withAlpha(AppColors.blushGold, 0.5), 1),
              boxShadow: `0 10px 28px ${withAlpha(AppColors.deepRose, 0.48)}`,
              fontFamily: Fonts.body,
              fontSize: 14,
              fontWeight: 700,
              color: AppColors.petalWhite,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              cursor: 'pointer',
            }}
          >
            <span className="wrapped-shimmer-sheen" aria-hidden />
            <Icon name="auto_awesome" size={16} color={AppColors.auroraGold} />
            Unwrap Our 2026
            <Icon name="arrow_forward" size={16} color={AppColors.petalWhite} />
          </button>
        </Beat>
      </div>

      <Beat delay={520} variant="pop">
        <MotchiCameo
          accent={AppColors.auroraRose}
          line="I stitched your whole 2026 into one story — tap anywhere, or hit ♥ whenever a memory hits."
        />
      </Beat>
    </div>
  );
}

export function TimeSlide({ data }: { data: Wrapped2026Data }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <Eyebrow accent={AppColors.blushGold}>
          <Icon name="favorite" size={13} color={AppColors.blushGold} />
          Since {data.time.anniversaryLabel}
        </Eyebrow>
      </Beat>

      <Beat delay={120}>
        <div>
          <div
            style={{
              fontFamily: Fonts.display,
              fontSize: 68,
              fontWeight: 700,
              lineHeight: 0.92,
              color: AppColors.petalWhite,
              textShadow: `0 0 28px ${withAlpha(AppColors.auroraGold, 0.28)}`,
            }}
          >
            <CountUp value={data.time.daysTogether} duration={1050} />
          </div>
          <div style={{ fontFamily: Fonts.display, fontSize: 28, fontWeight: 600, color: AppColors.roseQuartz, marginTop: 4 }}>
            days of us in 2026
          </div>
        </div>
      </Beat>

      <Beat delay={220}>
        <div style={{ display: 'flex', gap: 10 }}>
          <StatPill label="Hours together" numericValue={data.time.hoursTogether} accent={AppColors.blushGold} delay={300} />
          <StatPill label="Months" numericValue={data.time.monthsActive} accent={AppColors.roseQuartz} delay={360} />
          <StatPill label="Milestones" numericValue={data.time.milestoneCount} accent={AppColors.auroraRose} delay={420} />
        </div>
      </Beat>

      {data.time.daysOfficial > 0 && (
        <Beat delay={300} variant="pop">
          <GlassPanel accent={AppColors.auroraRose} shimmer style={{ padding: '12px 15px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <div
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: '50%',
                    background: withAlpha(AppColors.deepRose, 0.34),
                    ...insetBorder(withAlpha(AppColors.auroraRose, 0.55), 1),
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  <Icon name="favorite" size={18} color={AppColors.auroraRose} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontFamily: Fonts.body,
                      fontSize: 10.5,
                      fontWeight: 700,
                      letterSpacing: 1,
                      textTransform: 'uppercase',
                      color: AppColors.auroraRose,
                    }}
                  >
                    Officially boyfriend &amp; girlfriend
                  </div>
                  <div style={{ fontFamily: Fonts.display, fontSize: 21, fontWeight: 700, color: AppColors.petalWhite, lineHeight: 1.15 }}>
                    {data.time.officialLabel}
                  </div>
                </div>
              </div>
              <div style={{ textAlign: 'right', flexShrink: 0 }}>
                <div style={{ fontFamily: Fonts.display, fontSize: 28, fontWeight: 700, lineHeight: 1, color: AppColors.blushGold }}>
                  <CountUp value={data.time.daysOfficial} duration={900} delay={360} />
                </div>
                <div style={{ fontFamily: Fonts.body, fontSize: 10.5, color: Derived.textMuted }}>days official</div>
              </div>
            </div>
          </GlassPanel>
        </Beat>
      )}

      {data.time.featuredMilestones.length > 0 && (
        <Beat delay={380}>
          <GlassPanel accent={AppColors.blushGold}>
            <div
              style={{
                fontFamily: Fonts.body,
                fontSize: 11,
                fontWeight: 700,
                letterSpacing: 0.9,
                textTransform: 'uppercase',
                color: AppColors.blushGold,
                marginBottom: 10,
              }}
            >
              Chapters we marked
            </div>
            <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 9, paddingLeft: 18 }}>
              <div
                aria-hidden
                style={{
                  position: 'absolute',
                  left: 5,
                  top: 6,
                  bottom: 6,
                  width: 1.5,
                  background: linear([AppColors.auroraGold, AppColors.auroraRose], {
                    begin: Align.topCenter,
                    end: Align.bottomCenter,
                  }),
                  opacity: 0.55,
                }}
              />
              {data.time.featuredMilestones.map((m, i) => (
                <div
                  key={`${m.dateLabel}-${m.title}`}
                  className="wrapped-beat-up"
                  style={{
                    animationDelay: `${450 + i * 90}ms`,
                    position: 'relative',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                  }}
                >
                  <span
                    aria-hidden
                    style={{
                      position: 'absolute',
                      left: -17,
                      width: 9,
                      height: 9,
                      borderRadius: '50%',
                      background: i % 2 === 0 ? AppColors.auroraGold : AppColors.auroraRose,
                      boxShadow: `0 0 8px ${i % 2 === 0 ? AppColors.auroraGold : AppColors.auroraRose}`,
                    }}
                  />
                  <span
                    style={{
                      fontFamily: Fonts.body,
                      fontSize: 13.5,
                      fontWeight: 600,
                      color: AppColors.petalWhite,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {m.title}
                  </span>
                  <span style={{ fontFamily: Fonts.body, fontSize: 12, color: Derived.textMuted, flexShrink: 0 }}>
                    {m.dateLabel}
                  </span>
                </div>
              ))}
            </div>
          </GlassPanel>
        </Beat>
      )}
    </div>
  );
}

export function ChatSlide({ data }: { data: Wrapped2026Data }) {
  const total = Math.max(1, data.chat.khentCount + data.chat.clairCount);
  const khentPct = Math.round((data.chat.khentCount / total) * 100);
  const clairPct = 100 - khentPct;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 13, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <Eyebrow accent={AppColors.roseQuartz}>
          <Icon name="chat_bubble" size={13} color={AppColors.roseQuartz} />
          {data.chat.sourcesLabel === 'Sanctuary' ? 'Sanctuary Chat' : `Chats · ${data.chat.sourcesLabel}`}
        </Eyebrow>
      </Beat>

      <Beat delay={110}>
        <div>
          <div
            style={{
              fontFamily: Fonts.display,
              fontSize: 62,
              fontWeight: 700,
              lineHeight: 0.94,
              color: AppColors.petalWhite,
              textShadow: `0 0 26px ${withAlpha(AppColors.auroraRose, 0.3)}`,
            }}
          >
            <CountUp value={data.chat.totalMessages} suffix={data.chat.capped ? '+' : ''} duration={1000} />
          </div>
          <div style={{ fontFamily: Fonts.display, fontSize: 25, fontWeight: 600, color: AppColors.roseQuartz, marginTop: 3 }}>
            {data.chat.sourcesLabel === 'Sanctuary'
              ? 'messages in our sanctuary'
              : `messages across ${data.chat.sourcesLabel}`}
          </div>
        </div>
      </Beat>

      <Beat delay={210}>
        <GlassPanel accent={AppColors.auroraRose} shimmer style={{ padding: '12px 15px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, fontWeight: 700, marginBottom: 6 }}>
            <span style={{ color: AppColors.blushGold, textTransform: 'uppercase', letterSpacing: 0.8 }}>2026 Rhythm</span>
            <span style={{ color: AppColors.roseQuartz }}>Peak: {data.chat.busiestMonth}</span>
          </div>
          <MonthlyWaveChart counts={data.chat.monthlyCounts} accent={AppColors.auroraRose} />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, fontWeight: 700, marginTop: 12, marginBottom: 6 }}>
            <span style={{ color: AppColors.blushGold }}>Khent · {khentPct}%</span>
            <span style={{ color: AppColors.roseQuartz }}>Clair · {clairPct}%</span>
          </div>
          <div
            style={{
              height: 9,
              borderRadius: AppRadius.full,
              background: withAlpha(AppColors.moonlight, 0.12),
              overflow: 'hidden',
              display: 'flex',
            }}
          >
            <div className="wrapped-bar-grow" style={{ width: `${khentPct}%`, background: linear([AppColors.auroraGold, AppColors.blushGold]) }} />
            <div
              className="wrapped-bar-grow"
              style={{ width: `${clairPct}%`, animationDelay: '380ms', background: linear([AppColors.auroraRose, AppColors.deepRose]) }}
            />
          </div>
          <div style={{ marginTop: 8, fontSize: 11.5, color: Derived.textMuted, textAlign: 'right' }}>
            {fmtNum(data.chat.activeDays)} days chatting together
          </div>
        </GlassPanel>
      </Beat>

      <Beat delay={360} variant="pop">
        <GlassPanel accent={AppColors.auroraLilac} style={{ padding: '12px 14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{ position: 'relative', width: 44, height: 44, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div
                className="wrapped-heart-ring"
                aria-hidden
                style={{
                  position: 'absolute',
                  inset: 0,
                  borderRadius: '50%',
                  background: withAlpha(AppColors.auroraLilac, 0.25),
                }}
              />
              <div
                style={{
                  position: 'relative',
                  width: 40,
                  height: 40,
                  borderRadius: '50%',
                  background: withAlpha(AppColors.auroraLilac, 0.2),
                  ...insetBorder(withAlpha(AppColors.auroraLilac, 0.45), 1),
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Icon name="bedtime" size={20} color={AppColors.auroraLilac} />
              </div>
            </div>
            <div>
              <div style={{ fontFamily: Fonts.body, fontSize: 10.5, fontWeight: 700, letterSpacing: 0.8, textTransform: 'uppercase', color: AppColors.auroraLilac }}>
                Peak hour · {data.chat.peakHourLabel}
              </div>
              <div style={{ fontFamily: Fonts.display, fontSize: 23, fontWeight: 700, color: AppColors.petalWhite }}>
                {data.chat.vibeTitle}
              </div>
            </div>
          </div>
        </GlassPanel>
      </Beat>
    </div>
  );
}
