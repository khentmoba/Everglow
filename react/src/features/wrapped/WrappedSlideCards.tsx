// Story slides (gallery, words, reading, heartbeats, adventures, motchi, persona, finale) + slide dispatcher.
import { useState } from 'react';
import { AppColors, Derived, withAlpha } from '../../core/theme/colors';
import { AppRadius } from '../../core/theme/layout';
import { Align, insetBorder, linear } from '../../core/theme/paint';
import { AppTypography, Fonts } from '../../core/theme/typography';
import { Confetti } from '../../shared/widgets/Confetti';
import { Icon } from '../../shared/widgets/Icon';
import { showSnackBar } from '../../shared/widgets/SnackBar';
import type { Wrapped2026Data, WrappedSlideId } from './wrappedMetrics';
import { saveWrappedKeepsake } from './wrappedPoster';
import { ChatSlide, CoverSlide, TimeSlide } from './WrappedCoreSlides';
import { CapsuleSlide, TogetherSlide } from './WrappedExtraSlides';
import { CinemaSlide, GallerySlide, MusicSlide, ReadingSlide } from './WrappedMediaSlides';
import { Beat, CountUp, Eyebrow, fmtNum, GlassPanel, MotchiCameo, SLIDE_THEMES, StatPill, TagChips } from './wrappedUi';

export { SLIDE_THEMES };

