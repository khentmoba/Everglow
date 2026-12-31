// Pure 2026 aggregation logic for Everglow 2026 Wrapped.
// Kept Firebase-free so it can be verified directly under Node.
import { ANNIVERSARY_DATE, totalDaysSinceAnniversary, totalDaysSinceOfficial } from '../dashboard/anniversaryCounter';
import type {
  RawWrappedInputs,
  RawWrappedMood,
  RawWrappedTrack,
  RawWrappedWatchItem,
  Wrapped2026Data,
  WrappedMediaTile,
  WrappedPhotoTile,
  WrappedSlideId,
} from './wrappedTypes';

export type * from './wrappedTypes';

export const WRAPPED_YEAR = 2026;
export const WRAPPED_END = new Date(WRAPPED_YEAR, 11, 31, 23, 59, 59, 999);

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export function isIn2026(d: Date | null | undefined): boolean {
  if (!d || Number.isNaN(d.getTime())) return false;
  return d.getFullYear() === WRAPPED_YEAR;
}

export function normalizePartner(raw: string | null | undefined): 'khent' | 'clair' | 'other' {
  const s = (raw ?? '').trim().toLowerCase();
  if (s === 'khentsgdz' || s === 'khent') return 'khent';
  if (s === 'clairjassen' || s === 'clair') return 'clair';
  return 'other';
}

export function formatShortDate(d: Date): string {
  const m = MONTH_NAMES[d.getMonth()]?.slice(0, 3) ?? '';
  return `${m} ${d.getDate()}`;
}

function formatHourRange(hour: number): string {
  const fmt = (h: number) => {
    const normalized = ((h % 24) + 24) % 24;
    if (normalized === 0) return '12 AM';
    if (normalized < 12) return `${normalized} AM`;
    if (normalized === 12) return '12 PM';
    return `${normalized - 12} PM`;
  };
  return `${fmt(hour)} – ${fmt(hour + 1)}`;
}

function vibeForHour(hour: number): string {
  if (hour >= 22 || hour < 3) return 'Midnight Whisperers';
  if (hour >= 3 && hour < 7) return 'Dawn Dreamers';
  if (hour >= 7 && hour < 12) return 'Morning Coffee Talkers';
  if (hour >= 12 && hour < 17) return 'Afternoon Check-In Crew';
  if (hour >= 17 && hour < 20) return 'Golden Hour Catch-Ups';
  return 'Evening Wind-Down Souls';
}

