// Flutter's showDialog / showModalBottomSheet + Material 3 AlertDialog,
// SimpleDialog and TextButton, themed the way app_theme.dart themes them
// (panelGlass, 24px radius, a border, inkDeep @ 72% barrier).
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { ValueNotifier, useValue } from '../../core/system/store';
import { TvMode } from '../../core/system/tvMode';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { orZero } from '../../core/theme/motion';
import { lineHeight } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';

type Entry = {
  id: number;
  render: (close: (v: unknown) => void) => ReactNode;
  resolve: (v: unknown) => void;
  sheet?: boolean;
  dismissible?: boolean;
  inset?: string;
  barrier?: string;
  /** Route fade length; `showGeneralDialog` callers pass their transitionDuration (linear). */
  fadeMs?: number;
  /** Above a full-screen surface (Cinema's detail sheet is 1400), or under nothing. */
  zIndex?: number;
  /** Key used to know whether any dialog is open, so a host panel can yield Escape. */
  dismissLayer?: string;
};

/** True while any dialog is on the stack: a surface under it must not also handle Escape. */
export function isDialogOpen(): boolean {
  return stack.value.length > 0;
}

/** Reactive dialog-open flag so TV spatial nav stays enabled inside modal sheets. */
export function useDialogOpen(): boolean {
  return useValue(stack).length > 0;
}

const stack = new ValueNotifier<Entry[]>([]);
let nextId = 1;

/** `showDialog`: resolves with the value passed to `close`, or null when the barrier is tapped. */
export function showDialog<R>(
  render: (close: (value: R | null) => void) => ReactNode,
  {
    barrierDismissible = true,
    insetPadding,
    barrierColor,
    fadeMs,
    zIndex,
  }: {
    barrierDismissible?: boolean;
    /** Dialog.insetPadding as CSS padding. */ insetPadding?: string;
    barrierColor?: string;
    fadeMs?: number;
    /** Raise this dialog above a full-screen surface such as Cinema's detail sheet. */
    zIndex?: number;
  } = {},
): Promise<R | null> {
  return new Promise((resolve) => {
    const entry: Entry = {
      id: nextId++,
      render: render as Entry['render'],
      resolve: resolve as Entry['resolve'],
      dismissible: barrierDismissible,
      inset: insetPadding,
      barrier: barrierColor,
      fadeMs,
      zIndex,
    };
    stack.value = [...stack.value, entry];
  });
}

/** `showModalBottomSheet` (transparent background, scroll-controlled): the sheet draws itself, pinned to the bottom. */
export function showModalBottomSheet<R>(
  render: (close: (value: R | null) => void) => ReactNode,
  { barrierColor }: { barrierColor?: string } = {},
): Promise<R | null> {
  return new Promise((resolve) => {
    stack.value = [
      ...stack.value,
      {
        id: nextId++,
        render: render as Entry['render'],
        resolve: resolve as Entry['resolve'],
        sheet: true,
        barrier: barrierColor,
      },
    ];
  });
}

/**
 * A scroll-controlled sheet whose builder is `Center(...)`: Flutter lays it out in the
 * screen height minus 48px, so short sheets float centered in that area rather than
 * sitting on the bottom edge. Tapping the empty area closes it, like the barrier.
 */
export function CenteredSheetArea({
  close,
  background,
  children,
}: {
  close: () => void;
  background?: string;
  children: ReactNode;
}) {
  return (
    <div
      onClick={(ev) => ev.target === ev.currentTarget && close()}
      style={{
        height: 'calc(100dvh - 48px)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        alignItems: 'center',
        background,
        borderRadius: background ? '28px 28px 0 0' : undefined,
      }}
    >
      {children}
    </div>
  );
}

function closeEntry(entry: Entry, value: unknown) {
  stack.value = stack.value.filter((e) => e.id !== entry.id);
  entry.resolve(value);
}

export function DialogHost() {
  const entries = useValue(stack);
  return (
    <>
      {entries.map((e) => (
        <DialogRoute key={e.id} entry={e} />
      ))}
    </>
  );
}

