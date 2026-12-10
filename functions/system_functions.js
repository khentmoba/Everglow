'use strict';

const { onSchedule } = require('firebase-functions/v2/scheduler');

const { APP_VERSION, getAdmin, getDb, enforceRateLimit, cappedHttps, applyCors } = require('./common.js');
const { STALE_PRESENCE_MS, isStalePresence } = require('./system_core.js');

const health = cappedHttps(10, async (req, res) => {
  applyCors(req, res, 'GET, OPTIONS');
  res.set('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return;
  }
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Only GET is accepted' });
    return;
  }
  if (enforceRateLimit(req, res, { endpoint: 'health', limit: 60, windowMs: 60000 })) return;

  // Read-free liveness: this route is public and unauthenticated, so it must
  // not spend a Firestore read per hit. Detail stays in authenticated probes.
  res.status(200).json({
    status: 'ok',
    service: 'everglow-api',
    version: APP_VERSION,
    time: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    checks: { firestore: 'skipped' },
  });
});

function oldClosedSessionPruneQuery(db, epoch, cutoff) {
  return db.collection('presence_sessions')
    .where('endedAt', '>', epoch)
    .where('endedAt', '<', cutoff)
    .limit(250);
}

function orphanActiveSessionQuery(db, cutoff) {
  return db.collection('presence_sessions')
    .where('lastSeenAt', '<', cutoff)
    .limit(250);
}

const sweepStalePresence = onSchedule({
  schedule: 'every 10 minutes',
  timeZone: 'UTC',
  region: 'us-central1',
}, async () => {
  const db = getDb();
  const cutoff = new Date(Date.now() - STALE_PRESENCE_MS);
  const snapshot = await db
    .collection('presence')
    .where('isOnline', '==', true)
    .where('lastSeen', '<', cutoff)
    .limit(500)
    .get();

  let updated = 0;
  const results = await Promise.allSettled(snapshot.docs.map(async (doc) => {
    const data = doc.data();
    if (!isStalePresence(data, Date.now(), STALE_PRESENCE_MS)) return;
    await doc.ref.update({
      isOnline: false,
      isDoodling: false,
      updatedAt: getAdmin().firestore.FieldValue.serverTimestamp(),
      sweptAt: getAdmin().firestore.FieldValue.serverTimestamp(),
    });
    try {
      const sessSnap = await db.collection('presence_sessions')
        .where('uid', '==', doc.id)
        .where('isActive', '==', true)
        .limit(10)
        .get();
      const closes = sessSnap.docs.map((sdoc) => sdoc.ref.set({
        endedAt: getAdmin().firestore.FieldValue.serverTimestamp(),
        isActive: false,
        lastSeenAt: data.lastSeen || getAdmin().firestore.FieldValue.serverTimestamp(),
        updatedAt: getAdmin().firestore.FieldValue.serverTimestamp(),
        endedReason: 'swept',
      }, { merge: true }));
      await Promise.all(closes);
      if (closes.length) console.log('[sweepStalePresence] closed ' + closes.length + ' sessions for ' + doc.id);
    } catch (e) {
      console.warn('[sweepStalePresence] session close failed for ' + doc.id + ': ' + e.message);
    }
    updated += 1;
  }));

  // Closed presence sessions were never deleted; prune ones closed >30d ago.
  // Single-field ranges only (endedAt > epoch and < cutoff use the built-in
  // index): equality+range across two fields would need a composite index,
  // and a missing index fails failed-precondition after the index deploy
  // lands. Filter isActive client-side instead. The > epoch bound keeps
  // never-closed sessions (endedAt: null sorts before timestamps) from
  // consuming the limit window ahead of genuinely closable docs.
  try {
    const Ts = getAdmin().firestore.Timestamp;
    const oldSessions = await oldClosedSessionPruneQuery(
      db,
      Ts.fromMillis(0),
      Ts.fromMillis(Date.now() - 30 * 86_400_000),
    ).get();
    const closed = oldSessions.docs.filter((d) => (d.data() || {}).isActive === false);
    if (closed.length) {
      await Promise.allSettled(closed.map((d) => d.ref.delete()));
      console.log(`[sweepStalePresence] pruned ${closed.length} old closed sessions`);
    }
  } catch (e) {
    console.warn('[sweepStalePresence] old session prune failed:', e.message);
  }

  try {
    const Ts = getAdmin().firestore.Timestamp;
    const orphans = await orphanActiveSessionQuery(
      db,
      Ts.fromMillis(Date.now() - 30 * 86_400_000),
    ).get();
    const staleActive = orphans.docs.filter((d) => (d.data() || {}).isActive === true);
    if (staleActive.length) {
      await Promise.allSettled(staleActive.map((d) => d.ref.delete()));
      console.log(`[sweepStalePresence] deleted ${staleActive.length} orphan active sessions`);
    }
  } catch (e) {
    console.warn('[sweepStalePresence] orphan session cleanup failed:', e.message);
  }

  const failures = results.filter((r) => r.status === 'rejected').length;
  console.log(
    `[sweepStalePresence] scanned=${snapshot.size} updated=${updated} failures=${failures}`,
  );
  if (failures > 0) {
    throw new Error(`${failures} presence sweeps failed`);
  }
});

const CANVAS_KEEP_STROKES = 600;
const CANVAS_PRUNE_CHUNK = 450;

/**
 * Prunes canvas_strokes older than the newest CANVAS_KEEP_STROKES. The app
 * streams only the newest 600 (orderBy createdAt desc, limit 600), so
 * anything older is invisible but stored and billed. Server-side only:
 * reads the newest 600 once, takes that doc as the cursor, and
 * batch-deletes everything after it in 450-doc chunks. Runs daily.
 */
const pruneCanvasStrokes = onSchedule({
  schedule: 'every day 04:00',
  timeZone: 'UTC',
  region: 'us-central1',
}, async () => {
  const db = getDb();
  const newest = await db.collection('canvas_strokes')
    .orderBy('createdAt', 'desc')
    .limit(CANVAS_KEEP_STROKES)
    .get();
  if (newest.size < CANVAS_KEEP_STROKES) {
    console.log(`[pruneCanvasStrokes] ${newest.size} strokes, nothing to prune`);
    return;
  }
  const cursor = newest.docs[newest.docs.length - 1];
  let deleted = 0;
  for (;;) {
    const older = await db.collection('canvas_strokes')
      .orderBy('createdAt', 'desc')
      .startAfter(cursor)
      .limit(CANVAS_PRUNE_CHUNK)
      .get();
    if (older.empty) break;
    const batch = db.batch();
    for (const d of older.docs) batch.delete(d.ref);
    await batch.commit();
    deleted += older.size;
    if (older.size < CANVAS_PRUNE_CHUNK) break;
  }
  console.log(`[pruneCanvasStrokes] kept newest ${CANVAS_KEEP_STROKES}, deleted ${deleted} older strokes`);
});

module.exports = {
  health,
  sweepStalePresence,
  pruneCanvasStrokes,
  oldClosedSessionPruneQuery,
  orphanActiveSessionQuery,
};
