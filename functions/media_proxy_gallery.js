'use strict';

const { enforceRateLimit, getAdmin, getVerifiedUsername, httpRoute, ttfbSignal } = require('./common.js');
const { parseProjectStorageUrl, resolveGalleryDeletePath, safeUrlPath } = require('./media_proxy_core.js');
const { streamMediaBody } = require('./stream_media_body');

const RASTER_IMAGE_RE = /^image\/(jpeg|jpg|png|webp|gif|heic|heif|avif)(?:;|$)/i;

const proxyGalleryImage = httpRoute(
  {
    maxInstances: 30,
    methods: ['GET'],
    rateLimit: { endpoint: 'proxyGalleryImage', limit: 240, windowMs: 60000 },
    auth: 'media',
    varyAuth: true,
  },
  async (req, res, { auth: decoded }) => {

  // Gallery photos are couple-only (storage.rules + deleteGalleryPhoto):
  // a leaked download-token URL must not become a standing bypass for
  // cinema/member profiles.
  const username = await getVerifiedUsername(decoded);
  if (username !== 'khentsgdz' && username !== 'clairjassen') {
    res.status(403).json({ error: 'Couple only' });
    return;
  }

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

  const ttfb = ttfbSignal(20000);
  try {
    // ci:raw-fetch-allow: targetUrl is validated by parseProjectStorageUrl above with redirect: 'error'
    let upstream;
    try {
      upstream = await fetch(targetUrl, {
        method: 'GET',
        redirect: 'error',
        headers: { 'Accept': 'image/*,*/*;q=0.8' },
        signal: ttfb.signal,
      });
    } finally {
      ttfb.clear();
    }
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

const cleanupGallery = httpRoute(
  {
    maxInstances: 5,
    methods: ['POST'],
    cache: 'private, no-store',
    varyAuth: true,
    auth: 'admin',
    adminError: 'Only khentsgdz can run cleanup',
  },
  async (req, res, { auth: decoded }) => {
  const admin = getAdmin();
  if (enforceRateLimit(req, res, { endpoint: 'cleanupGallery', limit: 10, windowMs: 60000, uid: decoded.uid })) return;

  if (req.body?.confirm !== true) {
    res.status(400).json({ error: 'Send { confirm: true } to actually delete' });
    return;
  }

  const db = admin.firestore();
  const bucket = admin.storage().bucket();
  const pageSize = 2000;
  let lastDoc = null;
  let deleted = 0;
  let failed = 0;
  let hasMore;
  for (;;) {
    const query = lastDoc ? db.collection('gallery').startAfter(lastDoc).limit(pageSize) : db.collection('gallery').limit(pageSize);
    const snap = await query.get();
    hasMore = false;
    if (snap.empty) break;
    const result = await deleteGalleryDocs(snap.docs, (path) =>
      bucket.file(path).delete({ ignoreNotFound: true }),
    );
    deleted += result.deleted;
    failed += result.failed;
    hasMore = snap.docs.length === pageSize;
    if (!hasMore) break;
    lastDoc = snap.docs[snap.docs.length - 1];
  }
  res.json({ deleted, failed, hasMore });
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

const deleteGalleryPhoto = httpRoute(
  {
    maxInstances: 10,
    methods: ['POST'],
    cache: 'private, no-store',
    varyAuth: true,
    auth: 'auth',
  },
  async (req, res, { auth: decoded }) => {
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
