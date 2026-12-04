'use strict';

const crypto = require('node:crypto');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getAdmin } = require('./common.js');

const COUPLE_USERS = new Set(['khentsgdz', 'clairjassen']);
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const TOP_TRACKS_LIMIT = 15;
const RECENT_TRACKS_LIMIT = 10;

function normalizeKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function trackKeyFor(artistName, trackName) {
  return `${normalizeKey(artistName)}|${normalizeKey(trackName)}`;
}

function trackDocIdFor(artistName, trackName) {
  return crypto
    .createHash('sha256')
    .update(trackKeyFor(artistName, trackName))
    .digest('hex')
    .slice(0, 24);
}

function toManilaDateParts(ms) {
  const shifted = new Date(ms + MANILA_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return { year, monthDay: `${month}-${day}` };
}

function parseSpotifyPlayItem(entry, username) {
  if (!entry || typeof entry !== 'object' || !entry.track) return null;
  const playedAtMs = typeof entry.played_at === 'string' ? Date.parse(entry.played_at) : Number(entry.played_at);
  if (!Number.isFinite(playedAtMs) || playedAtMs <= 0) return null;
  const t = entry.track;
  const trackName = String(t.name || '').trim();
  if (!trackName) return null;
  const artistName = String((t.artists && t.artists[0] && t.artists[0].name) || '').trim();
  const albumName = String((t.album && t.album.name) || '').trim();
  const imageUrl = (t.album && t.album.images && t.album.images[0] && t.album.images[0].url) || null;
  const trackId = typeof t.id === 'string' && t.id ? t.id : null;
  const spotifyUrl =
    (t.external_urls && t.external_urls.spotify) ||
    (trackId ? `https://open.spotify.com/track/${trackId}` : '');
  const previewUrl = typeof t.preview_url === 'string' && t.preview_url ? t.preview_url : null;
  const durationMs = Number.isFinite(Number(t.duration_ms)) && Number(t.duration_ms) > 0 ? Number(t.duration_ms) : null;
  const { year, monthDay } = toManilaDateParts(playedAtMs);
  return {
    playId: `${username}_${Math.trunc(playedAtMs)}`,
    username,
    playedAtMs: Math.trunc(playedAtMs),
    year,
    monthDay,
    trackId,
    trackKey: trackKeyFor(artistName, trackName),
    trackDocId: trackDocIdFor(artistName, trackName),
    artistKey: normalizeKey(artistName),
    trackName,
    artistName,
    albumName,
    imageUrl,
    spotifyUrl,
    previewUrl,
    durationMs,
  };
}

function mergeRecentList(existing, incoming, maxItems = RECENT_TRACKS_LIMIT) {
  const combined = [
    ...(Array.isArray(incoming) ? incoming : []),
    ...(Array.isArray(existing) ? existing : []),
  ].filter((item) => item && typeof item.trackName === 'string' && item.trackName);

  combined.sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0));

  const out = [];
  const seen = new Set();
  for (const item of combined) {
    const key = trackKeyFor(item.artistName || '', item.trackName);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      trackId: item.trackId || null,
      trackName: item.trackName,
      artistName: item.artistName || '',
      albumName: item.albumName || '',
      imageUrl: item.imageUrl || null,
      spotifyUrl: item.spotifyUrl || '',
      previewUrl: item.previewUrl || null,
      timestamp: Number(item.timestamp) || 0,
    });
    if (out.length >= maxItems) break;
  }
  return out;
}

async function fetchExistingSnaps(db, refs) {
  if (refs.length === 0) return [];
  if (typeof db.getAll === 'function') {
    return db.getAll(...refs);
  }
  return Promise.all(refs.map((ref) => ref.get()));
}

