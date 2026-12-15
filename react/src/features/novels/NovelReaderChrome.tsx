import { Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import type { ReaderThemeTokens } from './NovelReaderSheets';
import { NovelBackButton } from './NovelUi';

export function ReaderTopBar({
  theme,
  chromeVisible,
  novelKey,
  title,
  subtitle,
  settingsOpen,
  onToggleSettings,
  onOpenDrawer,
}: {
  theme: ReaderThemeTokens;
  chromeVisible: boolean;
  novelKey: string;
  title: string;
  subtitle: string;
  settingsOpen: boolean;
  onToggleSettings: () => void;
  onOpenDrawer: () => void;
}) {
  return (
    <div
      style={{
        position: 'absolute',
        top: 2,
        left: 0,
        right: 0,
        zIndex: 7,
        padding: '10px 14px',
        paddingTop: 'calc(10px + env(safe-area-inset-top, 0px))',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        background: theme.bg,
        borderBottom: `1px solid ${theme.border}`,
        transform: chromeVisible ? 'translateY(0)' : 'translateY(-115%)',
        opacity: chromeVisible ? 1 : 0,
        transition: 'transform 220ms ease, opacity 200ms ease',
        pointerEvents: chromeVisible ? 'auto' : 'none',
      }}
    >
      <NovelBackButton
        to={`/novels/detail?key=${encodeURIComponent(novelKey)}`}
        bg={theme.surface}
        fg={theme.fg}
        border={theme.border}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="ellipsis" style={{ fontFamily: Fonts.display, fontSize: 17, fontWeight: 700, color: theme.fg }}>
          {title}
        </div>
        <div className="ellipsis" style={{ fontSize: 11, fontVariantNumeric: 'tabular-nums', color: theme.muted }}>
          {subtitle}
        </div>
      </div>
      <button
        type="button"
        className="bare-button"
        aria-label="Text size"
        aria-expanded={settingsOpen}
        onClick={onToggleSettings}
        style={{
          minWidth: 40,
          height: 38,
          borderRadius: 3,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 1,
          background: settingsOpen ? theme.accent : theme.surface,
          border: `1px solid ${settingsOpen ? theme.accent : theme.border}`,
        }}
      >
        <span style={{ fontFamily: Fonts.display, fontSize: 15, fontWeight: 700, color: settingsOpen ? theme.accentInk : theme.fg }}>A</span>
        <span style={{ fontFamily: Fonts.display, fontSize: 11, fontWeight: 700, color: settingsOpen ? theme.accentInk : theme.muted }}>a</span>
      </button>
      <button
        type="button"
        className="bare-button"
        aria-label="Chapters"
        onClick={onOpenDrawer}
        style={{
          width: 38,
          height: 38,
          borderRadius: 3,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: theme.surface,
          border: `1px solid ${theme.border}`,
        }}
      >
        <Icon name="list" size={19} color={theme.fg} />
      </button>
    </div>
  );
}

export function ReaderBottomDock({
  theme,
  chromeVisible,
  hasPrev,
  hasNext,
  position,
  totalCount,
  onPrev,
  onNext,
  onOpenDrawer,
}: {
  theme: ReaderThemeTokens;
  chromeVisible: boolean;
  hasPrev: boolean;
  hasNext: boolean;
  position: number;
  totalCount: number;
  onPrev: () => void;
  onNext: () => void;
  onOpenDrawer: () => void;
}) {
  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        transform: chromeVisible ? 'translateY(0)' : 'translateY(115%)',
        opacity: chromeVisible ? 1 : 0,
        transition: 'transform 220ms ease, opacity 200ms ease',
        zIndex: 6,
        background: theme.surface,
        borderTop: `2px solid ${theme.accent}`,
        padding: '8px 16px calc(10px + env(safe-area-inset-bottom, 0px))',
        pointerEvents: chromeVisible ? 'auto' : 'none',
      }}
    >
      <div
        style={{
          maxWidth: 680,
          margin: '0 auto',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
        }}
      >
        <button
          type="button"
          className="bare-button"
          aria-label="Go to previous chapter"
          disabled={!hasPrev}
          onClick={onPrev}
          style={{
            minHeight: 36,
            padding: '0 10px',
            borderRadius: 2,
            border: `1px solid ${theme.border}`,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            color: theme.fg,
            fontFamily: Fonts.body,
            fontWeight: 600,
            fontSize: 11.5,
            opacity: hasPrev ? 1 : 0.32,
          }}
        >
          <Icon name="chevron_left" size={17} color={theme.fg} />
          Prev
        </button>
        <button
          type="button"
          className="bare-button"
          aria-label="Open chapter list"
          onClick={onOpenDrawer}
          style={{
            padding: '0 12px',
            height: 36,
            borderRadius: 2,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: Fonts.body,
            fontWeight: 700,
            fontSize: 12,
            fontVariantNumeric: 'tabular-nums',
            color: theme.fg,
            whiteSpace: 'nowrap',
          }}
        >
          {position > 0 ? `Ch. ${position} / ${totalCount}` : 'Chapters'}
        </button>
        <button
          type="button"
          className="bare-button"
          aria-label="Go to next chapter"
          disabled={!hasNext}
          onClick={onNext}
          style={{
            minHeight: 36,
            padding: '0 10px',
            borderRadius: 2,
            border: `1px solid ${theme.border}`,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            color: theme.fg,
            fontFamily: Fonts.body,
            fontWeight: 600,
            fontSize: 11.5,
            opacity: hasNext ? 1 : 0.32,
          }}
        >
          Next
          <Icon name="chevron_right" size={17} color={theme.fg} />
        </button>
      </div>
    </div>
  );
}
