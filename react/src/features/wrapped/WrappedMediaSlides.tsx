// Movies/Shows/Anime and Soundtrack slides for Everglow 2026 Wrapped.
import { useState } from 'react';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, insetBorder, linear } from '../../core/theme/paint';
import { Fonts } from '../../core/theme/typography';
import { Icon } from '../../shared/widgets/Icon';
import type { Wrapped2026Data } from './wrappedMetrics';
import {
  Beat,
  CountUp,
  Eyebrow,
  fmtNum,
  GlassPanel,
  MusicEqualizer,
  PosterImg,
  SpinningVinyl,
  StatPill,
  TagChips,
} from './wrappedUi';

export function CinemaSlide({ data }: { data: Wrapped2026Data }) {
  const topRated = data.cinema.topRated[0];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 13, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <Eyebrow accent={AppColors.auroraGold}>
          <Icon name="local_movies" size={13} color={AppColors.auroraGold} />
          Movies, Shows &amp; Anime
        </Eyebrow>
      </Beat>

      <Beat delay={110}>
        <div>
          <div
            style={{
              fontFamily: Fonts.display,
              fontSize: 56,
              fontWeight: 700,
              lineHeight: 0.94,
              color: AppColors.petalWhite,
              textShadow: `0 0 24px ${withAlpha(AppColors.auroraGold, 0.26)}`,
            }}
          >
            <CountUp value={data.cinema.totalTitles} duration={850} />
            <span style={{ fontSize: 24, fontWeight: 600, color: AppColors.blushGold, marginLeft: 9 }}>titles watched</span>
          </div>
          <div style={{ fontFamily: Fonts.body, fontSize: 13, color: Derived.textMedium, marginTop: 4 }}>
            {data.cinema.estimatedHours > 0
              ? `About ${fmtNum(data.cinema.estimatedHours)} cozy hours on screen in 2026.`
              : 'Every movie night and binge session in 2026.'}
          </div>
        </div>
      </Beat>

      <Beat delay={190}>
        <div style={{ display: 'flex', gap: 8 }}>
          <StatPill label="Movies" numericValue={data.cinema.moviesCount} accent={AppColors.auroraGold} delay={250} />
          <StatPill label="Series" numericValue={data.cinema.seriesCount} accent={AppColors.auroraRose} delay={310} />
          <StatPill label="Anime" numericValue={data.cinema.animeCount} accent={AppColors.auroraLilac} delay={370} />
        </div>
      </Beat>

      {data.cinema.featured.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10, padding: '4px 2px' }}>
          {data.cinema.featured.slice(0, 3).map((item, idx) => (
            <Beat
              key={item.key}
              delay={260 + idx * 105}
              variant={idx === 0 ? 'tilt-l' : idx === 2 ? 'tilt-r' : 'pop'}
              style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}
            >
              <div
                style={{
                  position: 'relative',
                  borderRadius: AppRadius.md,
                  overflow: 'hidden',
                  boxShadow: `0 12px 24px ${withAlpha(AppColors.deepBlack, 0.55)}`,
                  ...insetBorder(withAlpha(item.shared ? AppColors.auroraRose : AppColors.blushGold, 0.42), 1),
                }}
              >
                <PosterImg src={item.posterUrl} alt={item.title} fallbackIcon={item.kind === 'anime' ? 'auto_awesome' : 'movie'} />
                <div className="wrapped-shimmer-sheen" aria-hidden />
                {item.shared && (
                  <span
                    style={{
                      position: 'absolute',
                      top: 6,
                      left: 6,
                      padding: '2px 7px',
                      borderRadius: AppRadius.full,
                      background: linear([AppColors.deepRose, AppColors.auroraRose]),
                      fontFamily: Fonts.body,
                      fontSize: 9.5,
                      fontWeight: 700,
                      color: AppColors.petalWhite,
                      boxShadow: `0 4px 12px ${withAlpha(AppColors.deepRose, 0.5)}`,
                    }}
                  >
                    ♥ Both
                  </span>
                )}
              </div>
              <div
                style={{
                  fontFamily: Fonts.body,
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: AppColors.petalWhite,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  textAlign: 'center',
                }}
              >
                {item.title}
              </div>
            </Beat>
          ))}
        </div>
      )}

      {topRated && (
        <Beat delay={440} variant="pop">
          <GlassPanel accent={AppColors.auroraGold} shimmer style={{ padding: '10px 14px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                <Icon name="emoji_events" size={20} color={AppColors.auroraGold} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontFamily: Fonts.body, fontSize: 10, fontWeight: 700, letterSpacing: 0.9, textTransform: 'uppercase', color: AppColors.auroraGold }}>
                    Top rated of 2026
                  </div>
                  <div
                    style={{
                      fontFamily: Fonts.body,
                      fontSize: 13.5,
                      fontWeight: 700,
                      color: AppColors.petalWhite,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {topRated.title}
                  </div>
                </div>
              </div>
              <span
                style={{
                  padding: '4px 10px',
                  borderRadius: AppRadius.full,
                  background: withAlpha(AppColors.auroraGold, 0.18),
                  ...insetBorder(withAlpha(AppColors.auroraGold, 0.45), 1),
                  fontFamily: Fonts.body,
                  fontSize: 12,
                  fontWeight: 700,
                  color: AppColors.auroraGold,
                  flexShrink: 0,
                }}
              >
                ★ {topRated.rating.toFixed(1)}
              </span>
            </div>
          </GlassPanel>
        </Beat>
      )}

      {data.cinema.topGenres.length > 0 && (
        <Beat delay={520}>
          <TagChips items={data.cinema.topGenres} accent={AppColors.auroraGold} />
        </Beat>
      )}
    </div>
  );
}

export function MusicSlide({ data }: { data: Wrapped2026Data }) {
  const defaultSide: 'clair' | 'khent' = data.music.clairTopTracks.length > 0 ? 'clair' : 'khent';
  const [side, setSide] = useState<'clair' | 'khent'>(defaultSide);

  const totalPlays = data.music.khentTotalPlays + data.music.clairTotalPlays;
  const activeTracks = (side === 'clair' ? data.music.clairTopTracks : data.music.khentTopTracks).slice(0, 3);
  const maxTrackPlays = Math.max(1, ...activeTracks.map((t) => t.playCount));
  const sideHue = side === 'clair' ? AppColors.auroraRose : AppColors.auroraGold;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <Eyebrow accent={AppColors.auroraTeal}>
            <Icon name="music_note" size={13} color={AppColors.auroraTeal} />
            Soundtrack · {data.music.periodLabel}
          </Eyebrow>
          <MusicEqualizer accent={AppColors.auroraTeal} />
        </div>
      </Beat>

      <Beat delay={110}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <SpinningVinyl accent={AppColors.auroraTeal} />
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontFamily: Fonts.display,
                fontSize: 50,
                fontWeight: 700,
                lineHeight: 0.94,
                color: AppColors.petalWhite,
                textShadow: `0 0 24px ${withAlpha(AppColors.auroraTeal, 0.28)}`,
              }}
            >
              {totalPlays > 0 ? <CountUp value={totalPlays} duration={1100} /> : 'On Repeat'}
            </div>
            <div style={{ fontFamily: Fonts.display, fontSize: 20, fontWeight: 600, color: AppColors.auroraTeal, marginTop: 2 }}>
              {totalPlays > 0 ? 'songs across both playlists' : 'the songs that scored our 2026'}
            </div>
          </div>
        </div>
      </Beat>

      {data.music.sharedArtists.length > 0 && (
        <Beat delay={210}>
          <GlassPanel accent={AppColors.auroraTeal} shimmer style={{ padding: '10px 13px' }}>
            <div
              style={{
                fontFamily: Fonts.body,
                fontSize: 10.5,
                fontWeight: 700,
                letterSpacing: 0.9,
                textTransform: 'uppercase',
                color: AppColors.auroraTeal,
                marginBottom: 7,
              }}
            >
              Artists you both played
            </div>
            <TagChips items={data.music.sharedArtists} accent={AppColors.auroraTeal} />
          </GlassPanel>
        </Beat>
      )}

      {/* Interactive Khent / Clair Top 3 Chart */}
      <Beat delay={300}>
        <GlassPanel accent={sideHue} style={{ padding: '12px 14px' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 10 }}>
            <div style={{ fontFamily: Fonts.body, fontSize: 10.5, fontWeight: 700, letterSpacing: 0.9, textTransform: 'uppercase', color: sideHue }}>
              {side === 'clair' ? "Clair's Top Tracks" : "Khent's Top Tracks"}
            </div>
            <div
              style={{
                display: 'inline-flex',
                gap: 4,
                padding: 3,
                borderRadius: AppRadius.full,
                background: withAlpha(AppColors.inkDeep, 0.7),
                ...insetBorder(withAlpha(AppColors.moonlight, 0.14), 1),
              }}
            >
              {(['clair', 'khent'] as const).map((tab) => {
                const active = side === tab;
                const tabColor = tab === 'clair' ? AppColors.auroraRose : AppColors.auroraGold;
                return (
                  <button
                    key={tab}
                    type="button"
                    className="bare-button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSide(tab);
                    }}
                    style={{
                      padding: '4px 10px',
                      borderRadius: AppRadius.full,
                      background: active ? withAlpha(tabColor, 0.25) : AppColors.transparent,
                      fontFamily: Fonts.body,
                      fontSize: 11,
                      fontWeight: 700,
                      color: active ? AppColors.petalWhite : Derived.textMuted,
                      cursor: 'pointer',
                    }}
                  >
                    {tab === 'clair' ? 'Clair' : 'Khent'}
                  </button>
                );
              })}
            </div>
          </div>

          {activeTracks.length > 0 ? (
            <div key={side} style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {activeTracks.map((t, idx) => {
                const widthPct = Math.max(18, Math.round((t.playCount / maxTrackPlays) * 100));
                return (
                  <div key={`${t.trackName}-${idx}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 7, minWidth: 0 }}>
                        <span style={{ fontFamily: Fonts.display, fontSize: 17, fontWeight: 700, color: sideHue }}>
                          #{idx + 1}
                        </span>
                        <span
                          style={{
                            fontFamily: Fonts.body,
                            fontSize: 13,
                            fontWeight: 700,
                            color: AppColors.petalWhite,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {t.trackName}
                        </span>
                        <span
                          style={{
                            fontFamily: Fonts.body,
                            fontSize: 11,
                            color: Derived.textMuted,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          · {t.artistName}
                        </span>
                      </div>
                      {t.playCount > 0 && (
                        <span style={{ fontFamily: Fonts.body, fontSize: 11, fontWeight: 600, color: sideHue, flexShrink: 0 }}>
                          {fmtNum(t.playCount)}
                        </span>
                      )}
                    </div>
                    <div
                      style={{
                        height: 5,
                        borderRadius: AppRadius.full,
                        background: withAlpha(AppColors.moonlight, 0.1),
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        className="wrapped-bar-grow"
                        style={{
                          width: `${widthPct}%`,
                          height: '100%',
                          animationDelay: `${160 + idx * 90}ms`,
                          background: linear([sideHue, AppColors.auroraTeal]),
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div style={{ fontFamily: Fonts.body, fontSize: 12.5, color: Derived.textMuted }}>No top tracks yet</div>
          )}
        </GlassPanel>
      </Beat>

      {data.music.sharedTracks.length > 0 && (
        <Beat delay={460} variant="pop">
          <div style={{ fontFamily: Fonts.script, fontSize: 22, color: AppColors.blushGold, textAlign: 'center' }}>
            Shared anthem: “{data.music.sharedTracks[0].trackName}”
          </div>
        </Beat>
      )}
    </div>
  );
}

export function GallerySlide({ data }: { data: Wrapped2026Data }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <Eyebrow accent={AppColors.roseQuartz}>
          <Icon name="photo_library" size={13} color={AppColors.roseQuartz} />
          Our Gallery
        </Eyebrow>
      </Beat>

      <Beat delay={120}>
        <div
          style={{
            fontFamily: Fonts.display,
            fontSize: 56,
            fontWeight: 700,
            lineHeight: 0.94,
            color: AppColors.petalWhite,
            textShadow: `0 0 24px ${withAlpha(AppColors.auroraRose, 0.25)}`,
          }}
        >
          <CountUp value={data.gallery.totalPhotos} duration={900} />
          <span style={{ fontSize: 25, fontWeight: 600, color: AppColors.roseQuartz, marginLeft: 9 }}>
            {data.gallery.totalPhotos === 1 ? 'frame kept' : 'frames kept'}
          </span>
        </div>
      </Beat>

      {data.gallery.collage.length > 0 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: data.gallery.collage.length === 1 ? '1fr' : 'repeat(2, minmax(0, 1fr))',
            gap: 11,
            padding: '4px 4px',
          }}
        >
          {data.gallery.collage.slice(0, 4).map((photo, idx) => (
            <Beat key={photo.id} delay={200 + idx * 105} variant={idx % 2 === 0 ? 'tilt-l' : 'tilt-r'}>
              <div
                style={{
                  position: 'relative',
                  padding: '6px 6px 22px',
                  borderRadius: AppRadius.md,
                  background: linear([withAlpha(AppColors.moonlight, 0.14), withAlpha(AppColors.velvet, 0.85)], {
                    begin: Align.topCenter,
                    end: Align.bottomCenter,
                  }),
                  ...insetBorder(withAlpha(AppColors.roseQuartz, 0.35), 1),
                  boxShadow: `0 12px 24px ${withAlpha(AppColors.deepBlack, 0.5)}`,
                }}
              >
                <PosterImg src={photo.url} alt={photo.caption || 'Memory photo'} aspect="4 / 3" fallbackIcon="photo" />
                <div
                  style={{
                    position: 'absolute',
                    left: 8,
                    right: 8,
                    bottom: 4,
                    fontFamily: Fonts.hand,
                    fontSize: 13.5,
                    color: AppColors.petalWhite,
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    textAlign: 'center',
                  }}
                >
                  {photo.dateLabel}
                  {photo.caption ? ` · ${photo.caption}` : ''}
                </div>
              </div>
            </Beat>
          ))}
        </div>
      )}

      {(data.gallery.topLocations.length > 0 || data.gallery.topTags.length > 0) && (
        <Beat delay={520}>
          <TagChips
            items={data.gallery.topLocations.length > 0 ? data.gallery.topLocations : data.gallery.topTags}
            accent={AppColors.roseQuartz}
          />
        </Beat>
      )}
    </div>
  );
}

export function ReadingSlide({ data }: { data: Wrapped2026Data }) {
  const totalStories = data.reading.booksCount + data.reading.mangaCount + data.reading.novelsCount;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 15, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <Eyebrow accent={AppColors.auroraLilac}>
          <Icon name="menu_book" size={13} color={AppColors.auroraLilac} />
          {data.reading.novelsCount > 0 ? 'Books, Manga & Novels' : 'Books & Manga'}
        </Eyebrow>
      </Beat>

      <Beat delay={120}>
        <div>
          <div
            style={{
              fontFamily: Fonts.display,
              fontSize: 56,
              fontWeight: 700,
              lineHeight: 0.94,
              color: AppColors.petalWhite,
              textShadow: `0 0 24px ${withAlpha(AppColors.auroraLilac, 0.28)}`,
            }}
          >
            <CountUp value={totalStories} duration={850} />
            <span style={{ fontSize: 24, fontWeight: 600, color: AppColors.auroraLilac, marginLeft: 9 }}>stories opened</span>
          </div>
          {data.reading.chaptersRead > 0 && (
            <div style={{ fontFamily: Fonts.body, fontSize: 13.5, color: Derived.textMedium, marginTop: 4 }}>
              {fmtNum(data.reading.chaptersRead)} chapters flipped through in 2026.
            </div>
          )}
        </div>
      </Beat>

      <Beat delay={220}>
        <div style={{ display: 'flex', gap: 10 }}>
          <StatPill label="Books" numericValue={data.reading.booksCount} accent={AppColors.blushGold} delay={280} />
          <StatPill label="Manga" numericValue={data.reading.mangaCount} accent={AppColors.auroraLilac} delay={340} />
          {data.reading.novelsCount > 0 ? (
            <StatPill label="Novels" numericValue={data.reading.novelsCount} accent={AppColors.auroraTeal} delay={400} />
          ) : (
            <StatPill label="Chapters read" numericValue={data.reading.chaptersRead} accent={AppColors.roseQuartz} delay={400} />
          )}
        </div>
      </Beat>

      {data.reading.featured.length > 0 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${Math.min(3, data.reading.featured.length)}, minmax(0, 1fr))`,
            gap: 10,
            padding: '4px 2px',
          }}
        >
          {data.reading.featured.slice(0, 3).map((item, idx) => (
            <Beat
              key={`${item.kind}-${item.title}`}
              delay={300 + idx * 105}
              variant={idx === 0 ? 'tilt-l' : idx === 2 ? 'tilt-r' : 'pop'}
              style={{ display: 'flex', flexDirection: 'column', gap: 5, minWidth: 0 }}
            >
              <div style={{ position: 'relative', borderRadius: AppRadius.md, overflow: 'hidden' }}>
                <PosterImg src={item.coverUrl} alt={item.title} fallbackIcon="menu_book" />
                <div className="wrapped-shimmer-sheen" aria-hidden />
              </div>
              <div
                style={{
                  fontFamily: Fonts.body,
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: AppColors.petalWhite,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                  textAlign: 'center',
                }}
              >
                {item.title}
              </div>
            </Beat>
          ))}
        </div>
      )}
    </div>
  );
}
