import { AppColors, ReaderPaper, withAlpha } from '../../core/theme/colors';
import { AppTypography, Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { NovelColors, type NovelChapterRef } from './novelTypes';

export type ReaderThemeId = 'midnight' | 'sepia' | 'slate' | 'paper';
export type ReaderFontId = 'sans' | 'serif';

export const READER_SIZES = [16, 17.5, 19, 20.5, 22];
export const READER_LEADINGS = [
  { label: 'Compact', value: 1.62 },
  { label: 'Balanced', value: 1.78 },
  { label: 'Airy', value: 1.96 },
] as const;

export interface ReaderThemeTokens {
  label: string;
  bg: string;
  surface: string;
  fg: string;
  muted: string;
  accent: string;
  border: string;
  swatch: string;
}

export const READER_THEMES: Record<ReaderThemeId, ReaderThemeTokens> = {
  midnight: {
    label: 'Midnight',
    bg: AppColors.inkDeep,
    surface: '#191029',
    fg: '#F4EEF2',
    muted: withAlpha(AppColors.moonlight, 0.65),
    accent: NovelColors.gold,
    border: withAlpha(AppColors.moonlight, 0.14),
    swatch: '#191029',
  },
  sepia: {
    label: 'Sepia',
    bg: ReaderPaper.sepia,
    surface: '#EADFC6',
    fg: ReaderPaper.sepiaText,
    muted: '#6E5944',
    accent: '#9A5B25',
    border: 'rgba(65, 45, 25, 0.14)',
    swatch: '#F4ECD8',
  },
  slate: {
    label: 'Slate',
    bg: '#16181E',
    surface: '#20232C',
    fg: '#E7E3DC',
    muted: '#9CA3B2',
    accent: NovelColors.lilac,
    border: 'rgba(231, 227, 220, 0.12)',
    swatch: '#20232C',
  },
  paper: {
    label: 'Paper',
    bg: '#FAF8F4',
    surface: '#EFECE4',
    fg: '#1E1B18',
    muted: '#6D655D',
    accent: '#8C3559',
    border: 'rgba(30, 27, 24, 0.12)',
    swatch: '#FAF8F4',
  },
};

export function ReaderSettingsSheet({
  theme,
  themeId,
  fontId,
  size,
  leading,
  isTablet,
  onSelectTheme,
  onSelectFont,
  onChangeSize,
  onSelectLeading,
  onClose,
}: {
  theme: ReaderThemeTokens;
  themeId: ReaderThemeId;
  fontId: ReaderFontId;
  size: number;
  leading: number;
  isTablet: boolean;
  onSelectTheme: (id: ReaderThemeId) => void;
  onSelectFont: (id: ReaderFontId) => void;
  onChangeSize: (next: number) => void;
  onSelectLeading: (value: number) => void;
  onClose: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-label="Reading settings"
      style={{ position: 'absolute', inset: 0, zIndex: 18, background: withAlpha(AppColors.inkDeep, 0.45) }}
      onClick={onClose}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          maxWidth: isTablet ? 520 : undefined,
          margin: '0 auto',
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          background: theme.surface,
          color: theme.fg,
          borderTop: `1px solid ${theme.border}`,
          padding: '18px 20px calc(22px + env(safe-area-inset-bottom, 0px))',
          boxShadow: `0 -18px 40px ${withAlpha(AppColors.black, 0.4)}`,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 16 }}>
          <div style={{ flex: 1, fontFamily: Fonts.display, fontSize: 21, fontWeight: 700 }}>Reading style</div>
          <button type="button" className="bare-button" aria-label="Close settings" onClick={onClose}>
            <Icon name="close" size={20} color={theme.fg} />
          </button>
        </div>

        <div style={{ ...AppTypography.outfitBold, fontSize: 10.5, letterSpacing: 1.4, color: theme.muted, marginBottom: 8 }}>
          PAPER THEME
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginBottom: 18 }}>
          {(Object.keys(READER_THEMES) as ReaderThemeId[]).map((id) => {
            const option = READER_THEMES[id];
            const active = id === themeId;
            return (
              <button
                key={id}
                type="button"
                className="bare-button"
                aria-pressed={active}
                onClick={() => onSelectTheme(id)}
                style={{
                  padding: '10px 6px',
                  borderRadius: 14,
                  background: option.swatch,
                  color: option.fg,
                  border: `2px solid ${active ? theme.accent : withAlpha(option.fg, 0.16)}`,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 3,
                }}
              >
                <span style={{ fontFamily: Fonts.display, fontSize: 16, fontWeight: 700, color: option.fg }}>Aa</span>
                <span style={{ ...AppTypography.outfitBold, fontSize: 10.5, color: option.fg }}>{option.label}</span>
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', gap: 12, marginBottom: 16 }}>
          <div style={{ flex: 1 }}>
            <div style={{ ...AppTypography.outfitBold, fontSize: 10.5, letterSpacing: 1.4, color: theme.muted, marginBottom: 8 }}>
              TYPEFACE
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              {([
                ['sans', 'Sans'],
                ['serif', 'Serif'],
              ] as const).map(([id, label]) => {
                const active = fontId === id;
                return (
                  <button
                    key={id}
                    type="button"
                    className="bare-button"
                    aria-pressed={active}
                    onClick={() => onSelectFont(id)}
                    style={{
                      flex: 1,
                      minHeight: 40,
                      borderRadius: 12,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: active ? withAlpha(theme.accent, 0.2) : withAlpha(theme.fg, 0.06),
                      border: `1px solid ${active ? theme.accent : theme.border}`,
                      color: theme.fg,
                      fontFamily: id === 'serif' ? `'Georgia', serif` : Fonts.body,
                      fontWeight: 600,
                      fontSize: 13.5,
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ flex: 1 }}>
            <div style={{ ...AppTypography.outfitBold, fontSize: 10.5, letterSpacing: 1.4, color: theme.muted, marginBottom: 8 }}>
              TEXT SIZE
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="bare-button"
                aria-label="Decrease text size"
                onClick={() => onChangeSize(size - 1.5)}
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 12,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: withAlpha(theme.fg, 0.06),
                  border: `1px solid ${theme.border}`,
                  color: theme.fg,
                  fontSize: 18,
                }}
              >
                −
              </button>
              <span style={{ flex: 1, textAlign: 'center', ...AppTypography.outfitBold, fontSize: 13, color: theme.fg }}>
                {size}
              </span>
              <button
                type="button"
                className="bare-button"
                aria-label="Increase text size"
                onClick={() => onChangeSize(size + 1.5)}
                style={{
                  width: 40,
                  height: 40,
                  borderRadius: 12,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: withAlpha(theme.fg, 0.06),
                  border: `1px solid ${theme.border}`,
                  color: theme.fg,
                  fontSize: 18,
                }}
              >
                +
              </button>
            </div>
          </div>
        </div>

        <div style={{ ...AppTypography.outfitBold, fontSize: 10.5, letterSpacing: 1.4, color: theme.muted, marginBottom: 8 }}>
          LINE SPACING
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {READER_LEADINGS.map((option) => {
            const active = Math.abs(leading - option.value) < 0.05;
            return (
              <button
                key={option.label}
                type="button"
                className="bare-button"
                aria-pressed={active}
                onClick={() => onSelectLeading(option.value)}
                style={{
                  flex: 1,
                  minHeight: 38,
                  borderRadius: 12,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: active ? withAlpha(theme.accent, 0.2) : withAlpha(theme.fg, 0.06),
                  border: `1px solid ${active ? theme.accent : theme.border}`,
                  ...AppTypography.outfitBold,
                  color: theme.fg,
                  fontSize: 12,
                }}
              >
                {option.label}
              </button>
            );
          })}
        </div>
        <div style={{ marginTop: 10, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {READER_SIZES.map((preset) => (
            <button
              key={preset}
              type="button"
              className="bare-button"
              onClick={() => onChangeSize(preset)}
              style={{
                padding: '4px 10px',
                borderRadius: 999,
                background: size === preset ? withAlpha(theme.accent, 0.16) : 'transparent',
                border: `1px solid ${size === preset ? withAlpha(theme.accent, 0.4) : theme.border}`,
                color: size === preset ? theme.accent : theme.muted,
                fontSize: 11,
              }}
            >
              {preset}px
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function ReaderChapterDrawer({
  theme,
  chapters,
  filteredChapters,
  totalCount,
  chapterId,
  filter,
  descending,
  isTablet,
  onChangeFilter,
  onToggleOrder,
  onSelectChapter,
  onClose,
}: {
  theme: ReaderThemeTokens;
  chapters: NovelChapterRef[];
  filteredChapters: NovelChapterRef[];
  totalCount: number;
  chapterId: string;
  filter: string;
  descending: boolean;
  isTablet: boolean;
  onChangeFilter: (value: string) => void;
  onToggleOrder: () => void;
  onSelectChapter: (chapter: NovelChapterRef) => void;
  onClose: () => void;
}) {
  return (
    <div
      role="dialog"
      aria-label="Chapter list"
      style={{ position: 'absolute', inset: 0, zIndex: 20, background: withAlpha(AppColors.inkDeep, 0.55) }}
      onClick={onClose}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          maxWidth: isTablet ? 620 : undefined,
          margin: '0 auto',
          maxHeight: '82%',
          borderTopLeftRadius: 24,
          borderTopRightRadius: 24,
          background: theme.surface,
          color: theme.fg,
          borderTop: `1px solid ${theme.border}`,
          display: 'flex',
          flexDirection: 'column',
          paddingBottom: 'env(safe-area-inset-bottom, 0px)',
        }}
      >
        <div style={{ padding: '16px 18px 8px', display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ flex: 1, fontFamily: Fonts.display, fontSize: 21, fontWeight: 700 }}>Chapters</div>
          {chapters.length > 1 && (
            <button
              type="button"
              className="bare-button"
              onClick={onToggleOrder}
              style={{
                minHeight: 30,
                padding: '0 10px',
                borderRadius: 15,
                background: withAlpha(theme.fg, 0.06),
                border: `1px solid ${theme.border}`,
                color: theme.muted,
                ...AppTypography.outfitBold,
                fontSize: 11,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Icon name="swap_vert" size={14} color={theme.muted} />
              {descending ? 'Latest' : 'Oldest'}
            </button>
          )}
          <span style={{ fontSize: 11.5, color: theme.muted }}>{totalCount}</span>
          <button type="button" className="bare-button" aria-label="Close chapters" onClick={onClose}>
            <Icon name="close" size={20} color={theme.fg} />
          </button>
        </div>
        <div style={{ padding: '0 18px 10px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              height: 42,
              padding: '0 12px',
              borderRadius: 12,
              background: withAlpha(theme.fg, 0.06),
              border: `1px solid ${theme.border}`,
            }}
          >
            <Icon name="search" size={16} color={theme.muted} />
            <input
              value={filter}
              onChange={(e) => onChangeFilter(e.target.value)}
              placeholder="Find a chapter"
              aria-label="Find a chapter"
              style={{
                flex: 1,
                minWidth: 0,
                background: 'transparent',
                border: 'none',
                outline: 'none', // ci:outline-none - input sits in shell
                color: theme.fg,
                fontFamily: Fonts.body,
                fontSize: 13,
              }}
            />
          </div>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', padding: '0 18px 18px' }}>
          {filteredChapters.slice(0, 400).map((item) => {
            const current = item.id === chapterId;
            return (
              <button
                key={item.id}
                type="button"
                className="bare-button"
                onClick={() => onSelectChapter(item)}
                style={{
                  width: '100%',
                  minHeight: 46,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 6px',
                  borderRadius: 10,
                  background: current ? withAlpha(theme.accent, 0.14) : 'transparent',
                  borderBottom: `1px solid ${withAlpha(theme.fg, 0.05)}`,
                  textAlign: 'left',
                }}
              >
                <span
                  style={{
                    width: 34,
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                    fontSize: 11,
                    fontWeight: 700,
                    color: current ? theme.accent : theme.muted,
                  }}
                >
                  {item.n || '·'}
                </span>
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 13,
                    fontWeight: current ? 600 : 400,
                    color: current ? theme.accent : theme.fg,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {item.title}
                </span>
              </button>
            );
          })}
          {filteredChapters.length === 0 && (
            <div style={{ padding: '18px 0', fontSize: 12.5, color: theme.muted }}>No chapter matches that.</div>
          )}
        </div>
      </div>
    </div>
  );
}
