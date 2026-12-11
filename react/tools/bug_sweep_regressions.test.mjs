import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const root = resolve(import.meta.dirname, '..');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');

test('WatchPartyClock clears stale negative offset when an accurate live sample arrives', async () => {
  const src = read('src/features/watch_party/watchPartySync.ts');
  // Exercise WatchPartyClock logic directly in isolation (no Firebase runtime needed).
  const match = src.match(/export class WatchPartyClock \{[\s\S]*?\n\}/);
  assert.ok(match, 'WatchPartyClock class should exist');
  const js = match[0]
    .replace(/^export\s+/, '')
    .replace(/private static readonly /g, 'static ')
    .replace(/private /g, '')
    .replace(/:\s*number\s*\|\s*null/g, '')
    .replace(/:\s*number/g, '')
    .replace(/:\s*Date\s*\|\s*undefined/g, '')
    .replace(/:\s*WatchPartyRoom/g, '')
    .replace(/:\s*boolean/g, '')
    .replace(/:\s*void/g, '');
  const WatchPartyClock = new Function(`${js}; return WatchPartyClock;`)();

  const clock = new WatchPartyClock();
  const baseMs = 1_700_000_000_000;
  // Simulate an old stale offset (-180s).
  clock.observe(new Date(baseMs - 180_000), baseMs);
  assert.equal(clock.offset, -180_000);
  // A live sample within ±100ms of local clock must clear the stale negative offset.
  clock.observe(new Date(baseMs + 5_000), baseMs + 5_020);
  assert.equal(clock.offset, 0);
});

test('WatchPartyClock ignores pending-write near-zero samples while fresh and clears a positive offset once stale', async () => {
  const src = read('src/features/watch_party/watchPartySync.ts');
  const match = src.match(/export class WatchPartyClock \{[\s\S]*?\n\}/);
  assert.ok(match, 'WatchPartyClock class should exist');
  const js = match[0]
    .replace(/^export\s+/, '')
    .replace(/private static readonly /g, 'static ')
    .replace(/private /g, '')
    .replace(/:\s*number\s*\|\s*null/g, '')
    .replace(/:\s*number/g, '')
    .replace(/:\s*Date\s*\|\s*undefined/g, '')
    .replace(/:\s*WatchPartyRoom/g, '')
    .replace(/:\s*boolean/g, '')
    .replace(/:\s*void/g, '');
  const WatchPartyClock = new Function(`${js}; return WatchPartyClock;`)();

  const clock = new WatchPartyClock();
  const baseMs = 1_700_000_000_000;
  // A large positive offset (phone clock was behind when sampled): a fresh
  // near-zero sample is a pending own-write echoing local time, so it must NOT
  // clear the offset. Once stale (>10 min without an accepted sample) it may.
  clock.observe(new Date(baseMs + 180_000), baseMs);
  assert.equal(clock.offset, 180_000);
  clock.observe(new Date(baseMs + 5_020), baseMs + 5_020);
  assert.equal(clock.offset, 180_000);
  clock.observe(new Date(baseMs + 5_020 + 11 * 60_000), baseMs + 5_020 + 11 * 60_000);
  assert.equal(clock.offset, 0);

  // A lower (but non-near-zero) sample is ignored while fresh, then accepted
  // once the last accepted sample is over 10 minutes old.
  clock.observe(new Date(baseMs + 70_000), baseMs + 10_000);
  assert.equal(clock.offset, 60_000);
  clock.observe(new Date(baseMs + 50_000), baseMs + 20_000);
  assert.equal(clock.offset, 60_000);
  clock.observe(new Date(baseMs + 710_000), baseMs + 20_000 + 11 * 60_000);
  assert.equal(clock.offset, 30_000);
});

test('anniversaryDayDiff handles Dec/Jan year-boundary memories', () => {
  const src = read('src/features/gallery/galleryService.ts');
  const match = src.match(/export function anniversaryDayDiff[\s\S]*?\n\}/);
  assert.ok(match, 'anniversaryDayDiff helper should exist');
  const fnJs = match[0]
    .replace(/^export\s+/, '')
    .replace(/:\s*Date/g, '')
    .replace(/\):\s*number/, ')');
  const anniversaryDayDiff = new Function(`${fnJs}; return anniversaryDayDiff;`)();

  // Dec 31, 2024 viewed on Jan 1, 2026 -> -1 day (within ±3 days)
  assert.equal(anniversaryDayDiff(new Date(2024, 11, 31), new Date(2026, 0, 1)), -1);
  // Jan 2, 2025 viewed on Dec 30, 2026 -> +3 days (within ±3 days)
  assert.equal(anniversaryDayDiff(new Date(2025, 0, 2), new Date(2026, 11, 30)), 3);
  // Jul 15, 2024 viewed on Jan 1, 2026 -> far outside ±3 days
  assert.ok(Math.abs(anniversaryDayDiff(new Date(2024, 6, 15), new Date(2026, 0, 1))) > 30);
});

