'use strict';

const { getCalendarEvents } = require('./calendar_core.js');

const { onSchedule } = require('firebase-functions/v2/scheduler');

const { getAdmin, getDb, readJsonOrAbort: readModelJson } = require('./common.js');
const { composeTodayRecap, simpleEmbedding, needsEmbeddingBackfill, findDuplicateGroups, phtDateString, phtDayBounds } = require('./motchi_core.js');
const { sendFCMToUser: sendPushToUser, sendFCMToBoth: sendPushToBoth } = require('./triggers.js');
const sendFCMToUser = (uid, payload) => sendPushToUser(uid, { ...payload, motchi: true });
const sendFCMToBoth = (payload) => sendPushToBoth({ ...payload, motchi: true });
const { subNextRenewal } = require('./motchi_exec_planning.js');

function subsRenewingSoon(subsSnap) {
  if (!subsSnap || subsSnap.empty) return [];
  const now = new Date();
  const today = new Date(phtDateString(now.getTime()));
  return subsSnap.docs
    .map((d) => {
      const v = d.data() || {};
      const stored = v.renewalDate?.toDate?.() instanceof Date ? v.renewalDate.toDate() : null;
      const next = subNextRenewal(stored, v.cycle === 'yearly' ? 'yearly' : 'monthly', now);
      return { name: v.name || 'Subscription', price: Number(v.price) || 0, daysUntil: Math.round((next - today) / 86400000) };
    })
    .filter((s) => s.daysUntil <= 7)
    .sort((a, b) => a.daysUntil - b.daysUntil);
}

async function collectRecapData(db, {
  dateLabel,
  moodsQuery,
  activityLimit = 5,
  starlightLimit = 3,
  includeWatchlist = true,
}) {
  const jobs = [
    moodsQuery.get(),
    db.collection('recent_activity').orderBy('timestamp', 'desc').limit(activityLimit).get(),
    db.collection('starlight_jar').orderBy('timestamp', 'desc').limit(starlightLimit).get(),
    db.collection('ai_memories').doc('shared').collection('facts').orderBy('createdAt', 'desc').limit(150).get(),
    db.collection('subscriptions').limit(20).get(),
  ];
  if (includeWatchlist) jobs.push(db.collection('watch_list').where('userName', 'in', ['khentsgdz', 'clairjassen']).limit(5).get());
  const [moodsSnap, activitySnap, starSnap, memorySnap, subsSnap, watchSnap] = await Promise.all(jobs);
  return {
    recapData: {
      dateLabel,
      moods: moodsSnap.docs.map((d) => ({
        uid: d.data().uid || d.data().username || 'someone',
        mood: d.data().mood || d.data().moodEmoji || d.data().moodLabel || 'okay',
      })),
      activities: activitySnap.docs.map((d) => d.data().activity || d.data().description || '').filter(Boolean),
      starlight: starSnap.docs.map((d) => d.data().content || '').filter(Boolean),
      watchlist: watchSnap ? watchSnap.docs.map((d) => d.data().title || '').filter(Boolean) : [],
      memories: memorySnap.docs.map((d) => {
        const data = d.data();
        return {
          fact: data.fact || '',
          occurredAt: data.occurredAt?.toDate?.() || null,
        };
      }),
      subs: subsRenewingSoon(subsSnap),
    },
    snaps: { moodsSnap, activitySnap, starSnap, memorySnap, watchSnap: watchSnap || null },
  };
}

