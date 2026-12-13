'use strict';

const { getAdmin, httpRoute, readBoundedJson, ttfbSignal } = require('./common.js');

const _normText = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function _normExpiresIn(data) {
  const n = Number(data && data.expires_in);
  return Number.isFinite(n) && n > 0 ? n : 3600;
}

function _getSpotifyCreds() {
  const id = (process.env.SPOTIFY_CLIENT_ID || '').trim();
  const secret = (process.env.SPOTIFY_CLIENT_SECRET || '').trim();
  return { id, secret };
}

const SPOTIFY_TOKENS = 'spotify_tokens';
const SPOTIFY_REFRESH_TOKENS = 'spotify_refresh_tokens';

function _tokenRefs(uid) {
  const fs = getAdmin().firestore();
  return {
    tokens: fs.collection(SPOTIFY_TOKENS).doc(uid),
    refresh: fs.collection(SPOTIFY_REFRESH_TOKENS).doc(uid),
  };
}

async function _readRefreshToken(uid) {
  const { refresh, tokens } = _tokenRefs(uid);
  const secretSnap = await refresh.get();
  if (secretSnap.exists) {
    const rt = secretSnap.data().refresh_token;
    if (typeof rt === 'string' && rt) return rt;
  }
  const legacy = await tokens.get();
  const rt = legacy.exists ? legacy.data().refresh_token : null;
  if (typeof rt === 'string' && rt) {
    // Best-effort migration: the token is already in hand and usable, so a
    // write failure must not abort the refresh that needs it.
    await _writeRefreshToken(uid, rt).catch((e) => {
      console.warn('[spotify] legacy refresh-token migration failed:', e.message);
    });
    return rt;
  }
  return null;
}

async function _writeRefreshToken(uid, refreshToken) {
  if (typeof refreshToken !== 'string' || !refreshToken) return;
  const { refresh, tokens } = _tokenRefs(uid);
  await refresh.set({
    refresh_token: refreshToken,
    updatedAt: getAdmin().firestore.FieldValue.serverTimestamp(),
  }, { merge: true });
  await _purgeLegacyRefreshToken(tokens);
}

async function _purgeLegacyRefreshToken(tokensRef) {
  const snap = await tokensRef.get().catch((e) => {
    console.warn('[spotify] legacy refresh-token purge read failed:', e.message);
    return null;
  });
  if (snap && snap.exists && snap.data().refresh_token) {
    await tokensRef.update({
      refresh_token: getAdmin().firestore.FieldValue.delete(),
    }).catch((e) => {
      console.warn('[spotify] legacy refresh-token purge failed:', e.message);
    });
  }
}

async function _deleteRefreshToken(uid) {
  const { refresh } = _tokenRefs(uid);
  await refresh.delete();
}

async function _fetchWithTtfb(url, opts, ms = 10000) {
  const ttfb = ttfbSignal(ms);
  try {
    return await fetch(url, { ...opts, signal: ttfb.signal });
  } finally {
    ttfb.clear();
  }
}

function _spotifyRoute({ maxInstances, methods, endpoint, limit }, handler) {
  return httpRoute(
    {
      maxInstances,
      methods,
      cache: 'private, no-store',
      varyAuth: true,
      auth: 'couple',
      coupleError: 'Spotify is only available to couple accounts',
      rateLimit: { endpoint, limit, windowMs: 60000, byUid: true },
    },
    handler,
  );
}

