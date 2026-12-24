import { useEffect, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { Icon } from '../../shared/widgets/Icon';
import type { KatanaChapter, KatanaManga } from './katanaService';
import { KatanaColors, KatanaFonts as Fonts } from './katanaTokens';

export const WIFI_ONLY_DL_KEY = 'katana.downloadWifiOnly.v1';

export function loadWifiOnlyDownloads(): boolean {
  try {
    return localStorage.getItem(WIFI_ONLY_DL_KEY) === '1';
  } catch {
    return false;
  }
}

const PENDING_DL_QUEUE_KEY = 'katana_pending_dl_queue_v1';

export interface PersistedQueueEntry {
  manga: KatanaManga;
  chapter: KatanaChapter;
}

export function loadPendingDownloadQueue(): PersistedQueueEntry[] {
  try {
    const raw = localStorage.getItem(PENDING_DL_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is PersistedQueueEntry =>
        Boolean(x && x.manga && typeof x.manga.slug === 'string' && x.chapter && typeof x.chapter.id === 'string'),
    );
  } catch {
    return [];
  }
}

export function savePendingDownloadQueue(items: PersistedQueueEntry[]): void {
  try {
    if (items.length === 0) localStorage.removeItem(PENDING_DL_QUEUE_KEY);
    else localStorage.setItem(PENDING_DL_QUEUE_KEY, JSON.stringify(items.slice(0, 60)));
  } catch {
    // ignore storage quota errors
  }
}

export function extractTrackerId(input: string, kind: 'anilist' | 'mal' | 'kitsu'): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  if (/^\d+$/.test(trimmed)) return trimmed;
  const re =
    kind === 'anilist'
      ? /anilist\.co\/manga\/(\d+)/i
      : kind === 'kitsu'
        ? /kitsu\.(?:io|app)\/manga\/(\d+)/i
        : /myanimelist\.net\/manga\/(\d+)/i;
  const m = re.exec(trimmed);
  return m ? m[1] : trimmed.replace(/[^0-9]/g, '');
}

export function parseCsv(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export const overflowItemStyle = (extra?: CSSProperties): CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '8px 10px',
  borderRadius: 7,
  color: KatanaColors.text,
  fontFamily: Fonts.body,
  fontSize: 12.5,
  fontWeight: 600,
  textAlign: 'left',
  ...extra,
});

export const toolbarActionStyle = (active: boolean, extra?: CSSProperties): CSSProperties => ({
  padding: '0 4px',
  minHeight: 38,
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  fontFamily: Fonts.body,
  fontSize: 12.5,
  fontWeight: 600,
  color: active ? KatanaColors.accentSoft : KatanaColors.textMuted,
  ...extra,
});

export function useSheetFocusTrap(
  open: boolean,
  sheetRef: RefObject<HTMLDivElement | null>,
  onClose: () => void,
) {
  useEffect(() => {
    if (!open) return;
    const prevFocused = document.activeElement as HTMLElement | null;
    const sheet = sheetRef.current;
    const focusables = () =>
      Array.from(
        sheet?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
    focusables()[0]?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const nodes = focusables();
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      prevFocused?.focus?.();
    };
  }, [open, sheetRef, onClose]);
}

export function trackerFieldStyle(extra?: CSSProperties): CSSProperties {
  return {
    height: 36,
    padding: '0 10px',
    borderRadius: 8,
    background: KatanaColors.background,
    border: `1px solid ${KatanaColors.border}`,
    fontFamily: Fonts.body,
    fontSize: 12.5,
    color: KatanaColors.text,
    ...extra,
  };
}

export function BottomSheetDialog({
  ariaLabel,
  zIndex,
  maxWidth,
  maxHeight,
  sheetRef,
  onClose,
  header,
  closeAriaLabel,
  closeSize,
  headerPadding,
  body,
  bodyStyle,
  footer,
  footerStyle,
}: {
  ariaLabel: string;
  zIndex: number;
  maxWidth: number;
  maxHeight: string;
  sheetRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  header: ReactNode;
  closeAriaLabel: string;
  closeSize: number;
  headerPadding: string;
  body: ReactNode;
  bodyStyle?: CSSProperties;
  footer: ReactNode;
  footerStyle?: CSSProperties;
}) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      className="katana-sheet-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex,
        background: 'rgba(5, 7, 11, 0.72)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
        alignItems: 'center',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={sheetRef}
        className="katana-sheet-enter"
        style={{
          width: '100%',
          maxWidth,
          maxHeight,
          borderRadius: '20px 20px 0 0',
          background: KatanaColors.surface,
          borderTop: `1px solid ${KatanaColors.borderStrong}`,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 10 }}>
          <div style={{ width: 38, height: 4, borderRadius: 99, background: KatanaColors.borderStrong }} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: headerPadding, borderBottom: `1px solid ${KatanaColors.border}` }}>
          {header}
          <button type="button" className="bare-button" aria-label={closeAriaLabel} onClick={onClose} style={{ width: closeSize, height: closeSize, display: 'grid', placeItems: 'center' }}>
            <Icon name="close" size={20} color={KatanaColors.textMuted} />
          </button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', padding: 16, ...bodyStyle }}>{body}</div>
        <div
          style={{
            borderTop: `1px solid ${KatanaColors.border}`,
            background: KatanaColors.headerDark,
            ...footerStyle,
          }}
        >
          {footer}
        </div>
      </div>
    </div>
  );
}
