'use strict';

const functions = require('firebase-functions/v1');

const { getAdmin, getDb } = require('./common.js');
const { allowsPush, pushReservation } = require('./motchi_agent.js');

async function sendFCMToUser(uid, payload) {
  let ref = null;
  let reservation = null;
  try {
    const db = getDb();
    ref = db.collection('fcm_tokens').doc(uid);
    const type = payload.data?.type || 'nudge';
    const devices = await ref.collection('devices').limit(50).get();
    if (!devices.docs.length) return true;
    const withToken = devices.docs.filter((device) => Boolean(device.data()?.token));
    if (!withToken.length) return true;
    if (payload.motchi && !type.startsWith('reminder')) {
      const allowed = await db.runTransaction(async (tx) => {
        const doc = await tx.get(ref);
        if (!allowsPush(doc.exists ? doc.data()?.motchi : undefined, type)) return false;
        const next = pushReservation(type);
        reservation = doc.exists ? (doc.data()?.motchi || {}) : {};
        // Merge sub-maps too: merge:true replaces nested maps wholesale, so a
        // single-entry reservation must not drop other types' throttle entries.
        tx.set(ref, { motchi: {
          ...reservation,
          ...next,
          ...(next.lastDigests ? { lastDigests: { ...(reservation.lastDigests || {}), ...next.lastDigests } } : {}),
          ...(next.lastNudges ? { lastNudges: { ...(reservation.lastNudges || {}), ...next.lastNudges } } : {}),
        } }, { merge: true });
        return true;
      });
      if (!allowed) return true;
    }

    const messaging = getAdmin().messaging();
    let delivered = true;
    await Promise.all(withToken.map(async (device) => {
      const token = device.data()?.token;
      if (!token) return;
      try {
        await messaging.send({
          token,
          notification: { title: payload.title, body: payload.body },
          data: payload.data || {},
        });
      } catch (e) {
        const code = e.code || e.errorInfo?.code;
        if (code === 'messaging/registration-token-not-registered' ||
            code === 'messaging/invalid-registration-token') {
          try { await device.ref.delete(); } catch (cleanupError) {
            console.warn(`FCM token cleanup for ${uid} failed:`, cleanupError.message);
          }
        } else {
          delivered = false;
          console.warn(`FCM send to ${uid} failed:`, e.message);
        }
      }
    }));
    if (!delivered && reservation !== null) {
      try {
        await ref.set({ motchi: reservation }, { merge: true });
      } catch (restoreError) {
        console.warn(`FCM throttle restore for ${uid} failed:`, restoreError.message);
      }
    }
    return delivered;
  } catch (e) {
    console.warn(`FCM send to ${uid} failed:`, e.message);
    if (reservation !== null && ref) {
      try {
        await ref.set({ motchi: reservation }, { merge: true });
      } catch (restoreError) {
        console.warn(`FCM throttle restore for ${uid} failed:`, restoreError.message);
      }
    }
    return false;
  }
}

async function sendFCMToBoth(payload) {
  const results = await Promise.all([
    sendFCMToUser('khentsgdz', payload),
    sendFCMToUser('clairjassen', payload),
  ]);
  return results.every(Boolean);
}

async function logToolCall(toolName, caller, result, elapsedMs) {
  try {
    let ok = true;
    let error = '';
    try {
      const parsed = JSON.parse(result);
      if (parsed && parsed.error) {
        ok = false;
        error = String(parsed.error).slice(0, 300);
      }
    } catch (_) {
    }
    await getDb().collection('motchi_stats').doc('tool_calls').collection('calls').add({
      tool: toolName,
      caller: caller || 'unknown',
      ok,
      error,
      elapsedMs,
      createdAt: getAdmin().firestore.FieldValue.serverTimestamp(),
    });
  } catch (e) {
    console.warn('logToolCall failed:', e.message);
  }
}

const USER_DISPLAY = {
  khentsgdz: 'Khent',
  clairjassen: 'Clair',
};
const PARTNER_UID = {
  khentsgdz: 'clairjassen',
  clairjassen: 'khentsgdz',
};

