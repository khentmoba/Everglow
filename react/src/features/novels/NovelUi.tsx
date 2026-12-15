import { useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { lineHeight } from '../../core/theme/paint';
import { AppTypography, Fonts } from '../../core/theme/typography';
import { dartStringHash } from '../../shared/utils/dart';
import { Icon } from '../../shared/widgets/Icon';
import { NOVEL_SOURCES, NovelColors, type NovelSourceId, type NovelSummary } from './novelTypes';

const CLOTH_PALETTES: Array<{ top: string; bottom: string; foil: string }> = [
  { top: '#2E1E4E', bottom: '#11091F', foil: AppColors.auroraGold },
  { top: '#182C46', bottom: '#0B1322', foil: '#A9D6FF' },
  { top: '#431932', bottom: '#160914', foil: AppColors.roseQuartz },
  { top: '#18332E', bottom: '#0A1615', foil: AppColors.auroraTeal },
  { top: '#3B261C', bottom: '#140C09', foil: AppColors.blushGold },
  { top: '#2A2146', bottom: '#100B1E', foil: AppColors.auroraLilac },
];

export function clothPaletteFor(title: string) {
  const mixed = Math.abs(dartStringHash(title || 'Novel')) + (title?.length ?? 0) * 13;
  return CLOTH_PALETTES[mixed % CLOTH_PALETTES.length];
}

function ClothBinding({
  title,
  author,
  width,
}: {
  title: string;
  author?: string;
  width: number;
}) {
  const palette = clothPaletteFor(title);
  const bg = `radial-gradient(circle at 28% 18%, ${withAlpha(palette.foil, 0.16)}, transparent 55%), linear-gradient(155deg, ${palette.top} 0%, ${palette.bottom} 100%)`;

  if (width < 76) {
    return (
      <div
        aria-hidden
        style={{
          position: 'absolute',
          inset: 0,
          background: bg,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 6,
          textAlign: 'center',
        }}
      >
        <div
          style={{
            position: 'absolute',
            inset: 4,
            borderRadius: 4,
            border: `1px solid ${withAlpha(palette.foil, 0.28)}`,
            pointerEvents: 'none',
          }}
        />
        <span
          className="clamp-3"
          style={{
            fontFamily: Fonts.display,
            fontSize: Math.max(9.5, Math.round(width * 0.16)),
            fontWeight: 700,
            lineHeight: 1.12,
            color: palette.foil,
          }}
        >
          {title}
        </span>
      </div>
    );
  }

  return (
    <div
      aria-hidden
      style={{
        position: 'absolute',
        inset: 0,
        background: bg,
        padding: '10px 9px 10px 13px',
        boxSizing: 'border-box',
        display: 'flex',
      }}
    >
      <div
        style={{
          flex: 1,
          borderRadius: 4,
          border: `1px solid ${withAlpha(palette.foil, 0.34)}`,
          padding: '8px 7px',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'space-between',
          textAlign: 'center',
          position: 'relative',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            position: 'absolute',
            inset: 3,
            border: `1px solid ${withAlpha(palette.foil, 0.14)}`,
            pointerEvents: 'none',
          }}
        />
        <span style={{ fontSize: 9, lineHeight: 1, color: withAlpha(palette.foil, 0.75) }}>✦</span>
        <span
          className="clamp-4"
          style={{
            fontFamily: Fonts.display,
            fontSize: Math.max(14, Math.min(20, Math.round(width / 6.8))),
            fontWeight: 700,
            lineHeight: 1.1,
            color: palette.foil,
            letterSpacing: 0.15,
            padding: '0 2px',
          }}
        >
          {title}
        </span>
        <div style={{ width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
          <div style={{ width: 20, height: 1, background: withAlpha(palette.foil, 0.45) }} />
          {author ? (
            <span
              className="ellipsis"
              style={{
                width: '100%',
                ...AppTypography.outfitBold,
                fontSize: 8.5,
                letterSpacing: 1.1,
                textTransform: 'uppercase',
                color: withAlpha(AppColors.petalWhite, 0.72),
              }}
            >
              {author}
            </span>
          ) : (
            <span style={{ fontSize: 7.5, letterSpacing: 1.6, color: withAlpha(palette.foil, 0.55) }}>EDITION</span>
          )}
        </div>
      </div>
    </div>
  );
}

export function NovelCover({
  novel,
  width,
  radius = 12,
  badge,
  progress,
  onOpen,
}: {
  novel: Pick<NovelSummary, 'title' | 'coverUrl' | 'source'> & { author?: string };
  width: number;
  radius?: number;
  badge?: string;
  progress?: number;
  onOpen?: () => void;
}) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const height = Math.round((width * 3) / 2);
  const showImage = Boolean(novel.coverUrl) && brokenUrl !== novel.coverUrl;

  const surface: CSSProperties = {
    width,
    height,
    borderRadius: radius,
    overflow: 'hidden',
    position: 'relative',
    flexShrink: 0,
    background: AppColors.shimmerBase,
    boxShadow: `0 14px 30px ${withAlpha(AppColors.black, 0.52)}, inset 0 0 0 1px ${withAlpha(AppColors.petalWhite, 0.12)}`,
    display: 'block',
    padding: 0,
  };

  const content = (
    <>
      {showImage ? (
        <img
          src={novel.coverUrl}
          alt=""
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setBrokenUrl(novel.coverUrl)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      ) : (
        <ClothBinding title={novel.title} author={novel.author} width={width} />
      )}
      <span
        aria-hidden
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'linear-gradient(90deg, rgba(255,255,255,0.18) 0px, rgba(0,0,0,0.28) 4px, rgba(255,255,255,0.06) 7px, transparent 15px)',
          pointerEvents: 'none',
        }}
      />
      <span
        aria-hidden
        style={{
          position: 'absolute',
          inset: 0,
          boxShadow: `inset 0 0 0 1px ${withAlpha(AppColors.petalWhite, 0.11)}`,
          borderRadius: radius,
          pointerEvents: 'none',
        }}
      />
      {badge && (
        <span
          style={{
            position: 'absolute',
            right: 6,
            bottom: progress != null ? 9 : 6,
            padding: '2px 6px',
            borderRadius: 6,
            background: withAlpha(AppColors.inkDeep, 0.78),
            backdropFilter: 'blur(8px)',
            border: `1px solid ${withAlpha(AppColors.petalWhite, 0.14)}`,
            ...AppTypography.outfitBold,
            fontSize: 9.5,
            lineHeight: 1.2,
            color: AppColors.petalWhite,
            letterSpacing: 0.2,
          }}
        >
          {badge}
        </span>
      )}
      {progress != null && (
        <span
          aria-hidden
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            height: 3,
            background: withAlpha(AppColors.inkDeep, 0.7),
          }}
        >
          <span
            style={{
              display: 'block',
              height: '100%',
              width: `${Math.max(6, Math.min(100, Math.round(progress * 100)))}%`,
              background: NovelColors.gold,
            }}
          />
        </span>
      )}
    </>
  );

  if (!onOpen) return <div style={surface}>{content}</div>;
  return (
    <button type="button" className="bare-button" aria-label={novel.title} onClick={onOpen} style={surface}>
      {content}
    </button>
  );
}

