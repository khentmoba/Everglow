// Tab panels for the couple-only Memory Capsule: Sunday Recap, Monthly Picks, and Motchi Q&A.
import { useEffect, useMemo, useState } from 'react';
import { Logger } from '../../core/system/logger';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, insetBorder, linear } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { showSnackBar } from '../../shared/widgets/SnackBar';
import { saveMonthlyPick, saveQuarterlyQa, saveSundayRecap } from './capsuleService';
import {
  CAPSULE_MONTHS,
  isoWeekKey,
  QUARTER_PROMPTS,
  SUNDAY_MOODS,
  type CapsuleYearBundle,
} from './capsuleTypes';

const inputStyle = {
  width: '100%',
  boxSizing: 'border-box' as const,
  padding: '10px 12px',
  borderRadius: AppRadius.md,
  background: withAlpha(AppColors.inkDeep, 0.72),
  border: `1px solid ${withAlpha(AppColors.moonlight, 0.18)}`,
  color: AppColors.petalWhite,
  fontFamily: Fonts.body,
  fontSize: 13.5,
  outline: 'none',
};

const cardStyle = (accent: string) => ({
  padding: '16px',
  borderRadius: AppRadius.xl,
  background: linear([withAlpha(AppColors.plum, 0.56), withAlpha(AppColors.inkDeep, 0.84)], {
    begin: Align.topLeft,
    end: Align.bottomRight,
  }),
  ...insetBorder(withAlpha(accent, 0.34), 1),
});

const primaryBtnStyle = (disabled: boolean) => ({
  width: '100%',
  padding: '11px 16px',
  borderRadius: AppRadius.lg,
  background: linear([AppColors.deepRose, AppColors.auroraRose], {
    begin: Align.centerLeft,
    end: Align.centerRight,
  }),
  ...insetBorder(withAlpha(AppColors.blushGold, 0.48), 1),
  color: AppColors.petalWhite,
  fontFamily: Fonts.body,
  fontSize: 13.5,
  fontWeight: 700,
  cursor: disabled ? 'default' : 'pointer',
  opacity: disabled ? 0.6 : 1,
});

function FieldLabel({ children }: { children: string }) {
  return (
    <div
      style={{
        fontFamily: Fonts.body,
        fontSize: 11,
        fontWeight: 700,
        letterSpacing: 0.7,
        textTransform: 'uppercase',
        color: AppColors.blushGold,
        marginBottom: 6,
      }}
    >
      {children}
    </div>
  );
}

