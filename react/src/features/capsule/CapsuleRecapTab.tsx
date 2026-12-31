// Sunday 2-Minute Recap tab for the couple-only Memory Capsule.
import { useMemo, useRef, useState } from 'react';
import { Logger } from '../../core/system/logger';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { insetBorder } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { showSnackBar } from '../../shared/widgets/SnackBar';
import { deleteSundayRecap, saveSundayRecap } from './capsuleService';
import {
  capsuleAuthorKey,
  capsuleAuthorLabel,
  dateOfIsoWeek,
  formatIsoDateInput,
  formatIsoWeekRange,
  isoWeekKey,
  isoWeeksInYear,
  parseIsoDateInput,
  shiftIsoWeekKey,
  SUNDAY_MOODS,
  type CapsuleYearBundle,
  type SundayRecapDoc,
} from './capsuleTypes';
import { cardStyle, chipBtnStyle, FieldLabel, inputStyle, primaryBtnStyle } from './capsuleUi';

const weekArrowStyle = (disabled: boolean) => ({
  width: 38,
  height: 44,
  borderRadius: AppRadius.md,
  background: withAlpha(AppColors.inkDeep, 0.72),
  ...insetBorder(withAlpha(AppColors.moonlight, disabled ? 0.08 : 0.18), 1),
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: disabled ? 'default' : 'pointer',
  opacity: disabled ? 0.4 : 1,
  flexShrink: 0,
});