let _spotifyTokenCache = null;
let _spotifyTokenInFlight = null;
async function _getSpotifyAppToken() {
  const { id, secret } = _getSpotifyCreds();
  if (!id || !secret) return null;
  if (_spotifyTokenCache && Date.now() < _spotifyTokenCache.expiresAt - 60000) return _spotifyTokenCache.token;
  if (_spotifyTokenInFlight) return _spotifyTokenInFlight;
  const basic = Buffer.from(id + ':' + secret).toString('base64');
  const task = (async () => {
    let res;
    try {
      res = await _fetchWithTtfb('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'Authorization': 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=client_credentials',
      });
    } catch (e) {
      console.warn('[spotify] token fetch failed', e?.message || e);
      return null;
    }
    if (!res.ok) { console.warn('[spotify] token error', res.status); return null; }
    const data = await readBoundedJson(res);
    if (!data || typeof data.access_token !== 'string' || !data.access_token) return null;
    const expiresInSec = _normExpiresIn(data);
    _spotifyTokenCache = { token: data.access_token, expiresAt: Date.now() + (expiresInSec * 1000) };
    return data.access_token;
  })();
  _spotifyTokenInFlight = task;
  try {
    return await task;
  } finally {
    if (_spotifyTokenInFlight === task) _spotifyTokenInFlight = null;
  }
}

const ALLOWED_SPOTIFY_REDIRECT_ORIGINS = new Set([
  'https://everglow-1c6db.web.app',
  'https://everglow-1c6db.firebaseapp.com',
]);

function isAllowedSpotifyRedirectUri(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const u = new URL(raw);
    if (u.pathname !== '/spotify/callback' || u.search || u.hash) return false;
    if (ALLOWED_SPOTIFY_REDIRECT_ORIGINS.has(u.origin)) return true;
    return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(u.origin);
  } catch {
    return false;
  }
}

async function _postSpotifyToken(params, tag, failMsg, res) {
  const r = await _fetchWithTtfb('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  if (!r.ok) {
    await r.body?.cancel?.().catch(() => {});
    console.warn(`[${tag}]`, r.status);
    res.status(r.status >= 400 && r.status <= 599 ? r.status : 502).json({ error: failMsg });
    return null;
  }
  const data = await readBoundedJson(r);
  if (data == null) {
    console.warn(`[${tag}] token body aborted`);
    res.status(502).json({ error: failMsg });
    return null;
  }
  if (!data || typeof data.access_token !== 'string' || !data.access_token) {
    res.status(502).json({ error: 'Invalid Spotify token response' });
    return null;
  }
  return data;
}

const proxySpotifySearch = _spotifyRoute(
  { maxInstances: 20, methods: ['GET'], endpoint: 'proxySpotifySearch', limit: 120 },
  async (req, res) => {
    const q = String(req.query.query || '').trim();
    const artist = String(req.query.artist || '').trim();
    const track = String(req.query.track || '').trim();
    const type = String(req.query.type || 'track').trim().toLowerCase();
    const query = q || (artist && track ? artist + ' ' + track : '') || artist || track;
    if (!query) { res.status(400).json({ error: 'Missing query or artist/track' }); return; }
    try {
      const token = await _getSpotifyAppToken();
      if (!token) { res.status(503).json({ error: 'Spotify not configured' }); return; }
      const isArtist = type === 'artist';
      const searchQ = isArtist ? (artist || query) : query;
      const url = 'https://api.spotify.com/v1/search?' + new URLSearchParams({
        q: searchQ,
        type: isArtist ? 'artist' : 'track',
        limit: '5',
        market: 'US',
      }).toString();
      const r = await _fetchWithTtfb(url, { headers: { 'Authorization': 'Bearer ' + token } });
      if (!r.ok) {
        await r.body?.cancel?.().catch(() => {});
        res.status(r.status).json({ error: 'Spotify search failed ' + r.status });
        return;
      }
      const data = await readBoundedJson(r);
      if (data == null) { res.status(502).json({ error: 'Spotify search failed' }); return; }
      const items = isArtist ? data.artists?.items : data.tracks?.items;
      if (!Array.isArray(items) || items.length === 0) {
        res.json(isArtist ? { artistId: null, query: searchQ } : { trackId: null, query });
        return;
      }
      const targetNorm = _normText(isArtist ? searchQ : (track || query));
      const best = (isArtist || track
        ? items.find((it) => it && _normText(it.name) === targetNorm)
        : null) || items[0];
      if (isArtist) {
        res.json({
          artistId: best.id || null,
          artistName: best.name || searchQ,
          imageUrl: best.images?.[0]?.url || null,
          followers: best.followers?.total || 0,
          spotifyUrl: best.external_urls?.spotify || ('https://open.spotify.com/artist/' + best.id),
          query: searchQ,
        });
        return;
      }
      res.json({
        trackId: best.id,
        trackName: best.name,
        artistName: best.artists?.[0]?.name || '',
        albumName: best.album?.name || '',
        imageUrl: best.album?.images?.[0]?.url || null,
        previewUrl: best.preview_url || null,
        durationMs: best.duration_ms || null,
        spotifyUrl: 'https://open.spotify.com/track/' + best.id,
        embedUrl: 'https://open.spotify.com/embed/track/' + best.id,
        query,
      });
    } catch (e) {
      console.warn('[proxySpotifySearch]', e.message);
      res.status(502).json({ error: 'Spotify search failed' });
    }
  },
);

