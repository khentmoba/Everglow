import { withAlpha } from '../../core/theme/colors';
import { lineHeight } from '../../core/theme/paint';
import { AppTypography } from '../../core/theme/typography';
import { journalAuthorHue, journalAuthorInitial } from './journalUi';

export function AuthorDot({ author, size = 26 }: { author: string; size?: number }) {
  const hue = journalAuthorHue(author);
  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: '50%',
        background: withAlpha(hue, 0.16),
        border: `1px solid ${withAlpha(hue, 0.45)}`,
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <span style={{ ...AppTypography.outfitBold, fontSize: size * 0.42, lineHeight: lineHeight(size * 0.42), color: hue }}>
        {journalAuthorInitial(author)}
      </span>
    </div>
  );
}
