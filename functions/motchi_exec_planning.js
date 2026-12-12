'use strict';

const { randomUUID } = require('node:crypto');
const { isSafeDocId, readTextOrAbort: readWeatherText } = require('./common.js');
const { parseReminderDate, phtDateString } = require('./motchi_core.js');
const { getCalendarEvents } = require('./calendar_core.js');

async function exec_create_reminder(ctx, args) {
    let remindAtTs = null;
    const rawRemind = String(args.remind_at || '').trim();
    if (rawRemind) {
      const parsed = parseReminderDate(rawRemind);
      if (parsed) remindAtTs = ctx.admin.firestore.Timestamp.fromDate(parsed);
    }
    await ctx.db.collection('reminders').add({
      title: args.title,
      note: args.note || null,
      remindAt: args.remind_at,
      remindAtTs,
      fired: false,
      createdBy: ctx.callerUid,
      createdAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
      read: false,
    });
    return JSON.stringify({ success: true, title: args.title, remindAt: args.remind_at, scheduled: !!remindAtTs });
}

async function exec_add_calendar_event(ctx, args) {
    const title = String(args.title || '').trim();
    if (!title) return JSON.stringify({ error: 'title required' });
    const dateStr = String(args.date || args.start_date || '').trim();
    if (!dateStr) return JSON.stringify({ error: 'date required' });
    let date = new Date(dateStr);
    if (Number.isNaN(date.getTime())) return JSON.stringify({ error: `Invalid date: ${dateStr}` });
    let endDate = null;
    if (args.end_date) {
      const ed = new Date(String(args.end_date).trim());
      if (!Number.isNaN(ed.getTime())) endDate = ed;
    }
    const type = ['dateNight','anniversary','reminder','custom'].includes(String(args.type||'')) ? String(args.type) : 'custom';
    const data = {
      title,
      description: String(args.description||''),
      date: ctx.admin.firestore.Timestamp.fromDate(date),
      type,
      createdBy: ctx.callerUid,
      color: null,
      recurring: 'none',
      location: args.location ? String(args.location) : null,
      attendees: [],
      isAllDay: !!args.is_all_day,
    };
    if (endDate) data.endDate = ctx.admin.firestore.Timestamp.fromDate(endDate);
    const ref = await ctx.db.collection('calendar_events').add(data);
    return JSON.stringify({ success: true, id: ref.id, title, date: date.toISOString() });
}

async function exec_get_calendar_events(ctx, args) {
    const days = Math.min(Math.max(Number(args.days)||14,1),60);
    const limit = Math.min(Math.max(Number(args.limit)||10,1),20);
    const now = new Date();
    const end = new Date(now.getTime()+days*24*60*60*1000);
    const upcoming = await getCalendarEvents(ctx.db, ctx.admin.firestore.Timestamp, now, end, limit);
    const events = upcoming.map(v => ({
      id: v.id, title: v.title || '', date: v.date.toISOString(),
      type: v.type || 'custom', location: v.location || null,
    }));
    return JSON.stringify({ events, count: events.length });
}

async function exec_add_bucket_item(ctx, args) {
    const title = String(args.title||'').trim();
    if (!title) return JSON.stringify({ error: 'title required' });
    const cat = ['travel','experience','food','adventure','milestone','other'].includes(String(args.category||'')) ? String(args.category) : 'other';
    const pri = ['low','medium','high','urgent'].includes(String(args.priority||'')) ? String(args.priority) : 'medium';
    let dueDate = null;
    if (args.due_date) {
      const d = new Date(String(args.due_date));
      if (!Number.isNaN(d.getTime())) dueDate = d;
    }
    const data = {
      title,
      description: String(args.description||''),
      category: cat,
      status: 'wish',
      createdBy: ctx.callerUid,
      createdAt: ctx.admin.firestore.Timestamp.now(),
      notes: '',
      priority: pri,
    };
    if (dueDate) data.dueDate = ctx.admin.firestore.Timestamp.fromDate(dueDate);
    const ref = await ctx.db.collection('bucket_list').add(data);
    return JSON.stringify({ success: true, id: ref.id, title, category: cat });
}

async function exec_get_bucket_list(ctx, args) {
    const limit = Math.min(Math.max(Number(args.limit)||10,1),20);
    const status = String(args.status||'all').toLowerCase();
    let q = ctx.db.collection('bucket_list').orderBy('createdAt','desc').limit(limit);
    if (['wish','planned','completed'].includes(status)) q = ctx.db.collection('bucket_list').where('status','==',status).orderBy('createdAt','desc').limit(limit);
    const snap = await q.get();
    if (snap.empty) return JSON.stringify({ items: [], count: 0 });
    const items = snap.docs.map(d => {
      const v=d.data();
      return { id: d.id, title: v.title||'', status: v.status||'wish', category: v.category||'other', priority: v.priority||'medium' };
    });
    return JSON.stringify({ items, count: items.length });
}

