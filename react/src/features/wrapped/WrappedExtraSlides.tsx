// Additional slides for Everglow Wrapped: Dates/Games/Doodles and Memory Capsule Highlights.
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { insetBorder } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import type { Wrapped2026Data } from './wrappedMetrics';
import { Beat, CountUp, Eyebrow, GlassPanel, StatPill, TagChips } from './wrappedUi';

export function TogetherSlide({ data }: { data: Wrapped2026Data }) {
  const t = data.together;
  const totalMoments =
    t.calendarEventsCount +
    t.pollsCount +
    t.watchPartiesCount +
    t.gamesPlayedCount +
    t.motchiMinisCount +
    t.budgetEntriesCount;
  const headlineValue = totalMoments > 0 ? totalMoments : t.canvasStrokesCount;
  const headlineUnit = totalMoments > 0 ? 'shared moments' : 'canvas strokes';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <Eyebrow accent={AppColors.warmAmber}>
          <Icon name="celebration" size={13} color={AppColors.warmAmber} />
          Dates, Games &amp; Doodles
        </Eyebrow>
      </Beat>

      <Beat delay={110}>
        <div>
          <div
            style={{
              fontFamily: Fonts.display,
              fontSize: 54,
              fontWeight: 700,
              lineHeight: 0.95,
              color: AppColors.petalWhite,
              textShadow: `0 0 24px ${withAlpha(AppColors.warmAmber, 0.28)}`,
            }}
          >
            <CountUp value={headlineValue} duration={900} />
            <span style={{ fontSize: 24, fontWeight: 600, color: AppColors.warmAmber, marginLeft: 9 }}>
              {headlineUnit}
            </span>
          </div>
          <div style={{ fontFamily: Fonts.body, fontSize: 13, color: Derived.textMedium, marginTop: 4 }}>
            Dates planned, watch parties hosted, games played, and shared canvas doodles.
          </div>
        </div>
      </Beat>

      <Beat delay={220}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 9 }}>
          <StatPill
            label={t.pollsCount > 0 ? 'Dates & polls' : 'Calendar dates'}
            numericValue={t.calendarEventsCount + t.pollsCount}
            accent={AppColors.warmAmber}
            delay={260}
          />
          <StatPill label="Watch parties" numericValue={t.watchPartiesCount} accent={AppColors.auroraRose} delay={320} />
          <StatPill label="Table tennis" numericValue={t.gamesPlayedCount} accent={AppColors.auroraLilac} delay={380} />
          <StatPill label="Canvas strokes" numericValue={t.canvasStrokesCount} accent={AppColors.auroraTeal} delay={440} />
        </div>
      </Beat>

      {(t.khentWins > 0 || t.clairWins > 0) && (
        <Beat delay={340} variant="pop">
          <GlassPanel accent={AppColors.auroraLilac} shimmer style={{ padding: '12px 15px' }}>
            <div style={{ fontFamily: Fonts.body, fontSize: 10.5, fontWeight: 700, letterSpacing: 0.9, textTransform: 'uppercase', color: AppColors.auroraLilac, marginBottom: 6 }}>
              Table Tennis Scoreboard
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontFamily: Fonts.display, fontSize: 24, fontWeight: 700 }}>
              <span style={{ color: AppColors.blushGold }}>Khent · {t.khentWins}</span>
              <span style={{ fontSize: 14, color: Derived.textMuted }}>vs</span>
              <span style={{ color: AppColors.roseQuartz }}>Clair · {t.clairWins}</span>
            </div>
          </GlassPanel>
        </Beat>
      )}

      {(t.motchiMinisCount > 0 || t.topSpendingCategory || t.budgetEntriesCount > 0) && (
        <Beat delay={420}>
          <TagChips
            items={[
              ...(t.motchiMinisCount > 0 ? [`${t.motchiMinisCount} Motchi minis`] : []),
              ...(t.topSpendingCategory ? [`Top spending: ${t.topSpendingCategory}`] : []),
              ...(t.budgetEntriesCount > 0 ? [`${t.budgetEntriesCount} budget entries`] : []),
            ]}
            accent={AppColors.warmAmber}
          />
        </Beat>
      )}
    </div>
  );
}

