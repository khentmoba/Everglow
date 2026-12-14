import { useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { AppColors, withAlpha } from '../../core/theme/colors';
import { lineHeight } from '../../core/theme/paint';
import { AppTypography, Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import { NOVEL_SOURCES, NovelColors, type NovelSourceId, type NovelSummary } from './novelTypes';

export function NovelCover({
  novel,
  width,
  radius = 14,
  onOpen,
}: {
  novel: Pick<NovelSummary, 'title' | 'coverUrl' | 'source'>;
  width: number;
  radius?: number;
  onOpen?: () => void;
}) {
  const [broken, setBroken] = useState(false);
  const height = Math.round((width * 3) / 2);
  const accent = NOVEL_SOURCES[novel.source].accent;
  const showImage = Boolean(novel.coverUrl) && !broken;
  const surface: CSSProperties = {
    width,
    height,
    borderRadius: radius,
    overflow: 'hidden',
    position: 'relative',
    flexShrink: 0,
    background: `linear-gradient(160deg, ${withAlpha(accent, 0.34)}, ${withAlpha(AppColors.plum, 0.9)})`,
    border: `1px solid ${NovelColors.hairline}`,
    boxShadow: `0 12px 26px ${withAlpha(AppColors.black, 0.42)}`,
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
          onError={() => setBroken(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
        />
      ) : (
        <span
          aria-hidden
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 10,
            textAlign: 'center',
            fontFamily: Fonts.display,
            fontSize: Math.max(14, Math.round(width / 8)),
            fontWeight: 600,
            lineHeight: 1.15,
            color: withAlpha(AppColors.petalWhite, 0.9),
          }}
        >
          {novel.title}
        </span>
      )}
      <span
        aria-hidden
        style={{
          position: 'absolute',
          inset: 0,
          background: `linear-gradient(180deg, transparent 55%, ${withAlpha(AppColors.inkDeep, 0.55)})`,
          pointerEvents: 'none',
        }}
      />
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
        gap: 5,
        padding: small ? '2px 7px' : '4px 9px',
        borderRadius: 999,
        background: withAlpha(meta.accent, 0.14),
        border: `1px solid ${withAlpha(meta.accent, 0.4)}`,
        color: meta.accent,
        ...AppTypography.outfitBold,
        fontSize: small ? 9.5 : 10.5,
        letterSpacing: 0.4,
        textTransform: 'uppercase',
        whiteSpace: 'nowrap',
      }}
    >
      {meta.short}
    </span>
  );
}

export function NovelCard({
  novel,
  width,
  onOpen,
  subtitle,
}: {
  novel: NovelSummary;
  width: number;
  onOpen: () => void;
  subtitle?: string;
}) {
  return (
    <div style={{ width, display: 'flex', flexDirection: 'column' }}>
      <NovelCover novel={novel} width={width} onOpen={onOpen} />
      <div style={{ height: 9 }} />
      <button
        type="button"
        className="bare-button"
        onClick={onOpen}
        style={{
          textAlign: 'left',
          ...AppTypography.outfitBold,
          fontSize: 13,
          lineHeight: lineHeight(13, 1.3),
          color: AppColors.petalWhite,
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        }}
      >
        {novel.title}
      </button>
      <div
        style={{
          marginTop: 3,
          fontSize: 11.5,
          color: NovelColors.muted,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
      >
        {subtitle ?? (novel.author || NOVEL_SOURCES[novel.source].label)}
      </div>
    </div>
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
    <div style={{ position: 'relative' }}>
      <div
        className="no-scrollbar"
        style={{
          height,
          display: 'flex',
          alignItems: 'flex-start',
          gap: 14,
          overflowX: 'auto',
          overflowY: 'hidden',
          padding: '0 20px 4px',
          boxSizing: 'border-box',
          scrollSnapType: 'x mandatory',
        }}
      >
        {children}
        <div style={{ width: 6, flexShrink: 0 }} />
      </div>
      <div
        aria-hidden
        style={{
          position: 'absolute',
          top: 0,
          right: 0,
          bottom: 0,
          width: 24,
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
    <div style={{ padding: '26px 20px 12px', display: 'flex', alignItems: 'flex-end', gap: 10 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div
          style={{
            ...AppTypography.outfitBold,
            fontSize: 10.5,
            letterSpacing: 1.6,
            color: withAlpha(accent, 0.9),
            textTransform: 'uppercase',
          }}
        >
          {eyebrow}
        </div>
        <div
          style={{
            marginTop: 4,
            fontFamily: Fonts.display,
            fontSize: 23,
            lineHeight: 1.05,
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
            fontSize: 12,
            color: accent,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
            padding: '6px 0 6px 8px',
          }}
        >
          {actionLabel}
          <Icon name="chevron_right" size={15} color={accent} />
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
    <div style={{ padding: '48px 28px 32px', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
      <div
        style={{
          width: 56,
          height: 56,
          borderRadius: 28,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: withAlpha(NovelColors.lilac, 0.12),
          border: `1px solid ${withAlpha(NovelColors.lilac, 0.28)}`,
        }}
      >
        <Icon name={icon} size={26} color={NovelColors.lilac} />
      </div>
      <div style={{ marginTop: 14, fontFamily: Fonts.display, fontSize: 21, fontWeight: 700, color: AppColors.petalWhite }}>
        {title}
      </div>
      <div style={{ marginTop: 6, fontSize: 13, lineHeight: 1.5, color: NovelColors.muted, maxWidth: 320 }}>{body}</div>
      {actionLabel && onAction && (
        <button
          type="button"
          className="bare-button"
          onClick={onAction}
          style={{
            marginTop: 18,
            minHeight: 44,
            padding: '0 20px',
            borderRadius: 22,
            background: withAlpha(NovelColors.lilac, 0.2),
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

export function NovelBackButton({ to = '/novels' }: { to?: string }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="bare-button"
      aria-label="Back"
      onClick={() => (window.history.length > 1 ? navigate(-1) : navigate(to))}
      style={{
        width: 42,
        height: 42,
        borderRadius: 21,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: withAlpha(AppColors.petalWhite, 0.06),
        border: `1px solid ${NovelColors.hairline}`,
        flexShrink: 0,
      }}
    >
      <Icon name="arrow_back_ios_new" size={17} color={AppColors.petalWhite} />
    </button>
  );
}