async function exec_add_trip(ctx, args) {
    const title = String(args.title||'').trim();
    if (!title) return JSON.stringify({ error: 'title required' });
    const sd = new Date(String(args.start_date||''));
    const ed = new Date(String(args.end_date||''));
    if (Number.isNaN(sd.getTime()) || Number.isNaN(ed.getTime())) return JSON.stringify({ error: 'Invalid start_date or end_date' });
    const data = {
      title,
      notes: String(args.description||''),
      startDate: ctx.admin.firestore.Timestamp.fromDate(sd),
      endDate: ctx.admin.firestore.Timestamp.fromDate(ed),
      status: 'planning',
      createdBy: ctx.callerUid,
      createdAt: ctx.admin.firestore.Timestamp.now(),
      budgetTotal: Number(args.budget)||0,
      currency: 'PHP',
      memberIds: ['khentsgdz','clairjassen'],
      searchKey: `${title.toLowerCase()} ${(args.description||'').toLowerCase()}`,
    };
    const ref = await ctx.db.collection('travel_trips').add(data);
    return JSON.stringify({
      success: true,
      id: ref.id,
      title,
      start: phtDateString(sd.getTime()),
      end: phtDateString(ed.getTime()),
    });
}

async function exec_add_trip_pin(ctx, args) {
    const title = String(args.title||'').trim();
    if (!title) return JSON.stringify({ error: 'title required' });
    let tripId = String(args.trip_id||'').trim();
    if (!tripId && args.trip_title) {
      const tTitle = String(args.trip_title).trim().toLowerCase();
      const q = await ctx.db.collection('travel_trips').where('title','==', String(args.trip_title).trim()).limit(1).get();
      if (!q.empty) tripId = q.docs[0].id;
      else {
        const all = await ctx.db.collection('travel_trips').limit(20).get();
        const found = all.docs.find(d => (d.data().title||'').toLowerCase().includes(tTitle));
        if (found) tripId = found.id;
      }
    }
    if (!tripId) return JSON.stringify({ error: 'trip_id or trip_title required and not found' });
    if (!isSafeDocId(tripId)) return JSON.stringify({ error: 'Invalid trip_id' });
    const ref = ctx.db.collection('travel_trips').doc(tripId);
    const parseCoord = (v, maxAbs) => {
      if (v === null || v === undefined || String(v).trim() === '') return null;
      const n = Number(v);
      return Number.isFinite(n) && Math.abs(n) <= maxAbs ? n : null;
    };
    const lat = parseCoord(args.lat, 90);
    const lng = parseCoord(args.lng, 180);
    const pin = {
      id: randomUUID(),
      name: title,
      note: String(args.note || ''),
      done: false,
      ...(lat !== null ? { lat } : {}),
      ...(lng !== null ? { lng } : {}),
      category: ['stay', 'eat', 'sight', 'activity', 'transit'].includes(args.category) ? args.category : 'sight',
    };
    await ctx.db.runTransaction(async (tx) => {
      const trip = await tx.get(ref);
      if (!trip.exists) throw new Error('Trip not found');
      const places = Array.isArray(trip.data().places) ? trip.data().places : [];
      tx.update(ref, { places: [...places, pin] });
    });
    return JSON.stringify({ success: true, id: pin.id, tripId, title });
}

async function exec_get_trips(ctx, args) {
    const limit = Math.min(Math.max(Number(args.limit)||5,1),10);
    const snap = await ctx.db.collection('travel_trips').orderBy('startDate','asc').limit(limit).get();
    if (snap.empty) return JSON.stringify({ trips: [], count: 0 });
    const trips = snap.docs.map(d => {
      const v=d.data();
      return { id: d.id, title: v.title||'', start: v.startDate?.toDate ? phtDateString(v.startDate.toDate().getTime()) : null, end: v.endDate?.toDate ? phtDateString(v.endDate.toDate().getTime()) : null, status: v.status||'planning' };
    });
    return JSON.stringify({ trips, count: trips.length });
}

async function exec_log_habit(ctx, args) {
    const title = String(args.title||'').trim();
    if (!title) return JSON.stringify({ error: 'title required' });
    const cat = ['health','fitness','mindfulness','learning','social','other'].includes(String(args.category||'')) ? String(args.category) : 'health';
    const freq = ['daily','weekly','custom'].includes(String(args.frequency||'')) ? String(args.frequency) : 'daily';
    const existingH = await ctx.db.collection('habits').where('title','==',title).limit(1).get();
    if (!existingH.empty) return JSON.stringify({ success: false, error: `Habit "${title}" already exists`, id: existingH.docs[0].id });
    const data = {
      title,
      description: String(args.description||''),
      category: cat,
      frequency: freq,
      createdBy: ctx.callerUid,
      createdAt: ctx.admin.firestore.Timestamp.now(),
      completedDates: [],
      streak: 0,
      longestStreak: 0,
      isActive: true,
    };
    const ref = await ctx.db.collection('habits').add(data);
    return JSON.stringify({ success: true, id: ref.id, title });
}