const motchiDailyDigest = onSchedule({
  schedule: '0 8 * * *',
  timeZone: 'Asia/Manila',
  region: 'us-central1',
}, async () => {
  try {
  const db = getDb();
  const today = phtDateString();

  const { recapData, snaps } = await collectRecapData(db, {
    dateLabel: today,
    moodsQuery: db.collection('moods').where('date', '==', today).limit(10),
  });
  const { moodsSnap, activitySnap, starSnap } = snaps;

  const _cutoff = Date.now() - 36 * 60 * 60 * 1000;
  const _freshActivity = activitySnap.docs.some((d) => {
    const t = d.data().timestamp;
    const ms = t?.toMillis?.() ?? t?.toDate?.()?.getTime?.() ?? 0;
    return ms > _cutoff;
  });
  const _quietDay = moodsSnap.empty && starSnap.empty && !_freshActivity;
  if (_quietDay) console.log('[motchiDailyDigest] quiet day — skipping LLM polish');

  let digest = composeTodayRecap(recapData);
  try {
    const apiKey = process.env.AGNES_API_KEY;
    if (apiKey && !_quietDay) {
      const dataBlob = JSON.stringify(recapData).slice(0, 6000);
      const resp = await fetch('https://apihub.agnes-ai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'agnes-3.0-flash',
          messages: [
            {
              role: 'system',
              content: 'You are Motchi 🍡, a warm white cat companion for Khent and Clair. Write a short 2-3 sentence morning digest in their voice: reference real details from the data, stay warm, and do not list raw fields.',
            },
            {
              role: 'user',
              content: `Morning data for ${today}:\n${dataBlob}`,
            },
          ],
          max_tokens: 300,
          temperature: 0.7,
          stream: false,
          chat_template_kwargs: { enable_thinking: false },
        }),
        signal: AbortSignal.timeout(30000),
      });
      if (resp.ok) {
        const body = await readModelJson(resp);
        const text = (body?.choices?.[0]?.message?.content || '').trim();
        if (text) digest = text;
      } else {
        await resp.body?.cancel?.().catch(() => {});
      }
    }
  } catch (e) {
    console.warn('motchiDailyDigest LLM failed, using fallback:', e.message);
  }

  await sendFCMToBoth({
    title: '🍡 Motchi\'s Morning Digest',
    body: digest.slice(0, 240),
    data: { type: 'daily_digest' },
  });
  } catch (e) {
    console.warn('[motchiDailyDigest] failed:', e.message);
  }
});

const motchiNightRecap = onSchedule({
  schedule: '11 23 * * *',
  timeZone: 'Asia/Manila',
  region: 'us-central1',
}, async () => {
  try {
  const db = getDb();
  const today = phtDateString();
  const { recapData } = await collectRecapData(db, {
    dateLabel: today,
    moodsQuery: db.collection('moods').where('date', '==', today).limit(10),
    includeWatchlist: false,
  });

  const recap = composeTodayRecap(recapData);

  await sendFCMToBoth({
    title: '🌙 Motchi\'s Night Recap',
    body: recap.slice(0, 240),
    data: { type: 'night_recap' },
  });
  } catch (e) {
    console.warn('[motchiNightRecap] failed:', e.message);
  }
});

const NEGATIVE_MOODS = new Set(['sad', 'stressed', 'tired', 'anxious', 'down', 'upset', 'angry', 'lonely', 'heavy', 'low']);

function isNegativeMoodDoc(d) {
  if (!d || typeof d !== 'object') return false;
  if (typeof d.moodScore === 'number' && Number.isFinite(d.moodScore) && d.moodScore > 0 && d.moodScore <= 2) {
    return true;
  }
  const m = String(d.mood || d.moodEmoji || d.moodLabel || '').trim().toLowerCase();
  return NEGATIVE_MOODS.has(m);
}

const motchiMoodCheckIn = onSchedule({
  schedule: '0 20 * * *',
  timeZone: 'Asia/Manila',
  region: 'us-central1',
}, async () => {
  const db = getDb();
  const today = phtDateString();

  try {
    const moods = await db.collection('moods').where('date', '==', today).limit(50).get();
    const loggedUids = new Set(moods.docs.map(d => d.data().uid || d.data().username));

    for (const uid of ['khentsgdz', 'clairjassen']) {
      if (!loggedUids.has(uid)) {
        await sendFCMToUser(uid, {
          title: '🍡 Motchi wants to know...',
          body: 'How are you feeling today? Tell me your mood! 💭',
          data: { type: 'mood_checkin' },
        });
      }
    }
  } catch (e) {
    console.warn('[motchiMoodCheckIn] check-in failed:', e.message);
  }

  try {
    const chatSnap = await db.collection('sanctuary_messages').orderBy('timestamp', 'desc').limit(1).get();
    if (!chatSnap.empty) {
      const last = chatSnap.docs[0].data().timestamp?.toDate?.();
      if (last && (Date.now() - last.getTime()) > 48 * 60 * 60 * 1000) {
        await sendFCMToBoth({
          title: '💭 Motchi misses you two',
          body: "Haven't heard from you in a couple days — everything okay? Send a little hello? 🐾",
          data: { type: 'silence_nudge' },
        });
      }
    }
    const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const weekMoods = await db.collection('moods').where('timestamp', '>=', weekAgo).limit(100).get();
    const byUser = { khentsgdz: 0, clairjassen: 0 };
    weekMoods.forEach(doc => {
      const d = doc.data();
      const uid = String(d.uid || d.username || '').toLowerCase();
      if (isNegativeMoodDoc(d) && Object.hasOwn(byUser, uid)) byUser[uid]++;
    });
    for (const [uid, count] of Object.entries(byUser)) {
      if (count >= 3) {
        await sendFCMToUser(uid, {
          title: '🫶 Motchi is here for you',
          body: "You've had a few tough days — I'm here, and your person is too. Want to talk or pick a gentle date idea? 💗",
          data: { type: 'mood_trend_nudge' },
        });
      }
    }
  } catch (e) {
    console.warn('[motchiMoodCheckIn] behavior nudge failed:', e.message);
  }
});

