'use strict';

const { onRequest } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');

const { getDb, enforceRateLimit, httpRoute, ttfbSignal, readBoundedJson } = require('./common.js');

function epLabel(mediaType, season, episode) {
  if (mediaType !== 'tv' || season == null || episode == null) return null;
  return `S${season} E${episode}`;
}

function buildWatchPost({ title, posterPath, mediaType, season, episode, voiceUrl, hostDisplay, partnerMention }) {
  const ep = epLabel(mediaType, season, episode);
  const description = [
    `${hostDisplay} is hosting — join voice, then they Go Live.`,
    ep ? ep : null,
    `[Join voice](${voiceUrl})`,
  ].filter(Boolean).join('\n');
  return {
    content: `${partnerMention} movie night: ${title}`,
    embeds: [{
      title: `Now hosting: ${title}`,
      description,
      image: posterPath ? { url: posterPath } : undefined,
    }],
    components: [{
      type: 1,
      components: [
        { type: 2, style: 5, label: 'Join voice', url: voiceUrl },
        { type: 2, style: 4, label: 'End', custom_id: 'end_watch' },
      ],
    }],
  };
}

function buildEndedPost({ title, hostDisplay }) {
  return {
    content: `Movie night ended: ${title} (hosted by ${hostDisplay})`,
    embeds: [{ title: `Ended: ${title}`, description: 'Thanks for watching.' }],
    components: [],
  };
}

async function verifyDiscordSignature({ publicKeyHex, signatureHex, timestamp, body }) {
  const sodium = require('libsodium-wrappers-sumo');
  await sodium.ready;
  const msg = Buffer.concat([Buffer.from(timestamp, 'utf8'), Buffer.from(body)]);
  return sodium.crypto_sign_verify_detached(
    Buffer.from(signatureHex, 'hex'),
    msg,
    Buffer.from(publicKeyHex, 'hex'),
  );
}

// A posted watch message whose id was never captured (body unreadable past
// the timeout) can never be edited by id; ending it means posting a fresh
// short notice instead, so the channel does not stay "Now hosting…" forever.
// Split budgets: ttfbSignal bounds time-to-headers only and is cleared
// once fetch resolves, so a slow Discord body cannot abort the fetch and
// look like a failed post (which made Clair retry into a duplicate
// "Now hosting…" message). Body reads go through readBoundedJson.
async function postEndedNotice({ webhookUrl, payload, fetchImpl }) {
  const useFetch = fetchImpl || fetch;
  const sep = webhookUrl.includes('?') ? '&' : '?';
  const ttfb = ttfbSignal(12000);
  let resp;
  try {
    resp = await useFetch(`${webhookUrl}${sep}wait=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ttfb.signal,
    });
  } finally {
    ttfb.clear();
  }
  await resp.body?.cancel?.().catch(() => {});
  if (!resp.ok) throw new Error(`Discord notice failed: ${resp.status}`);
  return true;
}

async function postToWebhook({ webhookUrl, payload, fetchImpl }) {
  const useFetch = fetchImpl || fetch;
  const sep = webhookUrl.includes('?') ? '&' : '?';
  const ttfb = ttfbSignal(12000);
  let resp;
  try {
    resp = await useFetch(`${webhookUrl}${sep}wait=true&with_components=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ttfb.signal,
    });
  } finally {
    ttfb.clear();
  }
  if (!resp.ok) {
    await resp.body?.cancel?.().catch(() => {});
    throw new Error(`Discord post failed: ${resp.status}`);
  }
  // The message already exists once Discord returns ok. If the body read
  // fails (idle timeout / size cap), treat it as posted-unknown: log and
  // return null rather than a retryable failure that duplicates the post.
  let data;
  try {
    data = resp.body && typeof resp.body.getReader === 'function'
      ? await readBoundedJson(resp)
      : await resp.json();
  } catch (e) {
    console.warn('[postToWebhook] ok status but body unreadable, treating as posted:', e?.message || e);
    return null;
  }
  return data?.id ?? null;
}

async function patchWebhookMessage({ webhookUrl, messageId, payload, fetchImpl }) {
  const useFetch = fetchImpl || fetch;
  const sep = webhookUrl.includes('?') ? '&' : '?';
  const ttfb = ttfbSignal(12000);
  let resp;
  try {
    resp = await useFetch(`${webhookUrl}/messages/${messageId}${sep}with_components=true`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: ttfb.signal,
    });
  } finally {
    ttfb.clear();
  }
  await resp.body?.cancel?.().catch(() => {});
  if (!resp.ok) throw new Error(`Discord edit failed: ${resp.status}`);
}

function safeHttpsPosterUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return '';
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    return u.toString();
  } catch (_) {
    return '';
  }
}

function isAllowedDiscordUser({ userId, env }) {
  if (!userId || !env) return false;
  const allowed = [env.khent, env.clair, env.clair1, env.clair2].filter(Boolean);
  return allowed.includes(userId);
}

const notifyDiscordWatch = httpRoute(
  {
    maxInstances: 10,
    methods: ['POST'],
    cache: 'private, no-store',
    varyAuth: true,
    auth: 'couple',
    coupleError: 'Couple only',
    rateLimit: { endpoint: 'notifyDiscordWatch', limit: 30, windowMs: 60000, byUid: true },
  },
  async (req, res, { username }) => {
  const { title: rawTitle, posterPath: rawPosterPath, mediaType, season, episode } = req.body || {};
  const title = typeof rawTitle === 'string' ? rawTitle.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  const posterPath = safeHttpsPosterUrl(rawPosterPath);
  if (!title || (mediaType !== 'movie' && mediaType !== 'tv')) { res.status(400).json({ error: 'title + mediaType required' }); return; }
  const hostDisplay = username === 'khentsgdz' ? 'Khent' : 'Clair';
  const clairMention = [(process.env.DISCORD_CLAIR_ID1 || '').trim(), (process.env.DISCORD_CLAIR_ID2 || '').trim(), (process.env.DISCORD_CLAIR_ID || '').trim()].filter(Boolean).map((id) => `<@${id}>`).join(' ');
  const partnerMention = username === 'khentsgdz'
    ? clairMention
    : `<@${(process.env.DISCORD_KHENT_ID || '').trim()}>`;
  const voiceUrl = (process.env.DISCORD_VOICE_URL || '').trim();
  const webhookUrl = (process.env.DISCORD_WEBHOOK_URL || '').trim();
  if (!webhookUrl || !voiceUrl) { res.status(503).json({ error: 'Discord is not configured' }); return; }
  const db = getDb();
  const ref = db.collection('discord_watch_sessions').doc('active');
  try {
    const prev = await ref.get();
    if (prev.exists && prev.data().active && prev.data().messageId) {
      try {
        await patchWebhookMessage({ webhookUrl, messageId: prev.data().messageId, payload: { content: `Replaced by new pick: ${title}`, components: [] } });
      } catch (e) { console.warn('[notifyDiscordWatch] supersede edit failed:', e.message); }
    } else if (prev.exists && prev.data().active) {
      try {
        await postEndedNotice({ webhookUrl, payload: { content: `Replaced by new pick: ${title}`, embeds: [], components: [] } });
      } catch (e) { console.warn('[notifyDiscordWatch] supersede notice failed:', e.message); }
    }
    const payload = buildWatchPost({ title, posterPath: posterPath || '', mediaType, season: season ?? null, episode: episode ?? null, voiceUrl, hostDisplay, partnerMention });
    let messageId;
    try {
      messageId = await postToWebhook({ webhookUrl, payload });
    } catch (e) {
      console.warn('[notifyDiscordWatch] post failed:', e.message);
      await ref.set({ title, posterPath: posterPath || '', mediaType, season: season ?? null, episode: episode ?? null, startedBy: username, startedAtMs: Date.now(), active: false, status: 'pending', messageId: '' }, { merge: true });
      res.status(502).json({ error: 'Discord post failed, saved as pending' });
      return;
    }
    const postedId = messageId || '';
    await ref.set({ messageId: postedId, title, posterPath: posterPath || '', mediaType, season: season ?? null, episode: episode ?? null, startedBy: username, startedAtMs: Date.now(), active: true, status: 'live' });
    res.status(200).json({ messageId: postedId || null });
  } catch (e) { console.warn('[notifyDiscordWatch] failed:', e.message); res.status(500).json({ error: 'Share failed' }); }
});