async function exec_complete_habit(ctx, args) {
    const title = String(args.title||'').trim();
    const hid = String(args.habit_id||'').trim();
    let docRef;
    let docSnap;
    if (hid) {
      if (!isSafeDocId(hid)) return JSON.stringify({ error: 'Invalid habit_id' });
      docRef = ctx.db.collection('habits').doc(hid);
      docSnap = await docRef.get();
    } else {
      const q = await ctx.db.collection('habits').where('title','==',title).limit(1).get();
      if (q.empty) {
        const all = await ctx.db.collection('habits').limit(50).get();
        const found = all.docs.find(d => (d.data().title||'').toLowerCase() === title.toLowerCase());
        if (found) { docRef = found.ref; docSnap = found; } else return JSON.stringify({ error: `Habit "${title}" not found` });
      } else { docRef = q.docs[0].ref; docSnap = q.docs[0]; }
    }
    if (!docSnap.exists) return JSON.stringify({ error: 'Habit not found' });
    const data = docSnap.data();
    const now = new Date();
    const todayKey = ctx.phtDateString(now.getTime());
    const completedDates = (data.completedDates||[]).map(d => {
      if (d.toDate) return ctx.phtDateString(d.toDate().getTime());
      const parsed = new Date(String(d));
      return Number.isNaN(parsed.getTime()) ? String(d).slice(0,10) : ctx.phtDateString(parsed.getTime());
    });
    if (completedDates.includes(todayKey)) return JSON.stringify({ success: false, error: 'Already completed today', streak: data.streak||0 });
    const newStreak = (data.streak||0)+1;
    const longest = Math.max(newStreak, data.longestStreak||0);
    await docRef.update({
      completedDates: ctx.admin.firestore.FieldValue.arrayUnion(ctx.admin.firestore.Timestamp.fromDate(now)),
      streak: newStreak,
      longestStreak: longest,
    });
    return JSON.stringify({ success: true, title: data.title, streak: newStreak, longestStreak: longest });
}

async function exec_plan_date_night(ctx, args) {
    const location = (args.location || 'Cabadbaran').trim();
    const count = Math.min(args.count || 3, 5);
    const pKey = `weather:${location.toLowerCase()}`;
    const cachedPlanWeather = ctx.cacheGet(pKey, ctx.cacheTTLs.weather);
    let weatherText = cachedPlanWeather || null;
    const [ideaSnap, watchSnap, fetchedWeather] = await Promise.all([
      ctx.db.collection('date_ideas').limit(100).get(),
      ctx.db.collection('watch_list').where('userName', 'in', ['khentsgdz', 'clairjassen']).limit(5).get(),
      weatherText
        ? Promise.resolve(null)
        : fetch(`https://wttr.in/${encodeURIComponent(location)}?format=%C+%t+%h+%w`, {
            headers: { 'User-Agent': 'curl/8.5.0' },
            signal: AbortSignal.timeout(8000),
          }).catch(() => null),
    ]);
    if (!weatherText && fetchedWeather && fetchedWeather.ok) {
      const trimmed = (await fetchedWeather.text().catch(() => '')).trim();
      if (trimmed) {
        weatherText = trimmed;
        ctx.cacheSet(pKey, weatherText);
      }
    }
    weatherText = weatherText || 'Weather unavailable';
    const allIdeas = ideaSnap.docs
      .map(d => d.data().title || d.data().name || '')
      .filter(Boolean);
    const shuffled = [...allIdeas].sort(() => Math.random() - 0.5);
    const watchlist = watchSnap.docs
      .map(d => d.data().title || '')
      .filter(Boolean)
      .slice(0, 2);
    return JSON.stringify({
      location,
      weather: weatherText || 'Weather unavailable',
      ideas: shuffled.slice(0, count),
      watchlist,
      suggestion: [
        `Start with ${shuffled[0] || 'a cozy evening'}`,
        watchlist.length
          ? `then finish the night with "${watchlist[0]}"`
          : 'then just talk until late',
      ].join(', '),
    });
}

async function exec_get_date_ideas(ctx, args) {
    const count = Math.min(args.count || 3, 10);
    const snapshot = await ctx.db.collection('date_ideas').limit(100).get();
    const allIdeas = snapshot.docs.map(d => d.data().title || d.data().name || '').filter(Boolean);
    const shuffled = allIdeas.sort(() => Math.random() - 0.5);
    return JSON.stringify({ ideas: shuffled.slice(0, count) });
}

