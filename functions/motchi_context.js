'use strict';

const { getCalendarEvents } = require('./calendar_core.js');

const {
  getDb,
  getAdmin,
  readBoundedJson,
  ttfbSignal,
  _getExternalCache,
  _setExternalCache,
  _EXTERNAL_CACHE_TTLS,
} = require('./common.js');
const { selectBlockKeys, formatChatContext, formatSessionContext, phtDateLabel, phtDateString, PHT_OFFSET_MS } = require('./motchi_core.js');

// Context builders signal failure by returning null (never cached by
// getCachedBlock, which falls back to the stale value if one exists); a
// genuine empty result stays ''. Warns are rate-limited by time so a
// Firestore outage stays visible without flooding the log.
const _builderWarnedAt = new Map();
const _BUILDER_WARN_INTERVAL_MS = 60_000;
function _warnBuilder(builder, err) {
  const now = Date.now();
  const last = _builderWarnedAt.get(builder) || 0;
  if (now - last < _BUILDER_WARN_INTERVAL_MS) return;
  _builderWarnedAt.set(builder, now);
  console.warn(`[motchi_context] ${builder} failed, returning empty context:`, err && err.message ? err.message : err);
}

const _blockCache = new Map();
const _inFlightBlocks = new Map();
const _blockGenerations = new Map();
let _globalGeneration = 0;

function invalidateContextBlock(key) {
  if (!key) {
    _globalGeneration += 1;
    _blockCache.clear();
    _inFlightBlocks.clear();
    return;
  }
  _blockGenerations.set(key, (_blockGenerations.get(key) || 0) + 1);
  _blockCache.delete(key);
  _inFlightBlocks.delete(key);
}

async function getCachedBlock(key, ttlMs, fetcher) {
  const cached = _blockCache.get(key);
  if (cached && (Date.now() - cached.ts) < ttlMs) {
    return cached.value;
  }
  const existing = _inFlightBlocks.get(key);
  if (existing) return existing;
  const globalGen = _globalGeneration;
  const keyGen = _blockGenerations.get(key) || 0;
  const task = (async () => {
    try {
      const value = await fetcher();
      // Builders return null on error: never cache a failure (it would
      // serve empty context for the whole TTL and hide a blip). Fall back
      // to the stale cached value when one exists.
      if (value == null) {
        if (cached && globalGen === _globalGeneration && keyGen === (_blockGenerations.get(key) || 0)) {
          return cached.value;
        }
        return '';
      }
      if (globalGen === _globalGeneration && keyGen === (_blockGenerations.get(key) || 0)) {
        _blockCache.set(key, { ts: Date.now(), value: value || '' });
      }
      return value || '';
    } catch (err) {
      if (cached && globalGen === _globalGeneration && keyGen === (_blockGenerations.get(key) || 0)) {
        return cached.value;
      }
      return '';
    } finally {
      if (_inFlightBlocks.get(key) === task) _inFlightBlocks.delete(key);
    }
  })();
  _inFlightBlocks.set(key, task);
  return task;
}