function WordsSlide({ data }: { data: Wrapped2026Data }) {
  const headlineNum = data.words.journalWords > 0 ? data.words.journalWords : data.words.starCount + data.words.letterCount;
  const headlineUnit = data.words.journalWords > 0 ? 'words' : 'notes';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 15, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <Eyebrow accent={AppColors.auroraGold}>
          <Icon name="auto_stories" size={13} color={AppColors.auroraGold} />
          Words We Kept
        </Eyebrow>
      </Beat>

      <Beat delay={120}>
        <div>
          <div
            style={{
              fontFamily: Fonts.display,
              fontSize: 54,
              fontWeight: 700,
              lineHeight: 0.96,
              color: AppColors.petalWhite,
              textShadow: `0 0 24px ${withAlpha(AppColors.auroraGold, 0.25)}`,
            }}
          >
            <CountUp value={headlineNum} duration={950} />
            <span style={{ fontSize: 28, fontWeight: 600, color: AppColors.blushGold, marginLeft: 9 }}>{headlineUnit}</span>
          </div>
          <div style={{ fontFamily: Fonts.display, fontSize: 22, fontWeight: 600, color: AppColors.roseQuartz, marginTop: 4 }}>
            across journals, letters &amp; starlight
          </div>
        </div>
      </Beat>

      <Beat delay={230}>
        <div style={{ display: 'flex', gap: 9 }}>
          <StatPill label="Journal entries" numericValue={data.words.journalCount} accent={AppColors.auroraGold} delay={280} />
          <StatPill label="Letterbox" numericValue={data.words.letterCount} accent={AppColors.roseQuartz} delay={340} />
          <StatPill label="Starlight jar" numericValue={data.words.starCount} accent={AppColors.auroraLilac} delay={400} />
        </div>
      </Beat>

      {data.words.featuredQuote && (
        <Beat delay={360} variant="pop">
          <GlassPanel accent={AppColors.blushGold} shimmer style={{ padding: '18px 18px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
              <span className="wrapped-sparkle" style={{ color: AppColors.auroraGold, fontSize: 15 }} aria-hidden>
                ✦
              </span>
              <span style={{ fontFamily: Fonts.body, fontSize: 10.5, fontWeight: 700, letterSpacing: 1.1, textTransform: 'uppercase', color: AppColors.blushGold }}>
                A note worth keeping
              </span>
            </div>
            <div style={{ fontFamily: Fonts.hand, fontSize: 23, lineHeight: 1.35, color: AppColors.petalWhite }}>
              “{data.words.featuredQuote.text}”
            </div>
            <div
              style={{
                fontFamily: Fonts.body,
                fontSize: 11.5,
                fontWeight: 600,
                color: AppColors.blushGold,
                marginTop: 10,
                textAlign: 'right',
              }}
            >
              — {data.words.featuredQuote.authorLabel}
            </div>
          </GlassPanel>
        </Beat>
      )}
    </div>
  );
}

function HeartbeatsSlide({ data }: { data: Wrapped2026Data }) {
  const headlineNum = data.heartbeats.moodCount > 0 ? data.heartbeats.moodCount : data.heartbeats.gardenInteractions;
  const headlineUnit = data.heartbeats.moodCount > 0 ? 'check-ins' : 'blooms';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 15, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <Eyebrow accent={AppColors.auroraRose}>
          <Icon name="favorite_border" size={13} color={AppColors.auroraRose} />
          Heartbeats &amp; Daily Bloom
        </Eyebrow>
      </Beat>

      <Beat delay={120}>
        <div>
          <div
            style={{
              fontFamily: Fonts.display,
              fontSize: 56,
              fontWeight: 700,
              lineHeight: 0.95,
              color: AppColors.petalWhite,
              textShadow: `0 0 26px ${withAlpha(AppColors.deepRose, 0.35)}`,
            }}
          >
            <CountUp value={headlineNum} duration={900} />
            <span style={{ fontSize: 25, fontWeight: 600, color: AppColors.roseQuartz, marginLeft: 9 }}>{headlineUnit}</span>
          </div>
          <div style={{ fontFamily: Fonts.body, fontSize: 13.5, color: Derived.textMedium, marginTop: 4 }}>
            {data.heartbeats.averageWarmth > 0
              ? `Average mood warmth: ${data.heartbeats.averageWarmth.toFixed(1)} / 5.0 across 2026.`
              : 'Showing up for each other, day after day.'}
          </div>
        </div>
      </Beat>

      <Beat delay={240}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 11 }}>
          {[
            { emoji: data.heartbeats.khentTopEmoji, label: "Khent's top mood", hue: AppColors.auroraGold },
            { emoji: data.heartbeats.clairTopEmoji, label: "Clair's top mood", hue: AppColors.auroraRose },
          ].map((item) => (
            <GlassPanel key={item.label} accent={item.hue} style={{ textAlign: 'center', padding: '16px 12px' }}>
              <div style={{ position: 'relative', width: 58, height: 58, margin: '0 auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <div
                  className="wrapped-heart-ring"
                  aria-hidden
                  style={{
                    position: 'absolute',
                    inset: 0,
                    borderRadius: '50%',
                    background: withAlpha(item.hue, 0.22),
                    border: `1px solid ${withAlpha(item.hue, 0.45)}`,
                  }}
                />
                <span style={{ position: 'relative', fontSize: 34, lineHeight: 1 }}>{item.emoji}</span>
              </div>
              <div style={{ fontFamily: Fonts.body, fontSize: 12, fontWeight: 700, color: item.hue, marginTop: 9 }}>
                {item.label}
              </div>
            </GlassPanel>
          ))}
        </div>
      </Beat>

      <Beat delay={380}>
        <div style={{ display: 'flex', gap: 9 }}>
          <StatPill label="Care moments" numericValue={data.heartbeats.comfortsAnswered} accent={AppColors.auroraRose} delay={420} />
          <StatPill label="Garden streak" numericValue={data.heartbeats.gardenBestStreak} suffix="d" accent={AppColors.auroraTeal} delay={480} />
          <StatPill label="Waterings" numericValue={data.heartbeats.gardenInteractions} accent={AppColors.blushGold} delay={540} />
        </div>
      </Beat>
    </div>
  );
}

