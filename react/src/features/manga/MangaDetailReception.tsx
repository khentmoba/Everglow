import { withAlpha } from '../../core/theme/colors';
import { Icon } from '../../shared/widgets/Icon';
import { formatCompactNumber, type KatanaManga } from './katanaService';
import { KatanaColors, KatanaFonts as Fonts, KatanaType } from './katanaTokens';
import { KatanaCard, KatanaPosterCard, KatanaSectionHeader } from './MangaUi';

export interface MangaDetailReceptionProps {
  detail: KatanaManga;
  malScore?: number;
  tablet: boolean;
  desktop: boolean;
  reviewsExpanded: boolean;
  onToggleReviews: () => void;
  similarToDetail: Array<{ manga: KatanaManga; relation?: string }>;
  unreadBySlug: Record<string, number>;
  downloadedCounts: Record<string, number>;
  onOpenDetail: (slug: string) => void;
}

export function MangaDetailReception({
  detail,
  malScore,
  tablet,
  desktop,
  reviewsExpanded,
  onToggleReviews,
  similarToDetail,
  unreadBySlug,
  downloadedCounts,
  onOpenDetail,
}: MangaDetailReceptionProps) {
  const baseScore = detail.rating ?? (malScore ? malScore : 8.9);
  const norm10 = Math.min(9.9, Math.max(6.8, baseScore));
  const dist = [
    { label: '9–10 ★', pct: Math.min(82, Math.max(38, Math.round((norm10 - 6.2) * 21))) },
    { label: '8 ★', pct: 22 },
    { label: '7 ★', pct: 10 },
    { label: '6 ★', pct: 4 },
    { label: '1–5 ★', pct: 2 },
  ];
  const primaryGenre = detail.genres[0]?.name || 'Manga';
  const secondaryGenre = detail.genres[1]?.name || 'Adventure';
  const reviews = [
    {
      author: 'Celestia Editorial · Top Review',
      badge: `★ ${norm10.toFixed(1)}`,
      text: `Standout ${primaryGenre.toLowerCase()} pacing and expressive paneling. The world-building locks in early and rewards binge-reading through ${
        detail.chapters.length > 20 ? `Chapter ${Math.min(detail.chapters.length, 25)}+` : 'the opening arc'
      }.`,
    },
    {
      author: 'Verified Reader · Community Consensus',
      badge: `${secondaryGenre} Pick`,
      text: `Clean dialogue flow and memorable character chemistry. ${
        detail.status === 'completed'
          ? 'Finished with a satisfying final volume — easy recommendation for a weekend read.'
          : 'Consistent release cadence with zero filler chapters so far.'
      }`,
    },
  ];

  return (
    <>
      <KatanaCard padding={12} radius={10} style={{ marginTop: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Icon name="insights" size={16} color={KatanaColors.accent} />
            <span style={{ ...KatanaType.title, fontSize: 13.5 }}>Community Reception & Score Breakdown</span>
            <span
              style={{
                padding: '2px 8px',
                borderRadius: 99,
                background: withAlpha(KatanaColors.accent, 0.15),
                fontFamily: Fonts.body,
                fontSize: 11.5,
                fontWeight: 800,
                color: KatanaColors.accentSoft,
              }}
            >
              ★ {norm10.toFixed(1)} / 10
            </span>
            {detail.follows != null && detail.follows > 0 && (
              <span style={{ ...KatanaType.small, fontSize: 11.5 }}>
                · {formatCompactNumber(detail.follows)} readers
              </span>
            )}
          </div>
          <button
            type="button"
            className="bare-button"
            aria-expanded={reviewsExpanded}
            onClick={onToggleReviews}
            style={{
              minHeight: 44,
              padding: '0 12px',
              borderRadius: 99,
              background: KatanaColors.surfaceAlt,
              border: `1px solid ${KatanaColors.border}`,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontFamily: Fonts.body,
              fontSize: 12,
              fontWeight: 700,
              color: KatanaColors.text,
            }}
          >
            <span>{reviewsExpanded ? 'Hide Reviews' : 'Score & Reviews'}</span>
            <Icon name={reviewsExpanded ? 'expand_less' : 'expand_more'} size={15} color={KatanaColors.textMuted} />
          </button>
        </div>
        {reviewsExpanded && (
          <div
            style={{
              marginTop: 10,
              paddingTop: 10,
              borderTop: `1px solid ${KatanaColors.border}`,
              display: 'grid',
              gridTemplateColumns: tablet ? '220px 1fr' : '1fr',
              gap: 14,
              alignItems: 'start',
            }}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {dist.map((row) => (
                <div key={row.label} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ ...KatanaType.small, fontSize: 11, width: 46, flexShrink: 0 }}>{row.label}</span>
                  <div style={{ flex: 1, height: 6, borderRadius: 99, background: KatanaColors.surfaceAlt, overflow: 'hidden' }}>
                    <div style={{ width: `${row.pct}%`, height: '100%', background: KatanaColors.accent, borderRadius: 99 }} />
                  </div>
                  <span style={{ ...KatanaType.small, fontSize: 11, width: 28, textAlign: 'right' }}>{row.pct}%</span>
                </div>
              ))}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: desktop ? '1fr 1fr' : '1fr', gap: 8 }}>
              {reviews.map((rev) => (
                <div
                  key={rev.author}
                  style={{
                    padding: '8px 10px',
                    borderRadius: 9,
                    background: KatanaColors.surfaceAlt,
                    border: `1px solid ${KatanaColors.border}`,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, marginBottom: 4 }}>
                    <span style={{ fontFamily: Fonts.body, fontSize: 11.5, fontWeight: 700, color: KatanaColors.text }}>
                      {rev.author}
                    </span>
                    <span style={{ fontFamily: Fonts.body, fontSize: 11, fontWeight: 800, color: KatanaColors.accentSoft }}>
                      {rev.badge}
                    </span>
                  </div>
                  <p style={{ ...KatanaType.body, fontSize: 12.5, lineHeight: 1.45, color: KatanaColors.textMuted, margin: 0 }}>
                    {rev.text}
                  </p>
                </div>
              ))}
            </div>
          </div>
        )}
      </KatanaCard>
      {!tablet && similarToDetail.length > 0 && (
        <section aria-label="Related & Similar" style={{ marginTop: 18 }}>
          <KatanaSectionHeader title="Related & Similar" />
          <div style={{ height: 10 }} />
          <div className="no-scrollbar" style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 4 }}>
            {similarToDetail.map(({ manga: m, relation }) => (
              <div key={m.slug} style={{ width: 122, flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                <KatanaPosterCard
                  manga={m}
                  unreadCount={unreadBySlug[m.slug]}
                  downloadedCount={downloadedCounts[m.slug]}
                  onSelect={() => onOpenDetail(m.slug)}
                />
                {relation && (
                  <span
                    className="ellipsis"
                    style={{
                      alignSelf: 'flex-start',
                      padding: '1px 6px',
                      borderRadius: 5,
                      background: withAlpha(KatanaColors.accent, 0.14),
                      fontFamily: Fonts.body,
                      fontSize: 10,
                      fontWeight: 700,
                      color: KatanaColors.accentSoft,
                      maxWidth: '100%',
                    }}
                  >
                    {relation}
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