const discordInteractions = onRequest({ invoker: 'public', maxInstances: 10 }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
  if (enforceRateLimit(req, res, { endpoint: 'discordInteractions', limit: 120, windowMs: 60000 })) return;
  const sig = req.get('X-Signature-Ed25519') || '';
  const ts = req.get('X-Signature-Timestamp') || '';
  const tsNum = Number(ts);
  if (!ts || !Number.isFinite(tsNum) || Math.abs(Date.now() / 1000 - tsNum) > 300) {
    res.status(401).json({ error: 'Bad signature' });
    return;
  }
  const raw = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body);
  let ok = false;
  try {
    ok = await verifyDiscordSignature({ publicKeyHex: (process.env.DISCORD_PUBLIC_KEY || '').trim(), signatureHex: sig, timestamp: ts, body: raw });
  } catch (e) { console.warn('[discordInteractions] verify failed:', e.message); }
  if (!ok) { res.status(401).json({ error: 'Bad signature' }); return; }
  const body = req.body || {};
  if (body.type === 1) { res.status(200).json({ type: 1 }); return; }
  const memberId = body?.member?.user?.id || body?.user?.id || '';
  const env = { khent: (process.env.DISCORD_KHENT_ID || '').trim(), clair: (process.env.DISCORD_CLAIR_ID || '').trim(), clair1: (process.env.DISCORD_CLAIR_ID1 || '').trim(), clair2: (process.env.DISCORD_CLAIR_ID2 || '').trim() };
  if (!isAllowedDiscordUser({ userId: memberId, env })) { res.status(200).json({ type: 4, data: { content: 'Not for you.', flags: 64 } }); return; }
  const name = body?.data?.name || '';
  const button = body?.data?.custom_id || '';
  if (name !== 'end' && button !== 'end_watch') { res.status(200).json({ type: 4, data: { content: 'Unknown command.', flags: 64 } }); return; }
  const db = getDb();
  const ref = db.collection('discord_watch_sessions').doc('active');
  try {
    const snap = await ref.get();
    if (!snap.exists || !snap.data().active) { res.status(200).json({ type: 4, data: { content: 'Nothing active.', flags: 64 } }); return; }
    const s = snap.data();
    const hostDisplay = s.startedBy === 'khentsgdz' ? 'Khent' : 'Clair';
    const webhookUrl = (process.env.DISCORD_WEBHOOK_URL || '').trim();
    if (webhookUrl && s.messageId) {
      try {
        await patchWebhookMessage({
          webhookUrl,
          messageId: s.messageId,
          payload: buildEndedPost({ title: s.title, hostDisplay }),
        });
      } catch (e) { console.warn('[discordInteractions] edit failed:', e.message); }
    } else if (webhookUrl) {
      try {
        await postEndedNotice({ webhookUrl, payload: buildEndedPost({ title: s.title, hostDisplay }) });
      } catch (e) { console.warn('[discordInteractions] ended notice failed:', e.message); }
    }
    await ref.set({ active: false, status: 'ended' }, { merge: true });
    res.status(200).json({ type: 4, data: { content: `Ended: ${s.title}`, flags: 64 } });
  } catch (e) { console.warn('[discordInteractions] failed:', e.message); res.status(200).json({ type: 4, data: { content: 'End failed, try again.', flags: 64 } }); }
});

const sweepStaleDiscordWatch = onSchedule({ schedule: 'every 60 minutes' }, async () => {
  const db = getDb();
  const ref = db.collection('discord_watch_sessions').doc('active');
  try {
    const snap = await ref.get();
    if (!snap.exists || !snap.data().active) return;
    if (Date.now() - (snap.data().startedAtMs || 0) < 12 * 60 * 60 * 1000) return;
    const webhookUrl = (process.env.DISCORD_WEBHOOK_URL || '').trim();
    if (webhookUrl && snap.data().messageId) {
      try {
        await patchWebhookMessage({
          webhookUrl,
          messageId: snap.data().messageId,
          payload: { content: `Expired: ${snap.data().title}`, components: [] },
        });
      } catch (e) { console.warn('[sweepStaleDiscordWatch] edit failed:', e.message); }
    } else if (webhookUrl) {
      try {
        await postEndedNotice({ webhookUrl, payload: { content: `Expired: ${snap.data().title}`, embeds: [], components: [] } });
      } catch (e) { console.warn('[sweepStaleDiscordWatch] expiry notice failed:', e.message); }
    }
    await ref.set({ active: false, status: 'expired' }, { merge: true });
  } catch (e) { console.warn('[sweepStaleDiscordWatch] failed:', e.message); }
});

module.exports = {
  notifyDiscordWatch,
  discordInteractions,
  sweepStaleDiscordWatch,
  buildWatchPost,
  buildEndedPost,
  postToWebhook,
  postEndedNotice,
  patchWebhookMessage,
  isAllowedDiscordUser,
  safeHttpsPosterUrl,
};