const motchiSmartNudge = onSchedule({
  schedule: '0 19 * * *',
  timeZone: 'Asia/Manila',
  region: 'us-central1',
}, async () => {
  const db = getDb();
  const now = new Date();
  const todayStr = phtDateString(now.getTime());
  try {
    const logRef = db.collection('motchi_nudge_log').doc(todayStr);
    const logSnap = await logRef.get();
    const logged = logSnap.exists ? logSnap.data() : {};
    try {
      const habitsSnap = await db.collection('habits').where('isActive','==',true).limit(20).get();
      for (const doc of habitsSnap.docs) {
        const h = doc.data();
        const completedToday = (h.completedDates||[]).some(d => {
          const dt = d.toDate ? d.toDate() : new Date(d);
          return phtDateString(dt.getTime()) === todayStr;
        });
        if (!completedToday && (h.streak||0) >= 2 && !logged[`habit_${doc.id}`]) {
          const owner = h.createdBy || 'khentsgdz';
          const delivered = await sendFCMToUser(owner, {
            title: `Keep your ${h.streak}-day streak!`,
            body: `Don't break your "${h.title}" streak — log it today? Motchi is cheering you on!`,
            data: { type: 'habit_streak', habitId: doc.id },
          });
          if (!delivered) continue;
          await logRef.set({ [`habit_${doc.id}`]: true, updatedAt: getAdmin().firestore.FieldValue.serverTimestamp() }, { merge: true });
          break;
        }
      }
    } catch (e) { console.warn('[smartNudge] habit', e.message); }
    try {
      const bucketSnap = await db.collection('bucket_list').where('status','in',['wish','planned']).limit(30).get();
      const dueSoon = bucketSnap.docs.filter(d => {
        const dd = d.data().dueDate?.toDate?.();
        if (!dd) return false;
        const diff = Math.ceil((dd - now)/(24*60*60*1000));
        return diff >= 0 && diff <= 2;
      });
      if (dueSoon.length > 0 && !logged.bucket) {
        const item = dueSoon[0].data();
        const delivered = await sendFCMToBoth({
          title: `"${item.title}" is due soon!`,
          body: `Your bucket dream is around the corner — want to plan it? Motchi remembers!`,
          data: { type: 'bucket_due' },
        });
        if (!delivered) throw new Error('bucket nudge delivery failed; will retry on next run');
        await logRef.set(
          { bucket: true, updatedAt: getAdmin().firestore.FieldValue.serverTimestamp() },
          { merge: true },
        );
      }
    } catch (e) { console.warn('[smartNudge] bucket', e.message); }
    try {
      const journalSnap = await db.collection('journal_entries').orderBy('createdAt','desc').limit(1).get();
      if (!journalSnap.empty) {
        const last = journalSnap.docs[0].data().createdAt?.toDate?.();
        if (last && (now - last)/(24*60*60*1000) > 4 && !logged.journal) {
          const delivered = await sendFCMToBoth({
            title: 'Motchi misses your words',
            body: 'It has been a few quiet days — want to write a little memory together?',
            data: { type: 'journal_nudge' },
          });
          if (!delivered) throw new Error('journal nudge delivery failed; will retry on next run');
          await logRef.set(
            { journal: true, updatedAt: getAdmin().firestore.FieldValue.serverTimestamp() },
            { merge: true },
          );
        }
      }
    } catch (e) { console.warn('[smartNudge] journal', e.message); }
    try {
      const { start: startTomorrow, end: endTomorrow } = phtDayBounds(now.getTime() + 24 * 60 * 60 * 1000);
      const events = await getCalendarEvents(db, getAdmin().firestore.Timestamp, startTomorrow, endTomorrow, 3);
      if (events.length && !logged.calendar) {
        const titles = events.map(event => event.title || 'Untitled').join(', ');
        const delivered = await sendFCMToBoth({
          title: `Tomorrow: ${titles}`,
          body: 'Motchi sees you have plans — sleep well and enjoy tomorrow together!',
          data: { type: 'calendar_preview' },
        });
        if (!delivered) throw new Error('calendar nudge delivery failed; will retry on next run');
        await logRef.set(
          { calendar: true, updatedAt: getAdmin().firestore.FieldValue.serverTimestamp() },
          { merge: true },
        );
      }
    } catch (e) { console.warn('[smartNudge] calendar', e.message); }
  } catch (e) {
    console.warn('[motchiSmartNudge] failed', e.message);
  }
});

