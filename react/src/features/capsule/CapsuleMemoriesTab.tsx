// Year in Memories: the full keepsake view of everything saved to a Capsule year.
import { useMemo } from 'react';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { insetBorder } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import {
  CAPSULE_MONTHS,
  capsuleAuthorLabel,
  dateOfIsoWeek,
  formatIsoWeekRange,
  QUARTER_PROMPTS,
  type CapsuleYearBundle,
} from './capsuleTypes';
import { cardStyle, chipBtnStyle, primaryBtnStyle } from './capsuleUi';

function ItemRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ marginTop: 8 }}>
      <div
        style={{
          fontFamily: Fonts.body,
          fontSize: 10.5,
          fontWeight: 700,
          letterSpacing: 0.7,
          textTransform: 'uppercase',
          color: Derived.textMuted,
        }}
      >
        {label}
      </div>
      <div style={{ fontFamily: Fonts.body, fontSize: 13.5, lineHeight: 1.45, color: AppColors.petalWhite, marginTop: 2 }}>
        {value}
      </div>
    </div>
  );
}

function SectionTitle({ children }: { children: string }) {
  return (
    <div
      style={{
        fontFamily: Fonts.body,
        fontSize: 11.5,
        fontWeight: 700,
        letterSpacing: 0.8,
        textTransform: 'uppercase',
        color: AppColors.blushGold,
        marginLeft: 2,
      }}
    >
      {children}
    </div>
  );
}