async function exec_get_weather(ctx, args) {
    const location = String(args.location || '').trim();
    if (!location) return JSON.stringify({ error: 'No location provided' });
    const wKey = `weather:${location.toLowerCase()}`;
    const cachedWeather = ctx.cacheGet(wKey, ctx.cacheTTLs.weather);
    if (cachedWeather) return JSON.stringify({ location, weather: cachedWeather });
    let weatherRes;
    const url = `https://wttr.in/${encodeURIComponent(location)}?format=%C+%t+%h+%w`;
    // Fresh timeout signal per attempt: an AbortSignal.timeout signal stays
    // aborted after firing, so reusing one opts object would make the retry
    // reject instantly without ever hitting the network.
    const fetchWeather = () =>
      fetch(url, { headers: { 'User-Agent': 'curl/8.5.0' }, signal: AbortSignal.timeout(8000) });
    try {
      weatherRes = await fetchWeather();
    } catch {
      // One retry for flaky networks (replaces the dispatcher's transient
      // retry, which never saw this failure once it stopped throwing).
      try {
        weatherRes = await fetchWeather();
      } catch {
        return JSON.stringify({ location, weather: 'Weather unavailable', error: 'Weather service unavailable' });
      }
    }
    if (!weatherRes.ok) {
      return JSON.stringify({ location, weather: 'Weather unavailable', error: `Weather service returned HTTP ${weatherRes.status}` });
    }
    const weatherText = await readWeatherText(weatherRes);
    const trimmed = weatherText.trim();
    if (trimmed) ctx.cacheSet(wKey, trimmed);
    return JSON.stringify({ location, weather: trimmed || 'Weather unavailable' });
}

async function exec_list_reminders(ctx, _args) {
  const snap = await ctx.db.collection('reminders').where('fired', '==', false).limit(20).get();
  const items = snap.docs.map((d) => {
    const data = d.data();
    const ts = data.remindAtTs;
    return {
      id: d.id,
      title: data.title || '',
      note: (data.note || '').slice(0, 180),
      remind_at: data.remindAt || null,
      created_by: data.createdBy || '',
      _due: (ts && typeof ts.toDate === 'function') ? ts.toDate().getTime() : null,
    };
  }).sort((a, b) => (a._due ?? Infinity) - (b._due ?? Infinity));
  return JSON.stringify({
    count: items.length,
    reminders: items.map(({ _due, ...r }) => r),
  });
}

async function exec_cancel_reminder(ctx, args) {
  const id = String(args.id || args.reminder_id || '').trim();
  const title = String(args.title || '').trim();
  if (!id && !title) return JSON.stringify({ error: 'Provide id or title' });
  const stamp = () => ({
    fired: true,
    cancelled: true,
    cancelledAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
  });
  if (id) {
    if (!isSafeDocId(id)) return JSON.stringify({ error: 'Invalid reminder id' });
    const ref = ctx.db.collection('reminders').doc(id);
    const snap = await ref.get();
    if (!snap.exists) return JSON.stringify({ error: `Reminder ${id} not found` });
    if (snap.data()?.cancelled) {
      return JSON.stringify({ success: true, id, already_cancelled: true });
    }
    if (snap.data()?.fired) {
      return JSON.stringify({ error: 'That reminder already fired' });
    }
    await ref.update(stamp());
    return JSON.stringify({ success: true, id, title: snap.data()?.title || '' });
  }
  const snap = await ctx.db.collection('reminders').where('fired', '==', false).limit(50).get();
  const qLower = title.toLowerCase();
  const matches = snap.docs.filter((d) => {
    const t = (d.data().title || '').trim().toLowerCase();
    return t.length > 0 && (t.includes(qLower) || qLower.includes(t));
  });
  if (matches.length === 0) return JSON.stringify({ error: `No pending reminder found for "${title}"` });
  const preview = matches.slice(0, 3).map((d) => ({ id: d.id, title: d.data().title || '' }));
  if (!args.confirm) {
    return JSON.stringify({
      needs_confirmation: true,
      message: `Cancel ${preview.length > 1 ? 'these reminders' : 'this reminder'}? ${preview.map((p) => p.title).join(', ')} — re-call cancel_reminder with confirm:true to proceed.`,
      preview,
      count: preview.length,
    });
  }
  for (const doc of matches.slice(0, 3)) {
    await doc.ref.update(stamp());
  }
  return JSON.stringify({ success: true, cancelled: preview.map((p) => p.title), count: preview.length });
}

