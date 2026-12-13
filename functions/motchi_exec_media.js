'use strict';

const { createHash } = require('node:crypto');
const { fetchModelJson, readBoundedJson, ttfbSignal } = require('./common.js');

async function upsertWatchlistItem(ctx, { tmdbId, title, mediaType, posterUrl }) {
    const col = ctx.db.collection('watch_list');
    const existingSnap = await col
      .where('tmdbId', '==', tmdbId)
      .where('userName', '==', ctx.callerUid)
      .limit(10)
      .get();
    const existing = (existingSnap.docs || []).find((d) => {
      const data = d.data() || {};
      const src = data.source || 'tmdb';
      const mt = data.mediaType || 'movie';
      return src === 'tmdb' && mt === mediaType;
    });
    if (existing) {
      await existing.ref.update({
        title,
        posterUrl,
        posterPath: posterUrl || null,
      });
      return { alreadyExisted: true };
    }
    await col.add({
      tmdbId,
      title,
      mediaType,
      posterUrl,
      posterPath: posterUrl || null,
      userName: ctx.callerUid,
      addedBy: ctx.callerUid,
      addedAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
      status: 'to-watch',
      source: 'tmdb',
      isAnime: false,
    });
    return { alreadyExisted: false };
}

function matchWatchlistDocs(docs, title) {
    const qLower = title.trim().toLowerCase();
    const exact = docs.filter((d) => (d.data().title || '').trim().toLowerCase() === qLower);
    if (exact.length > 0) return exact;
    return docs.filter((d) => {
      const t = (d.data().title || '').trim().toLowerCase();
      return t.length > 0 && (t.includes(qLower) || qLower.includes(t));
    });
}