async function buildContextForFeature(feature, _callerUid, userMessage = '') {
  try {
    let result;
    switch (feature) {
      case 'assistant': {
        const wanted = selectBlockKeys(userMessage || '', 7);
        const fetchers = {
          mood: () => getCachedBlock('mood', 120000, getMoodContext),
          watchlist: () => getCachedBlock('watchlist', 120000, getWatchContext),
          books: () => getCachedBlock('books', 300000, getBooksContext),
          starlight: () => getCachedBlock('starlight', 180000, getStarlightContext),
          chat: () => getCachedBlock('chat', 60000, getRecentChatContext),
          music: () => getCachedBlock('music', 120000, getMusicContext),
          garden: () => getCachedBlock('garden', 300000, getGardenContext),
          canvas: () => getCachedBlock('canvas', 300000, getCanvasContext),
          play_zone: () => getCachedBlock('play_zone', 300000, getPlayZoneContext),
          relationship: () => getCachedBlock('relationship', 600000, getRelationshipStats),
          activity: () => getCachedBlock('activity', 60000, getRecentActivity),
          sessions: () => getCachedBlock('sessions', 120000, getSessionHistoryContext),
          calendar: () => getCachedBlock('calendar', 300000, getCalendarContext),
          journal: () => getCachedBlock('journal', 180000, getJournalContext),
          bucket: () => getCachedBlock('bucket', 300000, getBucketContext),
          travel: () => getCachedBlock('travel', 300000, getTravelContext),
          wellness: () => getCachedBlock('wellness', 180000, getWellnessContext),
          budget: () => typeof getBudgetContext === 'function' ? getCachedBlock('budget', 300000, getBudgetContext) : Promise.resolve(''),
          subs: () => getCachedBlock('subs', 300000, getSubsContext),
        };
        const ordered = Object.keys(fetchers).filter((k) => wanted.includes(k));
        const values = await Promise.all(ordered.map((k) => fetchers[k]()));
        result = [getProactiveContext(), ...values].filter(Boolean).join('\n\n');
        break;
      }
      case 'guardian':
        result = await getCachedBlock('mood', 120000, getMoodContext);
        break;
      case 'recommendations': {
        const [watch, books, trending, nowPlaying, upcoming] = await Promise.all([
          getCachedBlock('watchlist', 120000, getWatchContext),
          getCachedBlock('books', 300000, getBooksContext),
          getTrendingMovies(),
          getNowPlayingMovies(),
          getUpcomingMovies(),
        ]);
        result = [watch, books, trending, nowPlaying, upcoming].filter(Boolean).join('\n\n');
        break;
      }
      case 'date_ideas': {
        const [mood2, starlight] = await Promise.all([
          getCachedBlock('mood', 120000, getMoodContext),
          getCachedBlock('starlight', 180000, getStarlightContext),
        ]);
        result = [mood2, starlight].filter(Boolean).join('\n\n');
        break;
      }
      default:
        result = '';
        break;
    }

    return result;
  } catch (e) {
    console.warn('buildContextForFeature error:', e.message);
    return '';
  }
}

function getProactiveContext(nowMs = Date.now()) {
  const pht = new Date(nowMs + PHT_OFFSET_MS);
  const y = pht.getUTCFullYear();
  const todayUTC = Date.UTC(y, pht.getUTCMonth(), pht.getUTCDate());
  const daysUntil = (month, day) =>
    Math.ceil((Date.UTC(y, month, day) - todayUTC) / 86400000);

  const parts = [`Today is ${phtDateLabel(nowMs)} (Philippine time).`];

  const annivDays = daysUntil(1, 14);
  if (annivDays > 0 && annivDays <= 30) parts.push(`💕 Anniversary in ${annivDays} days (Feb 14)`);
  else if (annivDays === 0) parts.push(`💕 ANNIVERSARY TODAY (Feb 14)!`);

  const officialDays = daysUntil(8, 26);
  if (officialDays > 0 && officialDays <= 30) parts.push(`💍 Official anniversary in ${officialDays} days (Sep 26)`);
  else if (officialDays === 0) parts.push(`💍 OFFICIAL ANNIVERSARY TODAY (Sep 26)!`);

  const toKhent = daysUntil(9, 26);
  const toClair = daysUntil(1, 21);
  if (toKhent === 0) parts.push('🎂 Dada\'s birthday TODAY!');
  else if (toKhent > 0 && toKhent <= 30) parts.push(`Dada's birthday in ${toKhent} days 🎂`);
  if (toClair === 0) parts.push('🎂 Mama\'s birthday TODAY!');
  else if (toClair > 0 && toClair <= 30) parts.push(`Mama's birthday in ${toClair} days 🎂`);

  return parts.join(' ');
}

async function getMoodContext() {
  try {
    const db = getDb();
    const usernames = ['khentsgdz', 'clairjassen'];
    const snapshots = await Promise.all(
      usernames.map((username) =>
        db.collection('moods')
          .where('username', '==', username)
          .orderBy('timestamp', 'desc')
          .limit(5)
          .get(),
      ),
    );
    const moodParts = [];
    snapshots.forEach((snapshot, idx) => {
      if (!snapshot.empty) {
        const moods = snapshot.docs.map(doc => {
          const d = doc.data();
          return `${d.moodEmoji || '💭'} ${d.mood || d.moodLabel || 'okay'}`;
        }).join(', ');
        moodParts.push(`${usernames[idx]}: ${moods}`);
      }
    });
    return moodParts.length ? `Recent moods:\n${moodParts.join('\n')}` : '';
  } catch (err) { _warnBuilder('getMoodContext', err); return null; }
}