function AdventuresSlide({ data }: { data: Wrapped2026Data }) {
  const headlineNum = data.adventures.bucketCompletedCount > 0 ? data.adventures.bucketCompletedCount : data.adventures.tripCount;
  const headlineUnit = data.adventures.bucketCompletedCount > 0 ? 'dreams checked off' : 'trips planned';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 15, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <Eyebrow accent={AppColors.auroraTeal}>
          <Icon name="explore" size={13} color={AppColors.auroraTeal} />
          Places &amp; Bucket List
        </Eyebrow>
      </Beat>

      <Beat delay={120}>
        <div>
          <div
            style={{
              fontFamily: Fonts.display,
              fontSize: 54,
              fontWeight: 700,
              lineHeight: 0.95,
              color: AppColors.petalWhite,
              textShadow: `0 0 24px ${withAlpha(AppColors.auroraTeal, 0.28)}`,
            }}
          >
            <CountUp value={headlineNum} duration={850} />
            <span style={{ fontSize: 25, fontWeight: 600, color: AppColors.auroraTeal, marginLeft: 9 }}>{headlineUnit}</span>
          </div>
          <div style={{ fontFamily: Fonts.body, fontSize: 13.5, color: Derived.textMedium, marginTop: 4 }}>
            {fmtNum(data.adventures.tripCount)} trips · {fmtNum(data.adventures.bucketTotalCount)} wishes added in 2026
          </div>
        </div>
      </Beat>

      {data.adventures.destinations.length > 0 && (
        <Beat delay={240}>
          <GlassPanel accent={AppColors.auroraTeal}>
            <div style={{ fontFamily: Fonts.body, fontSize: 11, fontWeight: 700, letterSpacing: 0.9, textTransform: 'uppercase', color: AppColors.auroraTeal, marginBottom: 8 }}>
              Destinations
            </div>
            <TagChips items={data.adventures.destinations} accent={AppColors.auroraTeal} />
          </GlassPanel>
        </Beat>
      )}

      {data.adventures.completedHighlights.length > 0 && (
        <Beat delay={360}>
          <GlassPanel accent={AppColors.blushGold} shimmer>
            <div style={{ fontFamily: Fonts.body, fontSize: 11, fontWeight: 700, letterSpacing: 0.9, textTransform: 'uppercase', color: AppColors.blushGold, marginBottom: 9 }}>
              Crossed off together
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
              {data.adventures.completedHighlights.map((item, idx) => (
                <div
                  key={item}
                  className="wrapped-beat-pop"
                  style={{ animationDelay: `${430 + idx * 100}ms`, display: 'flex', alignItems: 'center', gap: 9 }}
                >
                  <Icon name="check_circle" size={17} color={AppColors.auroraTeal} />
                  <span style={{ fontFamily: Fonts.body, fontSize: 13.5, fontWeight: 500, color: AppColors.petalWhite }}>{item}</span>
                </div>
              ))}
            </div>
          </GlassPanel>
        </Beat>
      )}
    </div>
  );
}

