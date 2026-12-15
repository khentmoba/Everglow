import { AppColors, withAlpha } from '../../core/theme/colors';
import { AppTypography, Fonts } from '../../core/theme/typography';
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
        top: 3,
        left: 0,
        right: 0,
        zIndex: 7,
        padding: '10px 14px',
        paddingTop: 'calc(10px + env(safe-area-inset-top, 0px))',
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        background: withAlpha(theme.bg, 0.88),
        backdropFilter: 'blur(16px)',
        borderBottom: `1px solid ${theme.border}`,
        transform: chromeVisible ? 'translateY(0)' : 'translateY(-115%)',
        opacity: chromeVisible ? 1 : 0,
        transition: 'transform 220ms ease, opacity 200ms ease',
        pointerEvents: chromeVisible ? 'auto' : 'none',
      }}
    >
      <NovelBackButton
        to={`/novels/detail?key=${encodeURIComponent(novelKey)}`}
        bg={withAlpha(theme.fg, 0.06)}
        fg={theme.fg}
        border={theme.border}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="ellipsis" style={{ fontFamily: Fonts.display, fontSize: 16.5, fontWeight: 700, color: theme.fg }}>
          {title}
        </div>
        <div className="ellipsis" style={{ fontSize: 11, color: theme.muted }}>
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
          minWidth: 42,
          height: 40,
          borderRadius: 20,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 1,
          background: settingsOpen ? withAlpha(theme.accent, 0.2) : withAlpha(theme.fg, 0.06),
          border: `1px solid ${settingsOpen ? withAlpha(theme.accent, 0.5) : theme.border}`,
        }}
      >
        <span style={{ fontFamily: Fonts.display, fontSize: 15, fontWeight: 700, color: theme.fg }}>A</span>
        <span style={{ fontFamily: Fonts.display, fontSize: 11, fontWeight: 700, color: theme.muted }}>a</span>
      </button>
      <button
        type="button"
        className="bare-button"
        aria-label="Chapters"
        onClick={onOpenDrawer}
        style={{
          width: 40,
          height: 40,
          borderRadius: 20,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: withAlpha(theme.fg, 0.06),
          border: `1px solid ${theme.border}`,
        }}
      >
        <Icon name="list" size={20} color={theme.fg} />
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
    <>
      <div
        aria-hidden
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: 68,
          background: `linear-gradient(180deg, transparent 0%, ${withAlpha(theme.bg, 0.88)} 100%)`,
          opacity: chromeVisible ? 1 : 0,
          transition: 'opacity 200ms ease',
          pointerEvents: 'none',
          zIndex: 5,
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: '50%',
          bottom: 'calc(16px + env(safe-area-inset-bottom, 0px))',
          transform: chromeVisible ? 'translate(-50%, 0)' : 'translate(-50%, 140%)',
          opacity: chromeVisible ? 1 : 0,
          transition: 'transform 220ms ease, opacity 200ms ease',
          zIndex: 6,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          padding: '5px 8px',
          borderRadius: 999,
          background: withAlpha(theme.surface, 0.94),
          backdropFilter: 'blur(16px)',
          border: `1px solid ${theme.border}`,
          boxShadow: `0 12px 28px ${withAlpha(AppColors.black, 0.38)}`,
          pointerEvents: chromeVisible ? 'auto' : 'none',
        }}
      >
      <button
        type="button"
        className="bare-button"
        aria-label="Go to previous chapter"
        disabled={!hasPrev}
        onClick={onPrev}
        style={{ width: 34, height: 34, borderRadius: 17, display: 'grid', placeItems: 'center', opacity: hasPrev ? 1 : 0.3 }}
      >
        <Icon name="chevron_left" size={19} color={theme.fg} />
      </button>
      <button
        type="button"
        className="bare-button"
        aria-label="Open chapter list"
        onClick={onOpenDrawer}
        style={{
          padding: '0 12px',
          height: 34,
          borderRadius: 17,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          ...AppTypography.outfitBold,
          fontSize: 11.5,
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
        style={{ width: 34, height: 34, borderRadius: 17, display: 'grid', placeItems: 'center', opacity: hasNext ? 1 : 0.3 }}
      >
        <Icon name="chevron_right" size={19} color={theme.fg} />
      </button>
    </div>
    </>
  );
}