async function getWatchContext() {
  try {
    const db = getDb();
    const usernames = ['khentsgdz', 'clairjassen'];
    const snapshots = await Promise.all(
      usernames.map((username) =>
        db.collection('watch_list')
          .where('userName', '==', username)
          .orderBy('addedAt', 'desc')
          .limit(10)
          .get(),
      ),
    );
    const watchParts = [];
    snapshots.forEach((snapshot, idx) => {
      if (!snapshot.empty) {
        const items = snapshot.docs.map(doc => {
          const d = doc.data();
          return `${d.title || 'Unknown'} (${d.mediaType || 'movie'}) - ${d.status || 'plan to watch'}`;
        }).join('\n');
        watchParts.push(`${usernames[idx]}'s watchlist:\n${items}`);
      }
    });
    return watchParts.length ? watchParts.join('\n\n') : '';
  } catch (err) { _warnBuilder('getWatchContext', err); return null; }
}

function getTmdbKey() {
  return process.env.TMDB_API_KEY || '';
}

async function getTrendingMovies() {
  const cacheKey = 'trending:movie:week';
  const cached = _getExternalCache(cacheKey, _EXTERNAL_CACHE_TTLS.trending);
  if (cached) return cached;
  try {
    const key = getTmdbKey();
    const ttfb = ttfbSignal(8000);
    let res;
    try {
      res = await fetch(
        `https://api.themoviedb.org/3/trending/movie/week?api_key=${key}`,
        { signal: ttfb.signal },
      );
    } finally {
      ttfb.clear();
    }
    if (!res.ok) return '';
    const data = await readBoundedJson(res);
    if (!data?.results?.length) return '';
    const movies = data.results.slice(0, 15).map(m =>
      `${m.title} (${(m.release_date || '').slice(0, 4)}) — ${(m.overview || '').slice(0, 200)}`
    ).join('\n');
    const result = `Trending movies this week:\n${movies}`;
    _setExternalCache(cacheKey, result);
    return result;
  } catch (err) { _warnBuilder('getTrendingMovies', err); return null; }
}

async function getNowPlayingMovies() {
  const cacheKey = 'tmdb:now_playing:PH';
  const cached = _getExternalCache(cacheKey, _EXTERNAL_CACHE_TTLS.trending);
  if (cached) return cached;
  try {
    const key = getTmdbKey();
    const ttfb = ttfbSignal(8000);
    let res;
    try {
      res = await fetch(
        `https://api.themoviedb.org/3/movie/now_playing?api_key=${key}&region=PH`,
        { signal: ttfb.signal },
      );
    } finally {
      ttfb.clear();
    }
    if (!res.ok) return '';
    const data = await readBoundedJson(res);
    if (!data?.results?.length) return '';
    const movies = data.results.slice(0, 12).map(m =>
      `${m.title} (${(m.release_date || '').slice(0, 4)}) — ${(m.overview || '').slice(0, 200)}`
    ).join('\n');
    const result = `Now playing in theaters:\n${movies}`;
    _setExternalCache(cacheKey, result);
    return result;
  } catch (err) { _warnBuilder('getNowPlayingMovies', err); return null; }
}

async function getUpcomingMovies() {
  const cacheKey = 'tmdb:upcoming:PH';
  const cached = _getExternalCache(cacheKey, _EXTERNAL_CACHE_TTLS.trending);
  if (cached) return cached;
  try {
    const key = getTmdbKey();
    const ttfb = ttfbSignal(8000);
    let res;
    try {
      res = await fetch(
        `https://api.themoviedb.org/3/movie/upcoming?api_key=${key}&region=PH`,
        { signal: ttfb.signal },
      );
    } finally {
      ttfb.clear();
    }
    if (!res.ok) return '';
    const data = await readBoundedJson(res);
    if (!data?.results?.length) return '';
    const movies = data.results.slice(0, 12).map(m =>
      `${m.title} (${(m.release_date || '').slice(0, 4)}) — ${(m.overview || '').slice(0, 200)}`
    ).join('\n');
    const result = `Coming soon:\n${movies}`;
    _setExternalCache(cacheKey, result);
    return result;
  } catch (err) { _warnBuilder('getUpcomingMovies', err); return null; }
}