function topCounts(items: string[], limitCount: number): string[] {
  const counts = new Map<string, number>();
  for (const raw of items) {
    const clean = raw.trim();
    if (!clean) continue;
    counts.set(clean, (counts.get(clean) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limitCount)
    .map(([label]) => label);
}

function mostFrequentEmoji(moods: RawWrappedMood[], who: 'khent' | 'clair'): string {
  const counts = new Map<string, number>();
  for (const m of moods) {
    if (normalizePartner(m.username) !== who) continue;
    const emoji = m.moodEmoji.trim() || '💖';
    counts.set(emoji, (counts.get(emoji) ?? 0) + 1);
  }
  let best = '💖';
  let bestCount = 0;
  for (const [emoji, count] of counts.entries()) {
    if (count > bestCount) {
      best = emoji;
      bestCount = count;
    }
  }
  return best;
}

function watchKind(item: RawWrappedWatchItem): 'movie' | 'tv' | 'anime' {
  if (item.isAnime) return 'anime';
  return item.mediaType.trim().toLowerCase() === 'tv' ? 'tv' : 'movie';
}

function watchDedupKey(item: RawWrappedWatchItem): string {
  const id = item.tmdbId > 0 ? `t:${item.tmdbId}` : item.anilistId ? `a:${item.anilistId}` : `n:${item.title.trim().toLowerCase()}`;
  return `${watchKind(item)}:${id}`;
}

function trimSnippet(text: string, maxLen = 135): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function buildCouplePersona(args: {
  peakHour: number;
  vibeTitle: string;
  cinemaCount: number;
  cinemaHours: number;
  sharedTitlesCount: number;
  musicPlays: number;
  sharedArtistsCount: number;
  journalWords: number;
  starsAndLetters: number;
  photosCount: number;
  tripsCount: number;
  bucketDone: number;
  averageWarmth: number;
  gardenStreak: number;
}): Wrapped2026Data['persona'] {
  const lateNight = args.peakHour >= 21 || args.peakHour < 3;
  const scores: Array<{
    key: string;
    score: number;
    title: string;
    subtitle: string;
    badgeIcon: string;
    motchiNote: string;
  }> = [
    {
      key: 'cinema',
      score: args.cinemaCount * 6 + args.sharedTitlesCount * 10 + (lateNight ? 8 : 0),
      title: lateNight ? 'Midnight Cinema Romantics' : 'Cozy Screen Soulmates',
      subtitle: 'Movie nights, binge sessions, and never watching the next episode alone.',
      badgeIcon: 'local_movies',
      motchiNote: 'Give you two snacks and a glowing screen and time completely disappears.',
    },
    {
      key: 'music',
      score: (args.musicPlays > 0 ? 18 : 0) + args.sharedArtistsCount * 12,
      title: 'Velvet Vinyl Dreamers',
      subtitle: 'Two playlists quietly drifting into the exact same late-night soundtrack.',
      badgeIcon: 'album',
      motchiNote: 'Even when you listen miles apart, your queues somehow rhyme.',
    },
    {
      key: 'words',
      score: Math.min(35, Math.floor(args.journalWords / 40)) + args.starsAndLetters * 5,
      title: 'Starlight Storytellers',
      subtitle: 'Collectors of tiny notes, warm letters, and feelings written down to keep.',
      badgeIcon: 'auto_stories',
      motchiNote: 'You turn ordinary days into sentences worth re-reading years from now.',
    },
    {
      key: 'adventures',
      score: args.tripsCount * 14 + args.bucketDone * 10 + Math.floor(args.photosCount / 4),
      title: 'Golden Hour Wanderers',
      subtitle: 'Always chasing the next view, photo frame, and bucket-list checkmark together.',
      badgeIcon: 'explore',
      motchiNote: 'Every map pin turns into a favorite story when you two go together.',
    },
    {
      key: 'bloom',
      score: 12 + Math.floor(args.gardenStreak / 2) + (args.averageWarmth >= 4.2 ? 12 : 0),
      title: 'Forever In Bloom',
      subtitle: 'Steady warmth, daily check-ins, and showing up for each other in the quiet moments.',
      badgeIcon: 'local_florist',
      motchiNote: 'Soft, steady, and deeply devoted — the rarest kind of love to watch grow.',
    },
  ];

  scores.sort((a, b) => b.score - a.score);
  const top = scores[0];
  const traits: string[] = [args.vibeTitle];
  if (args.sharedTitlesCount > 0) traits.push(`${args.sharedTitlesCount} shared screen faves`);
  if (args.sharedArtistsCount > 0) traits.push(`${args.sharedArtistsCount} artists in sync`);
  if (args.averageWarmth >= 4) traits.push(`${args.averageWarmth.toFixed(1)}/5 warmth`);
  else if (args.gardenStreak >= 7) traits.push(`${args.gardenStreak}-day bloom streak`);
  if (traits.length < 3 && args.photosCount > 0) traits.push(`${args.photosCount} frames kept`);
  if (traits.length < 3) traits.push('Official Sep 26, 2026');

  return {
    title: top.title,
    subtitle: top.subtitle,
    badgeIcon: top.badgeIcon,
    traits: traits.slice(0, 3),
    motchiNote: top.motchiNote,
  };
}

export function computeWrapped2026(raw: RawWrappedInputs, now: Date = new Date()): Wrapped2026Data {
  const referenceNow = now.getTime() > WRAPPED_END.getTime() ? WRAPPED_END : now;
  const daysTogether = Math.max(1, totalDaysSinceAnniversary(referenceNow));
  const daysOfficial = totalDaysSinceOfficial(referenceNow);
  const hoursTogether = Math.max(24, Math.floor((referenceNow.getTime() - ANNIVERSARY_DATE.getTime()) / 3_600_000));
  const monthsActive = Math.max(
    1,
    (referenceNow.getFullYear() - ANNIVERSARY_DATE.getFullYear()) * 12 +
      (referenceNow.getMonth() - ANNIVERSARY_DATE.getMonth()) +
      1,
  );

  const milestones2026 = raw.milestones
    .filter((m) => isIn2026(m.date))
    .sort((a, b) => a.date.getTime() - b.date.getTime());
  const featuredMilestones = milestones2026.slice(0, 4).map((m) => ({
    title: m.title,
    dateLabel: formatShortDate(m.date),
    category: m.category,
  }));

  const messages2026 = raw.messages.filter((m) => isIn2026(m.timestamp));
  let khentCount = 0;
  let clairCount = 0;
  const monthBuckets = new Array<number>(12).fill(0);
  const hourBuckets = new Array<number>(24).fill(0);
  const chatDays = new Set<string>();
  for (const m of messages2026) {
    const who = normalizePartner(m.sender);
    if (who === 'khent') khentCount += 1;
    else if (who === 'clair') clairCount += 1;
    monthBuckets[m.timestamp.getMonth()] += 1;
    hourBuckets[m.timestamp.getHours()] += 1;
    chatDays.add(`${m.timestamp.getMonth()}-${m.timestamp.getDate()}`);
  }
  const chatImports = raw.chatImports ?? [];
  let totalImportedMessages = 0;
  let fallbackImportedActiveDays = 0;
  const sourceNames: string[] = [];
  if (messages2026.length > 0) sourceNames.push('Sanctuary');
  for (const imp of chatImports) {
    if (imp.totalMessages <= 0) continue;
    totalImportedMessages += imp.totalMessages;
    khentCount += Math.max(0, imp.khentCount);
    clairCount += Math.max(0, imp.clairCount);
    if (imp.activeDayKeys && imp.activeDayKeys.length > 0) {
      for (const dk of imp.activeDayKeys) chatDays.add(dk);
    } else {
      fallbackImportedActiveDays = Math.max(fallbackImportedActiveDays, Math.max(0, imp.activeDays));
    }
    for (let i = 0; i < 12; i++) monthBuckets[i] += Math.max(0, imp.monthlyCounts[i] ?? 0);
    for (let h = 0; h < 24; h++) hourBuckets[h] += Math.max(0, imp.hourCounts[h] ?? 0);
    const label = imp.platform ? imp.platform.charAt(0).toUpperCase() + imp.platform.slice(1) : 'Imported';
    if (!sourceNames.includes(label)) sourceNames.push(label);
  }
  const combinedMessages = messages2026.length + totalImportedMessages;
  const combinedActiveDays = Math.min(366, Math.max(chatDays.size, fallbackImportedActiveDays));
  const sourcesLabel = sourceNames.length > 0 ? sourceNames.join(' + ') : 'Sanctuary';

  let busiestMonthIdx = 1;
  let busiestMonthCount = 0;
  for (let i = 0; i < 12; i++) {
    if (monthBuckets[i] > busiestMonthCount) {
      busiestMonthCount = monthBuckets[i];
      busiestMonthIdx = i;
    }
  }
  let peakHour = 22;
  let peakHourCount = 0;
  for (let h = 0; h < 24; h++) {
    if (hourBuckets[h] > peakHourCount) {
      peakHourCount = hourBuckets[h];
      peakHour = h;
    }
  }

  const watch2026 = raw.watchItems.filter(
    (w) => isIn2026(w.progressUpdatedAt) || isIn2026(w.ratedAt) || isIn2026(w.addedAt),
  );
  const byKey = new Map<
    string,
    {
      item: RawWrappedWatchItem;
      watchers: Set<'khent' | 'clair'>;
      bestRating: number | undefined;
      completed: boolean;
      estMinutes: number;
    }
  >();
  for (const w of watch2026) {
    const key = watchDedupKey(w);
    const who = normalizePartner(w.userName);
    const kind = watchKind(w);
    const st = w.status.trim().toLowerCase();
    const completed =
      st === 'completed' ||
      st === 'watched' ||
      st === 'watched-self' ||
      st === 'watched-both' ||
      st === 'watched-khent' ||
      st === 'watched-clair';
    const isSharedStatus = st === 'watched-both' || st === 'watching-both';
    let mins = 0;
    if (w.durationSeconds && w.durationSeconds > 0) {
      mins = Math.round(w.durationSeconds / 60);
    } else if (kind === 'movie') {
      mins = completed ? 115 : st.startsWith('watching') ? 50 : 0;
    } else {
      const eps = completed ? Math.max(1, w.episodeCount ?? 10) : Math.max(0, w.currentEpisode ?? 0);
      mins = eps * (kind === 'anime' ? 24 : 45);
    }
    const prev = byKey.get(key);
    if (!prev) {
      const watchers = new Set<'khent' | 'clair'>();
      if (isSharedStatus) {
        watchers.add('khent');
        watchers.add('clair');
      } else if (who === 'khent' || who === 'clair') {
        watchers.add(who);
      }
      byKey.set(key, { item: w, watchers, bestRating: w.userRating, completed, estMinutes: mins });
    } else {
      if (isSharedStatus) {
        prev.watchers.add('khent');
        prev.watchers.add('clair');
      } else if (who === 'khent' || who === 'clair') {
        prev.watchers.add(who);
      }
      if (w.userRating != null && (prev.bestRating == null || w.userRating > prev.bestRating)) {
        prev.bestRating = w.userRating;
      }
      if (completed) prev.completed = true;
      if (mins > prev.estMinutes) prev.estMinutes = mins;
      if (!prev.item.posterUrl && w.posterUrl) prev.item = w;
    }
  }
  const uniqueWatch = [...byKey.values()];
  let moviesCount = 0;
  let seriesCount = 0;
  let animeCount = 0;
  let completedCount = 0;
  let totalWatchMinutes = 0;
  const allGenres: string[] = [];
  const sharedTitles: string[] = [];
  for (const entry of uniqueWatch) {
    const kind = watchKind(entry.item);
    if (kind === 'movie') moviesCount += 1;
    else if (kind === 'anime') animeCount += 1;
    else seriesCount += 1;
    if (entry.completed) completedCount += 1;
    totalWatchMinutes += entry.estMinutes;
    for (const g of entry.item.genres) allGenres.push(g);
    if (entry.watchers.size >= 2 && entry.item.title) sharedTitles.push(entry.item.title);
  }
  const featuredMedia: WrappedMediaTile[] = uniqueWatch
    .sort((a, b) => {
      const sharedDiff = Number(b.watchers.size >= 2) - Number(a.watchers.size >= 2);
      if (sharedDiff !== 0) return sharedDiff;
      const ratingDiff = (b.bestRating ?? 0) - (a.bestRating ?? 0);
      if (ratingDiff !== 0) return ratingDiff;
      return Number(Boolean(b.item.posterUrl)) - Number(Boolean(a.item.posterUrl));
    })
    .slice(0, 6)
    .map((entry) => ({
      key: watchDedupKey(entry.item),
      title: entry.item.title,
      posterUrl: entry.item.posterUrl,
      kind: watchKind(entry.item),
      rating: entry.bestRating,
      shared: entry.watchers.size >= 2,
    }));
  const topRated = uniqueWatch
    .filter((e) => e.bestRating != null && e.bestRating > 0)
    .sort((a, b) => (b.bestRating ?? 0) - (a.bestRating ?? 0))
    .slice(0, 3)
    .map((e) => ({ title: e.item.title, rating: e.bestRating!, kind: watchKind(e.item) }));

  const kArtistSet = new Map<string, string>();
  for (const a of raw.khentTopArtists) {
    const k = a.name.trim().toLowerCase();
    if (k) kArtistSet.set(k, a.name.trim());
  }
  for (const t of raw.khentTopTracks) {
    const k = t.artistName.trim().toLowerCase();
    if (k && !kArtistSet.has(k)) kArtistSet.set(k, t.artistName.trim());
  }
  const sharedArtists: string[] = [];
  const seenSharedArtists = new Set<string>();
  for (const a of [...raw.clairTopArtists.map((x) => x.name), ...raw.clairTopTracks.map((x) => x.artistName)]) {
    const k = a.trim().toLowerCase();
    if (k && kArtistSet.has(k) && !seenSharedArtists.has(k)) {
      seenSharedArtists.add(k);
      sharedArtists.push(kArtistSet.get(k)!);
    }
  }
  const kTrackMap = new Map<string, RawWrappedTrack>();
  for (const t of raw.khentTopTracks) {
    const k = `${t.artistName.trim().toLowerCase()}::${t.trackName.trim().toLowerCase()}`;
    if (t.trackName.trim()) kTrackMap.set(k, t);
  }
  const sharedTracks: Array<{ trackName: string; artistName: string }> = [];
  for (const t of raw.clairTopTracks) {
    const k = `${t.artistName.trim().toLowerCase()}::${t.trackName.trim().toLowerCase()}`;
    if (kTrackMap.has(k)) sharedTracks.push({ trackName: t.trackName, artistName: t.artistName });
  }
  const hasMusicData =
    raw.khentTopTracks.length > 0 ||
    raw.clairTopTracks.length > 0 ||
    raw.khentTopArtists.length > 0 ||
    raw.clairTopArtists.length > 0 ||
    raw.khentTotalPlays > 0 ||
    raw.clairTotalPlays > 0;

  const photos2026 = raw.photos
    .filter((p) => isIn2026(p.takenAt ?? p.uploadedAt))
    .sort((a, b) => (b.takenAt ?? b.uploadedAt).getTime() - (a.takenAt ?? a.uploadedAt).getTime());
  const topLocations = topCounts(
    photos2026.map((p) => p.locationName ?? '').filter(Boolean),
    3,
  );
  const topTags = topCounts(
    photos2026.flatMap((p) => p.tags),
    4,
  );
  const collage: WrappedPhotoTile[] = [];
  if (photos2026.length > 0) {
    const count = Math.min(4, photos2026.length);
    const step = photos2026.length / count;
    for (let i = 0; i < count; i++) {
      const p = photos2026[Math.min(photos2026.length - 1, Math.floor(i * step))];
      const url = p.thumbUrl || p.imageUrl;
      if (url) {
        collage.push({
          id: p.id,
          url,
          caption: p.caption,
          dateLabel: formatShortDate(p.takenAt ?? p.uploadedAt),
        });
      }
    }
  }

  const journals2026 = raw.journals.filter((j) => isIn2026(j.createdAt));
  const journalWords = journals2026.reduce((sum, j) => sum + Math.max(0, j.wordCount), 0);
  const letters2026 = raw.letters.filter((l) => isIn2026(l.unlockDate));
  const stars2026 = raw.stars.filter((s) => isIn2026(s.timestamp));
  const topStarCategory =
    topCounts(
      stars2026.map((s) => s.category),
      1,
    )[0] ?? 'love';
  const featuredStar = stars2026.find((s) => s.content.trim().length >= 16);
  const featuredJournal = journals2026.find((j) => j.content.trim().length >= 16);
  const featuredQuote = featuredStar
    ? {
        text: trimSnippet(featuredStar.content),
        authorLabel: normalizePartner(featuredStar.author) === 'clair' ? 'Clair · Starlight Jar' : 'Khent · Starlight Jar',
      }
    : featuredJournal
      ? {
          text: trimSnippet(featuredJournal.content),
          authorLabel: normalizePartner(featuredJournal.author) === 'clair' ? 'Clair · Journal' : 'Khent · Journal',
        }
      : null;

  const books2026 = raw.books.filter((b) => isIn2026(b.addedAt));
  const manga2026 = raw.manga.filter((m) => isIn2026(m.lastReadAt ?? m.addedAt));
  const novels2026 = (raw.novels ?? []).filter((n) => isIn2026(n.updatedAt ?? n.addedAt));
  const chaptersRead =
    manga2026.reduce((sum, m) => sum + Math.max(0, m.chaptersRead), 0) +
    novels2026.reduce((sum, n) => sum + Math.max(0, n.chaptersRead), 0);
  const featuredReading: Array<{ title: string; coverUrl: string; kind: 'book' | 'manga' | 'novel' }> = [
    ...books2026.slice(0, 2).map((b) => ({ title: b.title, coverUrl: b.coverUrl, kind: 'book' as const })),
    ...manga2026
      .sort((a, b) => b.chaptersRead - a.chaptersRead)
      .slice(0, 2)
      .map((m) => ({ title: m.title, coverUrl: m.coverUrl, kind: 'manga' as const })),
    ...novels2026
      .sort((a, b) => b.chaptersRead - a.chaptersRead)
      .slice(0, 2)
      .map((n) => ({ title: n.title, coverUrl: n.coverUrl, kind: 'novel' as const })),
  ].slice(0, 4);

  const moods2026 = raw.moods.filter((m) => isIn2026(m.timestamp));
  const averageWarmth =
    moods2026.length > 0
      ? Math.round((moods2026.reduce((sum, m) => sum + m.moodScore, 0) / moods2026.length) * 10) / 10
      : 0;
  const comfortsAnswered = moods2026.filter((m) => Boolean(m.need && m.acknowledgedBy)).length;
  const gardenInteractions = raw.gardens.reduce((sum, g) => sum + Math.max(0, g.totalInteractions), 0);
  const gardenBestStreak = raw.gardens.reduce((best, g) => Math.max(best, g.streakCount), 0);
  const gardenPlant = raw.gardens[0]?.plantType ?? 'lily';

  const trips2026 = raw.trips.filter((t) => isIn2026(t.startDate ?? t.createdAt));
  const destinations = topCounts(
    trips2026.map((t) => t.destination || t.title),
    4,
  );
  const bucket2026 = raw.bucketItems.filter((b) => isIn2026(b.createdAt));
  const completedBucket = bucket2026.filter((b) => b.status === 'completed');

  const calendar2026 = (raw.calendarEvents ?? []).filter((e) => isIn2026(e.date));
  const polls2026 = (raw.polls ?? []).filter((p) => isIn2026(p.createdAt));
  const watchParties2026 = (raw.watchParties ?? []).filter((wp) => isIn2026(wp.updatedAt));
  const canvas2026 = (raw.canvasStrokes ?? []).filter((s) => isIn2026(s.createdAt));
  const games2026 = (raw.gameMatches ?? []).filter((g) => isIn2026(g.createdAt));
  const motchiMinis2026 = (raw.motchiMinis ?? []).filter((m) => isIn2026(m.createdAt));
  const khentWins = games2026.filter((g) => g.winner === 'khent').length;
  const clairWins = games2026.filter((g) => g.winner === 'clair').length;
  const budget2026 = (raw.budgetTransactions ?? []).filter((b) => isIn2026(b.createdAt));
  const spendByCat = new Map<string, number>();
  for (const b of budget2026) {
    if (b.type !== 'expense' || b.amount <= 0) continue;
    const cat = b.category.trim();
    if (!cat) continue;
    spendByCat.set(cat, (spendByCat.get(cat) ?? 0) + b.amount);
  }
  const topSpendingCategory =
    [...spendByCat.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;

  const monthlyPicks = (raw.monthlyPicks ?? []).slice().sort((a, b) => a.month - b.month);
  const sundayRecaps = raw.sundayRecaps ?? [];
  const recapHighlights = sundayRecaps
    .filter((r) => r.highlight.trim().length > 0)
    .slice(0, 2)
    .map((r) => ({
      weekKey: r.weekKey,
      text: trimSnippet(r.highlight, 105),
      moodEmoji: r.moodEmoji || '✨',
    }));
  const monthlySongs = monthlyPicks
    .filter((p) => p.songTitle.trim().length > 0)
    .slice(0, 4)
    .map((p) => ({
      monthLabel: (MONTH_NAMES[p.month - 1] ?? '').slice(0, 3),
      song: p.songArtist.trim() ? `${p.songTitle.trim()} — ${p.songArtist.trim()}` : p.songTitle.trim(),
    }));
  const capsuleHighlights = monthlyPicks
    .map((p) => p.moment.trim() || p.bestDate.trim() || p.insideJoke.trim())
    .filter(Boolean)
    .slice(0, 3)
    .map((t) => trimSnippet(t, 110));
  const qaQuotes = (raw.qaHighlights ?? [])
    .filter((q) => q.answer.trim().length > 0)
    .slice(0, 3)
    .map((q) => ({
      text: trimSnippet(q.answer, 115),
      authorLabel: `${normalizePartner(q.author) === 'clair' ? 'Clair' : 'Khent'} · Q${q.quarter}`,
    }));

  const facts2026 = raw.motchiFacts.filter((f) => isIn2026(f.createdAt));
  const motchiPool = facts2026.length > 0 ? facts2026 : raw.motchiFacts;
  const motchiHighlights = motchiPool
    .map((f) => trimSnippet(f.text, 105))
    .filter(Boolean)
    .slice(0, 3);

  const persona = buildCouplePersona({
    peakHour,
    vibeTitle: vibeForHour(peakHour),
    cinemaCount: uniqueWatch.length,
    cinemaHours: Math.max(0, Math.round(totalWatchMinutes / 60)),
    sharedTitlesCount: sharedTitles.length,
    musicPlays: raw.khentTotalPlays + raw.clairTotalPlays,
    sharedArtistsCount: sharedArtists.length,
    journalWords,
    starsAndLetters: stars2026.length + letters2026.length,
    photosCount: photos2026.length,
    tripsCount: trips2026.length,
    bucketDone: completedBucket.length,
    averageWarmth,
    gardenStreak: gardenBestStreak,
  });

  return {
    year: WRAPPED_YEAR,
    generatedAt: now,
    isDemo: false,
    time: {
      anniversaryLabel: 'Feb 14, 2026',
      officialLabel: 'Sep 26, 2026',
      daysTogether,
      daysOfficial,
      hoursTogether,
      monthsActive,
      milestoneCount: milestones2026.length,
      featuredMilestones,
    },
    chat: {
      totalMessages: combinedMessages,
      capped: raw.messagesHitCap && messages2026.length >= 1000,
      khentCount,
      clairCount,
      busiestMonth: MONTH_NAMES[busiestMonthIdx] ?? 'February',
      busiestMonthCount,
      monthlyCounts: monthBuckets,
      peakHour,
      peakHourLabel: formatHourRange(peakHour),
      vibeTitle: vibeForHour(peakHour),
      activeDays: combinedActiveDays,
      sourcesLabel,
    },
    cinema: {
      totalTitles: uniqueWatch.length,
      moviesCount,
      seriesCount,
      animeCount,
      completedCount,
      sharedTitles: sharedTitles.slice(0, 4),
      topGenres: topCounts(allGenres, 3),
      estimatedHours: Math.max(0, Math.round(totalWatchMinutes / 60)),
      featured: featuredMedia,
      topRated,
    },
    music: {
      hasData: hasMusicData,
      periodLabel: raw.musicPeriodLabel,
      khentTotalPlays: raw.khentTotalPlays,
      clairTotalPlays: raw.clairTotalPlays,
      khentTopTracks: raw.khentTopTracks.slice(0, 4),
      clairTopTracks: raw.clairTopTracks.slice(0, 4),
      khentTopArtists: raw.khentTopArtists.slice(0, 4),
      clairTopArtists: raw.clairTopArtists.slice(0, 4),
      sharedArtists: sharedArtists.slice(0, 4),
      sharedTracks: sharedTracks.slice(0, 3),
    },
    gallery: {
      totalPhotos: photos2026.length,
      topLocations,
      topTags,
      collage,
    },
    words: {
      journalCount: journals2026.length,
      journalWords,
      letterCount: letters2026.length,
      starCount: stars2026.length,
      topStarCategory,
      featuredQuote,
    },
    reading: {
      booksCount: books2026.length,
      mangaCount: manga2026.length,
      novelsCount: novels2026.length,
      chaptersRead,
      featured: featuredReading,
    },
    heartbeats: {
      moodCount: moods2026.length,
      averageWarmth,
      khentTopEmoji: mostFrequentEmoji(moods2026, 'khent'),
      clairTopEmoji: mostFrequentEmoji(moods2026, 'clair'),
      comfortsAnswered,
      gardenInteractions,
      gardenBestStreak,
      gardenPlant,
    },
    adventures: {
      tripCount: trips2026.length,
      destinations,
      bucketCompletedCount: completedBucket.length,
      bucketTotalCount: bucket2026.length,
      completedHighlights: completedBucket.map((b) => b.title).slice(0, 3),
    },
    together: {
      calendarEventsCount: calendar2026.length,
      pollsCount: polls2026.length,
      watchPartiesCount: watchParties2026.length,
      canvasStrokesCount: canvas2026.length,
      gamesPlayedCount: games2026.length,
      motchiMinisCount: motchiMinis2026.length,
      khentWins,
      clairWins,
      budgetEntriesCount: budget2026.length,
      topSpendingCategory,
    },
    capsule: {
      recapsCount: sundayRecaps.length,
      recapHighlights,
      monthlySongs,
      highlights: capsuleHighlights,
      qaQuotes,
    },
    motchi: {
      factsCount: motchiPool.length,
      highlights: motchiHighlights,
    },
    persona,
  };
}

export function selectWrappedSlides(data: Wrapped2026Data): WrappedSlideId[] {
  const slides: WrappedSlideId[] = ['cover', 'time'];
  if (data.chat.totalMessages > 0) slides.push('chat');
  if (data.cinema.totalTitles > 0) slides.push('cinema');
  if (data.music.hasData) slides.push('music');
  if (data.gallery.totalPhotos > 0) slides.push('gallery');
  if (data.words.journalCount > 0 || data.words.letterCount > 0 || data.words.starCount > 0) {
    slides.push('words');
  }
  if (data.reading.booksCount > 0 || data.reading.mangaCount > 0 || data.reading.novelsCount > 0) {
    slides.push('reading');
  }
  if (data.heartbeats.moodCount > 0 || data.heartbeats.gardenInteractions > 0) slides.push('heartbeats');
  if (data.adventures.tripCount > 0 || data.adventures.bucketTotalCount > 0) slides.push('adventures');
  if (
    data.together.calendarEventsCount > 0 ||
    data.together.pollsCount > 0 ||
    data.together.watchPartiesCount > 0 ||
    data.together.canvasStrokesCount > 0 ||
    data.together.gamesPlayedCount > 0 ||
    data.together.motchiMinisCount > 0 ||
    data.together.budgetEntriesCount > 0
  ) {
    slides.push('together');
  }
  if (
    data.capsule.recapsCount > 0 ||
    data.capsule.monthlySongs.length > 0 ||
    data.capsule.highlights.length > 0 ||
    data.capsule.qaQuotes.length > 0
  ) {
    slides.push('capsule');
  }
  if (data.motchi.factsCount > 0) slides.push('motchi');
  slides.push('persona', 'finale');
  return slides;
}