function MotchiSlide({ data }: { data: Wrapped2026Data }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 15, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <Eyebrow accent={AppColors.softLavender}>
          <Icon name="pets" size={13} color={AppColors.softLavender} />
          Motchi&apos;s 2026 Notebook
        </Eyebrow>
      </Beat>

      <Beat delay={130} variant="pop">
        <div style={{ display: 'flex', alignItems: 'center', gap: 15 }}>
          <div style={{ position: 'relative', width: 68, height: 68, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div
              className="wrapped-heart-ring"
              aria-hidden
              style={{
                position: 'absolute',
                inset: -2,
                borderRadius: '50%',
                border: `1.5px solid ${withAlpha(AppColors.softLavender, 0.55)}`,
              }}
            />
            <img
              src="/images/motchi_avatar.webp"
              alt="Motchi"
              decoding="async"
              className="wrapped-motchi-bob"
              style={{
                width: 64,
                height: 64,
                borderRadius: '50%',
                objectFit: 'cover',
                border: `2px solid ${withAlpha(AppColors.softLavender, 0.78)}`,
                boxShadow: `0 0 22px ${withAlpha(AppColors.auroraLilac, 0.35)}`,
              }}
            />
          </div>
          <div>
            <div style={{ fontFamily: Fonts.display, fontSize: 48, fontWeight: 700, lineHeight: 0.94, color: AppColors.petalWhite }}>
              <CountUp value={data.motchi.factsCount} duration={900} />
            </div>
            <div style={{ fontFamily: Fonts.body, fontSize: 13, color: AppColors.softLavender, marginTop: 3 }}>
              little things Motchi remembered about you two
            </div>
          </div>
        </div>
      </Beat>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {data.motchi.highlights.map((fact, idx) => (
          <Beat key={`${idx}-${fact.slice(0, 20)}`} delay={260 + idx * 120} variant="up">
            <GlassPanel accent={AppColors.softLavender} style={{ padding: '12px 15px' }}>
              <div style={{ fontFamily: Fonts.body, fontSize: 13.5, lineHeight: 1.45, color: AppColors.petalWhite }}>
                “{fact}”
              </div>
            </GlassPanel>
          </Beat>
        ))}
      </div>
    </div>
  );
}

function PersonaSlide({ data }: { data: Wrapped2026Data }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 15, justifyContent: 'center', flex: 1 }}>
      <Beat delay={40}>
        <Eyebrow accent={AppColors.auroraRose}>
          <Icon name="auto_awesome" size={13} color={AppColors.auroraGold} />
          Your 2026 Archetype
        </Eyebrow>
      </Beat>

      <Beat delay={140} variant="pop">
        <GlassPanel
          accent={AppColors.blushGold}
          shimmer
          style={{
            padding: '22px 18px',
            textAlign: 'center',
            background: linear(
              [withAlpha(AppColors.deepRose, 0.34), withAlpha(AppColors.plum, 0.8), withAlpha(AppColors.inkDeep, 0.92)],
              { begin: Align.topLeft, end: Align.bottomRight },
            ),
          }}
        >
          <div style={{ position: 'relative', width: 84, height: 84, margin: '0 auto 14px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <div
              className="wrapped-spin-slow"
              aria-hidden
              style={{
                position: 'absolute',
                inset: 0,
                borderRadius: '50%',
                border: `1.5px dashed ${withAlpha(AppColors.auroraGold, 0.65)}`,
              }}
            >
              <span
                style={{
                  position: 'absolute',
                  top: -4,
                  left: '50%',
                  width: 8,
                  height: 8,
                  marginLeft: -4,
                  borderRadius: '50%',
                  background: AppColors.auroraGold,
                  boxShadow: `0 0 12px ${AppColors.auroraGold}`,
                }}
              />
            </div>
            <div
              style={{
                width: 64,
                height: 64,
                borderRadius: '50%',
                background: linear([withAlpha(AppColors.auroraRose, 0.35), withAlpha(AppColors.auroraGold, 0.22)]),
                ...insetBorder(withAlpha(AppColors.blushGold, 0.6), 1.4),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: `0 0 24px ${withAlpha(AppColors.deepRose, 0.45)}`,
              }}
            >
              <Icon name={data.persona.badgeIcon} size={30} color={AppColors.blushGold} />
            </div>
          </div>

          <div
            style={{
              fontFamily: Fonts.body,
              fontSize: 10.5,
              fontWeight: 700,
              letterSpacing: 2,
              textTransform: 'uppercase',
              color: AppColors.blushGold,
            }}
          >
            ✦ Khent &amp; Clair are ✦
          </div>
          <div
            className="wrapped-text-glow"
            data-text={data.persona.title}
            style={{
              fontFamily: Fonts.display,
              fontSize: 38,
              fontWeight: 700,
              lineHeight: 1.04,
              marginTop: 6,
              backgroundImage: `linear-gradient(90deg, ${AppColors.petalWhite}, ${AppColors.auroraGold}, ${AppColors.roseQuartz}, ${AppColors.petalWhite})`,
            }}
          >
            {data.persona.title}
          </div>
          <p style={{ fontFamily: Fonts.body, fontSize: 13.5, lineHeight: 1.5, color: Derived.textMedium, margin: '10px 0 14px' }}>
            {data.persona.subtitle}
          </p>
          <div style={{ display: 'flex', justifyContent: 'center' }}>
            <TagChips items={data.persona.traits} accent={AppColors.auroraGold} />
          </div>
        </GlassPanel>
      </Beat>

      <Beat delay={420} variant="pop">
        <MotchiCameo accent={AppColors.auroraRose} line={data.persona.motchiNote} />
      </Beat>
    </div>
  );
}