export function SundayRecapTab({
  bundle,
  currentUser,
  onSaved,
}: {
  bundle: CapsuleYearBundle;
  currentUser: string;
  onSaved: () => void;
}) {
  const myKey = capsuleAuthorKey(currentUser);
  const currentWeekKey = useMemo(() => isoWeekKey(new Date()), []);
  const defaultWeek = useMemo(() => {
    if (currentWeekKey.startsWith(`${bundle.year}-`)) return currentWeekKey;
    return `${bundle.year}-W01`;
  }, [bundle.year, currentWeekKey]);

  const findOwnRecap = (targetWeek: string) =>
    bundle.recaps.find((r) => r.weekKey === targetWeek && capsuleAuthorKey(r.author) === myKey);
  const initialRecap = findOwnRecap(defaultWeek);
  const initialMoodIdx = initialRecap ? SUNDAY_MOODS.findIndex((m) => m.emoji === initialRecap.moodEmoji) : -1;

  const [weekKey, setWeekKey] = useState(defaultWeek);
  const [highlight, setHighlight] = useState(initialRecap?.highlight ?? '');
  const [moodIdx, setMoodIdx] = useState(initialMoodIdx >= 0 ? initialMoodIdx : 0);
  const [locationName, setLocationName] = useState(initialRecap?.locationName ?? '');
  const [weekNotice, setWeekNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const ownRecap = findOwnRecap(weekKey);
  const partnerRecap = bundle.recaps.find((r) => r.weekKey === weekKey && capsuleAuthorKey(r.author) !== myKey);
  const selectedWeekRef = useRef(weekKey);
  selectedWeekRef.current = weekKey;

  const applyRecap = (recap: SundayRecapDoc | undefined) => {
    setHighlight(recap?.highlight ?? '');
    setLocationName(recap?.locationName ?? '');
    const idx = recap ? SUNDAY_MOODS.findIndex((m) => m.emoji === recap.moodEmoji) : -1;
    setMoodIdx(idx >= 0 ? idx : 0);
  };

  const weekDate = dateOfIsoWeek(weekKey);
  const weekDateValue = weekDate ? formatIsoDateInput(weekDate) : '';
  const firstWeekDate = dateOfIsoWeek(`${bundle.year}-W01`);
  const lastWeekKey = `${bundle.year}-W${String(isoWeeksInYear(bundle.year)).padStart(2, '0')}`;
  const lastWeekMonday = dateOfIsoWeek(lastWeekKey);
  const minDateValue = firstWeekDate ? formatIsoDateInput(firstWeekDate) : undefined;
  const maxDateValue = lastWeekMonday
    ? formatIsoDateInput(
        new Date(lastWeekMonday.getFullYear(), lastWeekMonday.getMonth(), lastWeekMonday.getDate() + 6, 12),
      )
    : undefined;
  const prevWeek = shiftIsoWeekKey(weekKey, -1);
  const nextWeek = shiftIsoWeekKey(weekKey, 1);
  const prevAllowed = prevWeek != null && prevWeek.startsWith(`${bundle.year}-`);
  const nextAllowed = nextWeek != null && nextWeek.startsWith(`${bundle.year}-`);
  const rangeLabel = formatIsoWeekRange(weekKey);
  const isCurrentWeek = weekKey === currentWeekKey;
  const partnerLabel = capsuleAuthorLabel(
    partnerRecap?.author ?? (myKey === 'clairjassen' ? 'khentsgdz' : 'clairjassen'),
  );

  const goToWeek = (next: string | null) => {
    if (!next || !next.startsWith(`${bundle.year}-`)) return;
    setWeekNotice(null);
    setConfirmDeleteId(null);
    selectedWeekRef.current = next;
    setWeekKey(next);
    applyRecap(findOwnRecap(next));
  };

  const handleDatePick = (value: string) => {
    const picked = parseIsoDateInput(value);
    if (!picked) return;
    const next = isoWeekKey(picked);
    if (!next.startsWith(`${bundle.year}-`)) {
      setWeekNotice(`Pick a date in ${bundle.year}.`);
      return;
    }
    goToWeek(next);
  };

  const handleEdit = (recap: SundayRecapDoc) => {
    setWeekNotice(null);
    setConfirmDeleteId(null);
    selectedWeekRef.current = recap.weekKey;
    setWeekKey(recap.weekKey);
    applyRecap(recap);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSave = async () => {
    if (!highlight.trim() || saving) return;
    setSaving(true);
    try {
      const mood = SUNDAY_MOODS[moodIdx] ?? SUNDAY_MOODS[0];
      const editing = Boolean(ownRecap);
      await saveSundayRecap({
        year: bundle.year,
        weekKey: weekKey || defaultWeek,
        author: currentUser,
        highlight: highlight.trim(),
        moodEmoji: mood.emoji,
        moodScore: mood.score,
        locationName: locationName.trim() || undefined,
        editing,
      });
      showSnackBar(editing ? 'Updated your weekly recap!' : `Saved Sunday Recap for ${bundle.year} Wrapped!`);
      onSaved();
    } catch (e) {
      Logger.e('[Capsule] Sunday recap save failed', e);
      showSnackBar('Could not save recap right now.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (recap: SundayRecapDoc) => {
    if (deletingId) return;
    setDeletingId(recap.id);
    try {
      await deleteSundayRecap({ year: bundle.year, weekKey: recap.weekKey, author: recap.author });
      if (selectedWeekRef.current === recap.weekKey && capsuleAuthorKey(recap.author) === myKey) {
        applyRecap(undefined);
      }
      setConfirmDeleteId((current) => (current === recap.id ? null : current));
      showSnackBar('Recap deleted.');
      onSaved();
    } catch (e) {
      Logger.e('[Capsule] Sunday recap delete failed', e);
      showSnackBar('Could not delete recap right now.');
    } finally {
      setDeletingId(null);
    }
  };

  const visibleRecaps = showAll ? bundle.recaps : bundle.recaps.slice(0, 12);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={cardStyle(AppColors.auroraRose)}>
        <div style={{ fontFamily: Fonts.display, fontSize: 22, fontWeight: 700, color: AppColors.petalWhite }}>
          Sunday 2-Minute Recap
        </div>
        <div style={{ fontFamily: Fonts.body, fontSize: 12.5, color: Derived.textMedium, marginTop: 2, marginBottom: 14 }}>
          One sentence + one mood a week, whenever you have a moment to spare.
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <FieldLabel>Week</FieldLabel>
            <div style={{ display: 'flex', alignItems: 'stretch', gap: 8 }}>
              <button
                type="button"
                className="bare-button"
                aria-label="Previous week"
                disabled={!prevAllowed}
                onClick={() => goToWeek(prevWeek)}
                style={weekArrowStyle(!prevAllowed)}
              >
                <Icon name="chevron_left" size={20} color={AppColors.petalWhite} />
              </button>
              <div
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: '7px 10px',
                  borderRadius: AppRadius.md,
                  background: withAlpha(AppColors.inkDeep, 0.72),
                  ...insetBorder(withAlpha(AppColors.auroraRose, 0.28), 1),
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  textAlign: 'center',
                }}
              >
                <div style={{ fontFamily: Fonts.body, fontSize: 13.5, fontWeight: 700, color: AppColors.petalWhite }}>
                  {rangeLabel}
                </div>
                <div style={{ fontFamily: Fonts.body, fontSize: 11, color: Derived.textMuted }}>
                  {weekKey}
                  {isCurrentWeek ? ' · This week' : ''}
                </div>
              </div>
              <button
                type="button"
                className="bare-button"
                aria-label="Next week"
                disabled={!nextAllowed}
                onClick={() => goToWeek(nextWeek)}
                style={weekArrowStyle(!nextAllowed)}
              >
                <Icon name="chevron_right" size={20} color={AppColors.petalWhite} />
              </button>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <label
                style={{
                  flex: 1,
                  minWidth: 160,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  padding: '7px 10px',
                  borderRadius: AppRadius.md,
                  background: withAlpha(AppColors.inkDeep, 0.72),
                  border: `1px solid ${withAlpha(AppColors.moonlight, 0.18)}`,
                  fontFamily: Fonts.body,
                  fontSize: 12,
                  color: Derived.textMedium,
                }}
              >
                <Icon name="calendar_month" size={16} color={AppColors.blushGold} />
                <input
                  type="date"
                  aria-label="Pick a week date"
                  min={minDateValue}
                  max={maxDateValue}
                  value={weekDateValue}
                  onChange={(e) => handleDatePick(e.target.value)}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    background: 'transparent',
                    border: 'none',
                    outline: 'none',
                    color: AppColors.petalWhite,
                    fontFamily: Fonts.body,
                    fontSize: 12.5,
                    colorScheme: 'dark',
                  }}
                />
              </label>
              {currentWeekKey.startsWith(`${bundle.year}-`) && !isCurrentWeek && (
                <button
                  type="button"
                  className="bare-button"
                  onClick={() => goToWeek(currentWeekKey)}
                  style={chipBtnStyle(AppColors.auroraRose)}
                >
                  This week
                </button>
              )}
            </div>
            {weekNotice && (
              <div style={{ marginTop: 6, fontFamily: Fonts.body, fontSize: 12, color: AppColors.auroraRose }}>
                {weekNotice}
              </div>
            )}
          </div>

          {partnerRecap && (
            <div
              style={{
                padding: '11px 12px',
                borderRadius: AppRadius.md,
                background: withAlpha(AppColors.softLavender, 0.12),
                ...insetBorder(withAlpha(AppColors.softLavender, 0.3), 1),
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ fontFamily: Fonts.body, fontSize: 11.5, fontWeight: 700, color: AppColors.softLavender }}>
                {partnerLabel} wrote this week {partnerRecap.moodEmoji}
              </div>
              <div style={{ fontFamily: Fonts.body, fontSize: 13, lineHeight: 1.45, color: AppColors.petalWhite }}>
                {partnerRecap.highlight}
              </div>
              {partnerRecap.locationName && (
                <div style={{ fontFamily: Fonts.body, fontSize: 11.5, color: Derived.textMuted }}>
                  📍 {partnerRecap.locationName}
                </div>
              )}
            </div>
          )}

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

          {ownRecap && (
            <div style={{ fontFamily: Fonts.body, fontSize: 11.5, color: Derived.textMuted }}>
              You already saved this week — saving will update your recap.
            </div>
          )}

          <button
            type="button"
            className="bare-button"
            disabled={!highlight.trim() || saving}
            onClick={() => void handleSave()}
            style={primaryBtnStyle(!highlight.trim() || saving)}
          >
            {saving ? 'Saving recap…' : ownRecap ? 'Update Weekly Recap' : 'Save Weekly Recap'}
          </button>
        </div>
      </div>

      {bundle.recaps.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          <FieldLabel>{`Saved in ${bundle.year} (${bundle.recaps.length})`}</FieldLabel>
          {visibleRecaps.map((r) => {
            const isMine = capsuleAuthorKey(r.author) === myKey;
            const confirming = confirmDeleteId === r.id;
            const deleting = deletingId === r.id;
            return (
              <div key={r.id} style={cardStyle(AppColors.roseQuartz)}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 5 }}>
                  <span style={{ fontFamily: Fonts.body, fontSize: 11.5, fontWeight: 700, color: AppColors.blushGold }}>
                    {r.weekKey} · {capsuleAuthorLabel(r.author)}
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
                {isMine &&
                  (confirming ? (
                    <div
                      style={{
                        marginTop: 10,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        flexWrap: 'wrap',
                      }}
                    >
                      <span style={{ fontFamily: Fonts.body, fontSize: 12, fontWeight: 600, color: AppColors.roseQuartz }}>
                        Delete this recap?
                      </span>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          className="bare-button"
                          disabled={deleting}
                          onClick={() => void handleDelete(r)}
                          style={chipBtnStyle(AppColors.roseQuartz, deleting)}
                        >
                          {deleting ? 'Deleting…' : 'Confirm delete'}
                        </button>
                        <button
                          type="button"
                          className="bare-button"
                          onClick={() => setConfirmDeleteId(null)}
                          style={chipBtnStyle(AppColors.moonlight)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="bare-button"
                        aria-label={`Edit recap for ${r.weekKey}`}
                        onClick={() => handleEdit(r)}
                        style={chipBtnStyle(AppColors.auroraGold)}
                      >
                        <Icon name="edit" size={14} color={AppColors.auroraGold} />
                        Edit
                      </button>
                      <button
                        type="button"
                        className="bare-button"
                        aria-label={`Delete recap for ${r.weekKey}`}
                        onClick={() => setConfirmDeleteId(r.id)}
                        style={chipBtnStyle(AppColors.roseQuartz)}
                      >
                        <Icon name="delete_outline" size={14} color={AppColors.roseQuartz} />
                        Delete
                      </button>
                    </div>
                  ))}
              </div>
            );
          })}
          {bundle.recaps.length > 12 && (
            <button
              type="button"
              className="bare-button"
              onClick={() => setShowAll((v) => !v)}
              style={chipBtnStyle(AppColors.roseQuartz)}
            >
              {showAll ? 'Show fewer recaps' : `Show all ${bundle.recaps.length} recaps`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