export function YearInMemoriesTab({
  bundle,
  onOpenTab,
}: {
  bundle: CapsuleYearBundle;
  onOpenTab: (tab: 'recap' | 'monthly') => void;
}) {
  const recaps = useMemo(
    () =>
      [...bundle.recaps].sort((a, b) => {
        const aTime = dateOfIsoWeek(a.weekKey)?.getTime() ?? a.createdAt.getTime();
        const bTime = dateOfIsoWeek(b.weekKey)?.getTime() ?? b.createdAt.getTime();
        return aTime - bTime || a.weekKey.localeCompare(b.weekKey);
      }),
    [bundle.recaps],
  );
  const qaEntries = useMemo(
    () => bundle.quarterlyQa.filter((q) => Object.values(q.answers).some((a) => a.trim().length > 0)),
    [bundle.quarterlyQa],
  );
  const qaAnswerCount = qaEntries.reduce(
    (total, q) => total + Object.values(q.answers).filter((a) => a.trim().length > 0).length,
    0,
  );
  const hasAny =
    recaps.length > 0 || bundle.monthlyPicks.length > 0 || qaEntries.length > 0 || bundle.chatImports.length > 0;

  const summary = [
    recaps.length > 0 ? `${recaps.length} weekly ${recaps.length === 1 ? 'recap' : 'recaps'}` : null,
    bundle.monthlyPicks.length > 0
      ? `${bundle.monthlyPicks.length} monthly ${bundle.monthlyPicks.length === 1 ? 'pick' : 'picks'}`
      : null,
    qaAnswerCount > 0 ? `${qaAnswerCount} ${qaAnswerCount === 1 ? 'answer' : 'answers'}` : null,
    bundle.chatImports.length > 0 ? `${bundle.chatImports.length} chat ${bundle.chatImports.length === 1 ? 'import' : 'imports'}` : null,
  ].filter((item): item is string => item != null);

  const quarters = ([1, 2, 3, 4] as const)
    .map((quarter) => ({
      quarter,
      docs: qaEntries.filter((q) => q.quarter === quarter),
    }))
    .filter((entry) => entry.docs.length > 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={cardStyle(AppColors.blushGold)}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            fontFamily: Fonts.body,
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: 0.9,
            textTransform: 'uppercase',
            color: AppColors.blushGold,
          }}
        >
          <Icon name="auto_stories" size={14} color={AppColors.blushGold} />
          Year in Memories
        </div>
        <div style={{ fontFamily: Fonts.display, fontSize: 28, fontWeight: 700, color: AppColors.petalWhite, marginTop: 4 }}>
          {bundle.year} in Memories
        </div>
        <div style={{ fontFamily: Fonts.body, fontSize: 12.5, color: Derived.textMedium, marginTop: 2 }}>
          Every moment you two chose to keep this year.
        </div>
        {summary.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
            {summary.map((item) => (
              <span
                key={item}
                style={{
                  padding: '4px 9px',
                  borderRadius: AppRadius.full,
                  background: withAlpha(AppColors.blushGold, 0.12),
                  ...insetBorder(withAlpha(AppColors.blushGold, 0.3), 1),
                  fontFamily: Fonts.body,
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: AppColors.blushGold,
                }}
              >
                {item}
              </span>
            ))}
          </div>
        )}
      </div>

      {!hasAny && (
        <div style={cardStyle(AppColors.auroraRose)}>
          <div style={{ fontFamily: Fonts.display, fontSize: 22, fontWeight: 700, color: AppColors.petalWhite }}>
            Your {bundle.year} memories will live here
          </div>
          <div style={{ fontFamily: Fonts.body, fontSize: 12.5, lineHeight: 1.45, color: Derived.textMedium, marginTop: 4, marginBottom: 12 }}>
            Start with a tiny weekly recap or your favorite song of the month — everything you save shows up in one
            keepsake.
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button type="button" className="bare-button" onClick={() => onOpenTab('recap')} style={primaryBtnStyle(false)}>
              Write a weekly recap
            </button>
            <button
              type="button"
              className="bare-button"
              onClick={() => onOpenTab('monthly')}
              style={{ ...chipBtnStyle(AppColors.auroraGold), justifyContent: 'center', padding: '9px 12px' }}
            >
              Pick monthly favorites
            </button>
          </div>
        </div>
      )}

      {recaps.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          <SectionTitle>{`Sunday Recaps (${recaps.length})`}</SectionTitle>
          {recaps.map((r) => (
            <div key={r.id} style={cardStyle(AppColors.auroraRose)}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 5 }}>
                <span style={{ fontFamily: Fonts.body, fontSize: 11.5, fontWeight: 700, color: AppColors.blushGold }}>
                  {formatIsoWeekRange(r.weekKey)} · {capsuleAuthorLabel(r.author)}
                </span>
                <span style={{ fontSize: 18 }}>{r.moodEmoji}</span>
              </div>
              <div style={{ fontFamily: Fonts.body, fontSize: 13.5, lineHeight: 1.45, color: AppColors.petalWhite }}>
                {r.highlight}
              </div>
              {r.locationName && (
                <div style={{ fontFamily: Fonts.body, fontSize: 11.5, color: Derived.textMuted, marginTop: 5 }}>
                  📍 {r.locationName}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {bundle.monthlyPicks.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          <SectionTitle>{`Monthly Picks (${bundle.monthlyPicks.length})`}</SectionTitle>
          {bundle.monthlyPicks.map((p) => (
            <div key={p.id} style={cardStyle(AppColors.auroraGold)}>
              <div style={{ fontFamily: Fonts.display, fontSize: 20, fontWeight: 700, color: AppColors.petalWhite }}>
                {CAPSULE_MONTHS[p.month - 1]} {bundle.year}
              </div>
              {(p.songTitle.trim() || p.songArtist.trim()) && (
                <div style={{ fontFamily: Fonts.body, fontSize: 13, color: AppColors.auroraGold, marginTop: 4 }}>
                  ♪ {p.songTitle.trim()}
                  {p.songArtist.trim() ? ` — ${p.songArtist.trim()}` : ''}
                </div>
              )}
              {p.bestDate.trim() && <ItemRow label="Best date" value={p.bestDate} />}
              {p.moment.trim() && <ItemRow label="Favorite moment" value={p.moment} />}
              {p.insideJoke.trim() && <ItemRow label="Inside joke" value={p.insideJoke} />}
            </div>
          ))}
        </div>
      )}

      {quarters.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          <SectionTitle>{`Motchi Q&A (${qaAnswerCount})`}</SectionTitle>
          {quarters.map(({ quarter, docs }) => (
            <div key={quarter} style={cardStyle(AppColors.softLavender)}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                <img
                  src="/images/motchi_avatar.webp"
                  alt="Motchi"
                  decoding="async"
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: '50%',
                    objectFit: 'cover',
                    border: `1.5px solid ${withAlpha(AppColors.softLavender, 0.7)}`,
                  }}
                />
                <div style={{ fontFamily: Fonts.display, fontSize: 20, fontWeight: 700, color: AppColors.petalWhite }}>
                  Q{quarter} Check-In
                </div>
              </div>
              {QUARTER_PROMPTS[quarter].map((prompt) => {
                const entries = docs.filter((d) => (d.answers[prompt.key] ?? '').trim().length > 0);
                if (entries.length === 0) return null;
                return (
                  <div key={prompt.key} style={{ marginTop: 10 }}>
                    <div style={{ fontFamily: Fonts.body, fontSize: 11.5, fontWeight: 700, color: AppColors.softLavender }}>
                      {prompt.question}
                    </div>
                    {entries.map((d) => (
                      <div
                        key={d.id}
                        style={{
                          marginTop: 6,
                          padding: '8px 10px',
                          borderRadius: AppRadius.md,
                          background: withAlpha(AppColors.auroraRose, 0.12),
                          ...insetBorder(withAlpha(AppColors.auroraRose, 0.28), 1),
                          fontFamily: Fonts.body,
                          fontSize: 12.5,
                          lineHeight: 1.45,
                          color: AppColors.petalWhite,
                        }}
                      >
                        <span style={{ fontWeight: 700, color: AppColors.roseQuartz }}>{capsuleAuthorLabel(d.author)}: </span>
                        {d.answers[prompt.key]}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      )}

      {bundle.chatImports.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          <SectionTitle>{`Chat Imports (${bundle.chatImports.length})`}</SectionTitle>
          {bundle.chatImports.map((c) => (
            <div key={c.id} style={cardStyle(AppColors.auroraTeal)}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    fontFamily: Fonts.body,
                    fontSize: 13,
                    fontWeight: 700,
                    color: AppColors.auroraTeal,
                    textTransform: 'capitalize',
                  }}
                >
                  {c.platform}
                </span>
                <span style={{ fontFamily: Fonts.body, fontSize: 11.5, color: Derived.textMuted }}>
                  {c.activeDays} active days
                </span>
              </div>
              <div style={{ fontFamily: Fonts.body, fontSize: 13.5, color: AppColors.petalWhite, marginTop: 4 }}>
                {c.totalMessages.toLocaleString()} messages · Khent {c.khentCount.toLocaleString()} · Clair{' '}
                {c.clairCount.toLocaleString()}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
