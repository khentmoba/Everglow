import { useState } from 'react';
import { lineHeight } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import type { NovelProgress } from './novelsService';
import { NOVEL_SOURCES, NovelColors, type NovelSummary } from './novelTypes';
import { NovelCover, NovelSourceBadge } from './NovelUi';

export function ContinueReadingBanner({
  resume,
  onOpen,
}: {
  resume: NovelProgress;
  onOpen: () => void;
}) {
  const pct = Math.max(4, Math.min(100, Math.round(resume.percent * 100)));

  return (
    <div style={{ padding: '14px 18px 0' }}>
      <button
        type="button"
        className="bare-button"
        aria-label={`Continue reading ${resume.title}`}
        onClick={onOpen}
        style={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 13,
          padding: '12px 13px',
          borderRadius: 3,
          textAlign: 'left',
          background: NovelColors.surface,
          border: `1px solid ${NovelColors.hairlineStrong}`,
          borderTop: `2px solid ${NovelColors.persimmon}`,
        }}
      >
        <NovelCover
          novel={{ title: resume.title, coverUrl: resume.coverUrl, source: resume.source }}
          width={52}
          radius={2}
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span
              style={{
                fontFamily: Fonts.body,
                fontWeight: 700,
                fontSize: 10,
                letterSpacing: 1.1,
                color: NovelColors.persimmon,
                textTransform: 'uppercase',
              }}
            >
              CONTINUE READING
            </span>
            <span
              style={{
                fontFamily: Fonts.body,
                fontWeight: 600,
                fontSize: 10.5,
                fontVariantNumeric: 'tabular-nums',
                color: NovelColors.muted,
              }}
            >
              {resume.chapterN ? `Ch. ${resume.chapterN}` : `${pct}%`}
            </span>
          </div>
          <div
            className="ellipsis"
            style={{
              marginTop: 3,
              fontFamily: Fonts.display,
              fontSize: 20,
              lineHeight: 1.08,
              fontWeight: 700,
              color: NovelColors.ink,
            }}
          >
            {resume.title}
          </div>
          <div className="ellipsis" style={{ marginTop: 2, fontSize: 12, color: NovelColors.muted }}>
            {resume.chapterTitle || `Chapter ${resume.chapterN}`}
          </div>
          <div style={{ marginTop: 8, height: 2, background: NovelColors.hairline }}>
            <div style={{ width: `${pct}%`, height: '100%', background: NovelColors.persimmon }} />
          </div>
        </div>
        <span
          style={{
            padding: '0 10px',
            height: 34,
            borderRadius: 2,
            background: NovelColors.persimmon,
            color: NovelColors.persimmonInk,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            fontFamily: Fonts.body,
            fontWeight: 700,
            fontSize: 11.5,
          }}
        >
          Read
        </span>
      </button>
    </div>
  );
}