export function SundayRecapTab({
  bundle,
  currentUser,
  onSaved,
}: {
  bundle: CapsuleYearBundle;
  currentUser: string;
  onSaved: () => void;
}) {
  const defaultWeek = useMemo(() => {
    const candidate = isoWeekKey(new Date());
    if (candidate.startsWith(`${bundle.year}-W`)) return candidate;
    return `${bundle.year}-W01`;
  }, [bundle.year]);

  const [weekKey, setWeekKey] = useState(defaultWeek);
  const [highlight, setHighlight] = useState('');
  const [moodIdx, setMoodIdx] = useState(0);
  const [locationName, setLocationName] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setWeekKey(defaultWeek);
  }, [defaultWeek]);

  const handleSave = async () => {
    if (!highlight.trim() || saving) return;
    setSaving(true);
    try {
      const mood = SUNDAY_MOODS[moodIdx] ?? SUNDAY_MOODS[0];
      await saveSundayRecap({
        year: bundle.year,
        weekKey: weekKey.trim() || defaultWeek,
        author: currentUser,
        highlight: highlight.trim(),
        moodEmoji: mood.emoji,
        moodScore: mood.score,
        locationName: locationName.trim() || undefined,
      });
      setHighlight('');
      setLocationName('');
      showSnackBar(`Saved Sunday Recap for ${bundle.year} Wrapped!`);
      onSaved();
    } catch (e) {
      Logger.e('[Capsule] Sunday recap save failed', e);
      showSnackBar('Could not save recap right now.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={cardStyle(AppColors.auroraRose)}>
        <div style={{ fontFamily: Fonts.display, fontSize: 22, fontWeight: 700, color: AppColors.petalWhite }}>
          Sunday 2-Minute Recap
        </div>
        <div style={{ fontFamily: Fonts.body, fontSize: 12.5, color: Derived.textMedium, marginTop: 2, marginBottom: 14 }}>
          One sentence + one mood a week guarantees 52 memories for Wrapped.
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <FieldLabel>Week</FieldLabel>
            <input
              type="text"
              value={weekKey}
              onChange={(e) => setWeekKey(e.target.value)}
              placeholder={`${bundle.year}-W01`}
              style={inputStyle}
            />
          </div>

          <div>
            <FieldLabel>How did this week feel?</FieldLabel>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
              {SUNDAY_MOODS.map((m, idx) => {
                const active = idx === moodIdx;
                return (
                  <button
                    key={m.label}
                    type="button"
                    className="bare-button"
                    onClick={() => setMoodIdx(idx)}
                    style={{
                      padding: '8px 6px',
                      borderRadius: AppRadius.md,
                      background: active ? withAlpha(AppColors.auroraRose, 0.24) : withAlpha(AppColors.inkDeep, 0.6),
                      ...insetBorder(active ? AppColors.auroraRose : withAlpha(AppColors.moonlight, 0.14), 1),
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 6,
                      cursor: 'pointer',
                    }}
                  >
                    <span style={{ fontSize: 17 }}>{m.emoji}</span>
                    <span style={{ fontFamily: Fonts.body, fontSize: 12, fontWeight: 600, color: AppColors.petalWhite }}>{m.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <FieldLabel>Best moment of the week</FieldLabel>
            <textarea
              rows={3}
              value={highlight}
              onChange={(e) => setHighlight(e.target.value)}
              placeholder="One little thing you never want to forget from this week…"
              style={{ ...inputStyle, resize: 'vertical' }}
            />
          </div>

          <div>
            <FieldLabel>Place / Spot (optional)</FieldLabel>
            <input
              type="text"
              value={locationName}
              onChange={(e) => setLocationName(e.target.value)}
              placeholder="e.g. Harbor Walk, Corner Cafe, Home"
              style={inputStyle}
            />
          </div>

          <button
            type="button"
            className="bare-button"
            disabled={!highlight.trim() || saving}
            onClick={() => void handleSave()}
            style={primaryBtnStyle(!highlight.trim() || saving)}
          >
            {saving ? 'Saving recap…' : 'Save Weekly Recap'}
          </button>
        </div>
      </div>

      {bundle.recaps.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          <FieldLabel>{`Saved in ${bundle.year} (${bundle.recaps.length})`}</FieldLabel>
          {bundle.recaps.slice(0, 12).map((r) => (
            <div key={r.id} style={cardStyle(AppColors.roseQuartz)}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 5 }}>
                <span style={{ fontFamily: Fonts.body, fontSize: 11.5, fontWeight: 700, color: AppColors.blushGold }}>
                  {r.weekKey} · {r.author.includes('clair') ? 'Clair' : 'Khent'}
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
    </div>
  );
}

export function MonthlyPicksTab({
  bundle,
  currentUser,
  onSaved,
}: {
  bundle: CapsuleYearBundle;
  currentUser: string;
  onSaved: () => void;
}) {
  const defaultMonth = new Date().getFullYear() === bundle.year ? new Date().getMonth() + 1 : 1;
  const [month, setMonth] = useState(defaultMonth);
  const existing = useMemo(() => bundle.monthlyPicks.find((p) => p.month === month), [bundle.monthlyPicks, month]);

  const [songTitle, setSongTitle] = useState('');
  const [songArtist, setSongArtist] = useState('');
  const [bestDate, setBestDate] = useState('');
  const [moment, setMoment] = useState('');
  const [insideJoke, setInsideJoke] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setSongTitle(existing?.songTitle ?? '');
    setSongArtist(existing?.songArtist ?? '');
    setBestDate(existing?.bestDate ?? '');
    setMoment(existing?.moment ?? '');
    setInsideJoke(existing?.insideJoke ?? '');
  }, [existing, month, bundle.year]);

  const savedMonths = useMemo(() => new Set(bundle.monthlyPicks.map((p) => p.month)), [bundle.monthlyPicks]);

  const handleSave = async () => {
    if (saving) return;
    if (!songTitle.trim() && !bestDate.trim() && !moment.trim() && !insideJoke.trim()) return;
    setSaving(true);
    try {
      await saveMonthlyPick({
        year: bundle.year,
        month,
        songTitle,
        songArtist,
        bestDate,
        moment,
        insideJoke,
        updatedBy: currentUser,
      });
      showSnackBar(`Saved ${CAPSULE_MONTHS[month - 1]} ${bundle.year} picks!`);
      onSaved();
    } catch (e) {
      Logger.e('[Capsule] Monthly pick save failed', e);
      showSnackBar('Could not save monthly pick.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 7 }}>
        {CAPSULE_MONTHS.map((name, idx) => {
          const m = idx + 1;
          const active = m === month;
          const done = savedMonths.has(m);
          return (
            <button
              key={name}
              type="button"
              className="bare-button"
              onClick={() => setMonth(m)}
              style={{
                padding: '8px 6px',
                borderRadius: AppRadius.md,
                background: active
                  ? withAlpha(AppColors.auroraGold, 0.24)
                  : done
                    ? withAlpha(AppColors.auroraTeal, 0.14)
                    : withAlpha(AppColors.inkDeep, 0.62),
                ...insetBorder(
                  active
                    ? AppColors.auroraGold
                    : done
                      ? withAlpha(AppColors.auroraTeal, 0.5)
                      : withAlpha(AppColors.moonlight, 0.14),
                  1,
                ),
                fontFamily: Fonts.body,
                fontSize: 12,
                fontWeight: 700,
                color: active ? AppColors.auroraGold : AppColors.petalWhite,
                cursor: 'pointer',
              }}
            >
              {name.slice(0, 3)} {done ? '✦' : ''}
            </button>
          );
        })}
      </div>

      <div style={cardStyle(AppColors.auroraGold)}>
        <div style={{ fontFamily: Fonts.display, fontSize: 22, fontWeight: 700, color: AppColors.petalWhite }}>
          {CAPSULE_MONTHS[month - 1]} {bundle.year} Picks
        </div>
        <div style={{ fontFamily: Fonts.body, fontSize: 12.5, color: Derived.textMedium, marginTop: 2, marginBottom: 14 }}>
          Curate 12 monthly highlights so Wrapped has your real favorites, not random guesses.
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 11 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <div>
              <FieldLabel>Song of the month</FieldLabel>
              <input value={songTitle} onChange={(e) => setSongTitle(e.target.value)} placeholder="Track name" style={inputStyle} />
            </div>
            <div>
              <FieldLabel>Artist</FieldLabel>
              <input value={songArtist} onChange={(e) => setSongArtist(e.target.value)} placeholder="Artist name" style={inputStyle} />
            </div>
          </div>

          <div>
            <FieldLabel>Best date or hangout</FieldLabel>
            <input value={bestDate} onChange={(e) => setBestDate(e.target.value)} placeholder="e.g. Sunset drive + iced matcha" style={inputStyle} />
          </div>

          <div>
            <FieldLabel>Favorite moment</FieldLabel>
            <textarea
              rows={2}
              value={moment}
              onChange={(e) => setMoment(e.target.value)}
              placeholder="The one memory that defined this month…"
              style={{ ...inputStyle, resize: 'vertical' }}
            />
          </div>

          <div>
            <FieldLabel>Inside joke or quote</FieldLabel>
            <input value={insideJoke} onChange={(e) => setInsideJoke(e.target.value)} placeholder="Something only you two get" style={inputStyle} />
          </div>

          <button
            type="button"
            className="bare-button"
            disabled={saving || (!songTitle.trim() && !bestDate.trim() && !moment.trim() && !insideJoke.trim())}
            onClick={() => void handleSave()}
            style={primaryBtnStyle(saving || (!songTitle.trim() && !bestDate.trim() && !moment.trim() && !insideJoke.trim()))}
          >
            {saving ? 'Saving…' : `Save ${CAPSULE_MONTHS[month - 1]} Picks`}
          </button>
        </div>
      </div>
    </div>
  );
}

export function QuarterlyQaTab({
  bundle,
  currentUser,
  onSaved,
}: {
  bundle: CapsuleYearBundle;
  currentUser: string;
  onSaved: () => void;
}) {
  const [quarter, setQuarter] = useState<1 | 2 | 3 | 4>(1);
  const myKey = currentUser.toLowerCase().includes('clair') ? 'clairjassen' : 'khentsgdz';
  const partnerKey = myKey === 'clairjassen' ? 'khentsgdz' : 'clairjassen';
  const partnerLabel = partnerKey === 'clairjassen' ? 'Clair' : 'Khent';

  const myDoc = useMemo(
    () => bundle.quarterlyQa.find((q) => q.quarter === quarter && q.author === myKey),
    [bundle.quarterlyQa, quarter, myKey],
  );
  const partnerDoc = useMemo(
    () => bundle.quarterlyQa.find((q) => q.quarter === quarter && q.author === partnerKey),
    [bundle.quarterlyQa, quarter, partnerKey],
  );

  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setAnswers({ ...(myDoc?.answers ?? {}) });
  }, [myDoc, quarter, bundle.year]);

  const prompts = QUARTER_PROMPTS[quarter];
  const hasAny = prompts.some((p) => (answers[p.key] ?? '').trim().length > 0);

  const handleSave = async () => {
    if (!hasAny || saving) return;
    setSaving(true);
    try {
      await saveQuarterlyQa({ year: bundle.year, quarter, author: myKey, answers });
      showSnackBar(`Saved Q${quarter} ${bundle.year} Motchi Q&A!`);
      onSaved();
    } catch (e) {
      Logger.e('[Capsule] Quarterly Q&A save failed', e);
      showSnackBar('Could not save Q&A right now.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 }}>
        {([1, 2, 3, 4] as const).map((q) => {
          const active = q === quarter;
          const count = bundle.quarterlyQa.filter((d) => d.quarter === q).length;
          return (
            <button
              key={q}
              type="button"
              className="bare-button"
              onClick={() => setQuarter(q)}
              style={{
                padding: '9px 6px',
                borderRadius: AppRadius.md,
                background: active ? withAlpha(AppColors.softLavender, 0.24) : withAlpha(AppColors.inkDeep, 0.62),
                ...insetBorder(active ? AppColors.softLavender : withAlpha(AppColors.moonlight, 0.14), 1),
                fontFamily: Fonts.body,
                fontSize: 12.5,
                fontWeight: 700,
                color: active ? AppColors.softLavender : AppColors.petalWhite,
                cursor: 'pointer',
              }}
            >
              Q{q} {count > 0 ? `(${count}/2)` : ''}
            </button>
          );
        })}
      </div>

      <div style={cardStyle(AppColors.softLavender)}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <img
            src="/images/motchi_avatar.webp"
            alt="Motchi"
            decoding="async"
            style={{
              width: 38,
              height: 38,
              borderRadius: '50%',
              objectFit: 'cover',
              border: `1.5px solid ${withAlpha(AppColors.softLavender, 0.7)}`,
            }}
          />
          <div>
            <div style={{ fontFamily: Fonts.display, fontSize: 21, fontWeight: 700, color: AppColors.petalWhite }}>
              Motchi&apos;s Q{quarter} Check-In
            </div>
            <div style={{ fontFamily: Fonts.body, fontSize: 12, color: Derived.textMedium }}>
              Both of you answer 3 quick prompts — they turn into Wrapped quotes.
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {prompts.map((p) => (
            <div key={p.key}>
              <FieldLabel>{p.question}</FieldLabel>
              <textarea
                rows={2}
                value={answers[p.key] ?? ''}
                onChange={(e) => setAnswers((prev) => ({ ...prev, [p.key]: e.target.value }))}
                placeholder={p.placeholder}
                style={{ ...inputStyle, resize: 'vertical' }}
              />
              {partnerDoc?.answers[p.key] && (
                <div
                  style={{
                    marginTop: 6,
                    padding: '8px 10px',
                    borderRadius: AppRadius.md,
                    background: withAlpha(AppColors.auroraRose, 0.12),
                    ...insetBorder(withAlpha(AppColors.auroraRose, 0.28), 1),
                    fontFamily: Fonts.body,
                    fontSize: 12.5,
                    color: AppColors.petalWhite,
                  }}
                >
                  <span style={{ fontWeight: 700, color: AppColors.roseQuartz }}>{partnerLabel}: </span>
                  {partnerDoc.answers[p.key]}
                </div>
              )}
            </div>
          ))}

          <button
            type="button"
            className="bare-button"
            disabled={!hasAny || saving}
            onClick={() => void handleSave()}
            style={primaryBtnStyle(!hasAny || saving)}
          >
            {saving ? 'Saving answers…' : `Save My Q${quarter} Answers`}
          </button>
        </div>
      </div>
    </div>
  );
}