const motchiWeeklyRecap = onSchedule({
  schedule: '0 9 * * 0',
  timeZone: 'Asia/Manila',
  region: 'us-central1',
}, async () => {
  const db = getDb();
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const todayStr = phtDateString(now.getTime());
  const weekStartStr = phtDateString(weekAgo.getTime());
  try {
    const { recapData, snaps } = await collectRecapData(db, {
      dateLabel: `${weekStartStr} to ${todayStr}`,
      moodsQuery: db.collection('moods').where('timestamp', '>=', weekAgo).limit(50),
      activityLimit: 10,
      starlightLimit: 5,
    });
    const { moodsSnap, activitySnap, starSnap } = snaps;
    let recap = composeTodayRecap(recapData);
    const _wCutoff = Date.now() - 8 * 24 * 60 * 60 * 1000;
    const _wFresh = activitySnap.docs.some((d) => {
      const t = d.data().timestamp;
      const ms = t?.toMillis?.() ?? t?.toDate?.()?.getTime?.() ?? 0;
      return ms > _wCutoff;
    });
    const _quietWeek = moodsSnap.empty && starSnap.empty && !_wFresh && recapData.activities.length === 0;
    if (_quietWeek) console.log('[motchiWeeklyRecap] quiet week — skipping LLM polish');
    try {
      const apiKey = process.env.AGNES_API_KEY;
      if (apiKey && !_quietWeek) {
        const dataBlob = JSON.stringify(recapData).slice(0, 6000);
        const resp = await fetch('https://apihub.agnes-ai.com/v1/chat/completions', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'agnes-3.0-flash',
            messages: [
              { role: 'system', content: 'You are Motchi 🍡, a warm white cat companion for Khent and Clair. Write a cozy 3-4 sentence weekly recap for their week — reference real moods, activities, starlight notes, and watchlist naturally. Stay warm, celebrate their rhythm, and don\'t list raw fields.' },
              { role: 'user', content: `Week ${weekStartStr} to ${todayStr} data:\n${dataBlob}` },
            ],
            max_tokens: 400,
            temperature: 0.7,
            stream: false,
            chat_template_kwargs: { enable_thinking: false },
          }),
          signal: AbortSignal.timeout(30000),
        });
        if (resp.ok) {
          const body = await readModelJson(resp);
          const text = (body?.choices?.[0]?.message?.content || '').trim();
          if (text) recap = text;
        } else {
          await resp.body?.cancel?.().catch(() => {});
        }
      }
    } catch (e) {
      console.warn('motchiWeeklyRecap LLM failed, using fallback:', e.message);
    }
    await sendFCMToBoth({
      title: '📅 Motchi\'s Weekly Recap',
      body: recap.slice(0, 240),
      data: { type: 'weekly_recap' },
    });
  } catch (e) {
    console.warn('[motchiWeeklyRecap] failed:', e.message);
  }
});