async function exec_update_calendar_event(ctx, args) {
  const id = String(args.id || '').trim();
  const title = String(args.title || '').trim();
  if (!id && !title) return JSON.stringify({ error: 'Provide id or title' });
  if (id && !isSafeDocId(id)) return JSON.stringify({ error: 'Invalid calendar event id' });
  let ref = id ? ctx.db.collection('calendar_events').doc(id) : null;
  if (!ref) {
    const snap = await ctx.db.collection('calendar_events').limit(30).get();
    const qLower = title.toLowerCase();
    const matches = snap.docs.filter((d) => {
      const t = (d.data().title || '').trim().toLowerCase();
      return t.length > 0 && (t.includes(qLower) || qLower.includes(t));
    });
    if (matches.length === 0) return JSON.stringify({ error: `No calendar event found for "${title}"` });
    if (matches.length > 1) {
      const cands = matches.slice(0, 5).map((d) => ({ id: d.id, title: d.data().title || '' }));
      return JSON.stringify({ needs_confirmation: true, message: `Which event? Re-call update_calendar_event with one of these ids: ${cands.map((c) => c.title).join(', ')}.`, candidates: cands });
    }
    ref = matches[0].ref;
  }
  const snap = await ref.get();
  if (!snap.exists) return JSON.stringify({ error: `Calendar event ${id} not found` });
  const update = {};
  if (args.new_title !== undefined) {
    const t = String(args.new_title).trim();
    if (!t) return JSON.stringify({ error: 'new_title must not be empty' });
    update.title = t;
  }
  if (args.description !== undefined) update.description = String(args.description);
  const rawDate = args.date || args.start_date;
  if (rawDate !== undefined) {
    const d = new Date(String(rawDate).trim());
    if (Number.isNaN(d.getTime())) return JSON.stringify({ error: `Invalid date: ${rawDate}` });
    update.date = ctx.admin.firestore.Timestamp.fromDate(d);
  }
  if (args.end_date !== undefined) {
    const d = new Date(String(args.end_date).trim());
    if (Number.isNaN(d.getTime())) return JSON.stringify({ error: `Invalid end_date: ${args.end_date}` });
    update.endDate = ctx.admin.firestore.Timestamp.fromDate(d);
  }
  if (args.location !== undefined) update.location = String(args.location) || null;
  if (args.type !== undefined) {
    const type = String(args.type);
    if (!['dateNight','anniversary','reminder','custom'].includes(type)) {
      return JSON.stringify({ error: `Invalid type: ${type}` });
    }
    update.type = type;
  }
  if (args.is_all_day !== undefined) update.isAllDay = !!args.is_all_day;
  if (Object.keys(update).length === 0) return JSON.stringify({ error: 'Nothing to update — provide a field to change' });
  await ref.update(update);
  return JSON.stringify({ success: true, id: ref.id, title: update.title || snap.data()?.title || '' });
}

async function exec_delete_calendar_event(ctx, args) {
  const id = String(args.id || '').trim();
  const title = String(args.title || '').trim();
  if (!id && !title) return JSON.stringify({ error: 'Provide id or title' });
  if (id && !isSafeDocId(id)) return JSON.stringify({ error: 'Invalid calendar event id' });
  let ref = id ? ctx.db.collection('calendar_events').doc(id) : null;
  if (!ref) {
    const snap = await ctx.db.collection('calendar_events').limit(30).get();
    const qLower = title.toLowerCase();
    const matches = snap.docs.filter((d) => {
      const t = (d.data().title || '').trim().toLowerCase();
      return t.length > 0 && (t.includes(qLower) || qLower.includes(t));
    });
    if (matches.length === 0) return JSON.stringify({ error: `No calendar event found for "${title}"` });
    if (matches.length > 1) {
      const cands = matches.slice(0, 5).map((d) => ({ id: d.id, title: d.data().title || '' }));
      return JSON.stringify({ needs_confirmation: true, message: `Which event? Re-call delete_calendar_event with one of these ids: ${cands.map((c) => c.title).join(', ')}.`, candidates: cands });
    }
    ref = matches[0].ref;
  }
  const snap = await ref.get();
  if (!snap.exists) return JSON.stringify({ error: `Calendar event ${id} not found` });
  const eventTitle = snap.data()?.title || '';
  if (!args.confirm) {
    return JSON.stringify({ needs_confirmation: true, message: `Delete the event "${eventTitle}"? Re-call delete_calendar_event with confirm:true to proceed.`, id: ref.id, title: eventTitle });
  }
  const ev = snap.data() || {};
  const ts = (v) => (v && typeof v.toDate === 'function' ? v.toDate().toISOString() : null);
  await ref.delete();
  return JSON.stringify({ success: true, id: ref.id, title: eventTitle, deleted: {
    title: ev.title || eventTitle,
    description: ev.description || '',
    date: ts(ev.date),
    end_date: ts(ev.endDate),
    type: ev.type || 'custom',
    location: ev.location || null,
    is_all_day: !!ev.isAllDay,
  } });
}

async function exec_complete_bucket_item(ctx, args) {
  const id = String(args.id || '').trim();
  const title = String(args.title || '').trim();
  if (!id && !title) return JSON.stringify({ error: 'Provide id or title' });
  if (id && !isSafeDocId(id)) return JSON.stringify({ error: 'Invalid bucket item id' });
  let ref = id ? ctx.db.collection('bucket_list').doc(id) : null;
  if (!ref) {
    const snap = await ctx.db.collection('bucket_list').limit(30).get();
    const qLower = title.toLowerCase();
    const matches = snap.docs.filter((d) => {
      const t = (d.data().title || '').trim().toLowerCase();
      return t.length > 0 && (t.includes(qLower) || qLower.includes(t));
    });
    if (matches.length === 0) return JSON.stringify({ error: `No bucket item found for "${title}"` });
    if (matches.length > 1) {
      const cands = matches.slice(0, 5).map((d) => ({ id: d.id, title: d.data().title || '' }));
      return JSON.stringify({ needs_confirmation: true, message: `Which one did you finish? Re-call complete_bucket_item with one of these ids: ${cands.map((c) => c.title).join(', ')}.`, candidates: cands });
    }
    ref = matches[0].ref;
  }
  const snap = await ref.get();
  if (!snap.exists) return JSON.stringify({ error: `Bucket item ${id} not found` });
  if (snap.data()?.status === 'completed') {
    return JSON.stringify({ success: true, id: ref.id, already_completed: true });
  }
  await ref.update({
    status: 'completed',
    completedAt: ctx.admin.firestore.Timestamp.now(),
    completedBy: ctx.callerUid,
  });
  return JSON.stringify({ success: true, id: ref.id, title: snap.data()?.title || '' });
}

