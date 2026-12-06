'use strict';

const { applyCors, authorizeMediaRequest, cappedHttps, enforceRateLimit, getAdmin, getVerifiedUsername, requireAuth } = require('./common.js');
const { parseProjectStorageUrl, resolveGalleryDeletePath } = require('./media_proxy_core.js');
const { streamMediaBody } = require('./stream_media_body');

const RASTER_IMAGE_RE = /^image\/(jpeg|jpg|png|webp|gif|heic|heif|avif)(?:;|$)/i;

/** Object path only — drops the signed `?token=` capability from log lines. */
function safeUrlPath(raw) {
  try {
    const u = new URL(String(raw));
    return u.origin + u.pathname;
  } catch {
    return '<invalid-url>';
  }
}

const proxyGalleryImage = cappedHttps(30, async (req, res) => {
  applyCors(req, res, 'GET, OPTIONS');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Only GET is accepted' });
    return;
  }
  if (enforceRateLimit(req, res, { endpoint: 'proxyGalleryImage', limit: 240, windowMs: 60000 })) return;
  const mediaAuth = await authorizeMediaRequest(req, res);
  if (!mediaAuth) return;

  const targetUrl = req.query.url;
  if (typeof targetUrl !== 'string' || targetUrl.length === 0) {
    res.status(400).json({ error: 'Missing ?url=<image url> query param' });
    return;
  }

  try {
    parseProjectStorageUrl(targetUrl);
  } catch (_) {
    res.status(403).json({ error: 'URL must be from the project Storage bucket' });
    return;
  }

  try {
    // ci:raw-fetch-allow: targetUrl is validated by parseProjectStorageUrl above with redirect: 'error'
    const upstream = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'error',
      headers: { 'Accept': 'image/*,*/*;q=0.8' },
      signal: AbortSignal.timeout(20000),
    });
    if (!upstream.ok) {
      await upstream.body?.cancel().catch(() => {});
      res
        .status(upstream.status)
        .json({ error: `Upstream returned ${upstream.status}` });
      return;
    }
    const contentType =
      (upstream.headers.get('content-type') || '').trim() || 'image/jpeg';
    if (!RASTER_IMAGE_RE.test(contentType)) {
      if (upstream.body && typeof upstream.body.cancel === 'function') {
        await upstream.body.cancel().catch(() => {});
      }
      res.status(415).json({ error: 'Upstream did not return a supported image' });
      return;
    }
    res.set('Content-Type', contentType);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', "default-src 'none'; sandbox");
    const isThumbFile = targetUrl.includes('_thumb.jpg');
    if (isThumbFile) {
      res.set('Cache-Control', 'private, max-age=31536000, immutable');
    } else {
      res.set('Cache-Control', 'private, max-age=3600');
    }
    res.status(200);
    if (upstream.body != null) {
      await streamMediaBody(upstream.body, res);
    } else {
      const buffer = Buffer.from(await upstream.arrayBuffer());
      res.send(buffer);
    }
  } catch (e) {
    // A Storage download URL carries a bearer token. Never log the raw URL —
    // anyone with log access could paste it into a browser and see her photos.
    console.warn('proxyGalleryImage failed for', safeUrlPath(targetUrl), e.message);
    if (res.headersSent || res.destroyed) {
      if (!res.destroyed) res.destroy(e);
      return;
    }
    res.status(502).json({ error: 'Upstream fetch failed' });
  }
});

const cleanupGallery = cappedHttps(5, async (req, res) => {
  applyCors(req, res, 'POST, OPTIONS');
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Origin, Authorization');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Only POST is accepted' });
    return;
  }

  const decoded = await requireAuth(req, res);
  if (!decoded) return;
  const admin = getAdmin();
  if (await getVerifiedUsername(decoded) !== 'khentsgdz') {
    res.status(403).json({ error: 'Only khentsgdz can run cleanup' });
    return;
  }
  if (enforceRateLimit(req, res, { endpoint: 'cleanupGallery', limit: 10, windowMs: 60000, uid: decoded.uid })) return;

  if (req.body?.confirm !== true) {
    res.status(400).json({ error: 'Send { confirm: true } to actually delete' });
    return;
  }

  const db = admin.firestore();
  const bucket = admin.storage().bucket();
  const snap = await db.collection('gallery').limit(2000).get();

  const result = await deleteGalleryDocs(snap.docs, (path) =>
    bucket.file(path).delete({ ignoreNotFound: true }),
  );
  res.json(result);
});

/**
 * Deletes gallery docs in parallel. A single failed doc delete must not abort
 * the whole batch — otherwise Khent gets a 500 with no partial count and a
 * retry re-scans everything that already succeeded.
 */
async function deleteGalleryDocs(docs, deleteFile, workerCount = 20) {
  let cursor = 0;
  let deleted = 0;
  let failed = 0;
  async function worker() {
    while (cursor < docs.length) {
      const doc = docs[cursor++];
      const d = doc.data();
      const urls = new Set([d.imageUrl, d.thumbUrl].filter((u) => typeof u === 'string' && u.includes('firebasestorage.googleapis.com')));
      let fileDeleteFailed = false;
      for (const url of urls) {
        try {
          const path = resolveGalleryDeletePath(url);
          if (path) await deleteFile(path);
        } catch (_) { fileDeleteFailed = true; }
      }
      if (fileDeleteFailed) {
        // Keep the doc: the cleanup scan is doc-based, so deleting it now
        // would orphan the Storage file(s) with no retry path. The caller
        // passes ignoreNotFound, so a throw here is a real failure.
        failed++;
        continue;
      }
      try {
        await doc.ref.delete();
        deleted++;
      } catch (e) {
        failed++;
      }
    }
  }
  await Promise.allSettled(Array.from({ length: workerCount }, () => worker()));
  return { deleted, failed };
}

const deleteGalleryPhoto = cappedHttps(10, async (req, res) => {
  applyCors(req, res, 'POST, OPTIONS');
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Origin, Authorization');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Only POST is accepted' });
    return;
  }

  const decoded = await requireAuth(req, res);
  if (!decoded) return;
  const username = await getVerifiedUsername(decoded);
  if (username !== 'khentsgdz' && username !== 'clairjassen') {
    res.status(403).json({ error: 'Couple only' });
    return;
  }
  if (enforceRateLimit(req, res, { endpoint: 'deleteGalleryPhoto', limit: 30, windowMs: 60000, uid: decoded.uid })) return;

  let objectPath;
  try {
    objectPath = resolveGalleryDeletePath(req.body && req.body.imageUrl);
  } catch (e) {
    res.status(400).json({ error: e.message });
    return;
  }

  try {
    await getAdmin().storage().bucket().file(objectPath).delete({ ignoreNotFound: true });
  } catch (e) {
    console.warn('deleteGalleryPhoto failed:', objectPath, e.message);
    res.status(502).json({ error: 'Storage delete failed' });
    return;
  }
  res.json({ ok: true });
});

module.exports = { proxyGalleryImage, cleanupGallery, deleteGalleryPhoto, deleteGalleryDocs, safeUrlPath };