async function recordSpotifyPlays(db, username, rawItems, deps = {}) {
  if (!COUPLE_USERS.has(username) || !Array.isArray(rawItems) || rawItems.length === 0) {
    return { recorded: 0, scopes: [] };
  }
  const FieldValue = deps.FieldValue || getAdmin().firestore.FieldValue;

  const byPlayId = new Map();
  for (const entry of rawItems) {
    const parsed = parseSpotifyPlayItem(entry, username);
    if (parsed && !byPlayId.has(parsed.playId)) {
      byPlayId.set(parsed.playId, parsed);
    }
  }
  const candidates = [...byPlayId.values()];
  if (candidates.length === 0) return { recorded: 0, scopes: [] };

  const playsCol = db.collection('music_plays');
  const candidateRefs = candidates.map((p) => playsCol.doc(p.playId));
  const existingSnaps = await fetchExistingSnaps(db, candidateRefs);
  const newPlays = candidates.filter((_, idx) => !existingSnaps[idx]?.exists);
  if (newPlays.length === 0) return { recorded: 0, scopes: [] };

  const playsBatch = db.batch();
  for (const play of newPlays) {
    const { playId, trackDocId: _unused, ...docData } = play;
    playsBatch.set(playsCol.doc(playId), docData);
  }
  await playsBatch.commit();

  const playsByScope = new Map();
  const addScopePlay = (scope, play) => {
    const list = playsByScope.get(scope);
    if (list) list.push(play);
    else playsByScope.set(scope, [play]);
  };
  for (const play of newPlays) {
    addScopePlay('all', play);
    addScopePlay(String(play.year), play);
  }

  const nowMs = Date.now();
  const lbCol = db.collection('music_leaderboards');

  for (const [scope, scopePlays] of playsByScope.entries()) {
    const scopeDocId = `${username}_${scope}`;
    const scopeRef = lbCol.doc(scopeDocId);
    const tracksCol = scopeRef.collection('tracks');

    const byTrack = new Map();
    for (const play of scopePlays) {
      const prev = byTrack.get(play.trackDocId);
      if (!prev) {
        byTrack.set(play.trackDocId, { play, count: 1 });
      } else {
        prev.count += 1;
        if (play.playedAtMs > prev.play.playedAtMs) {
          prev.play = play;
        }
      }
    }

    const trackBatch = db.batch();
    for (const [trackDocId, { play, count }] of byTrack.entries()) {
      trackBatch.set(
        tracksCol.doc(trackDocId),
        {
          trackId: play.trackId,
          trackKey: play.trackKey,
          artistKey: play.artistKey,
          trackName: play.trackName,
          artistName: play.artistName,
          albumName: play.albumName,
          imageUrl: play.imageUrl,
          spotifyUrl: play.spotifyUrl,
          previewUrl: play.previewUrl,
          lastPlayedAtMs: play.playedAtMs,
          playCount: FieldValue.increment(count),
        },
        { merge: true },
      );
    }
    await trackBatch.commit();

    const [scopeSnap, topSnap] = await Promise.all([
      scopeRef.get(),
      tracksCol.orderBy('playCount', 'desc').limit(TOP_TRACKS_LIMIT).get(),
    ]);

    const topTracks = topSnap.docs
      .map((doc, idx) => {
        const d = doc.data() || {};
        return {
          rank: idx + 1,
          trackId: d.trackId || null,
          trackName: String(d.trackName || ''),
          artistName: String(d.artistName || ''),
          albumName: d.albumName || null,
          playCount: Number(d.playCount || 0) || 0,
          imageUrl: d.imageUrl || null,
          spotifyUrl: d.spotifyUrl || '',
        };
      })
      .filter((t) => t.trackName && t.playCount > 0);

    const existingRecent = scopeSnap.exists ? scopeSnap.data()?.recentTracks : [];
    const incomingRecent = scopePlays.map((p) => ({
      trackId: p.trackId,
      trackName: p.trackName,
      artistName: p.artistName,
      albumName: p.albumName,
      imageUrl: p.imageUrl,
      spotifyUrl: p.spotifyUrl,
      previewUrl: p.previewUrl,
      timestamp: p.playedAtMs,
    }));
    const recentTracks = mergeRecentList(existingRecent, incomingRecent, RECENT_TRACKS_LIMIT);
    const newestPlayedAtMs = Math.max(
      Number(scopeSnap.exists ? scopeSnap.data()?.lastPlayedAtMs : 0) || 0,
      ...scopePlays.map((p) => p.playedAtMs),
    );

    await scopeRef.set(
      {
        username,
        scope,
        totalPlays: FieldValue.increment(scopePlays.length),
        topTracks,
        recentTracks,
        lastPlayedAtMs: newestPlayedAtMs,
        lastSyncedAtMs: nowMs,
      },
      { merge: true },
    );
  }

  return { recorded: newPlays.length, scopes: [...playsByScope.keys()] };
}

async function resolveUsernameForTokenDoc(db, uid, tokenData) {
  if (tokenData && COUPLE_USERS.has(tokenData.username)) return tokenData.username;
  const userSnap = await db.collection('users').doc(uid).get();
  const username = userSnap.exists ? userSnap.data()?.username : null;
  if (COUPLE_USERS.has(username)) return username;
  return null;
}