async function exec_delete_bucket_item(ctx, args) {
  const id = String(args.id || '').trim();
  const title = String(args.title || '').trim();
  if (!id && !title) return JSON.stringify({ error: 'Provide id or title' });
  if (id && !isSafeDocId(id)) return JSON.stringify({ error: 'Invalid bucket item id' });
  let ref = id ? ctx.db.collection('bucket_list').doc(id) : null;
  if (!ref) {
    const snap = await ctx.db.collection('bucket_list').limit(30).get();
    const qLower = title.toLowerCase();
    const matches = snap.docs.filter((d) => {
      const t = (d.data().title || '').trim().toLowerCase();
      return t.length > 0 && (t.includes(qLower) || qLower.includes(t));
    });
    if (matches.length === 0) return JSON.stringify({ error: `No bucket item found for "${title}"` });
    if (matches.length > 1) {
      const cands = matches.slice(0, 5).map((d) => ({ id: d.id, title: d.data().title || '' }));
      return JSON.stringify({ needs_confirmation: true, message: `Which one? Re-call delete_bucket_item with one of these ids: ${cands.map((c) => c.title).join(', ')}.`, candidates: cands });
    }
    ref = matches[0].ref;
  }
  const snap = await ref.get();
  if (!snap.exists) return JSON.stringify({ error: `Bucket item ${id} not found` });
  const itemTitle = snap.data()?.title || '';
  if (!args.confirm) {
    return JSON.stringify({ needs_confirmation: true, message: `Delete "${itemTitle}" from the bucket list? Re-call delete_bucket_item with confirm:true to proceed.`, id: ref.id, title: itemTitle });
  }
  const it = snap.data() || {};
  await ref.delete();
  return JSON.stringify({ success: true, id: ref.id, title: itemTitle, deleted: {
    title: it.title || itemTitle,
    description: it.description || '',
    category: it.category || 'other',
    priority: it.priority || 'medium',
    status: it.status || 'wish',
    due_date: (it.dueDate && typeof it.dueDate.toDate === 'function') ? it.dueDate.toDate().toISOString() : null,
  } });
}

async function _lookupByIdOrTitle(ctx, collection, id, title, label) {
  const cleanId = String(id || '').trim();
  const cleanTitle = String(title || '').trim();
  if (!cleanId && !cleanTitle) return { error: 'Provide id or title' };
  if (cleanId && !isSafeDocId(cleanId)) return { error: `Invalid ${label} id` };
  let ref = cleanId ? ctx.db.collection(collection).doc(cleanId) : null;
  if (!ref) {
    const snap = await ctx.db.collection(collection).limit(30).get();
    const qLower = cleanTitle.toLowerCase();
    const matches = snap.docs.filter((d) => {
      const t = (d.data().title || '').trim().toLowerCase();
      return t.length > 0 && (t.includes(qLower) || qLower.includes(t));
    });
    if (matches.length === 0) return { error: `No ${label} found for "${cleanTitle}"` };
    if (matches.length > 1) {
      const cands = matches.slice(0, 5).map((d) => ({ id: d.id, title: d.data().title || '' }));
      return { needsConfirmation: true, candidates: cands };
    }
    ref = matches[0].ref;
  }
  const snap = await ref.get();
  if (!snap.exists) return { error: `${label} ${cleanId} not found` };
  return { ref, snap };
}