async function exec_add_to_watchlist(ctx, args) {
    const rawMediaType = String(args.media_type || 'movie').toLowerCase();
    const mediaType = ['movie', 'tv', 'multi'].includes(rawMediaType) ? rawMediaType : 'movie';
    const rawId = args.tmdb_id ?? args.tmdbId;
    const providedId = rawId !== undefined && rawId !== null && rawId !== '' ? Number(rawId) : null;
    if (providedId !== null) {
      if (!Number.isInteger(providedId) || providedId <= 0) {
        return JSON.stringify({ error: 'Invalid TMDB ID' });
      }
      const detailType = mediaType === 'tv' ? 'tv' : 'movie';
      const detailKey = `tmdb:detail:${detailType}:${providedId}`;
      let detail;
      const cachedDetail = ctx.cacheGet(detailKey, ctx.cacheTTLs.tmdb);
      if (cachedDetail) {
        detail = cachedDetail;
      } else {
        detail = await fetchModelJson(
          `https://api.themoviedb.org/3/${detailType}/${providedId}?api_key=${ctx.getTmdbKey()}`,
          { timeoutMs: 10000 },
          `TMDB ID ${providedId} lookup failed for ${detailType}`,
        );
        if (detail.error) {
          const code = /\(HTTP (\d+)\)/.exec(detail.error);
          const status = code ? Number(code[1]) : 0;
          return JSON.stringify({
            error: status === 404
              ? `TMDB ID ${providedId} not found for ${detailType}`
              : `TMDB lookup failed for ID ${providedId} (${detailType})`,
          });
        }
        ctx.cacheSet(detailKey, detail);
      }
      const title = detail.title || detail.name || String(args.title || '').trim();
      if (!title) return JSON.stringify({ error: 'No title found for that TMDB ID' });
      const posterUrl = detail.poster_path ? `https://image.tmdb.org/t/p/w500${detail.poster_path}` : '';
      const { alreadyExisted } = await upsertWatchlistItem(ctx, {
        tmdbId: providedId,
        title,
        mediaType: detailType,
        posterUrl,
      });
      return JSON.stringify({
        success: true,
        title,
        tmdbId: providedId,
        ...(alreadyExisted ? { already_in_watchlist: true } : {}),
      });
    }
    const queryRaw = String(args.title || '').trim();
    if (!queryRaw) return JSON.stringify({ error: 'No title provided' });
    const tmdbCacheKey = `tmdb:add:${mediaType}:${queryRaw.toLowerCase()}`;
    let tmdbData;
    const cachedTmdb = ctx.cacheGet(tmdbCacheKey, ctx.cacheTTLs.tmdb);
    if (cachedTmdb) {
      tmdbData = cachedTmdb;
    } else {
      tmdbData = await fetchModelJson(
        `https://api.themoviedb.org/3/search/${mediaType}?query=${encodeURIComponent(queryRaw)}&api_key=${ctx.getTmdbKey()}`,
        { timeoutMs: 10000 },
        'TMDB search failed',
      );
      if (tmdbData.error) return JSON.stringify(tmdbData);
      ctx.cacheSet(tmdbCacheKey, tmdbData);
    }
    const results = (tmdbData.results || []).filter(r => r.title || r.name);
    if (results.length === 0) return JSON.stringify({ error: `No results found for "${queryRaw}"` });
    const qLower = queryRaw.toLowerCase();
    const exact = results.find(r => (r.title || r.name || '').toLowerCase() === qLower);
    const substringMatches = results.filter(r => {
      const t = (r.title || r.name || '').trim().toLowerCase();
      return t.length > 0 && (t.includes(qLower) || qLower.includes(t));
    }).slice(0, 3);
    const isAmbiguous = !exact && substringMatches.length >= 2;
    if (isAmbiguous) {
      const candidates = substringMatches.map(r => ({
        tmdbId: r.id,
        title: r.title || r.name,
        year: (r.release_date || r.first_air_date || '').slice(0, 4),
        mediaType: r.media_type || mediaType,
        overview: (r.overview || '').slice(0, 180),
        popularity: r.popularity || 0,
      }));
      return JSON.stringify({
        needs_confirmation: true,
        message: `Found multiple matches for "${queryRaw}". Ask the user which one they mean and re-call add_to_watchlist with the chosen tmdb_id.`,
        candidates,
      });
    }
    const result = exact || results[0];
    const posterUrl = result.poster_path ? `https://image.tmdb.org/t/p/w500${result.poster_path}` : '';
    const resolvedType = result.media_type || (mediaType === 'multi' ? 'movie' : mediaType);
    const { alreadyExisted } = await upsertWatchlistItem(ctx, {
      tmdbId: result.id,
      title: result.title || result.name,
      mediaType: resolvedType,
      posterUrl,
    });
    return JSON.stringify({
      success: true,
      title: result.title || result.name,
      tmdbId: result.id,
      ...(alreadyExisted ? { already_in_watchlist: true } : {}),
    });
}

async function exec_search_movies(ctx, args) {
    const queryRaw = String(args.query || '').trim();
    if (!queryRaw) return JSON.stringify({ results: [] });
    const rawMediaType = String(args.media_type || 'multi').toLowerCase();
    const endpoint = ['movie', 'tv', 'multi'].includes(rawMediaType) ? rawMediaType : 'multi';
    const cacheKey = `tmdb:search:${endpoint}:${queryRaw.toLowerCase()}`;
    let tmdbData;
    const cached = ctx.cacheGet(cacheKey, ctx.cacheTTLs.tmdb);
    if (cached) {
      tmdbData = cached;
    } else {
      tmdbData = await fetchModelJson(
        `https://api.themoviedb.org/3/search/${endpoint}?query=${encodeURIComponent(queryRaw)}&api_key=${ctx.getTmdbKey()}`,
        { timeoutMs: 10000 },
        'TMDB search failed',
      );
      if (tmdbData.error) return JSON.stringify(tmdbData);
      ctx.cacheSet(cacheKey, tmdbData);
    }
    const results = (tmdbData.results || []).slice(0, 8).map(r => ({
      id: r.id,
      title: r.title || r.name,
      year: (r.release_date || r.first_air_date || '').slice(0, 4),
      mediaType: r.media_type || (endpoint === 'multi' ? 'movie' : endpoint),
      overview: (r.overview || '').slice(0, 400),
    }));
    return JSON.stringify({ results });
}