export function FeaturedNovelHero({
  novels,
  isTablet,
  onOpen,
}: {
  novels: NovelSummary[];
  isTablet: boolean;
  onOpen: (novel: NovelSummary) => void;
}) {
  const [index, setIndex] = useState(0);
  if (novels.length === 0) return null;
  const activeIndex = index % novels.length;
  const featured = novels[activeIndex];
  const coverW = isTablet ? 132 : 96;

  return (
    <section
      aria-label="Featured story"
      style={{
        marginTop: 14,
        background: NovelColors.surface,
        borderTop: `1px solid ${NovelColors.hairline}`,
        borderBottom: `1px solid ${NovelColors.hairline}`,
        padding: isTablet ? '20px 24px' : '16px 18px',
      }}
    >
      <div style={{ display: 'flex', gap: isTablet ? 20 : 14, alignItems: 'flex-start' }}>
        <NovelCover
          novel={featured}
          width={coverW}
          radius={3}
          obiTone="persimmon"
          onOpen={() => onOpen(featured)}
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <NovelSourceBadge source={featured.source} small />
            {featured.chapterCount > 0 && (
              <span
                style={{
                  fontFamily: Fonts.body,
                  fontSize: 11,
                  fontVariantNumeric: 'tabular-nums',
                  color: NovelColors.muted,
                }}
              >
                {featured.chapterCount.toLocaleString()} chapters
              </span>
            )}
          </div>
          <button
            type="button"
            className="bare-button"
            onClick={() => onOpen(featured)}
            style={{ display: 'block', textAlign: 'left', marginTop: 7, width: '100%' }}
          >
            <span
              className="clamp-2"
              style={{
                fontFamily: Fonts.display,
                fontSize: isTablet ? 30 : 24,
                lineHeight: 1.06,
                fontWeight: 700,
                color: NovelColors.ink,
              }}
            >
              {featured.title}
            </span>
          </button>
          {featured.author && (
            <div className="ellipsis" style={{ marginTop: 4, fontSize: 12, color: NovelColors.muted }}>
              by {featured.author}
            </div>
          )}
          {featured.synopsis && (
            <p
              className="clamp-2"
              style={{
                margin: '8px 0 0',
                fontSize: 12.5,
                lineHeight: lineHeight(12.5, 1.45),
                color: NovelColors.muted,
                maxWidth: 560,
              }}
            >
              {featured.synopsis}
            </p>
          )}
          <div style={{ marginTop: 12, display: 'flex', alignItems: 'center', gap: 10 }}>
            <button
              type="button"
              className="bare-button"
              onClick={() => onOpen(featured)}
              style={{
                minHeight: 38,
                padding: '0 14px',
                borderRadius: 3,
                background: NovelColors.persimmon,
                color: NovelColors.persimmonInk,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontFamily: Fonts.body,
                fontWeight: 700,
                fontSize: 12.5,
              }}
            >
              <Icon name="menu_book" size={15} color={NovelColors.persimmonInk} />
              Open story
            </button>
            {novels.length > 1 && (
              <div style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span
                  style={{
                    fontFamily: Fonts.body,
                    fontSize: 11,
                    fontVariantNumeric: 'tabular-nums',
                    color: NovelColors.dim,
                    marginRight: 4,
                  }}
                >
                  {String(activeIndex + 1).padStart(2, '0')} / {String(novels.length).padStart(2, '0')}
                </span>
                <button
                  type="button"
                  className="bare-button"
                  aria-label="Previous featured story"
                  onClick={() => setIndex((i) => (i - 1 + novels.length) % novels.length)}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 2,
                    border: `1px solid ${NovelColors.hairlineStrong}`,
                    display: 'grid',
                    placeItems: 'center',
                  }}
                >
                  <Icon name="chevron_left" size={16} color={NovelColors.ink} />
                </button>
                <button
                  type="button"
                  className="bare-button"
                  aria-label="Next featured story"
                  onClick={() => setIndex((i) => (i + 1) % novels.length)}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 2,
                    border: `1px solid ${NovelColors.hairlineStrong}`,
                    display: 'grid',
                    placeItems: 'center',
                  }}
                >
                  <Icon name="chevron_right" size={16} color={NovelColors.ink} />
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

export function NovelIndexRow({
  index,
  novel,
  onOpen,
}: {
  index: number;
  novel: NovelSummary;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="bare-button"
      aria-label={novel.title}
      onClick={onOpen}
      style={{
        width: '100%',
        minHeight: 52,
        padding: '10px 18px',
        display: 'flex',
        alignItems: 'baseline',
        gap: 12,
        textAlign: 'left',
        borderBottom: `1px solid ${NovelColors.hairline}`,
      }}
    >
      <span
        style={{
          width: 24,
          flexShrink: 0,
          fontFamily: Fonts.body,
          fontWeight: 700,
          fontSize: 12,
          fontVariantNumeric: 'tabular-nums',
          color: NovelColors.persimmon,
        }}
      >
        {String(index).padStart(2, '0')}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          className="ellipsis"
          style={{
            fontFamily: Fonts.reading,
            fontWeight: 600,
            fontSize: 13.5,
            color: NovelColors.ink,
          }}
        >
          {novel.title}
        </div>
        <div className="ellipsis" style={{ marginTop: 2, fontSize: 11.5, color: NovelColors.muted }}>
          {novel.author || NOVEL_SOURCES[novel.source].label}
          {novel.genres.length > 0 ? ` · ${novel.genres[0]}` : ''}
        </div>
      </div>
      <span
        style={{
          flexShrink: 0,
          fontFamily: Fonts.body,
          fontSize: 11,
          fontVariantNumeric: 'tabular-nums',
          color: NovelColors.dim,
        }}
      >
        {novel.chapterCount > 0 ? `${novel.chapterCount} ch` : NOVEL_SOURCES[novel.source].code}
      </span>
    </button>
  );
}