const spotifyExchange = _spotifyRoute(
  { maxInstances: 10, methods: ['POST'], endpoint: 'spotifyExchange', limit: 30 },
  async (req, res, { auth: decoded }) => {
    const { code, redirectUri, codeVerifier } = req.body || {};
    if (!code || !redirectUri) { res.status(400).json({ error: 'code and redirectUri required' }); return; }
    if (!isAllowedSpotifyRedirectUri(redirectUri)) { res.status(400).json({ error: 'Invalid redirectUri' }); return; }
    if (!codeVerifier || typeof codeVerifier !== 'string') { res.status(400).json({ error: 'codeVerifier required' }); return; }
    const { id } = _getSpotifyCreds();
    if (!id) { res.status(503).json({ error: 'Spotify not configured' }); return; }
    try {
      const params = new URLSearchParams({
        grant_type: 'authorization_code',
        code: String(code),
        redirect_uri: String(redirectUri),
        code_verifier: String(codeVerifier),
        client_id: id,
      });
      const data = await _postSpotifyToken(params, 'spotifyExchange', 'Spotify token exchange failed', res);
      if (!data) return;
      const expiresInSec = _normExpiresIn(data);
      const refreshToken = typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : null;
      const scope = typeof data.scope === 'string' ? data.scope : '';
      let profile = null;
      try {
        const pr = await _fetchWithTtfb(
          'https://api.spotify.com/v1/me',
          { headers: { 'Authorization': 'Bearer ' + data.access_token } },
          8000,
        );
        if (pr.ok) profile = await readBoundedJson(pr);
        else await pr.body?.cancel?.().catch(() => {});
      } catch (_) {}
      const doc = {
        access_token: data.access_token,
        expires_at: Date.now() + (expiresInSec * 1000),
        scope,
        spotify_user_id: profile ? profile.id : null,
        spotify_display_name: profile ? profile.display_name : null,
        updatedAt: getAdmin().firestore.FieldValue.serverTimestamp(),
      };
      const { tokens } = _tokenRefs(decoded.uid);
      await tokens.set(doc, { merge: true });
      await _writeRefreshToken(decoded.uid, refreshToken);
      res.json({ ok: true, expires_in: expiresInSec, spotify_user_id: doc.spotify_user_id });
    } catch (e) {
      console.warn('[spotifyExchange]', e.message);
      res.status(502).json({ error: 'Spotify token exchange failed' });
    }
  },
);

const spotifyRefresh = _spotifyRoute(
  { maxInstances: 10, methods: ['POST'], endpoint: 'spotifyRefresh', limit: 30 },
  async (req, res, { auth: decoded }) => {
    const { id } = _getSpotifyCreds();
    if (!id) { res.status(503).json({ error: 'Spotify not configured' }); return; }
    try {
      const { tokens } = _tokenRefs(decoded.uid);
      const existingRefresh = await _readRefreshToken(decoded.uid);
      if (!existingRefresh) { res.status(404).json({ error: 'No refresh token' }); return; }
      const params = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: existingRefresh,
        client_id: id,
      });
      const data = await _postSpotifyToken(params, 'spotifyRefresh', 'Spotify token refresh failed', res);
      if (!data) return;
      const expiresInSec = _normExpiresIn(data);
      const refreshToken = typeof data.refresh_token === 'string' && data.refresh_token ? data.refresh_token : null;
      const scope = typeof data.scope === 'string' && data.scope ? data.scope : '';
      await tokens.set({
        access_token: data.access_token,
        expires_at: Date.now() + (expiresInSec * 1000),
        ...(scope ? { scope } : {}),
        updatedAt: getAdmin().firestore.FieldValue.serverTimestamp(),
      }, { merge: true });
      if (refreshToken) await _writeRefreshToken(decoded.uid, refreshToken);
      res.json({ ok: true, expires_in: expiresInSec, access_token: data.access_token });
    } catch (e) {
      console.warn('[spotifyRefresh]', e.message);
      res.status(502).json({ error: 'Spotify token refresh failed' });
    }
  },
);