const onNewChatMessage = functions.firestore
  .document('sanctuary_messages/{messageId}')
  .onCreate(async (snap) => {
    const data = snap.data();
    if (data.via === 'motchi') return;
    // Keys here are usernames. Client writes put the firebase uid in
    // senderUid (won't match) and the username in sender (rules pin both to
    // the authenticated identity, so sender is trustworthy). Motchi server
    // writes store the username in both fields and are handled above via the
    // via check. The senderUid terms cover legacy docs only.
    const byUid = String(data.senderUid || '').toLowerCase();
    const sender = (PARTNER_UID[byUid] ? byUid : '') ||
      (data.sender || '').toLowerCase();
    if (!sender || !PARTNER_UID[sender]) return;

    const partnerUid = PARTNER_UID[sender];
    const senderName = USER_DISPLAY[sender] || 'Someone';

    await sendFCMToUser(partnerUid, {
      title: `💌 New message from ${senderName}`,
      body: 'Open Everglow to read it',
      data: { type: 'chat_message', sender },
    });
  });

const onNewMood = functions.firestore
  .document('moods/{moodId}')
  .onCreate(async (snap) => {
    const data = snap.data();
    const uid = String(data.uid || data.username || '').toLowerCase();
    if (!uid || !PARTNER_UID[uid]) return;

    const partnerUid = PARTNER_UID[uid];
    const userName = USER_DISPLAY[uid] || 'Someone';
    const KNOWN_MOODS = new Set(['💜', '☁️', '🌸', '💖', '✨', '😊', '😄', '🥰', '😌', '😐', '😔', '😢', '😤']);
    const moodEmoji = String(data.moodEmoji || '');
    const emoji = KNOWN_MOODS.has(moodEmoji) ? moodEmoji : '💭';

    await sendFCMToUser(partnerUid, {
      title: `💕 ${userName} shared their mood`,
      body: `Feeling ${emoji} today`,
      data: { type: 'mood_update' },
    });
  });

const onNewStarDrop = functions.firestore
  .document('starlight_jar/{noteId}')
  .onCreate(async (snap) => {
    const data = snap.data();
    const uid = (data.author || '').toLowerCase();
    if (!uid || !PARTNER_UID[uid]) return;

    await sendFCMToUser(PARTNER_UID[uid], {
      title: `⭐ ${USER_DISPLAY[uid] || 'Someone'} left a starlight note`,
      body: 'Open Everglow to read it',
      data: { type: 'starlight_drop' },
    });
  });

const onNewWatchlistItem = functions.firestore
  .document('watch_list/{itemId}')
  .onCreate(async (snap) => {
    const data = snap.data();
    const uid = (data.userName || '').toLowerCase();
    if (!uid || !PARTNER_UID[uid]) return;

    await sendFCMToUser(PARTNER_UID[uid], {
      title: '🍿 New watchlist item',
      body: 'Something new to watch together',
      data: { type: 'watchlist_update' },
    });
  });

const onNewGalleryPhoto = functions.firestore
  .document('gallery/{photoId}')
  .onCreate(async (snap) => {
    const data = snap.data();
    const uid = (data.uploadedBy || '').toLowerCase();
    if (!uid || !PARTNER_UID[uid]) return;

    await sendFCMToUser(PARTNER_UID[uid], {
      title: `📸 ${USER_DISPLAY[uid] || 'Someone'} added a photo`,
      body: 'A new memory was added to the gallery',
      data: { type: 'gallery_photo' },
    });
  });

const onNewMilestone = functions.firestore
  .document('milestones/{milestoneId}')
  .onCreate(async (_snap) => {
    await sendFCMToBoth({
      title: '🎉 Milestone reached!',
      body: 'Open Everglow to celebrate',
      data: { type: 'milestone' },
    });
  });

module.exports = {
  sendFCMToUser,
  sendFCMToBoth,
  logToolCall,
  onNewChatMessage,
  onNewMood,
  onNewStarDrop,
  onNewWatchlistItem,
  onNewGalleryPhoto,
  onNewMilestone,
};
