import { useEffect, useRef, useState } from 'react';
import { ReaderPaper, withAlpha } from '../../core/theme/colors';
import { Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { NovelColors, type NovelChapterRef } from './novelTypes';

export type ReaderThemeId = 'sumi' | 'sepia' | 'slate' | 'paper';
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
  accentInk: string;
  border: string;
  swatch: string;
}

export const READER_THEMES: Record<ReaderThemeId, ReaderThemeTokens> = {
  sumi: {
    label: 'Sumi',
    bg: NovelColors.ground,
    surface: NovelColors.surface,
    fg: NovelColors.ink,
    muted: NovelColors.muted,
    accent: NovelColors.persimmon,
    accentInk: NovelColors.persimmonInk,
    border: NovelColors.hairlineStrong,
    swatch: NovelColors.surface,
  },
  sepia: {
    label: 'Sepia',
    bg: ReaderPaper.sepia,
    surface: '#EAE0C9',
    fg: ReaderPaper.sepiaText,
    muted: '#66533F',
    accent: '#B54424',
    accentInk: '#FAF6F0',
    border: 'rgba(42, 33, 25, 0.16)',
    swatch: ReaderPaper.sepia,
  },
  slate: {
    label: 'Slate',
    bg: '#15171B',
    surface: '#1E2127',
    fg: '#E7E3DC',
    muted: '#9CA1AE',
    accent: NovelColors.obiOchre,
    accentInk: '#16110E',
    border: 'rgba(231, 227, 220, 0.16)',
    swatch: '#1E2127',
  },
  paper: {
    label: 'Paper',
    bg: '#FAF8F4',
    surface: '#EFECE4',
    fg: '#1E1B18',
    muted: '#635B53',
    accent: '#B54424',
    accentInk: '#FAF8F4',
    border: 'rgba(30, 27, 24, 0.16)',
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
      style={{ position: 'absolute', inset: 0, zIndex: 18, background: 'rgba(0, 0, 0, 0.52)' }}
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
          background: theme.surface,
          color: theme.fg,
          borderTop: `2px solid ${theme.accent}`,
          padding: '16px 18px calc(20px + env(safe-area-inset-bottom, 0px))',
          boxShadow: '0 -12px 32px rgba(0, 0, 0, 0.4)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
          <div style={{ flex: 1, fontFamily: Fonts.display, fontSize: 21, fontWeight: 700 }}>Reading style</div>
          <button type="button" className="bare-button" aria-label="Close settings" onClick={onClose}>
            <Icon name="close" size={20} color={theme.fg} />
          </button>
        </div>

        <div style={{ fontFamily: Fonts.body, fontWeight: 700, fontSize: 10.5, letterSpacing: 1.2, color: theme.muted, marginBottom: 8 }}>
          PAPER THEME
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8, marginBottom: 16 }}>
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
                  padding: '9px 6px',
                  borderRadius: 3,
                  background: option.swatch,
                  color: option.fg,
                  border: `2px solid ${active ? theme.accent : withAlpha(option.fg, 0.18)}`,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 2,
                }}
              >
                <span style={{ fontFamily: Fonts.display, fontSize: 16, fontWeight: 700, color: option.fg }}>Aa</span>
                <span style={{ fontFamily: Fonts.body, fontWeight: 700, fontSize: 10.5, color: option.fg }}>{option.label}</span>
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', gap: 12, marginBottom: 16 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontFamily: Fonts.body, fontWeight: 700, fontSize: 10.5, letterSpacing: 1.2, color: theme.muted, marginBottom: 8 }}>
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
                      minHeight: 38,
                      borderRadius: 2,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: active ? theme.accent : 'transparent',
                      border: `1px solid ${active ? theme.accent : theme.border}`,
                      color: active ? theme.accentInk : theme.fg,
                      fontFamily: id === 'serif' ? `'Georgia', serif` : Fonts.body,
                      fontWeight: 700,
                      fontSize: 13,
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ flex: 1 }}>
            <div style={{ fontFamily: Fonts.body, fontWeight: 700, fontSize: 10.5, letterSpacing: 1.2, color: theme.muted, marginBottom: 8 }}>
              TEXT SIZE
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                type="button"
                className="bare-button"
                aria-label="Decrease text size"
                onClick={() => onChangeSize(size - 1.5)}
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 2,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'transparent',
                  border: `1px solid ${theme.border}`,
                  color: theme.fg,
                  fontSize: 18,
                }}
              >
                −
              </button>
              <span
                style={{
                  flex: 1,
                  textAlign: 'center',
                  fontFamily: Fonts.body,
                  fontWeight: 700,
                  fontSize: 13,
                  fontVariantNumeric: 'tabular-nums',
                  color: theme.fg,
                }}
              >
                {size}
              </span>
              <button
                type="button"
                className="bare-button"
                aria-label="Increase text size"
                onClick={() => onChangeSize(size + 1.5)}
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: 2,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: 'transparent',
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

        <div style={{ fontFamily: Fonts.body, fontWeight: 700, fontSize: 10.5, letterSpacing: 1.2, color: theme.muted, marginBottom: 8 }}>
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
                  minHeight: 36,
                  borderRadius: 2,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: active ? theme.accent : 'transparent',
                  border: `1px solid ${active ? theme.accent : theme.border}`,
                  fontFamily: Fonts.body,
                  fontWeight: 700,
                  color: active ? theme.accentInk : theme.fg,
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
                padding: '4px 9px',
                borderRadius: 2,
                background: size === preset ? withAlpha(theme.accent, 0.16) : 'transparent',
                border: `1px solid ${size === preset ? theme.accent : theme.border}`,
                color: size === preset ? theme.accent : theme.muted,
                fontFamily: Fonts.body,
                fontWeight: 600,
                fontSize: 11,
                fontVariantNumeric: 'tabular-nums',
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
  leftOff,
  onResumeLeftOff,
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
  leftOff?: { chapterId: string; chapterN: number; percent: number } | null;
  onResumeLeftOff?: () => void;
  filter: string;
  descending: boolean;
  isTablet: boolean;
  onChangeFilter: (value: string) => void;
  onToggleOrder: () => void;
  onSelectChapter: (chapter: NovelChapterRef) => void;
  onClose: () => void;
}) {
  const PAGE = 200;
  const activeIdx = filteredChapters.findIndex((item) => item.id === chapterId);
  const initialStart = activeIdx >= 0 ? Math.max(0, activeIdx - 60) : 0;
  const [rangeStart, setRangeStart] = useState(initialStart);
  const [rangeEnd, setRangeEnd] = useState(initialStart + PAGE);
  const activeRowRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const start = activeIdx >= 0 && !filter.trim() ? Math.max(0, activeIdx - 60) : 0;
    setRangeStart(start);
    setRangeEnd(start + PAGE);
  }, [activeIdx, filter, descending]);

  useEffect(() => {
    if (!filter.trim()) {
      window.requestAnimationFrame(() => {
        activeRowRef.current?.scrollIntoView({ block: 'center' });
      });
    }
  }, [chapterId, descending, filter]);

  const visibleRows = filteredChapters.slice(rangeStart, rangeEnd);
  const hasAbove = rangeStart > 0;
  const hasBelow = rangeEnd < filteredChapters.length;

  return (
    <div
      role="dialog"
      aria-label="Chapter list"
      style={{ position: 'absolute', inset: 0, zIndex: 20, background: 'rgba(0, 0, 0, 0.55)' }}
      onClick={onClose}
    >
      <div
        onClick={(event) => event.stopPropagation()}
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          maxHeight: '76%',
          maxWidth: isTablet ? 560 : undefined,
          margin: '0 auto',
          background: theme.surface,
          color: theme.fg,
          borderTop: `2px solid ${theme.accent}`,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          boxShadow: '0 -12px 32px rgba(0, 0, 0, 0.45)',
        }}
      >
        <div style={{ padding: '14px 18px 10px', display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ flex: 1, fontFamily: Fonts.display, fontSize: 21, fontWeight: 700 }}>Chapters</div>
          {leftOff && onResumeLeftOff && leftOff.chapterId !== chapterId && (
            <button
              type="button"
              className="bare-button"
              aria-label="Return to where you left off"
              onClick={onResumeLeftOff}
              style={{
                minHeight: 30,
                padding: '0 9px',
                borderRadius: 2,
                background: withAlpha(theme.accent, 0.16),
                border: `1px solid ${theme.accent}`,
                color: theme.accent,
                fontFamily: Fonts.body,
                fontWeight: 700,
                fontSize: 11,
                whiteSpace: 'nowrap',
              }}
            >
              Left off · {leftOff.chapterN ? `Ch. ${leftOff.chapterN} · ` : ''}
              {leftOff.percent}%
            </button>
          )}
          {chapters.length > 1 && (
            <button
              type="button"
              className="bare-button"
              onClick={onToggleOrder}
              style={{
                minHeight: 30,
                padding: '0 9px',
                borderRadius: 2,
                background: 'transparent',
                border: `1px solid ${theme.border}`,
                color: theme.fg,
                fontFamily: Fonts.body,
                fontWeight: 600,
                fontSize: 11,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Icon name="swap_vert" size={14} color={theme.accent} />
              {descending ? 'Latest' : 'Oldest'}
            </button>
          )}
          <span style={{ fontSize: 11.5, fontVariantNumeric: 'tabular-nums', color: theme.muted }}>{totalCount}</span>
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
              height: 40,
              padding: '0 11px',
              borderRadius: 2,
              background: theme.bg,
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
                color: theme.fg,
                fontFamily: Fonts.body,
                fontSize: 13,
              }}
            />
          </div>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', padding: '0 18px 18px' }}>
          {hasAbove && (
            <button
              type="button"
              className="bare-button"
              onClick={() => setRangeStart((start) => Math.max(0, start - PAGE))}
              style={{
                width: '100%',
                minHeight: 38,
                marginBottom: 6,
                borderRadius: 2,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: theme.bg,
                border: `1px solid ${theme.border}`,
                color: theme.fg,
                fontFamily: Fonts.body,
                fontWeight: 600,
                fontSize: 12,
              }}
            >
              Show earlier ({Math.min(PAGE, rangeStart)} more)
            </button>
          )}
          {visibleRows.map((item) => {
            const current = item.id === chapterId;
            const isLeftOff = Boolean(leftOff && item.id === leftOff.chapterId);
            return (
              <button
                key={item.id}
                ref={current ? activeRowRef : undefined}
                type="button"
                className="bare-button"
                onClick={() => onSelectChapter(item)}
                style={{
                  width: '100%',
                  minHeight: 44,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 6px',
                  background: current || isLeftOff ? withAlpha(theme.accent, 0.14) : 'transparent',
                  borderBottom: `1px solid ${withAlpha(theme.fg, 0.08)}`,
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
                    color: current || isLeftOff ? theme.accent : theme.muted,
                  }}
                >
                  {item.n ? String(item.n).padStart(2, '0') : '·'}
                </span>
                <span
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: 13,
                    fontWeight: current || isLeftOff ? 600 : 400,
                    color: current || isLeftOff ? theme.accent : theme.fg,
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {item.title}
                </span>
                {isLeftOff && leftOff && (
                  <span
                    style={{
                      flexShrink: 0,
                      fontFamily: Fonts.body,
                      fontWeight: 700,
                      fontSize: 10,
                      fontVariantNumeric: 'tabular-nums',
                      color: theme.accent,
                    }}
                  >
                    Left off · {leftOff.percent}%
                  </span>
                )}
              </button>
            );
          })}
          {hasBelow && (
            <button
              type="button"
              className="bare-button"
              onClick={() => setRangeEnd((end) => Math.min(filteredChapters.length, end + PAGE))}
              style={{
                width: '100%',
                minHeight: 38,
                marginTop: 8,
                borderRadius: 2,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: theme.bg,
                border: `1px solid ${theme.border}`,
                color: theme.fg,
                fontFamily: Fonts.body,
                fontWeight: 600,
                fontSize: 12,
              }}
            >
              Show {Math.min(PAGE, filteredChapters.length - rangeEnd)} more
            </button>
          )}
          {filteredChapters.length === 0 && (
            <div style={{ padding: '18px 0', fontSize: 12.5, color: theme.muted }}>No chapter matches that.</div>
          )}
        </div>
      </div>
    </div>
  );
}
