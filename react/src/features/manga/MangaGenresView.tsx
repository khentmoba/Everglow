import { withAlpha } from '../../core/theme/colors';
import { Icon } from '../../shared/widgets/Icon';
import type { KatanaGenre } from './katanaService';
import { KatanaColors, KatanaFonts as Fonts, KatanaType } from './katanaTokens';
import { KatanaBreadcrumb, KatanaSectionHeader } from './MangaUi';

export interface MangaGenresViewProps {
  totalGenres: number;
  filteredGenres: KatanaGenre[];
  genreFilterText: string;
  tablet: boolean;
  desktop: boolean;
  onChangeFilterText: (text: string) => void;
  onSelectGenre: (g: KatanaGenre) => void;
  onHome: () => void;
}

export function MangaGenresView({
  totalGenres,
  filteredGenres,
  genreFilterText,
  tablet,
  desktop,
  onChangeFilterText,
  onSelectGenre,
  onHome,
}: MangaGenresViewProps) {
  return (
    <div>
      <KatanaBreadcrumb items={['Genres']} onHome={onHome} />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
        <KatanaSectionHeader title="Genres" trailing={<span style={KatanaType.small}>{totalGenres} genres</span>} />
        <div
          style={{
            width: tablet ? 240 : '100%',
            height: 40,
            padding: '0 2px',
            borderBottom: `1px solid ${withAlpha(KatanaColors.borderStrong, 0.85)}`,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <Icon name="search" size={16} color={KatanaColors.textLight} />
          <input
            value={genreFilterText}
            onChange={(e) => onChangeFilterText(e.target.value)}
            placeholder="Filter genres..."
            aria-label="Filter genres"
            style={{ flex: 1, background: 'transparent', border: 'none', outline: 'none', fontFamily: Fonts.body, fontSize: 13.5, color: KatanaColors.text }} // ci:outline-none - input sits in .katana-input-shell (:focus-within ring)
          />
        </div>
      </div>
      <div style={{ height: 12 }} />
      <div style={{ display: 'grid', gridTemplateColumns: desktop ? 'repeat(4, minmax(0, 1fr))' : tablet ? 'repeat(3, minmax(0, 1fr))' : 'repeat(2, minmax(0, 1fr))', columnGap: 20 }}>
        {filteredGenres.map((g) => (
          <button
            key={g.slug}
            type="button"
            className="bare-button"
            onClick={() => onSelectGenre(g)}
            style={{
              width: '100%',
              textAlign: 'left',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
              padding: '13px 0',
              borderBottom: `1px solid ${withAlpha(KatanaColors.border, 0.72)}`,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontFamily: Fonts.body, fontWeight: 600, color: KatanaColors.text, fontSize: 14.5, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {g.name}
              </span>
              {g.count > 0 && (
                <span className="katana-tabular" style={{ ...KatanaType.small, fontSize: 11.5, color: KatanaColors.textLight, flexShrink: 0 }}>
                  {g.count}
                </span>
              )}
            </div>
            {g.description && <div className="clamp-2" style={{ ...KatanaType.small, fontSize: 12, lineHeight: 1.4 }}>{g.description}</div>}
          </button>
        ))}
      </div>
    </div>
  );
}
