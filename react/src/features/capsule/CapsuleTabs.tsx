// Tab panels for the couple-only Memory Capsule: Monthly Picks and Motchi Q&A.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Logger } from '../../core/system/logger';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { insetBorder } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { showSnackBar } from '../../shared/widgets/SnackBar';
import { getMonthlyPickOwner, saveMonthlyPick, saveQuarterlyQa } from './capsuleService';
import {
  CAPSULE_MONTHS,
  capsuleAuthorKey,
  capsuleAuthorLabel,
  QUARTER_PROMPTS,
  type CapsuleYearBundle,
} from './capsuleTypes';
import { cardStyle, chipBtnStyle, FieldLabel, inputStyle, primaryBtnStyle } from './capsuleUi';

export function MonthlyPicksTab({
  bundle,
  currentUser,
  onSaved,
}: {
  bundle: CapsuleYearBundle;
  currentUser: string;
  onSaved: () => void;
}) {
  const myKey = capsuleAuthorKey(currentUser);
  const defaultMonth = new Date().getFullYear() === bundle.year ? new Date().getMonth() + 1 : 1;
  const [month, setMonth] = useState(defaultMonth);
  const existing = useMemo(() => bundle.monthlyPicks.find((p) => p.month === month), [bundle.monthlyPicks, month]);

  const [songTitle, setSongTitle] = useState('');
  const [songArtist, setSongArtist] = useState('');
  const [bestDate, setBestDate] = useState('');
  const [moment, setMoment] = useState('');
  const [insideJoke, setInsideJoke] = useState('');
  const [pendingOwner, setPendingOwner] = useState<{ year: number; month: number; label: string } | null>(null);
  const [checkingOwner, setCheckingOwner] = useState(false);
  const [saving, setSaving] = useState(false);
  const selectionRef = useRef({ year: bundle.year, month });
  selectionRef.current = { year: bundle.year, month };

  useEffect(() => {
    setSongTitle(existing?.songTitle ?? '');
    setSongArtist(existing?.songArtist ?? '');
    setBestDate(existing?.bestDate ?? '');
    setMoment(existing?.moment ?? '');
    setInsideJoke(existing?.insideJoke ?? '');
    setPendingOwner(null);
  }, [existing, month, bundle.year]);

  useEffect(() => {
    setMonth(defaultMonth);
  }, [defaultMonth]);

  const savedMonths = useMemo(() => new Set(bundle.monthlyPicks.map((p) => p.month)), [bundle.monthlyPicks]);
  const hasInput = Boolean(songTitle.trim() || bestDate.trim() || moment.trim() || insideJoke.trim());
  const busy = saving || checkingOwner;
  const pendingOwnerLabel =
    pendingOwner && pendingOwner.year === bundle.year && pendingOwner.month === month ? pendingOwner.label : null;

  const handleSave = async () => {
    if (busy || !hasInput) return;
    const reqYear = bundle.year;
    const reqMonth = month;
    if (pendingOwnerLabel == null) {
      setCheckingOwner(true);
      try {
        const owner = await getMonthlyPickOwner(reqYear, reqMonth);
        if (selectionRef.current.year !== reqYear || selectionRef.current.month !== reqMonth) return;
        if (owner && capsuleAuthorKey(owner) !== myKey) {
          setPendingOwner({ year: reqYear, month: reqMonth, label: capsuleAuthorLabel(owner) });
          return;
        }
      } catch (e) {
        Logger.e('[Capsule] Monthly pick owner check failed', e);
        showSnackBar('Could not check the latest picks right now.');
        return;
      } finally {
        setCheckingOwner(false);
      }
    }
    setSaving(true);
    try {
      await saveMonthlyPick({
        year: reqYear,
        month: reqMonth,
        songTitle,
        songArtist,
        bestDate,
        moment,
        insideJoke,
        updatedBy: currentUser,
      });
      showSnackBar(`Saved ${CAPSULE_MONTHS[reqMonth - 1]} ${reqYear} picks!`);
      setPendingOwner(null);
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
              disabled={busy}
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
                cursor: busy ? 'default' : 'pointer',
                opacity: busy ? 0.6 : 1,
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
        <div style={{ fontFamily: Fonts.body, fontSize: 12.5, color: Derived.textMedium, marginTop: 2, marginBottom: 6 }}>
          Pick the little favorites from each month — they show up in your Year in Memories and Wrapped.
        </div>
        {existing && (
          <div style={{ fontFamily: Fonts.body, fontSize: 11.5, color: Derived.textMuted, marginBottom: 12 }}>
            Last edited by <span style={{ color: AppColors.blushGold, fontWeight: 700 }}>{capsuleAuthorLabel(existing.updatedBy)}</span>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 11, marginTop: existing ? 0 : 8 }}>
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

          {pendingOwnerLabel != null && (
            <div
              role="alert"
              style={{
                padding: '10px 12px',
                borderRadius: AppRadius.md,
                background: withAlpha(AppColors.roseQuartz, 0.12),
                ...insetBorder(withAlpha(AppColors.roseQuartz, 0.34), 1),
                fontFamily: Fonts.body,
                fontSize: 12.5,
                color: AppColors.petalWhite,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <span>Saving will replace {pendingOwnerLabel}&apos;s picks for {CAPSULE_MONTHS[month - 1]}.</span>
              <button
                type="button"
                className="bare-button"
                onClick={() => setPendingOwner(null)}
                style={chipBtnStyle(AppColors.moonlight)}
              >
                Cancel
              </button>
            </div>
          )}

          <button
            type="button"
            className="bare-button"
            disabled={busy || !hasInput}
            onClick={() => void handleSave()}
            style={primaryBtnStyle(busy || !hasInput)}
          >
            {checkingOwner
              ? 'Checking…'
              : saving
                ? 'Saving…'
                : pendingOwnerLabel != null
                  ? `Replace ${pendingOwnerLabel}'s ${CAPSULE_MONTHS[month - 1]} Picks`
                  : `Save ${CAPSULE_MONTHS[month - 1]} Picks`}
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
  const myKey = capsuleAuthorKey(currentUser);
  const partnerKey = myKey === 'clairjassen' ? 'khentsgdz' : 'clairjassen';
  const partnerLabel = capsuleAuthorLabel(partnerKey);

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
