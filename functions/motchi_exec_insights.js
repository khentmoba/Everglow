'use strict';

const net = require('node:net');
const { isPrivateIp, readBoundedJson, readTextOrAbort, readLimitedText, ttfbSignal } = require('./common.js');
const { computeInsights, generateTrivia, composeTodayRecap } = require('./motchi_core.js');
const { fetchAniListAnime, fetchJikanAnime } = require('./motchi_exec_media.js');

const MAX_FREE_SEARCH_BYTES = 1024 * 1024;
const MAX_FREE_READ_BYTES = 1024 * 1024;

function isSafeExternalWebUrl(raw) {
  let parsed;
  try {
    parsed = new URL(String(raw || '').trim());
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return false;
  }
  if (net.isIP(host) && isPrivateIp(host)) return false;
  return true;
}

function sleepWithSignal(ms, signal) {
  if (!signal) return new Promise((r) => setTimeout(r, ms));
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function exec_get_relationship_insights(ctx, _args) {
    const [moodSnap, activitySnap] = await Promise.all([
      ctx.db.collection('moods').orderBy('timestamp', 'desc').limit(100).get(),
      ctx.db.collection('recent_activity').orderBy('timestamp', 'desc').limit(20).get(),
    ]);
    const moods = moodSnap.docs.map(d => d.data().mood || d.data().moodEmoji || '');
    const activities = activitySnap.docs.map(
      d => d.data().activity || d.data().description || ''
    );
    const insights = computeInsights({ moods, activities });
    return JSON.stringify({ insights });
}

async function exec_get_memory_trivia(ctx, args) {
    const count = Math.min(args.count || 5, 10);
    const snapshot = await ctx.db.collection('ai_memories').doc('shared').collection('facts')
      .orderBy('createdAt', 'desc')
      .limit(150)
      .get();
    const facts = snapshot.docs.map(d => {
      const data = d.data();
      return {
        fact: data.fact || '',
        subject: data.subject || null,
        relation: data.relation || null,
        object: data.object || null,
        occurredAt: data.occurredAt?.toDate?.() || null,
      };
    });
    const questions = generateTrivia(facts, count);
    return JSON.stringify({ questions });
}

async function exec_get_today_recap(ctx, _args) {
    const today = ctx.phtDateString();
    const [moodSnap, activitySnap, watchSnap, starSnap, memorySnap] = await Promise.all([
      ctx.db.collection('moods').where('date', '==', today).limit(10).get(),
      ctx.db.collection('recent_activity').orderBy('timestamp', 'desc').limit(5).get(),
      ctx.db.collection('watch_list').where('userName', 'in', ['khentsgdz', 'clairjassen']).limit(5).get(),
      ctx.db.collection('starlight_jar').orderBy('timestamp', 'desc').limit(3).get(),
      ctx.db.collection('ai_memories').doc('shared').collection('facts')
        .orderBy('createdAt', 'desc').limit(150).get(),
    ]);
    const recap = composeTodayRecap({
      dateLabel: today,
      moods: moodSnap.docs.map(d => ({
        uid: d.data().uid || d.data().username || 'someone',
        mood: d.data().mood || d.data().moodEmoji || 'okay',
      })),
      activities: activitySnap.docs.map(
        d => d.data().activity || d.data().description || ''
      ),
      watchlist: watchSnap.docs.map(d => d.data().title || '').filter(Boolean),
      starlight: starSnap.docs.map(d => d.data().content || '').filter(Boolean),
      memories: memorySnap.docs.map(d => {
        const data = d.data();
        return {
          fact: data.fact || '',
          occurredAt: data.occurredAt?.toDate?.() || null,
        };
      }),
    });
    return JSON.stringify({ recap, date: today });
}

async function exec_search_everglow(ctx, args) {
    const query = String(args.query || '').trim();
    if (!query) return JSON.stringify({ error: 'No query provided' });
    const qLower = query.toLowerCase();
    const cacheKey = `everglow:search:${qLower}`;
    const cachedEver = ctx.cacheGet(cacheKey, ctx.cacheTTLs.tmdb);
    if (cachedEver) return JSON.stringify(cachedEver);
    const [moviesRes, booksRes, animeRes, spotifyRes] = await Promise.allSettled([
      (async () => {
        const k = ctx.getTmdbKey();
        if (!k) return [];
        const ttfb = ttfbSignal(8000);
        let r;
        try {
          r = await fetch(`https://api.themoviedb.org/3/search/multi?query=${encodeURIComponent(query)}&api_key=${k}`, { signal: ttfb.signal });
        } finally {
          ttfb.clear();
        }
        if (!r.ok) {
          await r.body?.cancel?.().catch(() => {});
          throw new Error(`TMDB ${r.status}`);
        }
        const d = await readBoundedJson(r);
        if (!d) return [];
        return (d.results || []).slice(0, 3).map(x => ({ title: x.title || x.name, year: (x.release_date || x.first_air_date || '').slice(0,4), type: x.media_type || 'movie' }));
      })(),
      (async () => {
        const ttfb = ttfbSignal(8000);
        let r;
        try {
          r = await fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=3&fields=key,title,author_name,first_publish_year`, { signal: ttfb.signal });
        } finally {
          ttfb.clear();
        }
        if (!r.ok) {
          await r.body?.cancel?.().catch(() => {});
          throw new Error(`OpenLibrary ${r.status}`);
        }
        const d = await readBoundedJson(r);
        if (!d) return [];
        return (d.docs || []).slice(0, 3).map(b => ({ title: b.title, authors: (b.author_name||[]).slice(0,2).join(', '), type: 'book' }));
      })(),
      (async () => {
        try {
          const list = await fetchAniListAnime(query, 3);
          if (list.length > 0) return list.map(a => ({ title: a.title, type: 'anime', score: a.score }));
        } catch (_) {}
        const list = await fetchJikanAnime(query, 3);
        return list.map(a => ({ title: a.title, type: 'anime', score: a.score }));
      })(),
      (async () => {
        const token = await ctx.getSpotifyAppToken();
        if (!token) return [];
        const url = 'https://api.spotify.com/v1/search?' + new URLSearchParams({ q: query, type: 'track', limit: '3', market: 'US' }).toString();
        const ttfb = ttfbSignal(8000);
        let r;
        try {
          r = await fetch(url, { headers: { 'Authorization': 'Bearer ' + token }, signal: ttfb.signal });
        } finally {
          ttfb.clear();
        }
        if (!r.ok) {
          await r.body?.cancel?.().catch(() => {});
          throw new Error(`Spotify ${r.status}`);
        }
        const d = await readBoundedJson(r);
        if (!d) return [];
        const items = d.tracks?.items || [];
        return items.slice(0,3).map(t=>({ title: t.name, artist: t.artists?.[0]?.name || '', type: 'track' }));
      })(),
    ]);
    const result = {
      query,
      movies: moviesRes.status === 'fulfilled' ? moviesRes.value : [],
      books: booksRes.status === 'fulfilled' ? booksRes.value : [],
      anime: animeRes.status === 'fulfilled' ? animeRes.value : [],
      tracks: spotifyRes.status === 'fulfilled' ? spotifyRes.value : [],
    };
    if (
      moviesRes.status === 'fulfilled' &&
      booksRes.status === 'fulfilled' &&
      animeRes.status === 'fulfilled' &&
      spotifyRes.status === 'fulfilled'
    ) {
      ctx.cacheSet(cacheKey, result);
    }
    return JSON.stringify(result);
}

const FREE_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const FREE_SEARCH_URL = 'https://lite.duckduckgo.com/lite/?q=';
const FREE_READER_URL = 'https://r.jina.ai/';

function _htmlText(html) {
  return String(html || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&(?:nbsp|#0?39|apos);/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function _hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch (_) {
    return '';
  }
}

function _freeSearchTarget(href) {
  const raw = String(href || '').replace(/&amp;/g, '&');
  const m = /[?&]uddg=([^&]+)/.exec(raw);
  if (m) {
    try {
      return decodeURIComponent(m[1]);
    } catch (_) {
      return '';
    }
  }
  return /^https?:\/\//i.test(raw) ? raw : '';
}

function parseFreeSearch(html, limit) {
  const src = String(html || '');
  const links = [...src.matchAll(/<a([^>]*class=['"][^'"]*result-link[^'"]*['"][^>]*)>([\s\S]*?)<\/a>/g)]
    .map((m) => [(/href=["']([^"']+)["']/.exec(m[1]) || [])[1] || '', m[2]]);
  const snippets = [...src.matchAll(
    /<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>/g
  )];
  const out = [];
  const seen = new Set();
  const perHost = new Map();
  for (let i = 0; i < links.length; i++) {
    const url = _freeSearchTarget(links[i][0]);
    if (!url || seen.has(url)) continue;
    const host = _hostOf(url);
    const hits = perHost.get(host) || 0;
    if (hits >= 2) continue;
    seen.add(url);
    perHost.set(host, hits + 1);
    out.push({
      title: _htmlText(links[i][1]).slice(0, 200),
      url,
      snippet: (snippets[i] ? _htmlText(snippets[i][1]) : '').slice(0, 280),
      site_name: host,
      date: null,
    });
  }
  return out.slice(0, limit);
}

async function freeSearch(query, limit) {
  const ttfb = ttfbSignal(6000);
  let res;
  try {
    res = await fetch(FREE_SEARCH_URL + encodeURIComponent(query), {
      headers: {
        'User-Agent': FREE_BROWSER_UA,
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: ttfb.signal,
    });
  } catch (_) {
    ttfb.clear();
    return [];
  }
  ttfb.clear();
  try {
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return [];
    }
    const html = await readBodyText(res, MAX_FREE_SEARCH_BYTES);
    return parseFreeSearch(html, limit);
  } catch (_) {
    return [];
  }
}

const FREE_READ_TIMEOUT_MS = 6000;

/** Reads an upstream body with a byte cap, falling back to `res.text()` for non-stream bodies. */
async function readBodyText(res, maxBytes) {
  const body = res?.body;
  if (body && typeof body.getReader === 'function') {
    return readLimitedText(body, maxBytes);
  }
  const text = await readTextOrAbort(res);
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('Upstream response exceeded size limit');
  return text;
}

/** Like readBodyText, but keeps the first `maxBytes` bytes instead of failing on oversize bodies. */
async function readBodyPrefix(res, maxBytes) {
  const body = res?.body;
  if (!body || typeof body.getReader !== 'function') {
    const text = await readTextOrAbort(res);
    return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  }
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  // Idle deadline mirroring readLimitedText: the TTFB split removed the
  // body-spanning timeout, so without this a stalled body hangs the read
  // until the platform timeout instead of failing over.
  const idleMs = 6000;
  try {
    while (total < maxBytes) {
      const { done, value } = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Upstream body idle timeout')), idleMs);
        if (typeof timer.unref === 'function') timer.unref();
        reader.read().then(
          (result) => {
            clearTimeout(timer);
            resolve(result);
          },
          (error) => {
            clearTimeout(timer);
            reject(error);
          },
        );
      });
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(Buffer.from(slice));
      total += slice.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
    try { reader.releaseLock(); } catch (_) {}
  }
  return Buffer.concat(chunks, total).toString('utf8');
}

async function freeReadPage(url, timeoutMs) {
  if (!isSafeExternalWebUrl(url)) return null;
  const ttfb = ttfbSignal(Math.min(timeoutMs || FREE_READ_TIMEOUT_MS, FREE_READ_TIMEOUT_MS));
  let res;
  try {
    res = await fetch(FREE_READER_URL + url, {
      headers: { Accept: 'text/plain', 'X-Return-Format': 'markdown' },
      signal: ttfb.signal,
    });
  } catch (_) {
    ttfb.clear();
    return null;
  }
  ttfb.clear();
  try {
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      return null;
    }
    const raw = await readBodyPrefix(res, MAX_FREE_READ_BYTES);
    const marker = 'Markdown Content:';
    const at = raw.indexOf(marker);
    const text = (at >= 0 ? raw.slice(at + marker.length) : raw).trim();
    if (text.length < 120) return null;
    const title = ((/^Title:\s*(.+)$/.exec(raw.split('\n', 1)[0].trim()) || [])[1] || '')
      .slice(0, 200);
    return { url, title: title.trim(), text: text.slice(0, 4000) };
  } catch (_) {
    return null;
  }
}

async function tinyfishSearch(apiKey, params) {
  try {
    const ttfb = ttfbSignal(8000);
    let res;
    try {
      res = await fetch(`https://api.search.tinyfish.ai?${params.toString()}`, {
        headers: { 'X-API-Key': apiKey },
        signal: ttfb.signal,
      });
    } finally {
      ttfb.clear();
    }
    if (!res.ok) {
      await res.body?.cancel?.().catch(() => {});
      if (res.status === 401 || res.status === 403) return { error: 'Web search API key is invalid or forbidden.' };
      if (res.status === 402) return { error: 'Web search account needs a top-up at agent.tinyfish.ai/wallet.' };
      if (res.status === 429) return { error: 'Web search rate limit hit — try again in a minute.' };
      return { error: `Web search failed (HTTP ${res.status}).` };
    }
    const data = await readBoundedJson(res);
    if (!data) return { error: 'Web search timed out — answer from what you know and say the web was slow.' };
    return { data };
  } catch (_) {
    return { error: 'Web search timed out — answer from what you know and say the web was slow.' };
  }
}

async function exec_web_search(ctx, args) {
    const apiKey = (process.env.TINYFISH_API_KEY || '').trim();
    const query = String(args.query || '').trim();
    if (!query) return JSON.stringify({ error: 'No search query provided' });
    const location = String(args.location || 'PH').trim().toUpperCase();
    const language = 'en';
    const params = new URLSearchParams({ query, location, language });
    if (args.domain_type) params.set('domain_type', String(args.domain_type));
    if (args.recency_minutes) params.set('recency_minutes', String(Math.max(1, Math.floor(Number(args.recency_minutes)))));
    if (args.after_date && /^\d{4}-\d{2}-\d{2}$/.test(String(args.after_date))) params.set('after_date', String(args.after_date));
    if (args.before_date && /^\d{4}-\d{2}-\d{2}$/.test(String(args.before_date))) params.set('before_date', String(args.before_date));
    if (args.include_domains) params.set('include_domains', String(args.include_domains));
    if (args.exclude_domains) params.set('exclude_domains', String(args.exclude_domains));
    const wantsFresh = String(args.domain_type || '') === 'news' ||
      args.recency_minutes || args.after_date || args.before_date;
    const searchTtl = wantsFresh
      ? ctx.cacheTTLs.web_search
      : (ctx.cacheTTLs.web_search_long || ctx.cacheTTLs.web_search);
    const searchKey = `websearch:${params.toString()}`;
    const needsPaidFilters =
      wantsFresh ||
      args.domain_type ||
      args.include_domains ||
      args.exclude_domains;
    let searchData = ctx.cacheGet(searchKey, searchTtl);
    if (!searchData && !needsPaidFilters) {
      const free = await freeSearch(query, 8);
      if (free.length > 0) {
        searchData = { results: free, total_results: free.length };
        ctx.cacheSet(searchKey, searchData);
      }
    }
    let paidError = null;
    if (!searchData) {
      if (!apiKey) paidError = 'Web search is not configured on the server yet.';
      else {
        const paid = await tinyfishSearch(apiKey, params);
        if (paid.error) paidError = paid.error;
        else {
          searchData = paid.data;
          ctx.cacheSet(searchKey, searchData);
        }
      }
    }
    if (!searchData) return JSON.stringify({ error: paidError || 'Web search found nothing.' });
    const seenUrls = new Set();
    const results = (searchData.results || [])
      .filter(r => {
        const url = r.url || '';
        return url && !seenUrls.has(url) && seenUrls.add(url);
      })
      .slice(0, 5)
      .map(r => ({
        title: r.title || '',
        url: r.url || '',
        snippet: (r.snippet || '').slice(0, 280),
        site: r.site_name || _hostOf(r.url || ''),
        date: r.date || null,
      }));
    let topPage = null;
    const topUrl = results.length > 0 ? results[0].url : '';
    if (/^https?:\/\//i.test(topUrl || '')) {
      try {
        const page = await readOnePage(ctx, apiKey, topUrl, 8000);
        topPage = { url: page.url || topUrl, title: page.title || results[0].title || '', content: page.text.slice(0, 1800) };
      } catch (_) {
      }
    }
    return JSON.stringify({ query, top_page: topPage, results, total: searchData.total_results || results.length });
}

async function readOnePage(ctx, apiKey, url, timeoutMs) {
    const key = `webpage:${url}`;
    const cached = ctx.cacheGet(key, ctx.cacheTTLs.web_page);
    if (cached && cached.text) return cached;
    let paidError = apiKey ? null : 'Web page reading is not configured on the server yet.';
    for (let attempt = 1; paidError === null; attempt++) {
      try {
        const ttfb = ttfbSignal(timeoutMs);
        let res;
        try {
          res = await fetch('https://api.fetch.tinyfish.ai', {
            method: 'POST',
            headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({ urls: [url], format: 'markdown' }),
            signal: ttfb.signal,
          });
        } finally {
          ttfb.clear();
        }
        if (!res.ok) {
          await res.body?.cancel?.().catch(() => {});
          if (res.status === 401 || res.status === 403) throw new Error('Web page reading API key is invalid or forbidden.');
          if (res.status === 402) throw new Error('Web page reading account needs a top-up at agent.tinyfish.ai/wallet.');
          if (res.status === 429) throw new Error('Web page reading rate limit hit — try again in a minute.');
          throw new Error(`Web page reading failed (HTTP ${res.status}).`);
        }
        const data = await readBoundedJson(res);
        if (!data) throw new Error('Web page reading timed out.');
        const first = (data.results || [])[0];
        if (!first || !first.text) {
          const err = (data.errors || [])[0];
          throw new Error((err && err.error) || 'The page returned no readable text.');
        }
        const page = { url: first.url || url, title: first.title || '', text: String(first.text).slice(0, 4000) };
        ctx.cacheSet(key, page);
        return page;
      } catch (err) {
        const slow = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
        if (!slow || attempt >= 2) {
          paidError = (err && err.message) || 'Web page reading failed.';
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    const free = await freeReadPage(url, timeoutMs);
    if (!free) throw new Error(paidError);
    ctx.cacheSet(key, free);
    return free;
}

async function exec_read_web_page(ctx, args) {
    const apiKey = (process.env.TINYFISH_API_KEY || '').trim();
    const urlsRaw = Array.isArray(args.urls) ? args.urls : [args.urls];
    const urls = urlsRaw.map(u => String(u || '').trim()).filter(isSafeExternalWebUrl).slice(0, 3);
    if (urls.length === 0) return JSON.stringify({ error: 'No valid public http(s) URLs provided' });
    const settled = await Promise.allSettled(urls.map(url => readOnePage(ctx, apiKey, url, 10000)));
    const pages = [];
    const pageErrors = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') {
        pages.push({ url: r.value.url, title: r.value.title, content: r.value.text.slice(0, 4000) });
      } else {
        pageErrors.push({ url: urls[i], error: (r.reason && r.reason.message) || 'unknown' });
      }
    });
    if (pages.length === 0 && pageErrors.length > 0) {
      return JSON.stringify({ error: pageErrors[0].error, pages, errors: pageErrors });
    }
    return JSON.stringify({ pages, errors: pageErrors });
}

const TINYFISH_AGENT_BASE = 'https://agent.tinyfish.ai';
const BROWSE_POLL_MS = 3000;
const BROWSE_BUDGET_MS = 20000;

async function exec_browse_web(ctx, args) {
    const apiKey = (process.env.TINYFISH_API_KEY || '').trim();
    if (!apiKey) return JSON.stringify({ error: 'Web browsing is not configured on the server yet.' });
    const attempt = Math.max(1, Math.floor(Number(args.attempt) || 1));
    const resumeHint = (_runId) =>
      attempt >= 2
        ? 'Still browsing in the background, but this page is taking too long — do not call browse_web again. Synthesize your answer now from what you already found or use web_search / read_web_page for quick text.'
        : `Still browsing — call browse_web once more with the same url, goal, and run_id, and attempt 2. If it still does not finish, proceed with answering from what you have.`;
    let runId = String(args.run_id || '').trim();
    let url = String(args.url || '').trim();
    const goal = String(args.goal || '').trim();
    let cacheKey = null;
    if (!runId) {
      if (!isSafeExternalWebUrl(url)) return JSON.stringify({ error: 'No valid public http(s) URL provided' });
      if (!goal) return JSON.stringify({ error: 'No goal provided' });
      cacheKey = `browse:${url}|${goal.slice(0, 200)}`;
      const cached = ctx.cacheGet(cacheKey, ctx.cacheTTLs.web_page);
      if (cached) return JSON.stringify(cached);
      let queueRes;
      try {
        // TTFB budget only (cleared on resolve): the body read below owns
        // its idle budget, so a slow-dripping queue response still parses
        // instead of reading as a timeout after the server accepted the run.
        const queueTtfb = ttfbSignal(10000);
        const queueSignal = ctx.signal
          ? AbortSignal.any([ctx.signal, queueTtfb.signal])
          : queueTtfb.signal;
        try {
          queueRes = await fetch(`${TINYFISH_AGENT_BASE}/v1/automation/run-async`, {
            method: 'POST',
            headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              url,
              goal,
              browser_profile: args.stealth === true ? 'stealth' : 'lite',
              capture_config: { screenshots: false },
            }),
            signal: queueSignal,
          });
        } finally {
          queueTtfb.clear();
        }
      } catch (_) {
        return JSON.stringify({ error: 'Browsing timed out while starting — try again in a moment.' });
      }
      if (!queueRes.ok) {
        await queueRes.body?.cancel?.().catch(() => {});
        if (queueRes.status === 401 || queueRes.status === 403) return JSON.stringify({ error: 'Web browsing API key is invalid or forbidden.' });
        if (queueRes.status === 402) return JSON.stringify({ error: 'Web browsing account needs a top-up at agent.tinyfish.ai/wallet.' });
        if (queueRes.status === 429) return JSON.stringify({ error: 'Web browsing rate limit hit — try again in a minute.' });
        return JSON.stringify({ error: `Web browsing failed to start (HTTP ${queueRes.status}).` });
      }
      let queued;
      try {
        queued = await readBoundedJson(queueRes);
      } catch (_) {
        queued = {};
      }
      if (queued == null) {
        // The body read timed out (idle budget) even though the server may
        // have accepted the run; report a retryable start failure instead
        // of claiming the browse failed to start, so the caller does not
        // re-queue a duplicate.
        return JSON.stringify({ error: 'Browsing timed out while starting — try again in a moment.' });
      }
      runId = String(queued.run_id || '');
      if (!runId) {
        const msg = queued.error && queued.error.message ? queued.error.message : 'unknown';
        return JSON.stringify({ error: `Web browsing failed to start: ${msg}` });
      }
    } else if (url && goal) {
      cacheKey = `browse:${url}|${goal.slice(0, 200)}`;
    }
    const deadline = Date.now() + BROWSE_BUDGET_MS;
    for (;;) {
      if (ctx.signal?.aborted) {
        return JSON.stringify({ status: 'RUNNING', run_id: runId, url, hint: resumeHint(runId) });
      }
      let runRes;
      try {
        // TTFB budget only (cleared on resolve), same split as the queue
        // fetch: a slow poll body must not read as "still running" forever.
        const pollTtfb = ttfbSignal(8000);
        const pollSignal = ctx.signal
          ? AbortSignal.any([ctx.signal, pollTtfb.signal])
          : pollTtfb.signal;
        try {
          runRes = await fetch(`${TINYFISH_AGENT_BASE}/v1/runs/${encodeURIComponent(runId)}`, {
            headers: { 'X-API-Key': apiKey },
            signal: pollSignal,
          });
        } finally {
          pollTtfb.clear();
        }
      } catch (_) {
        return JSON.stringify({ status: 'RUNNING', run_id: runId, url, hint: resumeHint(runId) });
      }
      if (!runRes.ok) {
        await runRes.body?.cancel?.().catch(() => {});
        if (runRes.status === 401 || runRes.status === 403) return JSON.stringify({ error: 'Web browsing API key is invalid or forbidden.' });
        return JSON.stringify({ error: `Web browsing status check failed (HTTP ${runRes.status}).` });
      }
      let run;
      try {
        run = await readBoundedJson(runRes);
      } catch (_) {
        run = null;
      }
      if (run == null) {
        return JSON.stringify({ status: 'RUNNING', run_id: runId, url, hint: resumeHint(runId) });
      }
      const status = String(run.status || 'RUNNING').toUpperCase();
      if (status === 'COMPLETED') {
        const result = run.result && typeof run.result === 'object' ? run.result : {};
        const keys = Object.keys(result);
        if (keys.length === 0) {
          return JSON.stringify({ status: 'COMPLETED', run_id: runId, url, title: '', text: '', note: 'The browse finished but returned no data — try a more specific goal.' });
        }
        const title = typeof result.title === 'string' ? result.title.slice(0, 200)
          : typeof result.name === 'string' ? result.name.slice(0, 200) : '';
        const done = { status: 'COMPLETED', run_id: runId, url, title, text: JSON.stringify(result).slice(0, 4000) };
        if (cacheKey) ctx.cacheSet(cacheKey, done);
        return JSON.stringify(done);
      }
      if (status === 'FAILED' || status === 'CANCELLED') {
        const msg = run.error && run.error.message ? run.error.message : status.toLowerCase();
        return JSON.stringify({ status, run_id: runId, url, error: `Browse ${status.toLowerCase()}: ${msg}` });
      }
      if (Date.now() >= deadline || ctx.signal?.aborted) {
        return JSON.stringify({ status: 'RUNNING', run_id: runId, url, hint: resumeHint(runId) });
      }
      await sleepWithSignal(BROWSE_POLL_MS, ctx.signal);
    }
}