function DialogRoute({ entry }: { entry: Entry }) {
  const [shown, setShown] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const restoreTarget =
      typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const raf = requestAnimationFrame(() => {
      setShown(true);
      if (TvMode.isTvMode.value && dialogRef.current) {
        const auto =
          dialogRef.current.querySelector<HTMLElement>('[data-tv-autofocus="true"]') ??
          dialogRef.current.querySelector<HTMLElement>(
            'button:not([disabled]), [role="button"]:not([tabindex="-1"]), input:not([disabled])',
          );
        auto?.focus();
      }
    });
    const onKey = (ev: KeyboardEvent) => {
      const isTopmost = stack.value[stack.value.length - 1]?.id === entry.id;
      const isBack = ev.key === 'Escape' || (TvMode.isTvMode.value && TvMode.isBackEvent(ev));
      if (isBack && entry.dismissible !== false && isTopmost) {
        ev.preventDefault();
        closeEntry(entry, null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey);
      if (TvMode.isTvMode.value && restoreTarget?.isConnected) {
        restoreTarget.focus();
      }
    };
  }, [entry]);
  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      onClick={() => entry.dismissible !== false && closeEntry(entry, null)}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: entry.zIndex ?? 800,
        background: entry.barrier ?? withAlpha(AppColors.inkDeep, 0.72),
        display: 'flex',
        alignItems: entry.sheet ? 'flex-end' : 'center',
        justifyContent: 'center',
        padding: entry.sheet ? 0 : (entry.inset ?? '24px 40px'),
        opacity: entry.sheet || shown ? 1 : 0,
        transition: `opacity ${orZero(entry.fadeMs ?? 150)}ms ${entry.fadeMs ? 'linear' : 'cubic-bezier(0, 0, 0.58, 1)'}`,
      }}
    >
      {entry.sheet ? (
        <div
          onClick={(ev) => ev.stopPropagation()}
          style={{
            width: '100%',
            transform: `translateY(${shown ? 0 : 100}%)`,
            transition: `transform ${orZero(250)}ms cubic-bezier(0.2, 0, 0, 1)`,
          }}
        >
          {entry.render((v) => closeEntry(entry, v))}
        </div>
      ) : (
        <div onClick={(ev) => ev.stopPropagation()} style={{ display: 'contents' }}>
          {entry.render((v) => closeEntry(entry, v))}
        </div>
      )}
    </div>
  );
}

// M3 dialogs in Flutter 3.47 have no surface tint and no shadow.
function dialogBox(background: string, radius = AppRadius.x2, border = true): CSSProperties {
  return {
    minWidth: 280,
    background,
    borderRadius: radius,
    border: border ? `1px solid ${Derived.border}` : undefined,
    boxSizing: 'border-box',
    overflow: 'hidden',
  };
}

/** Flutter `Dialog` with its own shape: fills the inset width (40px sides, 24px top/bottom). */
export function DialogPanel({
  background = Derived.panelGlass,
  radius = AppRadius.x2,
  border = true,
  children,
}: {
  background?: string;
  radius?: number;
  border?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="eg-dialog-enter" style={{ ...dialogBox(background, radius, border), width: '100%', maxHeight: '100%', overflowY: 'auto' }}>
      {children}
    </div>
  );
}

/** Dialog title text: headlineSmall merged with Everglow's cormorantBold title. */
export const dialogTitleStyle: CSSProperties = {
  ...AppTypography.cormorantBold,
  fontSize: 24,
  lineHeight: lineHeight(24, 32 / 24),
  color: AppColors.petalWhite,
};