function FinaleSlide({
  data,
  onReplay,
  onDone,
  onOpenCapsule,
}: {
  data: Wrapped2026Data;
  onReplay: () => void;
  onDone: () => void;
  onOpenCapsule: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const totalPlays = data.music.khentTotalPlays + data.music.clairTotalPlays;

  const handleSave = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (saving) return;
    setSaving(true);
    try {
      const outcome = await saveWrappedKeepsake(data);
      if (outcome === 'downloaded') showSnackBar('Saved your 2026 Wrapped keepsake poster!');
      else if (outcome === 'failed') showSnackBar('Could not save keepsake right now.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 12, justifyContent: 'center', flex: 1 }}>
      <Confetti
        colors={[AppColors.auroraRose, AppColors.auroraGold, AppColors.roseQuartz, AppColors.auroraLilac, AppColors.auroraTeal]}
        particles={12}
        frequency={0.032}
        duration={3200}
      />

      <Beat delay={50} variant="pop">
        <div style={{ textAlign: 'center' }}>
          <div style={{ fontFamily: Fonts.body, fontSize: 11, fontWeight: 700, letterSpacing: 2.2, textTransform: 'uppercase', color: AppColors.blushGold }}>
            ✦ Everglow 2026 Keepsake ✦
          </div>
          <h2 style={{ ...AppTypography.cormorantBoldWhite, margin: '5px 0 2px', fontSize: 38, lineHeight: 1.02 }}>
            Here&apos;s to 2027,
            <br />
            <span
              className="wrapped-text-glow"
              data-text="Khent & Clair"
              style={{
                backgroundImage: `linear-gradient(90deg, ${AppColors.roseQuartz}, ${AppColors.auroraGold}, ${AppColors.auroraRose}, ${AppColors.roseQuartz})`,
              }}
            >
              Khent &amp; Clair
            </span>
          </h2>
          <div style={{ fontFamily: Fonts.body, fontSize: 11.5, color: Derived.textMuted, marginTop: 3 }}>
            Started {data.time.anniversaryLabel} · Official {data.time.officialLabel}
          </div>
        </div>
      </Beat>

      <Beat delay={170} variant="pop">
        <GlassPanel accent={AppColors.blushGold} shimmer style={{ padding: '14px 13px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 9 }}>
            <StatPill label="Days since Feb 14" numericValue={data.time.daysTogether} accent={AppColors.blushGold} delay={220} />
            <StatPill label="Days official" numericValue={data.time.daysOfficial} accent={AppColors.auroraRose} delay={280} />
            <StatPill
              label={data.chat.sourcesLabel === 'Sanctuary' ? 'Sanctuary chats' : 'Total messages'}
              numericValue={data.chat.totalMessages}
              suffix={data.chat.capped ? '+' : ''}
              accent={AppColors.roseQuartz}
              delay={340}
            />
            <StatPill label="Movies & shows" numericValue={data.cinema.totalTitles} accent={AppColors.auroraGold} delay={400} />
            <StatPill
              label={totalPlays > 0 ? 'Songs played' : 'Milestones'}
              numericValue={totalPlays > 0 ? totalPlays : data.time.milestoneCount}
              accent={AppColors.auroraTeal}
              delay={460}
            />
            <StatPill
              label="Photos & notes"
              numericValue={data.gallery.totalPhotos + data.words.journalCount + data.words.letterCount + data.words.starCount}
              accent={AppColors.auroraLilac}
              delay={520}
            />
          </div>
        </GlassPanel>
      </Beat>

      <Beat delay={320}>
        <MotchiCameo
          accent={AppColors.blushGold}
          line="Year one is officially in the scrapbook. Save your poster card before heading into 2027!"
        />
      </Beat>

      <Beat delay={420}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button
            type="button"
            className="bare-button"
            disabled={saving}
            onClick={handleSave}
            style={{
              position: 'relative',
              overflow: 'hidden',
              width: '100%',
              padding: '12px 14px',
              borderRadius: AppRadius.lg,
              background: linear([AppColors.deepRose, AppColors.auroraRose], {
                begin: Align.centerLeft,
                end: Align.centerRight,
              }),
              ...insetBorder(withAlpha(AppColors.blushGold, 0.5), 1),
              boxShadow: `0 8px 24px ${withAlpha(AppColors.deepRose, 0.45)}`,
              fontFamily: Fonts.body,
              fontSize: 13.5,
              fontWeight: 700,
              color: AppColors.petalWhite,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 7,
              cursor: saving ? 'default' : 'pointer',
            }}
          >
            <span className="wrapped-shimmer-sheen" aria-hidden />
            <Icon name="download" size={17} color={AppColors.auroraGold} />
            {saving ? 'Creating Keepsake…' : 'Save Keepsake Poster'}
          </button>

          <button
            type="button"
            className="bare-button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenCapsule();
            }}
            style={{
              width: '100%',
              padding: '9px 12px',
              borderRadius: AppRadius.lg,
              background: withAlpha(AppColors.auroraGold, 0.14),
              ...insetBorder(withAlpha(AppColors.blushGold, 0.42), 1),
              fontFamily: Fonts.body,
              fontSize: 12.5,
              fontWeight: 700,
              color: AppColors.blushGold,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              cursor: 'pointer',
            }}
          >
            <Icon name="inventory_2" size={15} color={AppColors.auroraGold} />
            Collect Memories for 2027 Wrapped
          </button>

          <div style={{ display: 'flex', gap: 9 }}>
            <button
              type="button"
              className="bare-button"
              onClick={(e) => {
                e.stopPropagation();
                onReplay();
              }}
              style={{
                flex: 1,
                padding: '10px 12px',
                borderRadius: AppRadius.lg,
                background: withAlpha(AppColors.moonlight, 0.1),
                ...insetBorder(withAlpha(AppColors.roseQuartz, 0.35), 1),
                fontFamily: Fonts.body,
                fontSize: 13,
                fontWeight: 600,
                color: AppColors.petalWhite,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                cursor: 'pointer',
              }}
            >
              <Icon name="replay" size={16} color={AppColors.roseQuartz} />
              Replay
            </button>
            <button
              type="button"
              className="bare-button"
              onClick={(e) => {
                e.stopPropagation();
                onDone();
              }}
              style={{
                flex: 1.25,
                padding: '10px 12px',
                borderRadius: AppRadius.lg,
                background: withAlpha(AppColors.moonlight, 0.1),
                ...insetBorder(withAlpha(AppColors.blushGold, 0.38), 1),
                fontFamily: Fonts.body,
                fontSize: 13,
                fontWeight: 600,
                color: AppColors.petalWhite,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                cursor: 'pointer',
              }}
            >
              Back to Everglow
              <Icon name="arrow_forward" size={16} color={AppColors.blushGold} />
            </button>
          </div>
        </div>
      </Beat>
    </div>
  );
}

export function WrappedSlideContent({
  slideId,
  data,
  onStart,
  onReplay,
  onDone,
  onOpenCapsule,
  onOpenMemories,
}: {
  slideId: WrappedSlideId;
  data: Wrapped2026Data;
  onStart: () => void;
  onReplay: () => void;
  onDone: () => void;
  onOpenCapsule: () => void;
  onOpenMemories?: () => void;
}) {
  switch (slideId) {
    case 'cover':
      return <CoverSlide data={data} onStart={onStart} />;
    case 'time':
      return <TimeSlide data={data} />;
    case 'chat':
      return <ChatSlide data={data} />;
    case 'cinema':
      return <CinemaSlide data={data} />;
    case 'music':
      return <MusicSlide data={data} />;
    case 'gallery':
      return <GallerySlide data={data} />;
    case 'words':
      return <WordsSlide data={data} />;
    case 'reading':
      return <ReadingSlide data={data} />;
    case 'heartbeats':
      return <HeartbeatsSlide data={data} />;
    case 'adventures':
      return <AdventuresSlide data={data} />;
    case 'together':
      return <TogetherSlide data={data} />;
    case 'capsule':
      return <CapsuleSlide data={data} onOpenMemories={onOpenMemories} />;
    case 'motchi':
      return <MotchiSlide data={data} />;
    case 'persona':
      return <PersonaSlide data={data} />;
    case 'finale':
      return <FinaleSlide data={data} onReplay={onReplay} onDone={onDone} onOpenCapsule={onOpenCapsule} />;
  }
}