export function NovelLinkImportBar({
  link,
  linkBusy,
  linkError,
  onChange,
  onSubmit,
  compact = false,
}: {
  link: string;
  linkBusy: boolean;
  linkError: string | null;
  onChange: (value: string) => void;
  onSubmit: () => void;
  compact?: boolean;
}) {
  return (
    <div
      style={{
        padding: compact ? '13px 14px' : '15px 16px',
        borderRadius: 3,
        background: NovelColors.surface,
        border: `1px solid ${NovelColors.hairlineStrong}`,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon name="link" size={16} color={NovelColors.persimmon} />
        <div style={{ minWidth: 0 }}>
          <div style={{ fontFamily: Fonts.body, fontWeight: 700, fontSize: 13, color: NovelColors.ink }}>
            {compact ? 'Import by link' : 'Add a story by link'}
          </div>
          <div style={{ fontSize: 11.5, color: NovelColors.muted }}>
            Paste a WebNovel, Divine Dao Library, or Mirror URL.
          </div>
        </div>
      </div>
      <div style={{ marginTop: 10, display: 'flex', gap: 8 }}>
        <input
          value={link}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSubmit();
          }}
          placeholder="https://www.webnovel.com/book/…"
          aria-label="Novel link"
          inputMode="url"
          style={{
            flex: 1,
            minWidth: 0,
            height: 40,
            borderRadius: 2,
            padding: '0 11px',
            background: NovelColors.ground,
            border: `1px solid ${NovelColors.hairlineStrong}`,
            color: NovelColors.ink,
            fontFamily: Fonts.body,
            fontSize: 12.5,
          }}
        />
        <button
          type="button"
          className="bare-button"
          disabled={linkBusy || link.trim().length === 0}
          onClick={onSubmit}
          style={{
            minWidth: 68,
            height: 40,
            borderRadius: 2,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: NovelColors.persimmon,
            color: NovelColors.persimmonInk,
            fontFamily: Fonts.body,
            fontWeight: 700,
            fontSize: 12.5,
            opacity: linkBusy || link.trim().length === 0 ? 0.45 : 1,
          }}
        >
          {linkBusy ? 'Adding…' : 'Add'}
        </button>
      </div>
      {linkError && (
        <div role="alert" style={{ marginTop: 8, fontSize: 12, color: NovelColors.error }}>
          {linkError}
        </div>
      )}
    </div>
  );
}

export function NovelResultRow({
  novel,
  onOpen,
  subtitle,
  actionLabel,
  onAction,
}: {
  novel: NovelSummary;
  onOpen: () => void;
  subtitle?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 13,
        padding: '12px 0',
        borderBottom: `1px solid ${NovelColors.hairline}`,
      }}
    >
      <button
        type="button"
        className="bare-button"
        aria-label={novel.title}
        onClick={onOpen}
        style={{
          flex: 1,
          minWidth: 0,
          display: 'flex',
          alignItems: 'center',
          gap: 13,
          textAlign: 'left',
        }}
      >
        <NovelCover novel={novel} width={58} radius={2} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
            <NovelSourceBadge source={novel.source} small />
            {novel.chapterCount > 0 && (
              <span style={{ fontSize: 10.5, fontVariantNumeric: 'tabular-nums', color: NovelColors.dim }}>
                {novel.chapterCount.toLocaleString()} ch
              </span>
            )}
          </div>
          <div
            className="clamp-2"
            style={{
              marginTop: 4,
              fontFamily: Fonts.display,
              fontSize: 19,
              lineHeight: 1.08,
              fontWeight: 700,
              color: NovelColors.ink,
            }}
          >
            {novel.title}
          </div>
          {(subtitle || novel.author) && (
            <div className="ellipsis" style={{ marginTop: 2, fontSize: 12, color: NovelColors.muted }}>
              {subtitle || `by ${novel.author}`}
            </div>
          )}
          {!subtitle && novel.synopsis && (
            <div
              className="clamp-2"
              style={{
                marginTop: 4,
                fontSize: 11.5,
                lineHeight: lineHeight(11.5, 1.38),
                color: NovelColors.dim,
              }}
            >
              {novel.synopsis}
            </div>
          )}
        </div>
      </button>
      {actionLabel && onAction && (
        <button
          type="button"
          className="bare-button"
          onClick={onAction}
          style={{
            minHeight: 34,
            padding: '0 11px',
            borderRadius: 2,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: NovelColors.persimmon,
            color: NovelColors.persimmonInk,
            fontFamily: Fonts.body,
            fontWeight: 700,
            fontSize: 11.5,
            whiteSpace: 'nowrap',
            flexShrink: 0,
          }}
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