async function exec_request_tools(ctx, args) {
  const { resolveToolsForCapabilities } = require('./motchi_tools.js');
  const caps = Array.isArray(args?.capabilities) ? args.capabilities : (args?.capability ? [args.capability] : []);
  const tls = Array.isArray(args?.tools) ? args.tools : [];
  const mountedNames = resolveToolsForCapabilities(caps, tls);

  let relevantNotes = [];
  let memories = [];
  if (ctx.db && (ctx.userMessage || args?.reason || caps.length > 0)) {
    try {
      const { selectRelevantMemoryFacts } = require('./motchi_memory.js');
      const query = [args?.reason, ctx.userMessage, caps.join(' ')].filter(Boolean).join(' ');
      const facts = await selectRelevantMemoryFacts(query, 3, ctx.db);
      if (facts && facts.length > 0) {
        relevantNotes = facts.map((f) => f.fact);
        memories = facts.map((f) => ({ id: f.id, fact: f.fact, subject: f.subject }));
      }
    } catch (_) {}
  }

  const memoryNote = relevantNotes.length > 0 ? ` Found ${relevantNotes.length} relevant memory notes.` : '';
  return JSON.stringify({
    status: 'mounted',
    capabilities: caps,
    mounted_tools: mountedNames,
    relevant_notes: relevantNotes,
    memories,
    message: `Mounted ${mountedNames.length} tools: ${mountedNames.join(', ')}.${memoryNote} You can now call them in the next step to fulfill the user's request.`,
  });
}

async function exec_propose_choices(ctx, args) {
  const prompt = String(args?.prompt || '').trim();
  const raw = Array.isArray(args?.choices) ? args.choices : (Array.isArray(args?.options) ? args.options : []);
  const choices = raw.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 6);
  return JSON.stringify({
    success: true,
    prompt,
    choices,
    interactive: true,
    block: `\`\`\`choices-json\n${JSON.stringify({ prompt, choices })}\n\`\`\``,
  });
}

module.exports = {
  exec_get_relationship_insights,
  exec_get_memory_trivia,
  exec_get_today_recap,
  exec_search_everglow,
  exec_web_search,
  exec_read_web_page,
  exec_browse_web,
  exec_request_tools,
  exec_propose_choices,
};