async function exec_edit_bucket_item(ctx, args) {
  const found = await _lookupByIdOrTitle(ctx, 'bucket_list', args.id, args.title, 'Bucket item');
  if (found.error) return JSON.stringify({ error: found.error });
  if (found.needsConfirmation) {
    return JSON.stringify({ needs_confirmation: true, message: `Which item? Re-call edit_bucket_item with one of these ids: ${found.candidates.map((c) => c.title).join(', ')}.`, candidates: found.candidates });
  }
  const update = {};
  if (args.new_title !== undefined) {
    const t = String(args.new_title).trim();
    if (!t) return JSON.stringify({ error: 'new_title must not be empty' });
    update.title = t;
  }
  if (args.description !== undefined) update.description = String(args.description);
  if (args.category !== undefined) {
    const c = String(args.category);
    if (!['travel','experience','food','adventure','milestone','other'].includes(c)) {
      return JSON.stringify({ error: `Invalid category: ${c}` });
    }
    update.category = c;
  }
  if (args.priority !== undefined) {
    const p = String(args.priority);
    if (!['low','medium','high','urgent'].includes(p)) {
      return JSON.stringify({ error: `Invalid priority: ${p}` });
    }
    update.priority = p;
  }
  if (args.due_date !== undefined) {
    const d = new Date(String(args.due_date).trim());
    if (Number.isNaN(d.getTime())) return JSON.stringify({ error: `Invalid due_date: ${args.due_date}` });
    update.dueDate = ctx.admin.firestore.Timestamp.fromDate(d);
  }
  if (Object.keys(update).length === 0) return JSON.stringify({ error: 'Nothing to update — provide a field to change' });
  await found.ref.update(update);
  return JSON.stringify({ success: true, id: found.ref.id, title: update.title || found.snap.data()?.title || '' });
}

async function exec_edit_habit(ctx, args) {
  const found = await _lookupByIdOrTitle(ctx, 'habits', args.id, args.title, 'Habit');
  if (found.error) return JSON.stringify({ error: found.error });
  if (found.needsConfirmation) {
    return JSON.stringify({ needs_confirmation: true, message: `Which habit? Re-call edit_habit with one of these ids: ${found.candidates.map((c) => c.title).join(', ')}.`, candidates: found.candidates });
  }
  const update = {};
  if (args.new_title !== undefined) {
    const t = String(args.new_title).trim();
    if (!t) return JSON.stringify({ error: 'new_title must not be empty' });
    update.title = t;
  }
  if (args.description !== undefined) update.description = String(args.description);
  if (args.category !== undefined) {
    const c = String(args.category);
    if (!['health','fitness','mindfulness','learning','social','other'].includes(c)) {
      return JSON.stringify({ error: `Invalid category: ${c}` });
    }
    update.category = c;
  }
  if (args.frequency !== undefined) {
    const f = String(args.frequency);
    if (!['daily','weekly','custom'].includes(f)) {
      return JSON.stringify({ error: `Invalid frequency: ${f}` });
    }
    update.frequency = f;
  }
  if (Object.keys(update).length === 0) return JSON.stringify({ error: 'Nothing to update — provide a field to change' });
  await found.ref.update(update);
  return JSON.stringify({ success: true, id: found.ref.id, title: update.title || found.snap.data()?.title || '' });
}

async function exec_edit_reminder(ctx, args) {
  const found = await _lookupByIdOrTitle(ctx, 'reminders', args.id, args.title, 'Reminder');
  if (found.error) return JSON.stringify({ error: found.error });
  if (found.needsConfirmation) {
    return JSON.stringify({ needs_confirmation: true, message: `Which reminder? Re-call edit_reminder with one of these ids: ${found.candidates.map((c) => c.title).join(', ')}.`, candidates: found.candidates });
  }
  const update = {};
  if (args.new_title !== undefined) {
    const t = String(args.new_title).trim();
    if (!t) return JSON.stringify({ error: 'new_title must not be empty' });
    update.title = t;
  }
  if (args.note !== undefined) update.note = String(args.note) || null;
  if (args.remind_at !== undefined) {
    const parsed = parseReminderDate(String(args.remind_at));
    if (!parsed) return JSON.stringify({ error: `Could not understand time: ${args.remind_at}` });
    update.remindAt = String(args.remind_at);
    update.remindAtTs = ctx.admin.firestore.Timestamp.fromDate(parsed);
    update.fired = false;
  }
  if (Object.keys(update).length === 0) return JSON.stringify({ error: 'Nothing to update — provide a field to change' });
  await found.ref.update(update);
  return JSON.stringify({ success: true, id: found.ref.id, title: update.title || found.snap.data()?.title || '' });
}

async function exec_edit_trip(ctx, args) {
  const found = await _lookupByIdOrTitle(ctx, 'travel_trips', args.id, args.title, 'Trip');
  if (found.error) return JSON.stringify({ error: found.error });
  if (found.needsConfirmation) {
    return JSON.stringify({ needs_confirmation: true, message: `Which trip? Re-call edit_trip with one of these ids: ${found.candidates.map((c) => c.title).join(', ')}.`, candidates: found.candidates });
  }
  const update = {};
  if (args.new_title !== undefined) {
    const t = String(args.new_title).trim();
    if (!t) return JSON.stringify({ error: 'new_title must not be empty' });
    update.title = t;
  }
  if (args.description !== undefined) update.notes = String(args.description);
  if (args.start_date !== undefined) {
    const d = new Date(String(args.start_date).trim());
    if (Number.isNaN(d.getTime())) return JSON.stringify({ error: `Invalid start_date: ${args.start_date}` });
    update.startDate = ctx.admin.firestore.Timestamp.fromDate(d);
  }
  if (args.end_date !== undefined) {
    const d = new Date(String(args.end_date).trim());
    if (Number.isNaN(d.getTime())) return JSON.stringify({ error: `Invalid end_date: ${args.end_date}` });
    update.endDate = ctx.admin.firestore.Timestamp.fromDate(d);
  }
  if (args.budget !== undefined) update.budgetTotal = Number(args.budget) || 0;
  if (Object.keys(update).length === 0) return JSON.stringify({ error: 'Nothing to update — provide a field to change' });
  if (update.title !== undefined || update.notes !== undefined) {
    const data = found.snap.data() || {};
    update.searchKey = `${update.title ?? data.title ?? ''} ${update.notes ?? data.notes ?? data.description ?? ''}`.toLowerCase();
  }
  await found.ref.update(update);
  return JSON.stringify({ success: true, id: found.ref.id, title: update.title || found.snap.data()?.title || '' });
}

