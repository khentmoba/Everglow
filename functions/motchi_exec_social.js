'use strict';

const MOOD_PRESETS = {
  radiant: { moodEmoji: '✨', moodScore: 5 },
  happy: { moodEmoji: '😊', moodScore: 5 },
  excited: { moodEmoji: '✨', moodScore: 5 },
  great: { moodEmoji: '✨', moodScore: 5 },
  loved: { moodEmoji: '💖', moodScore: 4 },
  good: { moodEmoji: '🙂', moodScore: 4 },
  calm: { moodEmoji: '😌', moodScore: 4 },
  peaceful: { moodEmoji: '🌸', moodScore: 4 },
  cozy: { moodEmoji: '🧸', moodScore: 4 },
  okay: { moodEmoji: '🌸', moodScore: 3 },
  ok: { moodEmoji: '🌸', moodScore: 3 },
  neutral: { moodEmoji: '😐', moodScore: 3 },
  low: { moodEmoji: '☁️', moodScore: 2 },
  tired: { moodEmoji: '😴', moodScore: 2 },
  sleepy: { moodEmoji: '😴', moodScore: 2 },
  stressed: { moodEmoji: '😣', moodScore: 2 },
  anxious: { moodEmoji: '😰', moodScore: 2 },
  overwhelmed: { moodEmoji: '😵‍💫', moodScore: 2 },
  lonely: { moodEmoji: '🥺', moodScore: 2 },
  frustrated: { moodEmoji: '😤', moodScore: 2 },
  heavy: { moodEmoji: '💜', moodScore: 1 },
  sad: { moodEmoji: '😢', moodScore: 1 },
  down: { moodEmoji: '😔', moodScore: 1 },
  angry: { moodEmoji: '😠', moodScore: 1 },
  sick: { moodEmoji: '🤒', moodScore: 1 },
};

function resolveMoodUiFields(rawMood) {
  const raw = String(rawMood || '').trim();
  const key = raw.toLowerCase();
  if (MOOD_PRESETS[key]) return MOOD_PRESETS[key];
  const words = key.split(/[^a-z]+/).filter(Boolean);
  for (let i = words.length - 1; i >= 0; i -= 1) {
    if (MOOD_PRESETS[words[i]]) return MOOD_PRESETS[words[i]];
  }
  const emojiMatch = raw.match(/\p{Extended_Pictographic}/u);
  if (emojiMatch) return { moodEmoji: emojiMatch[0], moodScore: 3 };
  return { moodEmoji: '🌸', moodScore: 3 };
}