export function AlertDialog({
  title,
  content,
  actions,
  background = Derived.panelGlass,
  radius,
  borderColor,
}: {
  title?: ReactNode;
  content?: ReactNode;
  actions?: ReactNode[];
  background?: string;
  /** A Dialog with its own `shape` loses the theme border... */
  radius?: number;
  /** ...unless the shape has a `side` of its own. */
  borderColor?: string;
}) {
  const box = radius == null ? dialogBox(background) : dialogBox(background, radius, false);
  if (borderColor) box.border = `1px solid ${borderColor}`;
  return (
    <div className="eg-dialog-enter" style={{ ...box, maxWidth: 560 }}>
      {title != null && (
        <div
          style={{
            padding: `24px 24px ${content == null ? 20 : 16}px`,
            ...dialogTitleStyle,
          }}
        >
          {title}
        </div>
      )}
      {content != null && <div style={{ padding: `${title == null ? 24 : 0}px 24px 24px` }}>{content}</div>}
      {actions && actions.length > 0 && (
        <div
          style={{
            padding: '0 24px 24px',
            display: 'flex',
            justifyContent: 'flex-end',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          {actions}
        </div>
      )}
    </div>
  );
}

export function SimpleDialog({
  title,
  children,
  background = Derived.panelGlass,
}: {
  title?: ReactNode;
  children: ReactNode;
  background?: string;
}) {
  return (
    <div style={{ ...dialogBox(background), maxWidth: 560, width: 'fit-content' }}>
      {title != null && <div style={{ padding: '24px 24px 0', ...dialogTitleStyle }}>{title}</div>}
      <div style={{ padding: `12px 0 16px`, maxHeight: '70vh', overflowY: 'auto' }}>{children}</div>
    </div>
  );
}

export function SimpleDialogOption({ onPressed, children }: { onPressed: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className="bare-button"
      onClick={onPressed}
      style={{
        display: 'block',
        width: '100%',
        textAlign: 'left',
        padding: '8px 24px',
      }}
    >
      {children}
    </button>
  );
}

/** Material 3 TextButton: 40px tall, 12px sides, labelLarge in the primary colour. */
export function TextButton({
  onPressed,
  children,
  color = AppColors.deepRose,
  icon,
  style,
}: {
  onPressed?: () => void;
  children: ReactNode;
  color?: string;
  icon?: ReactNode;
  style?: CSSProperties;
}) {
  const [hovered, setHovered] = useState(false);
  // The 48px slot is Material's padded tap target; the visible button stays 40px.
  return (
    <div style={{ height: 48, display: 'flex', alignItems: 'center' }}>
      <button
        type="button"
        className="bare-button"
        onClick={onPressed}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{
          minWidth: 64,
          height: 40,
          padding: icon ? '0 16px 0 12px' : '0 12px',
          borderRadius: 20,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 8,
          background: hovered ? withAlpha(color, 0.08) : 'transparent',
          ...AppTypography.labelLarge,
          lineHeight: lineHeight(14),
          color,
          ...style,
        }}
      >
        {icon}
        {children}
      </button>
    </div>
  );
}

/** Fixed bottom-sheet backdrop + rounded panel used by inline sheets. */
export function BottomSheetOverlay({
  onClose,
  maxWidth = 600,
  background = AppColors.velvet,
  padding = 24,
  children,
}: {
  onClose: () => void;
  maxWidth?: number;
  background?: string;
  padding?: number | string;
  children: ReactNode;
}) {
  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        background: withAlpha(AppColors.inkDeep, 0.72),
        zIndex: 1100,
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ width: '100%', maxWidth, background, borderRadius: '24px 24px 0 0', padding }}
      >
        {children}
      </div>
    </div>
  );
}

/** Shared drag-to-resize/dismiss state for draggable bottom sheets. */
export function useDraggableSheetExtent(
  initial: number,
  minDrag: number,
  dismissBelow: number,
  max: number,
  availHeight: number,
  close: () => void,
) {
  const [extent, setExtent] = useState(initial);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ y: number; extent: number } | null>(null);
  const onPointerUp = () => {
    drag.current = null;
    setDragging(false);
    if (extent < dismissBelow) close();
  };
  const dragProps = {
    onPointerDown: (e: PointerEvent) => {
      drag.current = { y: e.clientY, extent };
      setDragging(true);
      (e.target as Element).setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e: PointerEvent) => {
      if (!drag.current) return;
      setExtent(Math.min(max, Math.max(minDrag, drag.current.extent - (e.clientY - drag.current.y) / availHeight)));
    },
    onPointerUp,
    onPointerCancel: onPointerUp,
  };
  return { extent, setExtent, dragging, dragProps };
}