async function refreshTokenIfNeeded(ref, tokenData) {
  let token = tokenData.access_token;
  let expiresAt = Number(tokenData.expires_at || 0);
  if (token && Date.now() <= expiresAt - 60000) return token;

  const clientId = (process.env.SPOTIFY_CLIENT_ID || '').trim();
  const refreshToken = tokenData.refresh_token;
  if (!clientId || !refreshToken) return token || null;

  const params = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: clientId,
  });
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    await res.body?.cancel?.().catch(() => {});
    return null;
  }
  const dd = await res.json();
  if (!dd || typeof dd.access_token !== 'string' || !dd.access_token) return null;
  const expiresInSec = Number(dd.expires_in) > 0 ? Number(dd.expires_in) : 3600;
  token = dd.access_token;
  expiresAt = Date.now() + expiresInSec * 1000;
  await ref.set(
    {
      access_token: token,
      expires_at: expiresAt,
      updatedAt: getAdmin().firestore.FieldValue.serverTimestamp(),
      ...(typeof dd.refresh_token === 'string' && dd.refresh_token ? { refresh_token: dd.refresh_token } : {}),
    },
    { merge: true },
  );
  return token;
}

async function syncAllCoupleSpotifyHistories(db, deps = {}) {
  const tokenSnap = await db.collection('spotify_tokens').get();
  const summary = [];
  for (const doc of tokenSnap.docs) {
    const data = doc.data() || {};
    const username = await resolveUsernameForTokenDoc(db, doc.id, data);
    if (!username) continue;
    try {
      const token = await refreshTokenIfNeeded(doc.ref, data);
      if (!token) {
        summary.push({ username, recorded: 0, skipped: 'no_token' });
        continue;
      }
      if (data.username !== username) {
        await doc.ref.set({ username }, { merge: true }).catch(() => {});
      }
      const resp = await fetch('https://api.spotify.com/v1/me/player/recently-played?limit=50', {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10000),
      });
      if (!resp.ok) {
        await resp.body?.cancel?.().catch(() => {});
        summary.push({ username, recorded: 0, status: resp.status });
        continue;
      }
      const payload = await resp.json();
      const items = Array.isArray(payload?.items) ? payload.items : [];
      const result = await recordSpotifyPlays(db, username, items, deps);
      summary.push({ username, ...result });

      const newest = items
        .map((entry) => parseSpotifyPlayItem(entry, username))
        .filter(Boolean)
        .sort((a, b) => b.playedAtMs - a.playedAtMs)[0];
      if (newest) {
        const statusRef = db.collection('music_status').doc(username);
        const statusSnap = await statusRef.get();
        const existing = statusSnap.exists ? statusSnap.data() || {} : {};
        const existingMs = existing.timestamp ? Date.parse(String(existing.timestamp)) : 0;
        const activelyPlaying =
          existing.isPlaying === true &&
          Number.isFinite(existingMs) &&
          Date.now() - existingMs < 10 * 60 * 1000;
        if (!activelyPlaying && (!Number.isFinite(existingMs) || newest.playedAtMs > existingMs)) {
          await statusRef.set(
            {
              username,
              trackName: newest.trackName,
              artistName: newest.artistName,
              albumName: newest.albumName,
              imageUrl: newest.imageUrl,
              isPlaying: false,
              spotifyUrl: newest.spotifyUrl,
              spotifyTrackId: newest.trackId,
              spotifyEmbedUrl: newest.trackId ? `https://open.spotify.com/embed/track/${newest.trackId}` : null,
              previewUrl: newest.previewUrl,
              timestamp: new Date(newest.playedAtMs).toISOString(),
            },
            { merge: true },
          );
        }
      }
    } catch (e) {
      console.warn(`[syncSpotifyListeningHistory] failed for ${username}:`, e.message);
      summary.push({ username, recorded: 0, error: e.message });
    }
  }
  return summary;
}

const syncSpotifyListeningHistory = onSchedule({ schedule: 'every 30 minutes' }, async () => {
  const db = getAdmin().firestore();
  await syncAllCoupleSpotifyHistories(db);
});

module.exports = {
  normalizeKey,
  trackKeyFor,
  trackDocIdFor,
  toManilaDateParts,
  parseSpotifyPlayItem,
  mergeRecentList,
  recordSpotifyPlays,
  syncAllCoupleSpotifyHistories,
  syncSpotifyListeningHistory,
};