const motchiSpecialDayNudge = onSchedule({
  schedule: '0 9 * * *',
  timeZone: 'Asia/Manila',
  region: 'us-central1',
}, async () => {
  const now = new Date();
  const mmdd = phtDateString(now.getTime()).slice(5);

  const specialDays = {
    '02-14': 'Valentine\'s Day (Anniversary!)',
    '10-26': 'Khent\'s Birthday',
    '02-21': 'Clair\'s Birthday',
  };

  if (specialDays[mmdd]) {
    await sendFCMToBoth({
      title: `💕 ${specialDays[mmdd]}`,
      body: `Today is ${specialDays[mmdd]}! Motchi has something special planned~`,
      data: { type: 'special_day', event: specialDays[mmdd] },
    });
  }

  for (const [date, event] of Object.entries(specialDays)) {
    if (date === mmdd) continue;
    const [m, d] = date.split('-').map(Number);
    const thisYear = new Date(now.getFullYear(), m - 1, d);
    if (thisYear < now) thisYear.setFullYear(thisYear.getFullYear() + 1);
    const daysUntil = Math.ceil((thisYear - now) / (1000 * 60 * 60 * 24));
    if (daysUntil > 0 && daysUntil <= 7) {
      await sendFCMToBoth({
        title: `💕 Coming Up: ${event}`,
        body: `${event} is in ${daysUntil} days! Maybe plan something special?`,
        data: { type: 'special_day_upcoming', event, days_until: daysUntil.toString() },
      });
    }
  }
});

const motchiReminderChecker = onSchedule({
  schedule: 'every 10 minutes',
  timeZone: 'Asia/Manila',
  region: 'us-central1',
}, async () => {
  const db = getDb();
  try {
    const now = getAdmin().firestore.Timestamp.now();
    let snap;
    try {
      snap = await db.collection('reminders')
        .where('fired', '==', false)
        .where('remindAtTs', '<=', now)
        .limit(100).get();
    } catch (e) {
      console.warn('[motchiReminderChecker] indexed query failed, falling back to scan:', e.message);
      snap = await db.collection('reminders').where('fired', '==', false).limit(100).get();
    }
    if (snap.empty) return;
    let firedCount = 0;
    const jobs = snap.docs.map(async (doc) => {
      const data = doc.data();
      const ts = data.remindAtTs;
      if (!ts || typeof ts.toDate !== 'function') return;
      const due = ts.toDate();
      if (due > now.toDate()) return;
      const createdBy = (data.createdBy || '').toString().toLowerCase();
      const title = (data.title || 'Reminder').toString().slice(0, 120);
      const note = (data.note || '').toString().slice(0, 180);
      const body = note ? `${title} — ${note}` : title;
      const partnerMap = { khentsgdz: 'clairjassen', clairjassen: 'khentsgdz' };
      const notifiedUsers = Array.isArray(data.notifiedUsers) ? data.notifiedUsers : [];
      const recipients = createdBy ? [createdBy, partnerMap[createdBy]].filter(Boolean) : [];
      let complete = true;
      for (const recipient of recipients) {
        if (notifiedUsers.includes(recipient)) continue;
        const isCreator = recipient === createdBy;
        const delivered = await sendFCMToUser(recipient, {
          title: isCreator ? '⏰ Motchi Reminder'
            : `⏰ Reminder for ${createdBy === 'khentsgdz' ? 'Khent' : 'Clair'}`,
          body: body.slice(0, 240),
          data: { type: isCreator ? 'reminder' : 'reminder_shared', reminderId: doc.id, title,
            ...(isCreator ? {} : { for: createdBy }) },
        });
        if (!delivered) {
          complete = false;
          continue;
        }
        await doc.ref.update({ notifiedUsers: getAdmin().firestore.FieldValue.arrayUnion(recipient) });
      }
      if (!complete) return;
      await doc.ref.update({
        fired: true,
        firedAt: getAdmin().firestore.FieldValue.serverTimestamp(),
      });
      firedCount++;
      return null;
    });
    const results = await Promise.allSettled(jobs);
    for (const result of results) {
      if (result.status === 'rejected') console.warn('[motchiReminderChecker] reminder failed:', result.reason);
    }
    if (firedCount > 0) console.log(`[motchiReminderChecker] fired ${firedCount}/${snap.size}`);
  } catch (e) {
    console.warn('[motchiReminderChecker] failed:', e.message);
  }
});