export function NovelSourceBadge({ source, small = false }: { source: NovelSourceId; small?: boolean }) {
  const meta = NOVEL_SOURCES[source];
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: small ? 4 : 5,
        padding: small ? '2px 7px' : '4px 10px',
        borderRadius: 999,
        background: withAlpha(meta.accent, 0.13),
        border: `1px solid ${withAlpha(meta.accent, 0.36)}`,
        color: meta.accent,
        ...AppTypography.outfitBold,
        fontSize: small ? 9.5 : 10.5,
        letterSpacing: 0.55,
        textTransform: 'uppercase',
        whiteSpace: 'nowrap',
      }}
    >
      <span style={{ width: small ? 5 : 6, height: small ? 5 : 6, borderRadius: '50%', background: meta.accent }} />
      {meta.short}
    </span>
  );
}

export function NovelCard({
  novel,
  width,
  onOpen,
  subtitle,
  progress,
}: {
  novel: NovelSummary;
  width: number;
  onOpen: () => void;
  subtitle?: string;
  progress?: number;
}) {
  const chapterLabel =
    novel.chapterCount > 0
      ? novel.chapterCount >= 1000
        ? `${(novel.chapterCount / 1000).toFixed(1)}k ch`
        : `${novel.chapterCount} ch`
      : undefined;

  return (
    <button
      type="button"
      className="bare-button"
      aria-label={novel.title}
      onClick={onOpen}
      style={{
        width,
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-start',
        textAlign: 'left',
      }}
    >
      <NovelCover novel={novel} width={width} badge={chapterLabel} progress={progress} />
      <div style={{ height: 9 }} />
      <div
        className="clamp-2"
        style={{
          width: '100%',
          ...AppTypography.outfitBold,
          fontSize: 13,
          lineHeight: lineHeight(13, 1.28),
          color: AppColors.petalWhite,
        }}
      >
        {novel.title}
      </div>
      {(subtitle || novel.author) && (
        <div
          className="ellipsis"
          style={{
            marginTop: 3,
            width: '100%',
            fontSize: 11.5,
            color: NovelColors.muted,
          }}
        >
          {subtitle || novel.author}
        </div>
      )}
    </button>
  );
}

