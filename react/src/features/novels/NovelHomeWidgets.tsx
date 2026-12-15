import { useState } from 'react';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { lineHeight } from '../../core/theme/paint';
import { AppTypography, Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import type { NovelProgress } from './novelsService';
import { NOVEL_SOURCES, NovelColors, type NovelSummary } from './novelTypes';
import { NovelCover, NovelSourceBadge, clothPaletteFor } from './NovelUi';

export function ContinueReadingBanner({
  resume,
  onOpen,
}: {
  resume: NovelProgress;
  onOpen: () => void;
}) {
  const accent = NOVEL_SOURCES[resume.source].accent;
  const pct = Math.max(4, Math.min(100, Math.round(resume.percent * 100)));

  return (
    <div style={{ padding: '16px 20px 0' }}>
      <button
        type="button"
        className="bare-button"
        aria-label={`Continue reading ${resume.title}`}
        onClick={onOpen}
        style={{
          width: '100%',
          position: 'relative',
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          gap: 14,
          padding: 14,
          borderRadius: 20,
          textAlign: 'left',
          background: `radial-gradient(circle at 12% 20%, ${withAlpha(accent, 0.22)}, transparent 58%), linear-gradient(135deg, ${withAlpha(AppColors.plum, 0.56)}, ${withAlpha(AppColors.shimmerBase, 0.92)})`,
          border: `1px solid ${withAlpha(NovelColors.gold, 0.34)}`,
          boxShadow: `0 18px 34px ${withAlpha(AppColors.black, 0.42)}`,
        }}
      >
        <NovelCover
          novel={{ title: resume.title, coverUrl: resume.coverUrl, source: resume.source, author: resume.userName }}
          width={58}
          radius={10}
        />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: NovelColors.gold,
                boxShadow: `0 0 8px ${NovelColors.gold}`,
              }}
            />
            <span style={{ ...AppTypography.outfitBold, fontSize: 10, letterSpacing: 1.6, color: NovelColors.gold }}>
              CONTINUE READING
            </span>
          </div>
          <div
            className="ellipsis"
            style={{
              marginTop: 4,
              fontFamily: Fonts.display,
              fontSize: 20,
              lineHeight: 1.1,
              fontWeight: 700,
              color: AppColors.petalWhite,
            }}
          >
            {resume.title}
          </div>
          <div className="ellipsis" style={{ marginTop: 3, fontSize: 12, color: NovelColors.muted }}>
            {resume.chapterTitle || `Chapter ${resume.chapterN}`}
          </div>
          <div style={{ marginTop: 9, display: 'flex', alignItems: 'center', gap: 8 }}>
            <div style={{ flex: 1, height: 3, borderRadius: 2, background: withAlpha(AppColors.petalWhite, 0.14), overflow: 'hidden' }}>
              <div
                style={{
                  width: `${pct}%`,
                  height: '100%',
                  borderRadius: 2,
                  background: `linear-gradient(90deg, ${NovelColors.lilac}, ${NovelColors.gold})`,
                }}
              />
            </div>
            <span style={{ ...AppTypography.outfitBold, fontSize: 10.5, color: withAlpha(NovelColors.gold, 0.9) }}>
              {resume.chapterN ? `Ch. ${resume.chapterN}` : `${pct}%`}
            </span>
          </div>
        </div>
        <span
          style={{
            width: 40,
            height: 40,
            borderRadius: 20,
            background: `linear-gradient(135deg, ${NovelColors.gold}, #DDA246)`,
            boxShadow: `0 6px 16px ${withAlpha(NovelColors.gold, 0.3)}`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <Icon name="play_arrow" size={22} color={AppColors.inkDeep} />
        </span>
      </button>
    </div>
  );
}

export function FeaturedNovelHero({
  candidates,
  isTablet,
  onOpen,
}: {
  candidates: NovelSummary[];
  isTablet: boolean;
  onOpen: (novel: NovelSummary) => void;
}) {
  const [index, setIndex] = useState(0);
  if (candidates.length === 0) return null;
  const safeIndex = index % candidates.length;
  const featured = candidates[safeIndex];
  const palette = clothPaletteFor(featured.title);
  const sourceMeta = NOVEL_SOURCES[featured.source];

  return (
    <div style={{ padding: '18px 20px 0' }}>
      <div
        style={{
          position: 'relative',
          overflow: 'hidden',
          borderRadius: 22,
          background: AppColors.shimmerBase,
          border: `1px solid ${withAlpha(AppColors.petalWhite, 0.12)}`,
          boxShadow: `0 22px 44px ${withAlpha(AppColors.black, 0.5)}`,
          padding: isTablet ? '24px 26px' : '18px 16px 16px',
        }}
      >
        {featured.coverUrl ? (
          <img
            src={featured.coverUrl}
            alt=""
            aria-hidden
            decoding="async"
            referrerPolicy="no-referrer"
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              filter: 'blur(26px) saturate(1.2) brightness(0.36)',
              transform: 'scale(1.18)',
              pointerEvents: 'none',
            }}
          />
        ) : (
          <div
            aria-hidden
            style={{
              position: 'absolute',
              inset: 0,
              background: `radial-gradient(circle at 22% 24%, ${withAlpha(palette.foil, 0.24)}, transparent 58%), linear-gradient(140deg, ${palette.top}, ${NovelColors.ground})`,
              pointerEvents: 'none',
            }}
          />
        )}
        <div
          aria-hidden
          style={{
            position: 'absolute',
            inset: 0,
            background: `linear-gradient(180deg, ${withAlpha(NovelColors.ground, 0.16)} 0%, ${withAlpha(NovelColors.ground, 0.72)} 65%, ${withAlpha(NovelColors.ground, 0.92)} 100%)`,
            pointerEvents: 'none',
          }}
        />

        <div style={{ position: 'relative' }}>
          <div style={{ display: 'flex', alignItems: isTablet ? 'center' : 'flex-start', gap: isTablet ? 24 : 15 }}>
            <NovelCover novel={featured} width={isTablet ? 148 : 104} radius={12} onOpen={() => onOpen(featured)} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <NovelSourceBadge source={featured.source} small />
                {featured.chapterCount > 0 && (
                  <span style={{ ...AppTypography.outfitBold, fontSize: 10.5, color: withAlpha(AppColors.petalWhite, 0.72) }}>
                    {featured.chapterCount.toLocaleString()} chapters
                  </span>
                )}
              </div>

              <button
                type="button"
                className="bare-button"
                onClick={() => onOpen(featured)}
                style={{ display: 'block', width: '100%', textAlign: 'left', marginTop: 8 }}
              >
                <div
                  className="clamp-2"
                  style={{
                    fontFamily: Fonts.display,
                    fontSize: isTablet ? 32 : 24,
                    lineHeight: 1.06,
                    fontWeight: 700,
                    color: AppColors.petalWhite,
                    letterSpacing: -0.2,
                  }}
                >
                  {featured.title}
                </div>
              </button>

              <div className="ellipsis" style={{ marginTop: 4, fontSize: 12, color: withAlpha(AppColors.petalWhite, 0.72) }}>
                {featured.author ? `by ${featured.author}` : sourceMeta.label}
              </div>

              {featured.genres.length > 0 && (
                <div style={{ marginTop: 8, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {featured.genres.slice(0, 2).map((genre) => (
                    <span
                      key={genre}
                      style={{
                        padding: '3px 8px',
                        borderRadius: 8,
                        background: withAlpha(AppColors.petalWhite, 0.08),
                        border: `1px solid ${withAlpha(AppColors.petalWhite, 0.1)}`,
                        fontSize: 10.5,
                        color: withAlpha(AppColors.petalWhite, 0.85),
                      }}
                    >
                      {genre}
                    </span>
                  ))}
                </div>
              )}

              {isTablet && featured.synopsis && (
                <div
                  className="clamp-2"
                  style={{
                    marginTop: 10,
                    fontSize: 13,
                    lineHeight: 1.5,
                    color: withAlpha(AppColors.petalWhite, 0.78),
                    maxWidth: 580,
                  }}
                >
                  {featured.synopsis}
                </div>
              )}
            </div>
          </div>

          {!isTablet && featured.synopsis && (
            <div
              className="clamp-2"
              style={{
                marginTop: 12,
                fontSize: 12.5,
                lineHeight: 1.5,
                color: withAlpha(AppColors.petalWhite, 0.76),
              }}
            >
              {featured.synopsis}
            </div>
          )}

          <div style={{ marginTop: 14, display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="bare-button"
              onClick={() => onOpen(featured)}
              style={{
                minHeight: 40,
                padding: '0 18px',
                borderRadius: 20,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                background: `linear-gradient(135deg, ${NovelColors.gold}, #DDA246)`,
                color: AppColors.inkDeep,
                ...AppTypography.outfitBold,
                fontSize: 12.5,
                boxShadow: `0 8px 18px ${withAlpha(NovelColors.gold, 0.24)}`,
              }}
            >
              <Icon name="menu_book" size={16} color={AppColors.inkDeep} />
              Open story
            </button>
            <span style={{ flex: 1 }} />
            {candidates.length > 1 && (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                {candidates.map((item, i) => {
                  const active = i === safeIndex;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      className="bare-button"
                      aria-label={`Spotlight ${i + 1}: ${item.title}`}
                      aria-pressed={active}
                      onClick={() => setIndex(i)}
                      style={{
                        minWidth: 22,
                        minHeight: 32,
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <span
                        style={{
                          width: active ? 18 : 6,
                          height: 4,
                          borderRadius: 2,
                          background: active ? NovelColors.gold : withAlpha(AppColors.petalWhite, 0.28),
                          transition: 'width 180ms ease, background 180ms ease',
                        }}
                      />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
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
        padding: compact ? '14px 14px' : '16px 16px',
        borderRadius: 18,
        background: `linear-gradient(140deg, ${withAlpha(NovelColors.lilac, 0.11)}, ${withAlpha(AppColors.shimmerBase, 0.85)})`,
        border: `1px solid ${withAlpha(NovelColors.lilac, 0.24)}`,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span
          style={{
            width: 28,
            height: 28,
            borderRadius: 9,
            background: withAlpha(NovelColors.lilac, 0.16),
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <Icon name="link" size={16} color={NovelColors.lilac} />
        </span>
        <div style={{ minWidth: 0 }}>
          <div style={{ ...AppTypography.outfitBold, fontSize: 13, color: AppColors.petalWhite }}>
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
            height: 42,
            borderRadius: 12,
            padding: '0 12px',
            background: withAlpha(AppColors.inkDeep, 0.72),
            border: `1px solid ${NovelColors.hairline}`,
            color: AppColors.petalWhite,
            fontFamily: Fonts.body,
            fontSize: 12.5,
            outline: 'none', // ci:outline-none - input sits in shell
          }}
        />
        <button
          type="button"
          className="bare-button"
          disabled={linkBusy || link.trim().length === 0}
          onClick={onSubmit}
          style={{
            minWidth: 74,
            height: 42,
            borderRadius: 12,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: `linear-gradient(135deg, ${withAlpha(NovelColors.lilac, 0.34)}, ${withAlpha(AppColors.plum, 0.7)})`,
            border: `1px solid ${withAlpha(NovelColors.lilac, 0.52)}`,
            ...AppTypography.outfitBold,
            color: AppColors.petalWhite,
            fontSize: 12.5,
            opacity: linkBusy || link.trim().length === 0 ? 0.5 : 1,
          }}
        >
          {linkBusy ? 'Adding…' : 'Add'}
        </button>
      </div>
      {linkError && (
        <div role="alert" style={{ marginTop: 8, fontSize: 12, color: AppColors.error }}>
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
        gap: 14,
        padding: 12,
        borderRadius: 18,
        background: withAlpha(AppColors.shimmerBase, 0.72),
        border: `1px solid ${NovelColors.hairline}`,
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
          gap: 14,
          textAlign: 'left',
        }}
      >
        <NovelCover novel={novel} width={66} radius={10} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <NovelSourceBadge source={novel.source} small />
            {novel.chapterCount > 0 && (
              <span style={{ fontSize: 10.5, color: NovelColors.muted }}>
                {novel.chapterCount.toLocaleString()} ch
              </span>
            )}
          </div>
          <div
            className="clamp-2"
            style={{
              marginTop: 5,
              fontFamily: Fonts.display,
              fontSize: 18.5,
              lineHeight: 1.1,
              fontWeight: 700,
              color: AppColors.petalWhite,
            }}
          >
            {novel.title}
          </div>
          {(subtitle || novel.author) && (
            <div className="ellipsis" style={{ marginTop: 3, fontSize: 12, color: NovelColors.muted }}>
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
                color: withAlpha(AppColors.petalWhite, 0.68),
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
            minHeight: 36,
            padding: '0 13px',
            borderRadius: 18,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: withAlpha(NovelColors.gold, 0.16),
            border: `1px solid ${withAlpha(NovelColors.gold, 0.42)}`,
            ...AppTypography.outfitBold,
            color: NovelColors.gold,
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