const motchiMemorySweep = onSchedule({
  schedule: '0 3 * * *',
  timeZone: 'Asia/Manila',
  region: 'us-central1',
}, async () => {
  const db = getDb();
  try {
    // Append-only tool-call stats grew forever; reads only need the last
    // week, so prune anything older than 90 days (one bounded batch a day).
    try {
      const cutoff = getAdmin().firestore.Timestamp.fromMillis(Date.now() - 90 * 86_400_000);
      const oldCalls = await db.collection('motchi_stats').doc('tool_calls').collection('calls')
        .where('createdAt', '<', cutoff).limit(250).get();
      if (!oldCalls.empty) {
        const batch = db.batch();
        oldCalls.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        console.log(`[motchiMemorySweep] pruned ${oldCalls.size} old tool-call stats`);
      }
    } catch (e) {
      console.warn('[motchiMemorySweep] tool-call stats prune failed:', e.message);
    }
    // Paginate by createdAt (capped) so facts past the first 300 still get
    // decay/prune/backfill; the old single limit(300) silently froze the tail.
    const factsRef = db.collection('ai_memories').doc('shared').collection('facts');
    const allDocs = [];
    let cursor = null;
    for (let page = 0; page < 10; page++) {
      let q = factsRef.orderBy('createdAt').limit(300);
      if (cursor) q = q.startAfter(cursor);
      const snapPage = await q.get();
      if (snapPage.empty) break;
      allDocs.push(...snapPage.docs);
      cursor = snapPage.docs[snapPage.docs.length - 1];
      if (snapPage.size < 300) break;
      if (page === 9) console.log('[motchiMemorySweep] facts scan capped at 3000 docs; remainder next run');
    }
    if (allDocs.length === 0) return;
    const now = Date.now();
    let pruned = 0;
    let updated = 0;
    let backfilled = 0;
    const deletedIds = new Set();
    const jobs = allDocs.map(async (doc) => {
      const data = doc.data();
      if (data.fact && needsEmbeddingBackfill(data.embedding)) {
        try {
          const emb = simpleEmbedding(String(data.fact), 64);
          if (emb) {
            await doc.ref.update({ embedding: emb });
            backfilled++;
          }
        } catch (_) {}
      }
      if (data.pinned === true) return;
      const last = data.lastAccessed?.toDate?.()
        ? data.lastAccessed.toDate().getTime()
        : (data.createdAt?.toDate?.()?.getTime() || now);
      const daysSince = (now - last) / (1000 * 60 * 60 * 24);
      if (daysSince <= 90) return;
      const currentConf = Number(data.confidence ?? 1);
      const decayed = currentConf * Math.pow(0.5, daysSince / 90);
      if (decayed < 0.15) {
        deletedIds.add(doc.id);
        await doc.ref.delete();
        pruned++;
      } else if (Math.abs(decayed - currentConf) > 0.05) {
        await doc.ref.update({ confidence: decayed });
        updated++;
      }
      return null;
    });
    await Promise.allSettled(jobs);
    let merged = 0;
    try {
      const live = allDocs
        .filter((d) => !deletedIds.has(d.id))
        .map((d) => ({ id: d.id, ref: d.ref, ...(d.data() || {}) }));
      const groups = findDuplicateGroups(live).slice(0, 5);
      for (const g of groups) {
        const victims = g.dupes.filter((m) => m.pinned !== true && m.ref);
        if (victims.length === 0) continue;
        for (const v of victims) {
          try { await v.ref.delete(); merged++; } catch (_) {}
        }
      }
    } catch (e) {
      console.warn('[motchiMemorySweep] merge pass failed:', e.message);
    }
    if (pruned > 0 || updated > 0 || backfilled > 0 || merged > 0) {
      console.log(`[motchiMemorySweep] pruned=${pruned} updated=${updated} backfilled=${backfilled} merged=${merged} scanned=${allDocs.length}`);
    }
  } catch (e) {
    console.warn('[motchiMemorySweep] failed:', e.message);
  }
});

module.exports = {
  motchiDailyDigest,
  motchiNightRecap,
  motchiMoodCheckIn,
  motchiSmartNudge,
  motchiWeeklyRecap,
  motchiSpecialDayNudge,
  motchiReminderChecker,
  motchiMemorySweep,
  collectRecapData,
  subsRenewingSoon,
  isNegativeMoodDoc,
};
