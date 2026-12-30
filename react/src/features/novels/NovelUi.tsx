import { useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { withAlpha } from '../../core/theme/colors';
import { lineHeight } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { dartStringHash } from '../../shared/utils/dart';
import { Icon } from '../../shared/widgets/Icon';
import { canPop } from '../../shared/widgets/MaterialFields';
import { NOVEL_SOURCES, NovelColors, type NovelSourceId, type NovelSummary } from './novelTypes';

const PAPERBACK_STOCKS: Array<{ bg: string; rule: string; obi: string; obiInk: string }> = [
  { bg: '#1E1C1A', rule: 'rgba(239, 233, 220, 0.16)', obi: NovelColors.persimmon, obiInk: NovelColors.persimmonInk },
  { bg: '#241B17', rule: 'rgba(227, 216, 197, 0.16)', obi: NovelColors.obiCream, obiInk: '#181512' },
  { bg: '#181E21', rule: 'rgba(200, 155, 84, 0.2)', obi: NovelColors.obiOchre, obiInk: '#16110E' },
  { bg: '#1A201C', rule: 'rgba(126, 168, 142, 0.2)', obi: NovelColors.obiSage, obiInk: '#111612' },
  { bg: '#221A1D', rule: 'rgba(239, 233, 220, 0.16)', obi: NovelColors.obiCream, obiInk: '#181512' },
];

export function paperbackStockFor(title: string) {
  const mixed = Math.abs(dartStringHash(title || 'Novel')) + (title?.length ?? 0) * 13;
  return PAPERBACK_STOCKS[mixed % PAPERBACK_STOCKS.length];
}

function BunkobonCoverArt({
  title,
  author,
  width,
  stock,
}: {
  title: string;
  author?: string;
  width: number;
  stock: (typeof PAPERBACK_STOCKS)[number];
}) {
  const compact = width < 76;
  return (
    <div
      aria-hidden
      style={{
        position: 'absolute',
        inset: 0,
        background: stock.bg,
        padding: compact ? '6px 5px 20px 8px' : '11px 9px 28px 13px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
      }}
    >
      <div
        style={{
          fontFamily: Fonts.display,
          fontSize: compact ? Math.max(10, Math.round(width * 0.17)) : Math.max(14.5, Math.min(20, Math.round(width / 6.4))),
          fontWeight: 700,
          lineHeight: 1.08,
          color: NovelColors.ink,
          letterSpacing: -0.1,
          display: '-webkit-box',
          WebkitLineClamp: compact ? 3 : 4,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        }}
      >
        {title}
      </div>
      {!compact && author && (
        <div
          className="ellipsis"
          style={{
            fontFamily: Fonts.body,
            fontSize: 9.5,
            fontWeight: 500,
            letterSpacing: 0.7,
            textTransform: 'uppercase',
            color: NovelColors.muted,
          }}
        >
          {author}
        </div>
      )}
    </div>
  );
}

export function NovelCover({
  novel,
  width,
  radius = 3,
  obiText,
  obiTone,
  progress,
  onOpen,
}: {
  novel: Pick<NovelSummary, 'title' | 'coverUrl' | 'source'> & { author?: string; chapterCount?: number };
  width: number;
  radius?: number;
  obiText?: string;
  obiTone?: 'persimmon' | 'cream' | 'ochre' | 'auto';
  progress?: number;
  onOpen?: () => void;
}) {
  const [brokenUrl, setBrokenUrl] = useState<string | null>(null);
  const height = Math.round((width * 3) / 2);
  const showImage = Boolean(novel.coverUrl) && brokenUrl !== novel.coverUrl;
  const stock = paperbackStockFor(novel.title);

  const obiBg =
    obiTone === 'persimmon'
      ? NovelColors.persimmon
      : obiTone === 'cream'
        ? NovelColors.obiCream
        : obiTone === 'ochre'
          ? NovelColors.obiOchre
          : stock.obi;
  const obiFg = obiTone === 'cream' ? '#181512' : obiTone === 'persimmon' || obiTone === 'ochre' ? '#16110E' : stock.obiInk;

  const defaultObi =
    obiText ??
    (novel.chapterCount && novel.chapterCount > 0
      ? `${novel.chapterCount} CH · ${NOVEL_SOURCES[novel.source].code}`
      : NOVEL_SOURCES[novel.source].code);

  const surface: CSSProperties = {
    width,
    height,
    borderRadius: radius,
    overflow: 'hidden',
    position: 'relative',
    flexShrink: 0,
    background: stock.bg,
    border: `1px solid ${NovelColors.hairlineStrong}`,
    boxShadow: '0 8px 20px rgba(0, 0, 0, 0.42)',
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
        <BunkobonCoverArt title={novel.title} author={novel.author} width={width} stock={stock} />
      )}
      <span
        aria-hidden
        style={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: 0,
          width: 4,
          background: 'linear-gradient(90deg, rgba(255,255,255,0.14), rgba(0,0,0,0.34))',
          pointerEvents: 'none',
        }}
      />
      {width >= 68 && defaultObi && (
        <span
          className="ellipsis"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            padding: width >= 110 ? '5px 8px' : '3px 6px',
            background: obiBg,
            color: obiFg,
            fontFamily: Fonts.body,
            fontSize: width >= 110 ? 9.5 : 8,
            fontWeight: 700,
            letterSpacing: 0.45,
            textTransform: 'uppercase',
            fontVariantNumeric: 'tabular-nums',
            lineHeight: 1.2,
            borderTop: '1px solid rgba(0, 0, 0, 0.22)',
            textAlign: 'left',
          }}
        >
          {defaultObi}
        </span>
      )}
      {typeof progress === 'number' && progress > 0 && (
        <span
          aria-hidden
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 0,
            height: 2,
            background: 'rgba(0, 0, 0, 0.4)',
          }}
        >
          <span
            style={{
              display: 'block',
              height: '100%',
              width: `${Math.max(8, Math.min(100, Math.round(progress * 100)))}%`,
              background: NovelColors.persimmon,
            }}
          />
        </span>
      )}
    </>
  );

  if (!onOpen) return <div style={surface}>{content}</div>;
  return (
    <button type="button" className="bare-button eg-card-press" aria-label={novel.title} onClick={onOpen} style={surface}>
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
        padding: small ? '2px 6px' : '3px 7px',
        borderRadius: 2,
        background: withAlpha(meta.accent, 0.14),
        border: `1px solid ${withAlpha(meta.accent, 0.48)}`,
        color: meta.accent,
        fontFamily: Fonts.body,
        fontWeight: 700,
        fontSize: small ? 9.5 : 10,
        letterSpacing: 0.6,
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
  obiText,
  obiTone,
  progress,
}: {
  novel: NovelSummary;
  width: number;
  onOpen: () => void;
  subtitle?: string;
  obiText?: string;
  obiTone?: 'persimmon' | 'cream' | 'ochre' | 'auto';
  progress?: number;
}) {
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
        scrollSnapAlign: 'start',
      }}
    >
      <NovelCover novel={novel} width={width} obiText={obiText} obiTone={obiTone} progress={progress} />
      <div style={{ height: 8 }} />
      <span
        className="clamp-2"
        style={{
          fontFamily: Fonts.reading,
          fontWeight: 600,
          fontSize: 12.5,
          lineHeight: lineHeight(12.5, 1.28),
          color: NovelColors.ink,
          width: '100%',
        }}
      >
        {novel.title}
      </span>
      <span
        className="ellipsis"
        style={{
          marginTop: 2,
          fontFamily: Fonts.body,
          fontSize: 11,
          color: NovelColors.muted,
          width: '100%',
        }}
      >
        {subtitle ?? (novel.author || NOVEL_SOURCES[novel.source].short)}
      </span>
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
    <div style={{ position: 'relative' }}>
      <div
        className="no-scrollbar"
        style={{
          height,
          display: 'flex',
          alignItems: 'flex-start',
          gap: 12,
          overflowX: 'auto',
          overflowY: 'hidden',
          padding: '0 18px 4px',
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
  title,
  count,
  actionLabel,
  onAction,
}: {
  title: string;
  count?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div
      style={{
        padding: '24px 18px 10px',
        display: 'flex',
        alignItems: 'baseline',
        gap: 10,
      }}
    >
      <h2
        className="ellipsis"
        style={{
          margin: 0,
          flex: 1,
          minWidth: 0,
          fontFamily: Fonts.display,
          fontSize: 22,
          lineHeight: 1.1,
          fontWeight: 700,
          color: NovelColors.ink,
          letterSpacing: -0.1,
        }}
      >
        {title}
      </h2>
      {count && (
        <span
          style={{
            fontFamily: Fonts.body,
            fontSize: 11,
            fontVariantNumeric: 'tabular-nums',
            color: NovelColors.dim,
          }}
        >
          {count}
        </span>
      )}
      {actionLabel && onAction && (
        <button
          type="button"
          className="bare-button"
          onClick={onAction}
          style={{
            fontFamily: Fonts.body,
            fontWeight: 600,
            fontSize: 11.5,
            color: NovelColors.persimmon,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2,
            minHeight: 32,
            padding: '0 2px',
            flexShrink: 0,
          }}
        >
          {actionLabel}
          <Icon name="chevron_right" size={14} color={NovelColors.persimmon} />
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
    <div style={{ padding: '44px 24px 32px', display: 'flex', flexDirection: 'column', alignItems: 'center', textAlign: 'center' }}>
      <div
        style={{
          width: 48,
          height: 48,
          borderRadius: 3,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: NovelColors.surface,
          border: `1px solid ${NovelColors.hairlineStrong}`,
        }}
      >
        <Icon name={icon} size={22} color={NovelColors.persimmon} />
      </div>
      <div style={{ marginTop: 14, fontFamily: Fonts.display, fontSize: 22, fontWeight: 700, color: NovelColors.ink }}>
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
            minHeight: 42,
            padding: '0 18px',
            borderRadius: 3,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: NovelColors.persimmon,
            color: NovelColors.persimmonInk,
            fontFamily: Fonts.body,
            fontWeight: 700,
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
  fg = NovelColors.ink,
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
      onClick={() => (canPop() ? navigate(-1) : navigate(to))}
      style={{
        width: 38,
        height: 38,
        borderRadius: 3,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: bg ?? NovelColors.surface,
        border: `1px solid ${border ?? NovelColors.hairlineStrong}`,
        flexShrink: 0,
      }}
    >
      <Icon name="arrow_back_ios_new" size={15} color={fg} />
    </button>
  );
}
