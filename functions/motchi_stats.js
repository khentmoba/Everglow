'use strict';

const { applyCors, getAdmin, getDb, phtDayKey, requireAuth, enforceRateLimit, cappedHttps, getVerifiedUsername } = require('./common.js');
const { journeyMetrics } = require('./motchi_agent.js');

const motchiStats = cappedHttps(5, async (req, res) => {
  applyCors(req, res, 'GET, OPTIONS');
  res.set('Cache-Control', 'private, no-store');
  res.set('Vary', 'Origin, Authorization');
  if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
  if (req.method !== 'GET') { res.status(405).json({ error: 'GET only' }); return; }
  const decoded = await requireAuth(req, res);
  if (!decoded) return;
  if (enforceRateLimit(req, res, { endpoint: 'motchiStats', limit: 60, windowMs: 60000, uid: decoded.uid })) return;
  const username = await getVerifiedUsername(decoded);
  if (!['khentsgdz', 'clairjassen'].includes(username || '')) {
    res.status(403).json({ error: 'Couple-only' });
    return;
  }
  const MOTCHI_STATS_USER_CAP = 200;
  let usersTruncated = false;
  try {
    const db = getDb();
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const weekTs = getAdmin().firestore.Timestamp.fromDate(weekAgo);
    const [toolSnap, hallSnap, remSnap] = await Promise.all([
      db.collection('motchi_stats').doc('tool_calls').collection('calls').where('createdAt', '>=', weekTs).limit(200).get().catch(() => ({ empty: true, docs: [] })),
      db.collection('motchi_stats').doc('hallucinations').collection('checks').where('createdAt', '>=', weekTs).limit(50).get().catch(() => ({ empty: true, docs: [] })),
      db.collection('reminders').where('createdAt', '>=', weekTs).limit(50).get().catch(() => ({ empty: true, docs: [] })),
    ]);
    const toolStats = {};
    let totalCalls = 0, okCalls = 0;
    (toolSnap.docs || []).forEach(doc => {
      const d = doc.data();
      const tool = d.tool || 'unknown';
      if (!toolStats[tool]) toolStats[tool] = { total: 0, ok: 0, fail: 0, avgMs: 0, _sumMs: 0 };
      toolStats[tool].total++;
      totalCalls++;
      const isOk = d.ok !== false;
      if (isOk) { toolStats[tool].ok++; okCalls++; } else toolStats[tool].fail++;
      if (typeof d.elapsedMs === 'number') toolStats[tool]._sumMs += d.elapsedMs;
    });
    for (const k of Object.keys(toolStats)) {
      const s = toolStats[k];
      s.avgMs = s.total ? Math.round(s._sumMs / s.total) : 0;
      delete s._sumMs;
    }
    const hallucinations = (hallSnap.docs || []).map(d => {
      const data = d.data();
      return { titles: data.titles || [], at: data.createdAt?.toDate?.()?.toISOString() || null };
    });
    const reminders = {
      total: (remSnap.docs || []).length,
      fired: (remSnap.docs || []).filter(d => d.data().fired === true).length,
    };
    const usage = {};
    let recentAlerts = [];
    const usageDay = phtDayKey();
    try {
      const userDocs = [];
      let lastUser = null;
      while (true) {
        let usersQuery = db.collection('users').limit(100);
        if (lastUser) usersQuery = usersQuery.startAfter(lastUser);
        const page = await usersQuery.get();
        if (page.empty) break;
        userDocs.push(...page.docs);
        lastUser = page.docs[page.docs.length - 1];
        if (userDocs.length >= MOTCHI_STATS_USER_CAP) {
          if (page.size >= 100) {
            const peek = await db.collection('users').startAfter(lastUser).limit(1).get();
            usersTruncated = !peek.empty;
          }
          break;
        }
        if (page.size < 100) break;
      }
      await Promise.all(userDocs.map(async (u) => {
        const snap = await db.collection('api_usage').doc(u.id).collection('days').doc(usageDay).get().catch(() => null);
        if (snap && snap.exists) {
          const d = snap.data() || {};
          usage[u.data()?.username || u.id] = { proxyAI: d.proxyAI || 0 };
        }
      }));
      const alertSnap = await db.collection('api_usage').doc('_alerts').collection('keys').orderBy('lastAlertAt', 'desc').limit(10).get().catch(() => ({ docs: [] }));
      recentAlerts = (alertSnap.docs || []).map((a) => ({ message: a.data()?.message || '', at: a.data()?.lastAlertAt?.toDate?.()?.toISOString() || null }));
    } catch (_) {}
    let journeys;
    if (req.query?.journeys === '1') {
      const sessions = await db.collection('motchi_sessions').orderBy('updatedAt', 'desc').limit(25).get();
      journeys = journeyMetrics(sessions.docs.flatMap((s) => (s.data().turns || []).slice(-50)));
    }
    res.json({
      ...(journeys ? { journeys, journeySample: 'Latest 25 sessions; measured turns only, not a full 7-day census.' } : {}),
      ...(usersTruncated ? { usageNote: `Usage sample capped at ${MOTCHI_STATS_USER_CAP} users.` } : {}),
      window: '7d',
      generatedAt: new Date().toISOString(),
      usage,
      usageDay,
      recentAlerts,
      tools: toolStats,
      totalCalls,
      okRate: totalCalls ? (okCalls / totalCalls) : 0,
      hallucinations: { count: hallucinations.length, samples: hallucinations.slice(0, 5) },
      reminders,
    });
  } catch (e) {
    console.warn('[motchiStats] failed:', e.message);
    res.status(500).json({ error: 'Could not load stats' });
  }
});

module.exports = {
  motchiStats,
};