async function exec_set_mood(ctx, args) {
    const today = ctx.phtDateString();
    const { moodEmoji, moodScore } = resolveMoodUiFields(args.mood);
    await ctx.db.collection('moods').doc(`${ctx.callerUid}_${today}`).set({
      mood: args.mood,
      moodEmoji,
      moodScore,
      note: args.note || null,
      uid: ctx.callerUid,
      username: ctx.callerUid,
      date: today,
      timestamp: ctx.admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    return JSON.stringify({ success: true, mood: args.mood, moodEmoji, moodScore });
}

async function exec_read_chat_messages(ctx, args) {
    const limit = Math.min(args.limit || 20, 50);
    let query = ctx.db.collection('sanctuary_messages')
      .orderBy('timestamp', 'desc')
      .limit(limit);
    const chatSnap = await query.get();
    let messages = chatSnap.docs.map(d => {
      const data = d.data();
      return {
        sender: data.sender || data.senderUid || 'unknown',
        text: (data.text || data.content || '').slice(0, 500),
        timestamp: data.timestamp?.toDate?.()?.toISOString() || null,
      };
    });
    if (args.sender && args.sender !== 'both') {
      messages = messages.filter(m => m.sender === args.sender);
    }
    messages.reverse();
    return JSON.stringify({ messages, count: messages.length });
}

async function exec_send_sanctuary_message(ctx, args) {
    const text = String(args.text || '').trim();
    if (!text) return JSON.stringify({ error: 'No text provided' });
    if (text.length > 2000) return JSON.stringify({ error: 'Message too long (max 2000)' });
    const sender = (ctx.callerUid || 'motchi').toLowerCase();
    await ctx.db.collection('sanctuary_messages').add({
      text,
      sender,
      senderUid: sender,
      timestamp: ctx.admin.firestore.FieldValue.serverTimestamp(),
      via: 'motchi',
      createdBy: ctx.callerUid,
    });
    const partnerMap = { khentsgdz: 'clairjassen', clairjassen: 'khentsgdz' };
    const partner = partnerMap[sender];
    if (partner) {
      await ctx.sendFCMToUser(partner, {
        title: `💌 New message from ${sender === 'khentsgdz' ? 'Khent' : 'Clair'} via Motchi`,
        body: 'Open Everglow to read it',
        data: { type: 'chat_message', sender },
      });
    }
    return JSON.stringify({ success: true, text: text.slice(0, 200) });
}

async function exec_send_note_to_partner(ctx, args) {
    const note = String(args.note || '').trim();
    if (!note) return JSON.stringify({ error: 'No note provided' });
    if (note.length > 2000) return JSON.stringify({ error: 'Note too long (max 2000)' });
    const partnerMap = { khentsgdz: 'clairjassen', clairjassen: 'khentsgdz' };
    const partnerUid = partnerMap[(ctx.callerUid || '').toLowerCase()];
    if (!partnerUid) return JSON.stringify({ error: 'Unknown partner for this user' });
    await ctx.db.collection('motchi_notes').add({
      from: ctx.callerUid,
      to: partnerUid,
      content: note,
      read: false,
      createdAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
      writtenBy: 'Motchi 🍡',
    });
    await ctx.sendFCMToUser(partnerUid, {
      title: '💌 Motchi has a note for you',
      body: 'Open Everglow to read it',
      data: { type: 'motchi_note', from: ctx.callerUid },
    });
    return JSON.stringify({ success: true, to: partnerUid });
}

async function exec_get_xp_stats(ctx, args) {
    const users = ['khentsgdz', 'clairjassen'];
    const targetUsers = args.user && args.user !== 'both'
      ? [args.user]
      : users;
    const userIds = {};
    if (targetUsers.includes(ctx.callerUid) && ctx.authUid) userIds[ctx.callerUid] = ctx.authUid;
    const unresolved = targetUsers.filter((user) => !userIds[user]);
    if (unresolved.length) {
      const usersSnap = await ctx.db.collection('users')
        .where('username', 'in', unresolved)
        .get();
      for (const doc of usersSnap.docs) {
        const username = String(doc.data()?.username || '').toLowerCase();
        if (unresolved.includes(username)) userIds[username] = doc.id;
      }
    }
    const stats = {};
    for (const user of targetUsers) {
      const doc = userIds[user]
        ? await ctx.db.collection('users').doc(userIds[user]).collection('progress').doc('main').get()
        : { exists: false };
      if (doc.exists) {
        const d = doc.data();
        stats[user] = {
          level: d.level || 1,
          xpTotal: d.xpTotal || 0,
          streak: d.streak || 0,
        };
      } else {
        stats[user] = { level: 1, xpTotal: 0, streak: 0 };
      }
    }
    return JSON.stringify({ stats });
}

const MOTCHI_XP_DAILY_CAP = 200;

async function exec_add_xp(ctx, args) {
  const amount = Math.min(Math.max(Number(args.amount) || 25, 1), 100);
  const uid = ctx.authUid;
  if (!uid) return JSON.stringify({ error: 'Authenticated user unavailable' });
  const ref = ctx.db.collection('users').doc(uid).collection('progress').doc('main');
  const today = ctx.phtDateString();
  const result = await ctx.db.runTransaction(async (transaction) => {
    const doc = await transaction.get(ref);
    const data = (doc.exists && doc.data()) || {};
    const current = data.xpTotal || 0;
    const dayTotal = (data.motchiXpDate === today && data.motchiXpDayTotal) || 0;
    if (dayTotal >= MOTCHI_XP_DAILY_CAP) {
      return {
        success: false,
        capped: true,
        dayTotal,
        cap: MOTCHI_XP_DAILY_CAP,
        xpTotal: current,
        level: ctx.levelForXp(current),
        message: 'Daily Motchi treat limit reached — more applause tomorrow!',
      };
    }
    const grant = Math.min(amount, MOTCHI_XP_DAILY_CAP - dayTotal);
    const xpTotal = current + grant;
    const level = ctx.levelForXp(xpTotal);
    transaction.set(ref, {
      xpTotal,
      level,
      streak: doc.exists ? (data.streak || 0) : 0,
      lastAwardReason: args.reason || 'Motchi award',
      lastAwardedAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
      motchiXpDate: today,
      motchiXpDayTotal: dayTotal + grant,
    }, { merge: true });
    return {
      success: true, uid, amount: grant, xpTotal, level,
      dayTotal: dayTotal + grant, cap: MOTCHI_XP_DAILY_CAP,
    };
  });
  return JSON.stringify(result);
}

async function exec_log_activity(ctx, args) {
    const activity = String(args.activity || '').trim().slice(0, 500);
    if (!activity) return JSON.stringify({ error: 'No activity provided' });
    const category = String(args.category || 'other').trim().slice(0, 60) || 'other';
    await ctx.db.collection('recent_activity').add({
      activity,
      category,
      loggedBy: ctx.callerUid,
      timestamp: ctx.admin.firestore.FieldValue.serverTimestamp(),
    });
    return JSON.stringify({ success: true });
}

async function exec_get_gallery(ctx, args) {
  const limit = Math.min(Math.max(Number(args.limit) || 10, 1), 20);
  const wantImages = args.include_images === true;
  const snap = await ctx.db.collection('gallery').orderBy('uploadedAt', 'desc').limit(limit).get();
  if (snap.empty) return JSON.stringify({ photos: [], count: 0 });
  const vision = [];
  const photos = snap.docs.map((d) => {
    const data = d.data();
    if (wantImages && vision.length < 3) {
      const url = data.thumbUrl || data.imageUrl || '';
      if (url) vision.push({ url, caption: (data.caption || '').slice(0, 120) });
    }
    return {
      caption: (data.caption || '').slice(0, 200),
      uploadedBy: data.uploadedBy || data.author || '',
      imageUrl: data.imageUrl ? '[image]' : '',
      createdAt: (data.uploadedAt || data.createdAt)?.toDate?.()?.toISOString() || null,
    };
  });
  const out = { photos, count: photos.length };
  if (vision.length > 0) out.vision_images = vision;
  return JSON.stringify(out);
}

async function exec_get_garden(ctx, _args) {
    const users = ['khentsgdz', 'clairjassen'];
    const userIds = {};
    if (users.includes(ctx.callerUid) && ctx.authUid) userIds[ctx.callerUid] = ctx.authUid;
    const unresolved = users.filter((u) => !userIds[u]);
    if (unresolved.length) {
      const usersSnap = await ctx.db.collection('users')
        .where('username', 'in', unresolved)
        .get();
      for (const doc of usersSnap.docs) {
        const username = String(doc.data()?.username || '').toLowerCase();
        if (unresolved.includes(username)) userIds[username] = doc.id;
      }
    }
    const plants = [];
    for (const user of users) {
      if (!userIds[user]) continue;
      const snap = await ctx.db.collection('users').doc(userIds[user]).collection('garden_stats').doc('stats').get();
      if (!snap.exists) continue;
      const d = snap.data() || {};
      plants.push({
        owner: user,
        plantType: d.plantType || 'lily',
        currentStage: Number(d.currentStage) || 0,
        streakCount: Number(d.streakCount) || 0,
        totalInteractions: Number(d.totalInteractions) || 0,
        lastVisit: d.lastVisit?.toDate?.()?.toISOString() || null,
      });
    }
    return JSON.stringify({ plants, count: plants.length });
}

async function exec_get_canvas(ctx, args) {
    const limit = Math.min(Math.max(Number(args.limit) || 20, 1), 50);
    const snap = await ctx.db.collection('canvas_strokes').orderBy('createdAt', 'desc').limit(limit).get();
    if (snap.empty) return JSON.stringify({ drawings: [], textNotes: [], strokeCount: 0, count: 0 });
    const byUser = {};
    const textNotes = [];
    let lastDrawnAt = null;
    for (const d of snap.docs) {
      const data = d.data() || {};
      const who = data.userId || 'unknown';
      byUser[who] = (byUser[who] || 0) + 1;
      const ts = data.createdAt?.toDate?.()?.toISOString() || null;
      if (!lastDrawnAt && ts) lastDrawnAt = ts;
      if (typeof data.text === 'string' && data.text.trim()) {
        textNotes.push({ text: data.text.trim().slice(0, 120), drawnBy: who, createdAt: ts });
      }
    }
    const drawings = Object.entries(byUser).map(([drawnBy, strokes]) => ({
      drawnBy,
      strokes,
      lastDrawnAt,
    }));
    return JSON.stringify({
      drawings,
      textNotes,
      strokeCount: snap.docs.length,
      count: drawings.length,
      lastDrawnAt,
    });
}

module.exports = {
  exec_set_mood,
  exec_read_chat_messages,
  exec_send_sanctuary_message,
  exec_send_note_to_partner,
  exec_get_xp_stats,
  exec_add_xp,
  exec_log_activity,
  exec_get_gallery,
  exec_get_garden,
  exec_get_canvas,
};