async function getBooksContext() {
  try {
    const db = getDb();
    const snapshot = await db.collection('our_books').limit(12).get();
    if (snapshot.empty) return '';
    const books = snapshot.docs.map(doc => {
      const d = doc.data();
      const readBy = [];
      if (d.khentReadAt) readBy.push('Khent');
      if (d.clairReadAt) readBy.push('Clair');
      const readStr = readBy.length ? ` [read by ${readBy.join(', ')}]` : '';
      return `${d.title || 'Unknown'} by ${d.author || ''} (added by ${d.addedBy || ''})${readStr}`;
    }).join('\n');
    return `Books:\n${books}`;
  } catch (err) { _warnBuilder('getBooksContext', err); return null; }
}

async function getStarlightContext() {
  try {
    const db = getDb();
    const snapshot = await db.collection('starlight_jar')
      .orderBy('timestamp', 'desc')
      .limit(12)
      .get();
    if (snapshot.empty) return '';
    const notes = snapshot.docs.map(doc => {
      const d = doc.data();
      const content = String(d.content || '').slice(0, 200);
      return `- "${content}" — ${d.author || ''}`;
    }).join('\n');
    return `Starlight Jar notes (recent):\n${notes}`;
  } catch (err) { _warnBuilder('getStarlightContext', err); return null; }
}

async function getRecentChatContext() {
  try {
    const db = getDb();
    const snapshot = await db.collection('sanctuary_messages')
      .orderBy('timestamp', 'desc')
      .limit(20)
      .get();
    if (snapshot.empty) return '';
    const lines = snapshot.docs.map(doc => {
      const d = doc.data();
      return `${d.sender || d.username || d.senderUid || 'user'}: ${d.text || d.content || ''}`;
    }).toReversed();
    return formatChatContext(lines);
  } catch (err) { _warnBuilder('getRecentChatContext', err); return null; }
}

async function getMusicContext() {
  try {
    const db = getDb();
    const snapshot = await db.collection('music')
      .orderBy('addedAt', 'desc')
      .limit(15)
      .get();
    if (snapshot.empty) return '';
    const songs = snapshot.docs.map(doc => {
      const d = doc.data();
      return `${d.title || 'Unknown'} by ${d.artist || 'Unknown'}`;
    }).join('\n');
    return `Recent music:\n${songs}`;
  } catch (err) { _warnBuilder('getMusicContext', err); return null; }
}

async function getGardenContext() {
  try {
    const db = getDb();
    const usersSnap = await db.collection('users')
      .where('username', 'in', ['khentsgdz', 'clairjassen'])
      .get();
    if (usersSnap.empty) return '';
    const lines = [];
    for (const u of usersSnap.docs) {
      const uname = String(u.data()?.username || '');
      const statsSnap = await db.collection('users').doc(u.id).collection('garden_stats').doc('stats').get();
      if (!statsSnap.exists) continue;
      const d = statsSnap.data() || {};
      lines.push(`${uname}: ${d.plantType || 'lily'} (stage ${Number(d.currentStage) || 0}, streak ${Number(d.streakCount) || 0})`);
    }
    return lines.length ? `Garden:\n${lines.join('\n')}` : '';
  } catch (err) { _warnBuilder('getGardenContext', err); return null; }
}

async function getRecentActivity() {
  try {
    const db = getDb();
    const snapshot = await db.collection('recent_activity')
      .orderBy('timestamp', 'desc')
      .limit(10)
      .get();
    if (snapshot.empty) return '';
    const activities = snapshot.docs.map(doc => {
      const d = doc.data();
      return `- ${d.description || d.activity || d.text || ''}`;
    }).join('\n');
    return `Recent activity:\n${activities}`;
  } catch (err) { _warnBuilder('getRecentActivity', err); return null; }
}

