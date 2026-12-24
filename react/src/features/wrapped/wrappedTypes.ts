// Pure TypeScript types for Everglow 2026 Wrapped.

export type RawWrappedMessage = {
  sender: string;
  text: string;
  timestamp: Date;
};

export type RawWrappedPhoto = {
  id: string;
  imageUrl: string;
  thumbUrl?: string;
  caption: string;
  uploadedBy: string;
  uploadedAt: Date;
  takenAt?: Date;
  locationName?: string;
  tags: string[];
};

export type RawWrappedMilestone = {
  id: string;
  title: string;
  date: Date;
  category: string;
  imageUrl?: string;
};

export type RawWrappedWatchItem = {
  id: string;
  tmdbId: number;
  anilistId?: number;
  title: string;
  posterUrl: string;
  mediaType: string;
  isAnime: boolean;
  status: string;
  genres: string[];
  userRating?: number;
  durationSeconds?: number;
  episodeCount?: number;
  currentEpisode?: number;
  userName: string;
  addedAt: Date;
  progressUpdatedAt?: Date;
  ratedAt?: Date;
};

export type RawWrappedTrack = {
  trackName: string;
  artistName: string;
  playCount: number;
  imageUrl: string | null;
};

export type RawWrappedArtist = {
  name: string;
  playCount: number;
  imageUrl: string | null;
};

export type RawWrappedBook = {
  id: string;
  title: string;
  coverUrl: string;
  addedBy?: string;
  addedAt: Date;
};

export type RawWrappedManga = {
  slug: string;
  title: string;
  coverUrl: string;
  chaptersRead: number;
  status: string;
  lastReadAt?: Date;
  addedAt: Date;
};

export type RawWrappedJournal = {
  id: string;
  title: string;
  content: string;
  author: string;
  wordCount: number;
  createdAt: Date;
};

export type RawWrappedLetter = {
  id: string;
  title: string;
  unlockDate: Date;
  isRead: boolean;
};

export type RawWrappedStar = {
  id: string;
  content: string;
  author: string;
  category: string;
  timestamp: Date;
};

export type RawWrappedMood = {
  username: string;
  moodScore: number;
  moodEmoji: string;
  need: string | null;
  acknowledgedBy: string | null;
  timestamp: Date;
};

export type RawWrappedTrip = {
  id: string;
  title: string;
  destination: string;
  startDate: Date | null;
  createdAt: Date;
  placesCount: number;
};

export type RawWrappedBucket = {
  id: string;
  title: string;
  status: string;
  category: string;
  createdAt: Date;
};

export type RawWrappedGarden = {
  plantType: string;
  streakCount: number;
  totalInteractions: number;
  currentStage: number;
};

export type RawWrappedMotchiFact = {
  text: string;
  createdAt: Date;
};

export type RawWrappedInputs = {
  messages: RawWrappedMessage[];
  messagesHitCap: boolean;
  photos: RawWrappedPhoto[];
  milestones: RawWrappedMilestone[];
  watchItems: RawWrappedWatchItem[];
  khentTopTracks: RawWrappedTrack[];
  clairTopTracks: RawWrappedTrack[];
  khentTopArtists: RawWrappedArtist[];
  clairTopArtists: RawWrappedArtist[];
  khentTotalPlays: number;
  clairTotalPlays: number;
  musicPeriodLabel: string;
  books: RawWrappedBook[];
  manga: RawWrappedManga[];
  journals: RawWrappedJournal[];
  letters: RawWrappedLetter[];
  stars: RawWrappedStar[];
  moods: RawWrappedMood[];
  trips: RawWrappedTrip[];
  bucketItems: RawWrappedBucket[];
  gardens: RawWrappedGarden[];
  motchiFacts: RawWrappedMotchiFact[];
};

export type WrappedPhotoTile = {
  id: string;
  url: string;
  caption: string;
  dateLabel: string;
};

export type WrappedMediaTile = {
  key: string;
  title: string;
  posterUrl: string;
  kind: 'movie' | 'tv' | 'anime';
  rating?: number;
  shared: boolean;
};

export type Wrapped2026Data = {
  year: number;
  generatedAt: Date;
  isDemo: boolean;
  time: {
    anniversaryLabel: string;
    officialLabel: string;
    daysTogether: number;
    daysOfficial: number;
    hoursTogether: number;
    monthsActive: number;
    milestoneCount: number;
    featuredMilestones: Array<{ title: string; dateLabel: string; category: string }>;
  };
  chat: {
    totalMessages: number;
    capped: boolean;
    khentCount: number;
    clairCount: number;
    busiestMonth: string;
    busiestMonthCount: number;
    monthlyCounts: number[];
    peakHour: number;
    peakHourLabel: string;
    vibeTitle: string;
    activeDays: number;
  };
  cinema: {
    totalTitles: number;
    moviesCount: number;
    seriesCount: number;
    animeCount: number;
    completedCount: number;
    sharedTitles: string[];
    topGenres: string[];
    estimatedHours: number;
    featured: WrappedMediaTile[];
    topRated: Array<{ title: string; rating: number; kind: 'movie' | 'tv' | 'anime' }>;
  };
  music: {
    hasData: boolean;
    periodLabel: string;
    khentTotalPlays: number;
    clairTotalPlays: number;
    khentTopTracks: RawWrappedTrack[];
    clairTopTracks: RawWrappedTrack[];
    khentTopArtists: RawWrappedArtist[];
    clairTopArtists: RawWrappedArtist[];
    sharedArtists: string[];
    sharedTracks: Array<{ trackName: string; artistName: string }>;
  };
  gallery: {
    totalPhotos: number;
    topLocations: string[];
    topTags: string[];
    collage: WrappedPhotoTile[];
  };
  words: {
    journalCount: number;
    journalWords: number;
    letterCount: number;
    starCount: number;
    topStarCategory: string;
    featuredQuote: { text: string; authorLabel: string } | null;
  };
  reading: {
    booksCount: number;
    mangaCount: number;
    chaptersRead: number;
    featured: Array<{ title: string; coverUrl: string; kind: 'book' | 'manga' }>;
  };
  heartbeats: {
    moodCount: number;
    averageWarmth: number;
    khentTopEmoji: string;
    clairTopEmoji: string;
    comfortsAnswered: number;
    gardenInteractions: number;
    gardenBestStreak: number;
    gardenPlant: string;
  };
  adventures: {
    tripCount: number;
    destinations: string[];
    bucketCompletedCount: number;
    bucketTotalCount: number;
    completedHighlights: string[];
  };
  motchi: {
    factsCount: number;
    highlights: string[];
  };
  persona: {
    title: string;
    subtitle: string;
    badgeIcon: string;
    traits: string[];
    motchiNote: string;
  };
};

export type WrappedSlideId =
  | 'cover'
  | 'time'
  | 'chat'
  | 'cinema'
  | 'music'
  | 'gallery'
  | 'words'
  | 'reading'
  | 'heartbeats'
  | 'adventures'
  | 'motchi'
  | 'persona'
  | 'finale';