async function exec_get_watchlist(ctx, args) {
    const limit = Math.min(args.limit || 15, 40);
    const usernames = ['khentsgdz', 'clairjassen'];
    const snapshots = await Promise.all(
      usernames.map((username) =>
        ctx.db.collection('watch_list')
          .where('userName', '==', username)
          .orderBy('addedAt', 'desc')
          .limit(limit)
          .get(),
      ),
    );
    const parts = [];
    snapshots.forEach((snapshot, idx) => {
      const username = usernames[idx];
      const items = snapshot.docs.map(d => {
        const x = d.data();
        return `${x.title || 'Unknown'} (${x.mediaType || 'movie'}) - ${x.status || 'plan to watch'}`;
      });
      if (items.length) parts.push(`${username}'s watchlist:\n${items.join('\n')}`);
    });
    return JSON.stringify({ watchlist: parts.length ? parts.join('\n\n') : 'Watchlist is empty' });
}

async function exec_mark_watchlist_item_watched(ctx, args) {
    const title = (args.title || '').trim();
    if (!title) return JSON.stringify({ error: 'No title provided' });
    const snapshot = await ctx.db.collection('watch_list')
      .where('userName', 'in', ['khentsgdz', 'clairjassen'])
      .limit(200)
      .get();
    const matches = matchWatchlistDocs(snapshot.docs, title);
    if (matches.length === 0) {
      return JSON.stringify({ error: `No watchlist item found for "${title}"` });
    }
    const batch = ctx.db.batch();
    for (const doc of matches) {
      batch.update(doc.ref, {
        status: 'watched',
        watchedBy: ctx.callerUid,
        watchedAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
        progressUpdatedAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
    return JSON.stringify({
      success: true,
      title: matches[0].data().title || title,
      updated: matches.length,
    });
}

async function exec_remove_from_watchlist(ctx, args) {
    const title = String(args.title || '').trim();
    const tid = args.tmdb_id ? Number(args.tmdb_id) : (args.tmdbId ? Number(args.tmdbId) : null);
    if (!title && !tid) return JSON.stringify({ error: 'Provide title or tmdb_id' });
    let snap;
    if (tid) {
      snap = await ctx.db.collection('watch_list')
        .where('tmdbId', '==', tid)
        .where('userName', 'in', ['khentsgdz', 'clairjassen'])
        .limit(5)
        .get();
    } else {
      snap = await ctx.db.collection('watch_list')
        .where('userName', 'in', ['khentsgdz', 'clairjassen'])
        .limit(200)
        .get();
    }
    let matches = snap.docs;
    if (!tid) {
      matches = matchWatchlistDocs(snap.docs, title);
    }
    if (matches.length === 0) return JSON.stringify({ error: `No watchlist item found for "${title || tid}"` });
    const allTitles = matches.map(d => d.data().title || '');
    if (!args.confirm) {
      return JSON.stringify({
        needs_confirmation: true,
        message: `Remove from watchlist? ${allTitles.join(', ')} — re-call remove_from_watchlist with confirm:true to proceed.`,
        preview: allTitles,
        count: matches.length,
      });
    }
    const batch = ctx.db.batch();
    for (const doc of matches) batch.delete(doc.ref);
    await batch.commit();
    return JSON.stringify({ success: true, removed: allTitles, count: matches.length });
}

const ANILIST_SEARCH_QUERY = `
query ($search: String, $perPage: Int) {
  Page(page: 1, perPage: $perPage) {
    media(search: $search, type: ANIME, sort: POPULARITY_DESC) {
      id
      idMal
      title { romaji english }
      episodes
      averageScore
      status
      description
      genres
    }
  }
}
`;

async function fetchAniListAnime(query, limit = 5) {
  const ttfb = ttfbSignal(6000);
  let res;
  try {
    res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({
        query: ANILIST_SEARCH_QUERY,
        variables: { search: query, perPage: limit },
      }),
      signal: ttfb.signal,
    });
  } finally {
    ttfb.clear();
  }
  if (!res.ok) throw new Error(`AniList HTTP ${res.status}`);
  const data = await readBoundedJson(res);
  if (data == null) throw new Error('AniList request aborted');
  const list = data?.data?.Page?.media;
  if (!Array.isArray(list)) return [];
  return list.map((a) => {
    const rawDesc = a.description || '';
    const cleanSynopsis = rawDesc
      .replace(/<[^>]*>/g, '')
      .replace(/&quot;/g, '"')
      .replace(/&#039;/g, "'")
      .replace(/&amp;/g, '&')
      .trim()
      .slice(0, 300);
    return {
      title: a.title?.english || a.title?.romaji || 'Unknown',
      titleEnglish: a.title?.english || null,
      episodes: a.episodes || null,
      score: a.averageScore ? Math.round(a.averageScore) / 10 : null,
      status: a.status || null,
      synopsis: cleanSynopsis,
      genres: Array.isArray(a.genres) ? a.genres : [],
      malId: a.idMal || null,
    };
  });
}

async function fetchJikanAnime(query, limit = 5) {
  const ttfb = ttfbSignal(5000);
  let animeRes;
  try {
    animeRes = await fetch(
      `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(query)}&limit=${limit}&sfw=true`,
      { signal: ttfb.signal },
    );
  } finally {
    ttfb.clear();
  }
  if (!animeRes.ok) throw new Error(`Jikan HTTP ${animeRes.status}`);
  const animeData = await readBoundedJson(animeRes);
  if (animeData == null) throw new Error('Jikan request aborted');
  return (animeData.data || []).slice(0, limit).map((a) => ({
    title: a.title,
    titleEnglish: a.title_english || null,
    episodes: a.episodes || null,
    score: a.score || null,
    status: a.status || null,
    synopsis: (a.synopsis || '').slice(0, 300),
    genres: (a.genres || []).map((g) => g.name),
    malId: a.mal_id || null,
  }));
}

async function exec_search_anime(ctx, args) {
    const queryRaw = String(args.query || '').trim();
    if (!queryRaw) return JSON.stringify({ results: [] });
    const aKey = `anime:search:${queryRaw.toLowerCase()}`;
    const cachedAnime = ctx.cacheGet(aKey, ctx.cacheTTLs.anime);
    if (cachedAnime) {
      return JSON.stringify({ results: cachedAnime });
    }

    let anime = [];
    try {
      anime = await fetchAniListAnime(queryRaw, 5);
    } catch (_) {
    }

    if (anime.length === 0) {
      try {
        anime = await fetchJikanAnime(queryRaw, 5);
      } catch (_) {
      }
    }

    if (anime.length > 0) {
      ctx.cacheSet(aKey, anime);
    }
    return JSON.stringify({ results: anime });
}

async function exec_search_books(ctx, args) {
    const queryRaw = String(args.query || '').trim();
    if (!queryRaw) return JSON.stringify({ results: [] });
    const bKey = `books:search:${queryRaw.toLowerCase()}`;
    let searchData;
    const cachedBooks = ctx.cacheGet(bKey, ctx.cacheTTLs.books);
    if (cachedBooks) {
      searchData = cachedBooks;
    } else {
      searchData = await fetchModelJson(
        `https://openlibrary.org/search.json?q=${encodeURIComponent(queryRaw)}&limit=5&fields=key,title,author_name,first_publish_year,isbn,cover_i`,
        { timeoutMs: 10000 },
        'Book search failed',
      );
      if (searchData.error) return JSON.stringify(searchData);
      ctx.cacheSet(bKey, searchData);
    }
    const books = (searchData.docs || []).slice(0, 5).map(b => ({
      title: b.title,
      authors: (b.author_name || []).slice(0, 2).join(', '),
      year: b.first_publish_year || null,
      coverId: b.cover_i || null,
      openLibraryKey: b.key || null,
    }));
    return JSON.stringify({ results: books });
}

async function exec_add_book_to_our_books(ctx, args) {
    const queryRaw = String(args.query || '').trim();
    if (!queryRaw) return JSON.stringify({ error: 'No query provided' });
    const providedKey = args.open_library_key || args.openLibraryKey || null;
    const abKey = `books:add:${queryRaw.toLowerCase()}`;
    let searchData;
    const cachedAb = ctx.cacheGet(abKey, ctx.cacheTTLs.books);
    if (cachedAb) {
      searchData = cachedAb;
    } else {
      searchData = await fetchModelJson(
        `https://openlibrary.org/search.json?q=${encodeURIComponent(queryRaw)}&limit=5&fields=key,title,author_name,first_publish_year,isbn,cover_i`,
        { timeoutMs: 10000 },
        'Book search failed',
      );
      if (searchData.error) return JSON.stringify(searchData);
      ctx.cacheSet(abKey, searchData);
    }
    const docs = (searchData.docs || []).filter(d => d.title);
    if (docs.length === 0) return JSON.stringify({ error: `No book found for "${queryRaw}"` });
    let book;
    if (providedKey) {
      const normKey = String(providedKey).trim();
      book = docs.find(d => d.key === normKey) || docs[0];
    } else {
      const qLower = queryRaw.toLowerCase();
      const exact = docs.find(d => (d.title || '').toLowerCase() === qLower);
      const subMatches = docs.filter(d => {
        const t = (d.title || '').trim().toLowerCase();
        return t.length > 0 && (t.includes(qLower) || qLower.includes(t));
      }).slice(0, 3);
      const isAmbiguous = !exact && subMatches.length >= 2;
      if (isAmbiguous) {
        const candidates = subMatches.map(b => ({
          openLibraryKey: b.key,
          title: b.title,
          authors: (b.author_name || []).slice(0, 2).join(', '),
          year: b.first_publish_year || null,
          coverId: b.cover_i || null,
        }));
        return JSON.stringify({
          needs_confirmation: true,
          message: `Found multiple books for "${queryRaw}". Ask the user which one they mean and re-call with the chosen open_library_key.`,
          candidates,
        });
      }
      book = docs[0];
    }
    if (!book) return JSON.stringify({ error: `No book found for "${queryRaw}"` });
    const title = book.title || 'Unknown';
    const author = (book.author_name || []).slice(0, 2).join(', ');
    const workKey = String(book.key || '').trim();
    if (!workKey) return JSON.stringify({ error: 'Book has no Open Library work key' });
    const collection = ctx.db.collection('our_books');
    const legacy = await collection.where('workKey', '==', workKey).limit(1).get();
    if (!legacy.empty) {
      return JSON.stringify({ success: true, id: legacy.docs[0].id, title, author, already_done: true });
    }
    const ref = collection.doc(createHash('sha256').update(workKey).digest('hex'));
    await ctx.db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).exists) return;
      tx.set(ref, {
        title,
        author,
        coverUrl: book.cover_i ? `https://covers.openlibrary.org/b/id/${book.cover_i}-M.jpg` : '',
        year: book.first_publish_year ? String(book.first_publish_year) : '',
        workKey,
        addedBy: ctx.callerUid,
        addedAt: ctx.admin.firestore.Timestamp.now(),
      });
    });
    return JSON.stringify({ success: true, id: ref.id, title, author, openLibraryKey: workKey });
}