async function getCanvasContext() {
  try {
    const db = getDb();
    const snapshot = await db.collection('canvas_strokes')
      .orderBy('createdAt', 'desc')
      .limit(20)
      .get();
    if (snapshot.empty) return '';
    const byUser = {};
    const notes = [];
    for (const doc of snapshot.docs) {
      const d = doc.data() || {};
      const who = d.userId || 'unknown';
      byUser[who] = (byUser[who] || 0) + 1;
      if (typeof d.text === 'string' && d.text.trim()) notes.push(`"${d.text.trim().slice(0, 80)}" by ${who}`);
    }
    const summary = Object.entries(byUser).map(([u, n]) => `${u}: ${n} strokes`).join(', ');
    const notePart = notes.length ? `; notes: ${notes.slice(0, 3).join(', ')}` : '';
    return `Canvas activity:\n${summary}${notePart}`;
  } catch (err) { _warnBuilder('getCanvasContext', err); return null; }
}

async function getPlayZoneContext() {
  try {
    const db = getDb();
    const snapshot = await db.collection('playzone_scores')
      .orderBy('playedAt', 'desc')
      .limit(12)
      .get();
    if (snapshot.empty) return '';
    const scores = snapshot.docs.map(doc => {
      const d = doc.data();
      return `${d.game || 'Game'}: ${d.score || ''} (${d.player || ''})`;
    }).join('\n');
    return `PlayZone:\n${scores}`;
  } catch (err) { _warnBuilder('getPlayZoneContext', err); return null; }
}

async function getRelationshipStats() {
  try {
    const db = getDb();
    const snapshot = await db.collection('relationship_stats')
      .orderBy('updatedAt', 'desc')
      .limit(1)
      .get();
    if (snapshot.empty) return '';
    const d = snapshot.docs[0].data();
    const stats = [];
    if (d.daysTogether) stats.push(`Days together: ${d.daysTogether}`);
    if (d.messagesExchanged) stats.push(`Messages: ${d.messagesExchanged}`);
    return stats.length ? `Relationship:\n${stats.join('\n')}` : '';
  } catch (err) { _warnBuilder('getRelationshipStats', err); return null; }
}

async function getSessionHistoryContext() {
  try {
    const db = getDb();
    const snapshot = await db.collection('ai_memories')
      .doc('shared')
      .collection('sessions')
      .orderBy('createdAt', 'desc')
      .limit(12)
      .get();
    if (snapshot.empty) return '';

    const summaries = [];
    const recentSessions = [];
    for (const doc of snapshot.docs) {
      const data = doc.data();
      if (data.hasSummary && data.summary) {
        summaries.push(data.summary);
      } else if (data.messages && data.messages.length > 0) {
        recentSessions.push(data.messages);
      }
    }

    return formatSessionContext(summaries, recentSessions);
  } catch (err) { _warnBuilder('getSessionHistoryContext', err); return null; }
}

async function getCalendarContext() {
  try {
    const db = getDb();
    const now = new Date();
    const end = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
    const events = await getCalendarEvents(db, getAdmin().firestore.Timestamp, now, end, 12);
    if (!events.length) return '';
    const lines = events.map(v => {
      const dt = new Date(v.date.getTime() + PHT_OFFSET_MS).toISOString().slice(0,10);
      return `${dt} ${v.title || 'Untitled'} (${v.type || 'event'}) ${v.location ? '@'+v.location : ''}`.trim();
    }).join('\n');
    return `Upcoming calendar (14d):\n${lines}`;
  } catch (err) { _warnBuilder('getCalendarContext', err); return null; }
}

async function getJournalContext() {
  try {
    const db = getDb();
    const snap = await db.collection('journal_entries').orderBy('createdAt','desc').limit(8).get();
    if (snap.empty) return '';
    const lines = snap.docs.map(d => {
      const v = d.data();
      const preview = v.isLocked ? '[Sealed — ask before opening]' : (v.content || '').slice(0, 120).replace(/\n/g, ' ');
      return `${v.title || 'Untitled'} (${v.category||'daily'}) by ${v.author||''} - ${preview}`;
    }).join('\n');
    return `Recent journal:\n${lines}`;
  } catch (err) { _warnBuilder('getJournalContext', err); return null; }
}