function _mapSpotifyTrack(item, { isPlaying = false, timestamp = Date.now() } = {}) {
  if (!item) return null;
  return {
    trackId: item.id || null,
    trackName: item.name || '',
    artistName: item.artists?.[0]?.name || '',
    albumName: item.album?.name || '',
    imageUrl: item.album?.images?.[0]?.url || null,
    previewUrl: item.preview_url || null,
    spotifyUrl: item.external_urls?.spotify || (item.id ? 'https://open.spotify.com/track/' + item.id : ''),
    embedUrl: item.id ? 'https://open.spotify.com/embed/track/' + item.id : null,
    durationMs: item.duration_ms || null,
    isPlaying: !!isPlaying,
    timestamp,
  };
}

function _mapSpotifyRecentItems(items, maxUnique = 10) {
  if (!Array.isArray(items)) return [];
  const mappedAll = [];
  for (const entry of items) {
    if (!entry || !entry.track) continue;
    const playedMs = entry.played_at ? Date.parse(entry.played_at) : NaN;
    const mapped = _mapSpotifyTrack(entry.track, {
      isPlaying: false,
      timestamp: Number.isFinite(playedMs) ? playedMs : null,
    });
    if (mapped && mapped.trackName) mappedAll.push(mapped);
  }
  mappedAll.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  const out = [];
  const seen = new Set();
  for (const track of mappedAll) {
    const key = `${_normText(track.artistName)}|${_normText(track.trackName)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(track);
    if (out.length >= maxUnique) break;
  }
  return out;
}

const spotifyCurrentlyPlaying = _spotifyRoute(
  { maxInstances: 20, methods: ['GET'], endpoint: 'spotifyCurrentlyPlaying', limit: 120 },
  async (req, res, { auth: decoded }) => {
    const includeRecent = req.query.includeRecent === '1' || req.query.includeRecent === 'true';
    try {
      const { tokens: ref } = _tokenRefs(decoded.uid);
      const snap = await ref.get();
      if (!snap.exists || !snap.data().access_token) { res.json({ connected: false }); return; }
      let token = snap.data().access_token;
      let expiresAt = snap.data().expires_at || 0;
      if (Date.now() > expiresAt - 60000) {
        const { id } = _getSpotifyCreds();
        const rt = await _readRefreshToken(decoded.uid);
        if (rt && id) {
          let refreshed = false;
          try {
            const params = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rt, client_id: id });
            const rr = await _fetchWithTtfb('https://accounts.spotify.com/api/token', {
              method: 'POST',
              headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
              body: params.toString(),
            });
            if (rr.ok) {
              const dd = await readBoundedJson(rr);
              if (dd && typeof dd.access_token === 'string' && dd.access_token) {
                const expiresInSec = _normExpiresIn(dd);
                const refreshToken = typeof dd.refresh_token === 'string' && dd.refresh_token ? dd.refresh_token : null;
                token = dd.access_token;
                expiresAt = Date.now() + (expiresInSec * 1000);
                await ref.set(
                  {
                    access_token: token,
                    expires_at: expiresAt,
                    updatedAt: getAdmin().firestore.FieldValue.serverTimestamp(),
                  },
                  { merge: true },
                );
                if (refreshToken) await _writeRefreshToken(decoded.uid, refreshToken);
                refreshed = true;
              } else {
                console.warn('[spotifyCurrentlyPlaying] invalid refresh payload');
              }
            } else {
              await rr.body?.cancel?.().catch(() => {});
            }
          } catch (refreshErr) {
            console.warn('[spotifyCurrentlyPlaying] refresh failed:', refreshErr?.message || refreshErr);
          }
          if (!refreshed) {
            // A concurrent poll may have refreshed in the meantime (Spotify
            // rotates refresh tokens; the loser fails). Re-read before using
            // the expired token so we don't spuriously report needsReauth.
            const fresh = await ref.get().catch(() => null);
            const freshToken = fresh && fresh.exists ? fresh.data().access_token : null;
            const freshExpiry = fresh && fresh.exists ? fresh.data().expires_at || 0 : 0;
            if (freshToken && Date.now() < freshExpiry - 60000) {
              token = freshToken;
              expiresAt = freshExpiry;
            }
          }
        }
      }
      const authHeaders = { 'Authorization': 'Bearer ' + token };
      const [r, recentResp] = await Promise.all([
        _fetchWithTtfb('https://api.spotify.com/v1/me/player/currently-playing', { headers: authHeaders }, 8000),
        includeRecent
          ? _fetchWithTtfb('https://api.spotify.com/v1/me/player/recently-played?limit=50', { headers: authHeaders }, 8000).catch(() => null)
          : Promise.resolve(null),
      ]);
      let recentTracks = [];
      if (recentResp && recentResp.ok) {
        const recentData = await readBoundedJson(recentResp).catch(() => null);
        recentTracks = _mapSpotifyRecentItems(recentData && recentData.items);
      } else if (recentResp) {
        await recentResp.body?.cancel?.().catch(() => {});
      }
      const needsRecentScope = includeRecent && Boolean(recentResp && recentResp.status === 403);
      const extra = includeRecent ? { recentTracks, ...(needsRecentScope ? { needsRecentScope: true } : {}) } : {};
      if (r.status === 204 || r.status === 401) {
        await r.body?.cancel?.().catch(() => {});
        res.json({ connected: true, isPlaying: false, ...(r.status === 401 ? { needsReauth: true } : {}), ...extra });
        return;
      }
      if (!r.ok) {
        await r.body?.cancel?.().catch(() => {});
        res.status(r.status).json({ error: 'Spotify API ' + r.status });
        return;
      }
      const data = await readBoundedJson(r);
      if (data == null) { res.status(502).json({ error: 'Spotify playback lookup failed' }); return; }
      const mapped = _mapSpotifyTrack(data.item, { isPlaying: !!data.is_playing, timestamp: Date.now() });
      if (!mapped) { res.json({ connected: true, isPlaying: !!data.is_playing, ...extra }); return; }
      res.json({ connected: true, progressMs: data.progress_ms, ...mapped, ...extra });
    } catch (e) {
      console.warn('[spotifyCurrentlyPlaying]', e.message);
      res.status(502).json({ error: 'Spotify playback lookup failed' });
    }
  },
);

const spotifyDisconnect = _spotifyRoute(
  { maxInstances: 10, methods: ['POST'], endpoint: 'spotifyDisconnect', limit: 30 },
  async (req, res, { auth: decoded }) => {
    try {
      const { tokens } = _tokenRefs(decoded.uid);
      // Refresh doc first: if this delete fails, the client fallback can
      // still delete the access doc; the reverse order orphans the secret.
      await _deleteRefreshToken(decoded.uid);
      await tokens.delete();
      res.json({ ok: true });
    } catch (e) {
      console.warn('[spotifyDisconnect]', e.message);
      res.status(502).json({ error: 'Spotify disconnect failed' });
    }
  },
);

module.exports = {
  getSpotifyAppToken: _getSpotifyAppToken,
  proxySpotifySearch,
  spotifyExchange,
  spotifyRefresh,
  spotifyCurrentlyPlaying,
  spotifyDisconnect,
  _mapSpotifyRecentItems,
};