async function exec_update_book_progress(ctx, args) {
    const title = (args.title || '').trim();
    const progress = Math.min(Math.max(Number(args.progress) || 0, 0), 100);
    if (!title) return JSON.stringify({ error: 'No title provided' });
    // Page the whole collection instead of one arbitrary limit(200) page:
    // without an orderBy the old query could return any 200 docs, so a book
    // outside that page read as "No book found". Early-exit once the caller
    // has matched the batch cap (3) so a common title stays a one-read call.
    const titleLower = title.toLowerCase();
    const matches = [];
    let pageQuery = ctx.db.collection('our_books').orderBy('__name__').limit(200);
    while (matches.length < 3) {
      const snapshot = await pageQuery.get();
      if (!snapshot.docs.length) break;
      for (const d of snapshot.docs) {
        const t = (d.data().title || '').trim().toLowerCase();
        if (t.length > 0 && (t.includes(titleLower) || titleLower.includes(t))) matches.push(d);
        if (matches.length >= 3) break;
      }
      if (snapshot.docs.length < 200) break;
      pageQuery = ctx.db.collection('our_books').orderBy('__name__').startAfter(snapshot.docs[snapshot.docs.length - 1]).limit(200);
    }
    if (matches.length === 0) {
      return JSON.stringify({ error: `No book found for "${title}"` });
    }
    const field = ctx.callerUid === 'khentsgdz' ? 'khentReadAt' : 'clairReadAt';
    const readFlag = progress >= 100
      ? ctx.admin.firestore.FieldValue.serverTimestamp()
      : null;
    const batch = ctx.db.batch();
    for (const doc of matches.slice(0, 3)) {
      batch.update(doc.ref, {
        progress: progress,
        [field]: readFlag,
        lastUpdatedBy: ctx.callerUid,
        lastUpdatedAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
      });
    }
    await batch.commit();
    return JSON.stringify({
      success: true,
      title: matches[0].data().title || title,
      progress,
      read: progress >= 100,
    });
}