async function getBucketContext() {
  try {
    const db = getDb();
    const snap = await db.collection('bucket_list').orderBy('createdAt','desc').limit(12).get();
    if (snap.empty) return '';
    const lines = snap.docs.map(d => {
      const v = d.data();
      return `${v.title || ''} [${v.status||'wish'}] ${v.category||''} ${v.dueDate?.toDate ? '(due '+phtDateString(v.dueDate.toDate().getTime())+')' : ''}`;
    }).join('\n');
    return `Bucket list (recent):\n${lines}`;
  } catch (err) { _warnBuilder('getBucketContext', err); return null; }
}

async function getTravelContext() {
  try {
    const db = getDb();
    const snap = await db.collection('travel_trips').orderBy('startDate','asc').limit(6).get();
    if (snap.empty) return '';
    const lines = snap.docs.map(d => {
      const v = d.data();
      const s = v.startDate?.toDate ? phtDateString(v.startDate.toDate().getTime()) : '';
      const e = v.endDate?.toDate ? phtDateString(v.endDate.toDate().getTime()) : '';
      return `${v.title || 'Trip'} ${s}-${e} (${v.status||'planning'})`;
    }).join('\n');
    return `Trips:\n${lines}`;
  } catch (err) { _warnBuilder('getTravelContext', err); return null; }
}

async function getWellnessContext() {
  try {
    const db = getDb();
    const snap = await db.collection('habits').where('isActive','==',true).limit(10).get();
    if (snap.empty) return '';
    const lines = snap.docs.map(d => {
      const v = d.data();
      return `${v.title||''} (${v.category||'health'}) streak:${v.streak||0}`;
    }).join('\n');
    return `Active habits:\n${lines}`;
  } catch (err) { _warnBuilder('getWellnessContext', err); return null; }
}

async function getSubsContext() {
  try {
    const db = getDb();
    const snap = await db.collection('subscriptions').orderBy('createdAt','desc').limit(20).get();
    if (snap.empty) return '';
    const { subNextRenewal } = require('./motchi_exec_planning.js');
    const now = new Date();
    const today = new Date(phtDateString(now.getTime()));
    const rows = snap.docs.map(d => {
      const v = d.data() || {};
      const stored = v.renewalDate?.toDate?.() instanceof Date ? v.renewalDate.toDate() : null;
      const next = subNextRenewal(stored, v.cycle === 'yearly' ? 'yearly' : 'monthly', now);
      const days = Math.round((next - today) / 86400000);
      const when = days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days}d`;
      return { line: `${v.name || 'Sub'} ₱${Number(v.price) || 0}${v.cycle === 'yearly' ? '/yr' : '/mo'} paid by ${v.payer || 'shared'}, renews ${when}`, days };
    }).sort((a, b) => a.days - b.days);
    return `Subscriptions:\n${rows.map(r => r.line).join('\n')}`;
  } catch (err) { _warnBuilder('getSubsContext', err); return null; }
}

async function getBudgetContext() {
  try {
    const db = getDb();
    const now = new Date();
    const month = phtDateString(now.getTime()).slice(0, 7);
    const start = new Date(`${month}-01T00:00:00+08:00`);
    const snap = await db.collection('budget_transactions')
      .where('createdAt', '>=', getAdmin().firestore.Timestamp.fromDate(start))
      .orderBy('createdAt', 'desc').limit(10).get();
    if (snap.empty) return '';
    const lines = snap.docs.map(d => {
      const v = d.data();
      return `${v.type || 'expense'}: ${v.category || 'Other'} ₱${Number(v.amount) || 0} by ${v.author || ''}${v.note ? ' — ' + v.note : ''}`;
    }).join('\n');
    return `Recent spending (this month):\n${lines}`;
  } catch (err) { _warnBuilder('getBudgetContext', err); return null; }
}

module.exports = {
  buildContextForFeature,
  getProactiveContext,
  getTmdbKey,
  invalidateContextBlock,
  getMoodContext,
  getWatchContext,
  getRecentChatContext,
};
