// Letterbox preview card for the Alive Today zone.
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useAuth } from '../../core/services/auth';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, letterSpacing, lineHeight, linear } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { AlertDialog, showDialog, TextButton } from '../../shared/widgets/Dialogs';
import { Icon } from '../../shared/widgets/Icon';
import { gardenStore } from '../daily_bloom/gardenService';
import { Logger } from '../../core/system/logger';
import { showSnackBar } from '../../shared/widgets/SnackBar';
import { DASHBOARD_SNAPSHOT_KEYS, useDashboardSection } from './dashboardLive';
import { FeatureSection, SectionPillLink } from './FeatureSection';
import { isNoteUnlocked, letterboxService, type HiddenNote } from './letterboxService';
import { showNoteDialog } from './NoteDialog';

export function LetterboxView() {
  const navigate = useNavigate();
  const me = useAuth().currentUser ?? 'none';
  const { data: notes, phase, retry } = useDashboardSection<HiddenNote[]>(
    DASHBOARD_SNAPSHOT_KEYS.letterbox(me),
    () => letterboxService.notesPreview(10),
    letterboxService.cachedNotes.slice(0, 10),
  );
  const loading = phase === 'loading';
  const hasError = phase === 'error';

  const sealed = notes.filter((n) => !isNoteUnlocked(n)).length;
  const unread = notes.filter((n) => isNoteUnlocked(n) && !n.isRead).length;
  const subtitle =
    loading && notes.length === 0
      ? 'fetching letters…'
      : notes.length === 0
        ? hasError
          ? 'could not refresh letters'
          : 'no letters yet'
        : hasError
          ? 'showing saved letters · could not refresh'
          : sealed > 0 && unread > 0
            ? `${sealed} sealed · ${unread} unread`
            : sealed > 0
              ? `${sealed} sealed ${sealed === 1 ? 'letter' : 'letters'}`
              : unread > 0
                ? `${unread} waiting to be read`
                : `${notes.length} ${notes.length === 1 ? 'letter' : 'letters'} · all read`;

  const handleTap = (note: HiddenNote) => {
    if (!isNoteUnlocked(note)) {
      void showLockedAlert(note);
      return;
    }
    if (!note.isRead) {
      // Fire-and-forget with visible failure: the dialog still opens now,
      // but a failed save tells Clair the letter stays unread instead of
      // silently lying via the badge until the next full emission.
      void letterboxService.markAsRead(note.id).catch((e) => {
        Logger.e('Letterbox: mark-as-read failed', e);
        showSnackBar("Couldn't save — this letter is still unread.", { duration: 4000 });
      });
      void gardenStore.recordInteraction();
    }
    void showNoteDialog(note);
  };

  return (
    <FeatureSection
      icon="mail_outline"
      hue={AppColors.blushGold}
      title="Letterbox"
      subtitle={subtitle}
      trailing={<SectionPillLink label="View all" hue={AppColors.blushGold} onTap={() => navigate('/letterbox')} />}
    >
      {loading && notes.length === 0 ? (
        <div style={{ display: 'flex', gap: 10 }}>
          {[0, 1, 2].map((i) => (
            <div key={i} style={{ width: 148, height: 164, borderRadius: AppRadius.lg, background: AppColors.shimmerBase }} />
          ))}
        </div>
      ) : hasError && notes.length === 0 ? (
        <button
          type="button"
          className="bare-button"
          aria-label="Retry loading letters"
          onClick={retry}
          style={{
            width: '100%',
            height: 152,
            borderRadius: AppRadius.lg,
            background: withAlpha(AppColors.velvet, 0.35),
            border: `1px solid ${Derived.border}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <span style={{ ...AppTypography.outfitWhite, fontSize: 12.5 }}>Could not load letters — tap to retry</span>
        </button>
      ) : (
        <>
          {hasError && (
            <button
              type="button"
              className="bare-button"
              onClick={(e) => {
                e.stopPropagation();
                retry();
              }}
              style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}
            >
              <Icon name="refresh" size={16} color={AppColors.blushGold} />
              <span style={{ ...AppTypography.outfitWhite, fontSize: 12, color: withAlpha(AppColors.petalWhite, 0.7) }}>
                Could not refresh — tap to retry.
              </span>
            </button>
          )}
          <div className="no-scrollbar" style={{ overflowX: 'auto', scrollSnapType: 'x proximity' }}>
            <div style={{ display: 'flex', gap: 10, width: 'max-content' }}>
              {notes.map((n) => (
                <NoteCard key={n.id} note={n} onTap={() => handleTap(n)} />
              ))}
            </div>
          </div>
        </>
      )}
    </FeatureSection>
  );
}

function showLockedAlert(note: HiddenNote) {
  const d = note.unlockDate;
  return showDialog<void>((close) => (
    <AlertDialog
      background={AppColors.velvet}
      radius={24}
      title={<div style={{ ...AppTypography.cormorantBold, fontSize: 24, textAlign: 'center' }}>No peeking! 🤫</div>}
      content={
        <div
          style={{
            ...AppTypography.outfitWhite,
            fontSize: 14,
            lineHeight: lineHeight(14),
            color: withAlpha(AppColors.petalWhite, 0.8),
            textAlign: 'center',
          }}
        >
          This letter is still sealed. It will unlock on {d.getDate()}/{d.getMonth() + 1}/{d.getFullYear()}.
        </div>
      }
      actions={[
        <TextButton key="ok" onPressed={() => close(null)}>
          <span style={{ ...AppTypography.outfitWhite, fontSize: 14, fontWeight: 700, color: AppColors.blushGold }}>
            Okay, I&apos;ll wait! 🌸
          </span>
        </TextButton>,
      ]}
    />
  ));
}

function NoteCard({ note, onTap }: { note: HiddenNote; onTap: () => void }) {
  const [hovered, setHovered] = useState(false);
  const unlocked = isNoteUnlocked(note);
  const isNew = unlocked && !note.isRead;
  const hue = !unlocked ? AppColors.blushGold : isNew ? AppColors.auroraRose : AppColors.softLavender;
  const icon = !unlocked ? 'lock_outline' : isNew ? 'favorite' : 'drafts';

  const diffMs = Math.max(0, note.unlockDate.getTime() - Date.now());
  const days = Math.floor(diffMs / 86_400_000);
  const hours = Math.floor(diffMs / 3_600_000);
  const pillLabel = !unlocked
    ? days > 0
      ? `opens in ${days}d`
      : hours > 0
        ? `opens in ${hours}h`
        : 'opens soon'
    : isNew
      ? 'tap to read'
      : 'read';

  return (
    <button
      type="button"
      className="bare-button"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={onTap}
      style={{
        position: 'relative',
        width: 150,
        height: 164,
        scrollSnapAlign: 'start',
        borderRadius: AppRadius.lg,
        overflow: 'hidden',
        padding: '14px 12px 12px',
        background: linear([withAlpha(hue, isNew ? 0.2 : 0.12), withAlpha(AppColors.inkDeep, 0.76)], {
          begin: Align.topLeft,
          end: Align.bottomRight,
        }),
        border: `1px solid ${withAlpha(hue, hovered ? 0.56 : isNew ? 0.42 : 0.22)}`,
        transform: hovered ? 'translateY(-2px)' : undefined,
        transition: 'transform 160ms cubic-bezier(0.23, 1, 0.32, 1), border-color 160ms ease',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
      }}
    >
      <div
        aria-hidden
        style={{
          position: 'absolute',
          top: 0,
          left: 20,
          right: 20,
          height: 1,
          background: linear([AppColors.transparent, withAlpha(hue, 0.6), AppColors.transparent]),
        }}
      />

      {isNew && (
        <span
          style={{
            position: 'absolute',
            top: 9,
            right: 9,
            padding: '2px 7px',
            borderRadius: 999,
            background: linear([AppColors.auroraRose, AppColors.deepRose]),
            ...AppTypography.outfitHeading,
            fontSize: 8,
            ...letterSpacing(1),
            color: AppColors.petalWhite,
          }}
        >
          NEW
        </span>
      )}

      <div
        style={{
          width: 44,
          height: 44,
          borderRadius: '50%',
          background: linear([withAlpha(hue, isNew ? 0.34 : 0.22), withAlpha(hue, 0.06)]),
          border: `1px solid ${withAlpha(hue, 0.44)}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          marginTop: 4,
        }}
      >
        <Icon name={icon} variant="outlined" size={20} color={hue} />
      </div>

      <span
        className="clamp-2"
        style={{
          ...AppTypography.cormorantBoldWhite,
          fontSize: 16.5,
          lineHeight: 1.15,
          textAlign: 'center',
        }}
      >
        {note.title}
      </span>

      <span
        style={{
          padding: '3px 9px',
          borderRadius: 999,
          background: withAlpha(hue, isNew ? 0.18 : 0.1),
          border: `1px solid ${withAlpha(hue, 0.28)}`,
          ...AppTypography.outfitBold,
          fontSize: 10,
          color: withAlpha(hue, 0.96),
        }}
      >
        {pillLabel}
      </span>
    </button>
  );
}