test('BookReaderPage guards unmount progress save until book text has loaded and saves page-turn progress', () => {
  const src = read('src/features/books/BookReaderPage.tsx');
  assert.match(src, /const loadedRef = useRef\(false\)/);
  assert.match(src, /if \(loadedRef\.current\) saveProgressNow\(chapterRef\.current, scrollFracRef\.current\)/);
  assert.match(src, /const goToPage = \(nextPage: number\) =>/);
  assert.match(src, /goToPage\(safePageIdx \+ 1\)/);
});

test('CanvasPage does not render pointer-capture overlay over EverglowErrorState', () => {
  const src = read('src/features/canvas/CanvasPage.tsx');
  assert.match(src, /\{saved\.error == null && \(\s*<div\s+onPointerDown=\{onDown\}/);
});

test('iOS Safari date/time inputs are directly interactive instead of pointerEvents: none', () => {
  for (const rel of [
    'src/features/calendar/PollsTab.tsx',
    'src/features/subs/AddSubSheet.tsx',
    'src/features/trips/TripListPage.tsx',
    'src/features/journal/AddJournalEntryDialog.tsx',
  ]) {
    const src = read(rel);
    assert.doesNotMatch(src, /type="(?:date|time|datetime-local)"[\s\S]{0,400}pointerEvents:\s*'none'/, `${rel} should not block touch with pointerEvents: none`);
  }
});

test('AnimeXWatchPage updates playerWatchRef in onPlayerProgress and resets slowStart on server switch', () => {
  const src = read('src/features/anime/AnimeXWatchPage.tsx');
  assert.match(src, /playerWatchRef\.current = p\.positionSeconds;/);
  assert.match(src, /if \(p\.positionSeconds > 0\) setSlowStart\(false\);/);
  assert.match(src, /const reportsProgress = Boolean\(st\.offlineBlobUrl\) \|\| Boolean\(currentServer\(\)\?\.supportsResume\);/);
});

test('WatchPartyPage pauses with currentTime on pagehide, ignores initial/older stale clock anchors, and syncs on embed ready', () => {
  const src = read('src/features/watch_party/WatchPartyPage.tsx');
  assert.match(src, /lastObservedAnchorMsRef/);
  assert.match(src, /if \(anchorMs > prev\)/);
  assert.match(src, /if \(!currentRoom \|\| currentRoom\.state !== 'playing'\) return;\s*void \(isHub \? updateCommunityWatchPartyRoom\(roomId, \{\s*state: 'paused',\s*currentTime: clock\.expectedPosition\(currentRoom\)/);
  assert.match(src, /if \(ev\.name === 'ready'\)/);
});

test('aiChat.cancelCurrentReply does not write temporary replies into main assistant conversation', () => {
  const src = read('src/features/ai/aiChat.ts');
  assert.match(src, /private activeRequestTemporary = false;/);
  assert.match(src, /const conv = wasTemporary \? null : this\.repo\.get\('assistant'\);/);
});

test('EverglowGuardian pauses idle timer and clears longPressTimer on unmount', () => {
  const guardian = read('src/features/guardian/EverglowGuardian.tsx');
  const controller = read('src/features/guardian/guardianController.ts');
  assert.match(guardian, /guardianController\.pauseIdle\(\)/);
  assert.match(guardian, /onPointerLeave=/);
  assert.match(controller, /everglow:logout/);
});

test('Service worker notificationclick handles manga_update deep links', () => {
  const vite = read('vite.config.ts');
  assert.match(vite, /manga_update:\s*"\/manga"/);
  assert.match(vite, /if \(data\.type === "manga_update"\)/);
});

test('SoloStudyPage and AddBucketItemSheet reset loading state on error', () => {
  const solo = read('src/features/academy/SoloStudyPage.tsx');
  const bucket = read('src/features/bucket_list/AddBucketItemSheet.tsx');
  assert.match(solo, /finally \{\s*if \(mounted\.current\) setIsReloading\(false\);/);
  // Bucket add now logs + snackbars on failure (and keeps a pendingClientId
  // for idempotent retry); the loading reset is inside that catch.
  assert.match(bucket, /catch \(e\) \{[\s\S]*?Logger\.e\('Bucket add failed', e\);[\s\S]*?setSaving\(false\);/);
  assert.match(bucket, /pendingClientId\.current \?\?= `bucket_/);
});

test('buildMovieSuggestionFromDoc preserves full poster URLs and omits undefined imageUrl for Firestore', () => {
  const src = read('src/features/tonight/tonightService.ts');
  const match = src.match(/export function buildMovieSuggestionFromDoc[\s\S]*?\n\}/);
  assert.ok(match, 'buildMovieSuggestionFromDoc should exist');
  const fnJs = match[0]
    .replace(/^export\s+/, '')
    .replace(/:\s*string/g, '')
    .replace(/:\s*Record<string,\s*unknown>/g, '')
    .replace(/\):\s*TonightOption/, ')');
  const buildMovieSuggestionFromDoc = new Function(`${fnJs}; return buildMovieSuggestionFromDoc;`)();

  const withFullUrl = buildMovieSuggestionFromDoc('m1', {
    tmdbId: 550,
    title: 'Fight Club',
    posterPath: 'https://image.tmdb.org/t/p/w500/pB8BM7pdSp6B6Ih7QZ4DrQ3PmJK.jpg',
  });
  assert.equal(withFullUrl.imageUrl, 'https://image.tmdb.org/t/p/w500/pB8BM7pdSp6B6Ih7QZ4DrQ3PmJK.jpg');

  const withRelPath = buildMovieSuggestionFromDoc('m2', {
    tmdbId: 551,
    title: 'Legacy',
    posterPath: '/legacy.jpg',
  });
  assert.equal(withRelPath.imageUrl, 'https://image.tmdb.org/t/p/w500/legacy.jpg');

  const withEmpty = buildMovieSuggestionFromDoc('m3', {
    tmdbId: 552,
    title: 'No Poster',
    posterPath: '',
  });
  assert.equal('imageUrl' in withEmpty, false);
});

test('BookReaderPage waits for loaded chapters and settled remote sync before saving or applying progress', () => {
  const src = read('src/features/books/BookReaderPage.tsx');
  assert.match(src, /const syncedState = useSourceState\(/);
  assert.match(src, /const syncState = \(\) => \{\s*if \(!book \|\| !remoteSettledRef\.current\) return;/);
  assert.match(src, /const saveProgressNow = \(chapter: number, scroll: number\) => \{\s*if \(!book \|\| !remoteSettledRef\.current\) return;/);
  assert.match(src, /if \(rawText\) \{\s*const saved = loadProgress\(book\.workKey\);/);
  assert.match(src, /if \(!book \|\| syncedState\.loading \|\| chapters\.length === 0 \|\| syncedOnceRef\.current === syncedKey\) return;/);
  assert.match(src, /const latest = loadProgress\(book\.workKey\);\s*if \(latest && latest\.updatedAt > saved\.updatedAt\) return;/);
});

test('playerFailover ladder advances through untried servers, retries when exhausted, and never auto-switches on failure', async () => {
  const { createFailoverState, nextAlternativeProvider, stepFailover } = await import('../src/shared/utils/playerFailover.ts');
  let s = createFailoverState([0, 1, 2], 0);
  const f1 = stepFailover(s, { type: 'failed', reason: 'content-error' });
  assert.equal(f1.action.type, 'show-error');
  assert.equal(f1.state.current, 0, 'failure must not auto-switch servers');
  assert.equal(f1.state.showingError, true);
  assert.equal(nextAlternativeProvider(f1.state), 1);

  const t1 = stepFailover(f1.state, { type: 'try-another' });
  assert.deepEqual(t1.action, { type: 'switch', provider: 1 });
  const t2 = stepFailover(t1.state, { type: 'try-another' });
  assert.deepEqual(t2.action, { type: 'switch', provider: 2 });
  const t3 = stepFailover(t2.state, { type: 'try-another' });
  assert.deepEqual(t3.action, { type: 'retry', provider: 0 });
  assert.equal(t3.state.failed.size, 0);

  const src = read('src/features/anime/AnimeXWatchPage.tsx');
  assert.match(src, /<AnimeXPrimaryButton label="Try another server" icon="swap_horiz" onClick=\{handleTryAnotherServer\} \/>/);
  assert.match(src, /key=\{`player-\$\{url\}-\$\{st\.retrySeq\}`\}/);
  assert.doesNotMatch(src, /\{!contentError && \(\s*<button[\s\S]{0,200}aria-label="Playback settings"/);
});

test('playerProtocol decodes progress, scroll, actions, and rejects mismatched origins', async () => {
  const { decodeInboundPlayerMessage } = await import('../src/shared/utils/playerProtocol.ts');
  const frameUrl = 'https://everglow-stream.khentplaysmoba.workers.dev/proxyAnime?source=everglow&ep=3';
  const origin = 'https://everglow-stream.khentplaysmoba.workers.dev';
  assert.deepEqual(
    decodeInboundPlayerMessage({
      origin,
      frameUrl,
      data: { type: 'animex-progress', position: 42, duration: 1400, episode: 3 },
      allowEverglowProgress: true,
      requireEpisode: true,
      expectedEpisode: 3,
    }),
    { kind: 'progress', positionSeconds: 42, durationSeconds: 1400, episode: 3 },
  );
  assert.equal(
    decodeInboundPlayerMessage({
      origin: 'https://evil.example',
      frameUrl,
      data: { type: 'animex-progress', position: 42, duration: 1400, episode: 3 },
      allowEverglowProgress: true,
    }),
    null,
  );
  assert.deepEqual(
    decodeInboundPlayerMessage({
      origin,
      frameUrl,
      data: 'animex-content-error',
      allowContentError: true,
    }),
    { kind: 'content-error' },
  );
});

test('VideoPlayerPage and AnimeXWatchPage never automatically switch source servers', () => {
  const cinema = read('src/features/cinema/VideoPlayerPage.tsx');
  assert.doesNotMatch(cinema, /startContentCheck|tryNextProvider/);
  assert.match(cinema, /private onIframeLoadError\([\s\S]*?this\.iframeFailed = true;[\s\S]*?\}/);

  const anime = read('src/features/anime/AnimeXWatchPage.tsx');
  const onErrorMatch = anime.match(/const handleContentError = \([\s\S]*?\n  \};/);
  assert.ok(onErrorMatch, 'handleContentError should exist');
  assert.doesNotMatch(onErrorMatch[0], /st\.serverIndex\s*=/);
  assert.match(onErrorMatch[0], /st\.showErrorCard = state\.showingError/);
});

test('SanctuaryPage mergeMessages deduplicates optimistic copies after >45s via clientId, with a 10-minute nearest fallback', () => {
  const src = read('src/features/chat/SanctuaryPage.tsx');
  assert.match(src, /\.\.\.\(failed \? \{\} : \{ timestamp: new Date\(\) \}\)/);
  const match = src.match(/function mergeMessages[\s\S]*?\n\}/);
  assert.ok(match, 'mergeMessages should exist');
  const fnJs = match[0]
    .replace(/:\s*\{\s*merged:\s*ChatMessage\[\];\s*remaining:\s*ChatMessage\[\]\s*\}/g, '')
    .replace(/:\s*ChatMessage\[\]/g, '')
    .replace(/new Set<string>\(\)/g, 'new Set()');
  const mergeMessages = new Function(`${fnJs}; return mergeMessages;`)();
  const t0 = 1_700_000_000_000;
  const server = [{ id: 'srv_1', clientId: 'opt_1', sender: 'clairjassen', text: 'hi', timestamp: new Date(t0 + 60_000) }];
  const staleOpt = [{ id: 'opt_1', clientId: 'opt_1', sender: 'clairjassen', text: 'hi', timestamp: new Date(t0), isOptimistic: true, isFailed: false }];
  // Slow send (>45s): exact clientId match retires the optimistic copy.
  assert.equal(mergeMessages(server, staleOpt).remaining.length, 0);
  // Exact clientId match wins no matter how skewed the clocks are.
  const skewedServer = [{ ...server[0], timestamp: new Date(t0 + 2 * 3600_000) }];
  assert.equal(mergeMessages(skewedServer, staleOpt).remaining.length, 0);
  // Legacy server copy without clientId: nearest same sender+text within 10 minutes.
  const legacyServer = [{ id: 'srv_1', sender: 'clairjassen', text: 'hi', timestamp: new Date(t0 + 60_000) }];
  assert.equal(mergeMessages(legacyServer, staleOpt).remaining.length, 0);
  const distantServer = [{ ...legacyServer[0], timestamp: new Date(t0 + 11 * 60_000) }];
  assert.equal(mergeMessages(distantServer, staleOpt).remaining.length, 1);
});

test('WebTts notifies previous onComplete when interrupted and MotchiWidgets only stops on unmount', () => {
  const tts = read('src/core/system/webTts.ts');
  const widgets = read('src/features/ai/MotchiWidgets.tsx');
  assert.match(tts, /const prevOnComplete = activeOnComplete;/);
  assert.match(widgets, /if \(speakingRef\.current\) WebTts\.stop\(\);/);
});

test('HlsServerPlayer recovers from autoplay blocks without dragging partner back, corrects drift, and WatchParty defaults to couple rooms', () => {
  const hls = read('src/features/watch_party/HlsServerPlayer.tsx');
  const page = read('src/features/watch_party/WatchPartyPage.tsx');
  assert.match(hls, /needsTapToSyncRef\.current = true/);
  assert.match(hls, /aria-label="Tap to sync and play"/);
  assert.match(hls, /if \(needsTapToSyncRef\.current \|\| roomRef\.current\.state === 'playing'\) \{[\s\S]*?return;\s*\}/);
  assert.match(hls, /if \(roomRef\.current\.state !== 'playing'\) return;/);
  // The 5s sync interval only lives while the tab is visible (started/stopped
  // on visibilitychange), and resyncs immediately on becoming visible again.
  assert.match(hls, /window\.setInterval\(tick, 5000\)/);
  assert.match(hls, /document\.hidden\) stop\(\)/);
  assert.match(hls, /Math\.abs\(v\.currentTime - expected\) > 3\.0/);
  assert.match(page, /useState<'hub' \| 'couple'>\('couple'\)/);
});

test('Manga reading list backfills addedAt before the ordered stream, and bookmark creators stamp addedAt', () => {
  // Regression (#738): orderBy('addedAt') in watchKatanaBookmarks made Firestore
  // drop every katana_bookmarks doc without an addedAt field — exactly the docs
  // saveKatanaReadingProgress creates — so the reading list looked deleted.
  // The stream now orders server-side only after
  // migrateKatanaBookmarkAddedAt() backfills missing addedAt (epoch fallback),
  // and undated docs sort last via the epoch fallback in bookmarkFromDoc.
  const src = read('src/features/manga/katanaService.ts');
  const slice = (startMarker, endMarker) => {
    const start = src.indexOf(startMarker);
    assert.ok(start >= 0, `${startMarker} should exist`);
    let end = endMarker ? src.indexOf(endMarker, start + startMarker.length) : src.length;
    if (endMarker === '\nexport ' && end < 0) end = src.length; // last export in the file
    assert.ok(end > start, `${endMarker} should follow ${startMarker}`);
    return src.slice(start, end);
  };

  const watch = slice('export function watchKatanaBookmarks', 'async function getKatanaBookmark');
  assert.match(watch, /migrateKatanaBookmarkAddedAt\(userName\)/);
  assert.match(watch, /orderBy\('addedAt', 'desc'\)/);
  assert.match(watch, /where\('userName', '==', userName\)/);
  // Client-side sort by addedAt stays as a stable tiebreak.
  assert.match(watch, /\.sort\(\(a, b\) => b\.addedAt\.getTime\(\) - a\.addedAt\.getTime\(\)\)/);
  // The migration must backfill from lastReadAt, else epoch (sorts last),
  // scoped to the signed-in user's own docs (cinema rules deny other users').
  const migration = src.slice(src.indexOf('async function migrateKatanaBookmarkAddedAt'), src.indexOf('export function watchKatanaBookmarks'));
  assert.match(migration, /where\('userName', '==', userName\)/);
  assert.match(migration, /lastReadAt/);
  assert.match(migration, /katana_bookmarks/);
  assert.match(migration, /batch\.update\(ref, \{ addedAt: mod\.Timestamp\.fromDate\(added\) \}\)/);
  assert.match(migration, /batch\.commit\(\)/);

  for (const [fn, nextFn] of [
    ['export async function saveKatanaReadingProgress', 'export async function setKatanaLibraryStatus'],
    ['export async function markKatanaChaptersRead', 'export async function clearKatanaReadingProgress'],
    ['export async function setKatanaSeriesCover', '\nexport '],
  ]) {
    const body = slice(fn, nextFn);
    assert.match(body, /addedAt:\s*mod\.Timestamp\.now\(\)/, `${fn} must stamp addedAt when it creates a bookmark doc`);
  }
});

test('AnimeXWatchPage Playback and More actions sheets use sheetBox and reactive store state', () => {
  const src = read('src/features/anime/AnimeXWatchPage.tsx');
  assert.match(src, /const sheetBox: CSSProperties = \{[\s\S]*?background: T\.surfaceRaised,[\s\S]*?maxWidth: 640,/);
  assert.match(src, /function PlaybackControlsSheet\([\s\S]*?const stores = useAnimexStores\(\);[\s\S]*?<div style=\{sheetBox\}>/);
  assert.match(src, /role="switch"\s+aria-checked=\{stores\.autoNext\}/);
  assert.match(src, /role="switch"\s+aria-checked=\{stores\.skipIntro\}/);
  assert.match(src, /aria-label="More actions"[\s\S]*?showModalBottomSheet<void>\(\(close\) => \(\s*<div style=\{sheetBox\}>/);
});