export function CapsuleSlide({
  data,
  onOpenMemories,
}: {
  data: Wrapped2026Data;
  onOpenMemories?: () => void;
}) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <Eyebrow accent={AppColors.blushGold}>
          <Icon name="inventory_2" size={13} color={AppColors.blushGold} />
          Memory Capsule Highlights
        </Eyebrow>
      </Beat>

      <Beat delay={110}>
        <div style={{ fontFamily: Fonts.display, fontSize: 40, fontWeight: 700, lineHeight: 1.02, color: AppColors.petalWhite }}>
          The moments you picked to keep
        </div>
      </Beat>

      {data.capsule.monthlySongs.length > 0 && (
        <Beat delay={210}>
          <GlassPanel accent={AppColors.auroraGold} shimmer style={{ padding: '12px 15px' }}>
            <div style={{ fontFamily: Fonts.body, fontSize: 10.5, fontWeight: 700, letterSpacing: 0.9, textTransform: 'uppercase', color: AppColors.auroraGold, marginBottom: 8 }}>
              Songs of the Month
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              {data.capsule.monthlySongs.map((s) => (
                <div key={`${s.monthLabel}-${s.song}`} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontFamily: Fonts.body, fontSize: 11, fontWeight: 700, color: AppColors.blushGold, minWidth: 32 }}>
                    {s.monthLabel}
                  </span>
                  <span style={{ fontFamily: Fonts.body, fontSize: 13, color: AppColors.petalWhite, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {s.song}
                  </span>
                </div>
              ))}
            </div>
          </GlassPanel>
        </Beat>
      )}

      {data.capsule.recapHighlights.length > 0 && (
        <Beat delay={260}>
          <GlassPanel accent={AppColors.auroraRose} style={{ padding: '11px 14px' }}>
            <div style={{ fontFamily: Fonts.body, fontSize: 10.5, fontWeight: 700, letterSpacing: 0.9, textTransform: 'uppercase', color: AppColors.roseQuartz, marginBottom: 6 }}>
              Sunday Recaps ({data.capsule.recapsCount})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {data.capsule.recapHighlights.slice(0, 2).map((r, idx) => (
                <div key={`${r.weekKey}-${idx}`} style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
                  <span style={{ fontSize: 16, lineHeight: 1.2 }}>{r.moodEmoji}</span>
                  <span style={{ fontFamily: Fonts.body, fontSize: 13, lineHeight: 1.4, color: AppColors.petalWhite }}>
                    “{r.text}”
                  </span>
                </div>
              ))}
            </div>
          </GlassPanel>
        </Beat>
      )}

      {data.capsule.qaQuotes.length > 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          {data.capsule.qaQuotes.slice(0, 2).map((q, idx) => (
            <Beat key={`${idx}-${q.authorLabel}`} delay={310 + idx * 110}>
              <GlassPanel accent={AppColors.softLavender} style={{ padding: '12px 15px' }}>
                <div style={{ fontFamily: Fonts.hand, fontSize: 20, lineHeight: 1.32, color: AppColors.petalWhite }}>
                  “{q.text}”
                </div>
                <div style={{ fontFamily: Fonts.body, fontSize: 11.5, fontWeight: 600, color: AppColors.blushGold, textAlign: 'right', marginTop: 6 }}>
                  — {q.authorLabel}
                </div>
              </GlassPanel>
            </Beat>
          ))}
        </div>
      ) : (
        data.capsule.highlights.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
            {data.capsule.highlights.slice(0, 2).map((h, idx) => (
              <Beat key={`${idx}-${h.slice(0, 16)}`} delay={310 + idx * 110}>
                <GlassPanel accent={AppColors.blushGold} style={{ padding: '12px 15px' }}>
                  <div style={{ fontFamily: Fonts.body, fontSize: 13.5, lineHeight: 1.45, color: AppColors.petalWhite }}>
                    “{h}”
                  </div>
                </GlassPanel>
              </Beat>
            ))}
          </div>
        )
      )}

      {onOpenMemories && (
        <Beat delay={480}>
          <button
            type="button"
            className="bare-button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenMemories();
            }}
            style={{
              width: '100%',
              padding: '10px 12px',
              borderRadius: AppRadius.lg,
              background: withAlpha(AppColors.auroraGold, 0.14),
              ...insetBorder(withAlpha(AppColors.blushGold, 0.42), 1),
              fontFamily: Fonts.body,
              fontSize: 12.5,
              fontWeight: 700,
              color: AppColors.blushGold,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              cursor: 'pointer',
            }}
          >
            <Icon name="auto_stories" size={15} color={AppColors.auroraGold} />
            Open {data.year} in Memories
          </button>
        </Beat>
      )}
    </div>
  );
}