export function NovelRail({
  children,
  height,
  fadeColor = NovelColors.ground,
}: {
  children: ReactNode;
  height: number;
  fadeColor?: string;
}) {
  return (
    <div style={{ position: 'relative', minHeight: height }}>
      <div
        style={{
          display: 'flex',
          gap: 14,
          overflowX: 'auto',
          overflowY: 'hidden',
          padding: '2px 24px 10px 20px',
          scrollbarWidth: 'none',
          WebkitOverflowScrolling: 'touch',
        }}
      >
        {children}
      </div>
      <div
        aria-hidden
        style={{
          position: 'absolute',
          top: 0,
          right: 0,
          bottom: 0,
          width: 30,
          background: `linear-gradient(90deg, transparent, ${fadeColor})`,
          pointerEvents: 'none',
        }}
      />
    </div>
  );
}

export function NovelShelfHeader({
  eyebrow,
  title,
  accent = NovelColors.lilac,
  actionLabel,
  onAction,
}: {
  eyebrow: string;
  title: string;
  accent?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div style={{ padding: '24px 20px 12px', display: 'flex', alignItems: 'center', gap: 12 }}>
      <div
        aria-hidden
        style={{
          width: 3,
          height: 30,
          borderRadius: 2,
          flexShrink: 0,
          background: `linear-gradient(180deg, ${accent}, ${withAlpha(accent, 0.2)})`,
        }}
      />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            ...AppTypography.outfitBold,
            fontSize: 10,
            letterSpacing: 1.7,
            color: withAlpha(accent, 0.85),
            textTransform: 'uppercase',
          }}
        >
          {eyebrow}
        </div>
        <div
          className="ellipsis"
          style={{
            marginTop: 2,
            fontFamily: Fonts.display,
            fontSize: 23,
            lineHeight: 1.08,
            fontWeight: 700,
            color: AppColors.petalWhite,
          }}
        >
          {title}
        </div>
      </div>
      {actionLabel && onAction && (
        <button
          type="button"
          className="bare-button"
          onClick={onAction}
          style={{
            ...AppTypography.outfitBold,
            fontSize: 11.5,
            color: accent,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
            minHeight: 34,
            padding: '0 12px',
            borderRadius: 17,
            background: withAlpha(accent, 0.09),
            border: `1px solid ${withAlpha(accent, 0.25)}`,
            flexShrink: 0,
          }}
        >
          {actionLabel}
          <Icon name="chevron_right" size={14} color={accent} />
        </button>
      )}
    </div>
  );
}

export function NovelEmpty({
  icon,
  title,
  body,
  actionLabel,
  onAction,
}: {
  icon: string;
  title: string;
  body: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div style={{ padding: '44px 28px 32px', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
      <div
        style={{
          width: 58,
          height: 58,
          borderRadius: 29,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: withAlpha(NovelColors.lilac, 0.12),
          border: `1px solid ${withAlpha(NovelColors.lilac, 0.3)}`,
          boxShadow: `0 10px 26px ${withAlpha(NovelColors.lilac, 0.15)}`,
        }}
      >
        <Icon name={icon} size={26} color={NovelColors.lilac} />
      </div>
      <div style={{ marginTop: 14, fontFamily: Fonts.display, fontSize: 22, fontWeight: 700, color: AppColors.petalWhite }}>
        {title}
      </div>
      <div style={{ marginTop: 6, fontSize: 13, lineHeight: 1.55, color: NovelColors.muted, maxWidth: 320 }}>{body}</div>
      {actionLabel && onAction && (
        <button
          type="button"
          className="bare-button"
          onClick={onAction}
          style={{
            marginTop: 18,
            minHeight: 44,
            padding: '0 22px',
            borderRadius: 22,
            background: `linear-gradient(135deg, ${withAlpha(NovelColors.lilac, 0.26)}, ${withAlpha(AppColors.plum, 0.55)})`,
            border: `1px solid ${withAlpha(NovelColors.lilac, 0.5)}`,
            color: AppColors.petalWhite,
            ...AppTypography.outfitBold,
            fontSize: 13,
          }}
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export function NovelBackButton({
  to = '/novels',
  bg,
  fg = AppColors.petalWhite,
  border,
}: {
  to?: string;
  bg?: string;
  fg?: string;
  border?: string;
}) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="bare-button"
      aria-label="Back"
      onClick={() => (window.history.length > 1 ? navigate(-1) : navigate(to))}
      style={{
        width: 40,
        height: 40,
        borderRadius: 20,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: bg ?? withAlpha(AppColors.inkDeep, 0.55),
        backdropFilter: 'blur(12px)',
        border: `1px solid ${border ?? withAlpha(AppColors.petalWhite, 0.14)}`,
        flexShrink: 0,
      }}
    >
      <Icon name="arrow_back_ios_new" size={16} color={fg} />
    </button>
  );
}