function _subAddMonths(d, months) {
  const m = d.getUTCMonth() + months;
  const y = d.getUTCFullYear() + Math.floor(m / 12);
  const mm = ((m % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(y, mm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, mm, Math.min(d.getUTCDate(), lastDay)));
}

function subNextRenewal(renewalDate, cycle, now) {
  const today = new Date(phtDateString((now || new Date()).getTime()));
  let next = renewalDate instanceof Date && !Number.isNaN(renewalDate.getTime())
    ? new Date(phtDateString(renewalDate.getTime())) : today;
  const step = cycle === 'yearly' ? 12 : 1;
  let guard = 0;
  while (next < today && guard < 1200) {
    next = _subAddMonths(next, step);
    guard++;
  }
  return next;
}

async function exec_get_subscriptions(ctx, args) {
    const within = Math.min(Math.max(Number(args.renewing_within_days)||30,1),365);
    const snap = await ctx.db.collection('subscriptions').orderBy('createdAt','desc').limit(50).get();
    if (snap.empty) return JSON.stringify({ items: [], count: 0, monthly_total: 0 });
    const now = new Date();
    const today = new Date(phtDateString(now.getTime()));
    const items = [];
    let monthlyTotal = 0;
    for (const d of snap.docs) {
      const v = d.data() || {};
      const price = Number(v.price) || 0;
      const cycle = v.cycle === 'yearly' ? 'yearly' : 'monthly';
      monthlyTotal += cycle === 'yearly' ? price / 12 : price;
      const stored = v.renewalDate?.toDate?.() instanceof Date ? v.renewalDate.toDate() : null;
      const next = subNextRenewal(stored, cycle, now);
      const daysUntil = Math.round((next - today) / 86400000);
      if (daysUntil <= within) {
        items.push({
          id: d.id,
          name: v.name || '',
          price,
          cycle,
          payer: ['khent','clair','shared'].includes(v.payer) ? v.payer : 'shared',
          next_renewal: next.toISOString().slice(0,10),
          days_until: daysUntil,
        });
      }
    }
    items.sort((a, b) => a.days_until - b.days_until);
    return JSON.stringify({ items, count: items.length, monthly_total: Math.round(monthlyTotal * 100) / 100 });
}

async function exec_add_subscription(ctx, args) {
    const name = String(args.name||'').trim();
    if (!name) return JSON.stringify({ error: 'name required' });
    const price = Number(args.price);
    if (!(price > 0)) return JSON.stringify({ error: 'price must be a positive number' });
    const renewal = new Date(String(args.renewal_date||''));
    if (Number.isNaN(renewal.getTime())) return JSON.stringify({ error: `Invalid renewal_date: ${String(args.renewal_date||'')}` });
    const cycle = String(args.cycle||'') === 'yearly' ? 'yearly' : 'monthly';
    const payer = ['khent','clair','shared'].includes(String(args.payer||'')) ? String(args.payer) : 'shared';
    const data = {
      name,
      price,
      renewalDate: ctx.admin.firestore.Timestamp.fromDate(renewal),
      cycle,
      payer,
      createdBy: ctx.callerUid,
      createdAt: ctx.admin.firestore.Timestamp.now(),
    };
    const ref = await ctx.db.collection('subscriptions').add(data);
    return JSON.stringify({ success: true, id: ref.id, name, price, cycle, payer });
}

module.exports = {
  exec_create_reminder,
  exec_list_reminders,
  exec_cancel_reminder,
  exec_add_calendar_event,
  exec_get_calendar_events,
  exec_update_calendar_event,
  exec_delete_calendar_event,
  exec_add_bucket_item,
  exec_get_bucket_list,
  exec_complete_bucket_item,
  exec_delete_bucket_item,
  exec_edit_bucket_item,
  exec_edit_habit,
  exec_edit_reminder,
  exec_edit_trip,
  exec_add_trip,
  exec_add_trip_pin,
  exec_get_trips,
  exec_log_habit,
  exec_complete_habit,
  exec_plan_date_night,
  exec_get_date_ideas,
  exec_get_weather,
  exec_get_subscriptions,
  exec_add_subscription,
  subNextRenewal,
};