async function exec_search_spotify(ctx, args) {
    const q = String(args.query || args.track || '').trim();
    const artist = String(args.artist || '').trim();
    const track = String(args.track || '').trim();
    const query = q || (artist && track ? `${artist} ${track}` : '') || artist || track;
    if (!query) return JSON.stringify({ error: 'No query provided' });
    const sKey = `spotify:search:${query.toLowerCase()}`;
    let cached = ctx.cacheGet(sKey, 10 * 60 * 1000);
    if (cached) return JSON.stringify(cached);
    const token = await ctx.getSpotifyAppToken();
    if (!token) return JSON.stringify({ error: 'Spotify not configured' });
    try {
      const url = 'https://api.spotify.com/v1/search?' + new URLSearchParams({ q: query, type: 'track', limit: '5', market: 'US' }).toString();
      const ttfb = ttfbSignal(10000);
      let r;
      try {
        r = await fetch(url, { headers: { 'Authorization': 'Bearer ' + token }, signal: ttfb.signal });
      } finally {
        ttfb.clear();
      }
      if (!r.ok) {
        await r.body?.cancel?.().catch(() => {});
        return JSON.stringify({ error: `Spotify search failed ${r.status}` });
      }
      const data = await readBoundedJson(r);
      if (data == null) return JSON.stringify({ error: 'Spotify search failed' });
      const items = data.tracks && data.tracks.items;
      if (!Array.isArray(items) || items.length === 0) return JSON.stringify({ tracks: [], count: 0 });
      const tracks = items.slice(0, 5).map(t => ({
        trackId: t.id,
        trackName: t.name,
        artistName: (t.artists && t.artists[0] && t.artists[0].name) || '',
        albumName: (t.album && t.album.name) || '',
        imageUrl: (t.album && t.album.images && t.album.images[0] && t.album.images[0].url) || null,
        spotifyUrl: 'https://open.spotify.com/track/' + t.id,
      }));
      const result = { tracks, count: tracks.length };
      ctx.cacheSet(sKey, result);
      return JSON.stringify(result);
    } catch (e) {
      return JSON.stringify({ error: e.message });
    }
}

module.exports = {
  exec_add_to_watchlist,
  exec_search_movies,
  exec_get_watchlist,
  exec_mark_watchlist_item_watched,
  exec_remove_from_watchlist,
  exec_search_anime,
  fetchAniListAnime,
  fetchJikanAnime,
  exec_search_books,
  exec_add_book_to_our_books,
  exec_update_book_progress,
  exec_search_spotify,
};
