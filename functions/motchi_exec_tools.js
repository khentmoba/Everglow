'use strict';

const { getSpotifyAppToken } = require('./spotify.js');
const { isWriteTool } = require('./motchi_reply_details.js');
const { actionKey } = require('./motchi_agent.js');

const {
  getAdmin,
  _getExternalCache,
  _setExternalCache,
  _EXTERNAL_CACHE_TTLS,
} = require('./common.js');
const { sendFCMToUser } = require('./triggers.js');
const { getTmdbKey } = require('./motchi_context.js');
const { phtDateString } = require('./motchi_core.js');
const { validateToolArgs, normalizeToolArgs, fixHintFor, TOOL_TIMEOUT_MS } = require('./motchi_tools.js');

const {
  exec_add_to_watchlist,
  exec_search_movies,
  exec_get_watchlist,
  exec_mark_watchlist_item_watched,
  exec_remove_from_watchlist,
  exec_search_anime,
  exec_search_books,
  exec_add_book_to_our_books,
  exec_update_book_progress,
  exec_search_spotify,
} = require('./motchi_exec_media.js');
const {
  exec_remember_fact,
  exec_read_memories,
  exec_pin_memory,
  exec_delete_memory,
  exec_edit_memory,
  exec_save_to_starlight_jar,
  exec_read_starlight_jar,
  exec_create_journal_entry,
  exec_get_journal_entries,
  exec_search_journal_entries,
  exec_read_journal_entry,
  exec_edit_journal_entry,
  exec_delete_journal_entry,
  exec_search_sessions,
  exec_save_profile_note,
} = require('./motchi_exec_memory.js');
const {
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
} = require('./motchi_exec_social.js');
const {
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
} = require('./motchi_exec_planning.js');
const {
  exec_get_relationship_insights,
  exec_get_memory_trivia,
  exec_get_today_recap,
  exec_search_everglow,
  exec_web_search,
  exec_read_web_page,
  exec_browse_web,
  exec_request_tools,
  exec_propose_choices,
} = require('./motchi_exec_insights.js');

const XP_PER_LEVEL = 200;
function levelForXp(xpTotal) {
  const xp = Number(xpTotal) || 0;
  if (xp <= 0) return 1;
  return Math.floor(xp / XP_PER_LEVEL) + 1;
}

function createToolCtx({ callerUid, caller, authUid, userMessage } = {}) {
  const admin = getAdmin();
  return {
    admin,
    db: admin.firestore(),
    callerUid,
    caller,
    authUid,
    userMessage: userMessage || '',
    levelForXp,
    phtDateString,
    getTmdbKey,
    sendFCMToUser,
    getSpotifyAppToken,
    cacheGet: _getExternalCache,
    cacheSet: _setExternalCache,
    cacheTTLs: _EXTERNAL_CACHE_TTLS,
  };
}

const TOOL_EXECUTORS = {
  request_tools: exec_request_tools,
  propose_choices: exec_propose_choices,
  add_to_watchlist: exec_add_to_watchlist,
  search_movies: exec_search_movies,
  get_watchlist: exec_get_watchlist,
  mark_watchlist_item_watched: exec_mark_watchlist_item_watched,
  remove_from_watchlist: exec_remove_from_watchlist,
  search_anime: exec_search_anime,
  search_books: exec_search_books,
  add_book_to_our_books: exec_add_book_to_our_books,
  update_book_progress: exec_update_book_progress,
  search_spotify: exec_search_spotify,
  remember_fact: exec_remember_fact,
  read_memories: exec_read_memories,
  pin_memory: exec_pin_memory,
  delete_memory: exec_delete_memory,
  edit_memory: exec_edit_memory,
  save_to_starlight_jar: exec_save_to_starlight_jar,
  read_starlight_jar: exec_read_starlight_jar,
  create_journal_entry: exec_create_journal_entry,
  get_journal_entries: exec_get_journal_entries,
  search_journal_entries: exec_search_journal_entries,
  read_journal_entry: exec_read_journal_entry,
  edit_journal_entry: exec_edit_journal_entry,
  delete_journal_entry: exec_delete_journal_entry,
  search_sessions: exec_search_sessions,
  save_profile_note: exec_save_profile_note,
  set_mood: exec_set_mood,
  read_chat_messages: exec_read_chat_messages,
  send_sanctuary_message: exec_send_sanctuary_message,
  send_note_to_partner: exec_send_note_to_partner,
  get_xp_stats: exec_get_xp_stats,
  add_xp: exec_add_xp,
  log_activity: exec_log_activity,
  get_gallery: exec_get_gallery,
  get_garden: exec_get_garden,
  get_canvas: exec_get_canvas,
  create_reminder: exec_create_reminder,
  list_reminders: exec_list_reminders,
  cancel_reminder: exec_cancel_reminder,
  add_calendar_event: exec_add_calendar_event,
  get_calendar_events: exec_get_calendar_events,
  update_calendar_event: exec_update_calendar_event,
  delete_calendar_event: exec_delete_calendar_event,
  add_bucket_item: exec_add_bucket_item,
  get_bucket_list: exec_get_bucket_list,
  complete_bucket_item: exec_complete_bucket_item,
  delete_bucket_item: exec_delete_bucket_item,
  edit_bucket_item: exec_edit_bucket_item,
  edit_habit: exec_edit_habit,
  edit_reminder: exec_edit_reminder,
  edit_trip: exec_edit_trip,
  add_trip: exec_add_trip,
  add_trip_pin: exec_add_trip_pin,
  get_trips: exec_get_trips,
  log_habit: exec_log_habit,
  complete_habit: exec_complete_habit,
  plan_date_night: exec_plan_date_night,
  get_date_ideas: exec_get_date_ideas,
  get_weather: exec_get_weather,
  get_subscriptions: exec_get_subscriptions,
  add_subscription: exec_add_subscription,
  get_relationship_insights: exec_get_relationship_insights,
  get_memory_trivia: exec_get_memory_trivia,
  get_today_recap: exec_get_today_recap,
  search_everglow: exec_search_everglow,
  web_search: exec_web_search,
  read_web_page: exec_read_web_page,
  browse_web: exec_browse_web,
};

async function runToolAttempt(fn, ctx, args, attempts) {
  const controller = new AbortController();
  const onCtxAbort = () => controller.abort(ctx.signal?.reason);
  if (ctx.signal?.aborted) controller.abort(ctx.signal.reason);
  else ctx.signal?.addEventListener?.('abort', onCtxAbort, { once: true });
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new Error('Tool timeout'));
      reject(new Error('Tool timeout'));
    }, TOOL_TIMEOUT_MS);
    if (typeof timer.unref === 'function') timer.unref();
  });
  const attemptCtx = { ...ctx, signal: controller.signal };
  const work = Promise.resolve().then(() => fn(attemptCtx, args));
  attempts.push(work);
  work.catch(() => {});
  try {
    return await Promise.race([work, timeoutPromise]);
  } finally {
    clearTimeout(timer);
    ctx.signal?.removeEventListener?.('abort', onCtxAbort);
  }
}

const VISION_IMAGES_PER_ROUND = 3;

function visionMessageForResults(fullResults) {
  const urls = [];
  for (const r of fullResults || []) {
    try {
      const p = typeof r === 'string' ? JSON.parse(r) : r;
      if (!p || !Array.isArray(p.vision_images)) continue;
      for (const v of p.vision_images) {
        if (v && v.url && urls.length < VISION_IMAGES_PER_ROUND) urls.push(v.url);
      }
    } catch (_) {}
  }
  if (urls.length === 0) return null;
  return {
    role: 'user',
    content: [
      { type: 'text', text: '[Gallery photos attached for your question above — describe or reference what you actually see in them.]' },
      ...urls.map((url) => ({ type: 'image_url', image_url: { url } })),
    ],
  };
}

const IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;
const IDEMPOTENCY_MAX_ENTRIES = 500;
const _idempotencyCache = new Map();

function _setIdempotencyEntry(key, result) {
  const now = Date.now();
  _idempotencyCache.delete(key);
  _idempotencyCache.set(key, { result, ts: now });
  if (_idempotencyCache.size > IDEMPOTENCY_MAX_ENTRIES) {
    for (const [k, entry] of _idempotencyCache) {
      if (now - entry.ts >= IDEMPOTENCY_TTL_MS) _idempotencyCache.delete(k);
    }
    while (_idempotencyCache.size > IDEMPOTENCY_MAX_ENTRIES) {
      const oldest = _idempotencyCache.keys().next().value;
      if (oldest === undefined) break;
      _idempotencyCache.delete(oldest);
    }
  }
}

const IDEMPOTENT_CREATE_TOOLS = new Set([
  'add_to_watchlist',
  'create_reminder',
  'add_calendar_event',
  'save_to_starlight_jar',
  'create_journal_entry',
  'add_bucket_item',
  'add_trip',
  'add_trip_pin',
  'add_subscription',
  'remember_fact',
]);

function shouldCheckIdempotency(toolName, args) {
  if (!IDEMPOTENT_CREATE_TOOLS.has(toolName)) return false;
  const content = String(args.title || args.name || args.note || args.fact || args.query || '').trim();
  return content.length > 0;
}

function writeIdempotencyKey(caller, toolName, args, sessionId = '') {
  const title = String(args.title || args.name || args.note || args.fact || args.query || '').trim().toLowerCase();
  const date = String(args.remind_at || args.date || args.start_date || '').trim().toLowerCase();
  return `${caller || 'default'}::${sessionId}::${toolName}::${title}::${date}`;
}

function clearIdempotencyCache() {
  _idempotencyCache.clear();
}

const TRANSIENT_TOOL_ERROR_RE = /tool timeout|timeout|timed out|econnreset|econnrefused|enotfound|etimedout|eai_again|429|502|503|rate.?limit|temporar|unavailable/i;

async function executeToolCall(ctx, toolName, args, opts = {}) {
  const normalized = normalizeToolArgs(toolName, args);
  const v = validateToolArgs(toolName, normalized);
  if (!v.ok) {
    const out = { error: v.error || 'Invalid tool args' };
    const fix = fixHintFor(toolName, out.error);
    if (fix) out.fix = fix;
    return JSON.stringify(out);
  }
  const fn = TOOL_EXECUTORS[toolName];
  if (!fn) return JSON.stringify({ error: `Unknown tool: ${toolName}` });
  if (ctx.signal?.aborted) return JSON.stringify({ error: 'Request stopped before this action started.' });
  const confirmationOnly = /^(delete_|remove_|cancel_)/.test(toolName) || toolName === 'save_profile_note';
  if (ctx.actionScopeId && ctx.db.runTransaction && isWriteTool(toolName) && toolName !== 'add_xp' &&
      !(confirmationOnly && normalized.confirm !== true) && !opts.reserved) {
    const ref = ctx.db.collection('motchi_actions').doc(actionKey(ctx.caller, ctx.actionScopeId, toolName, normalized));
    try {
      const prior = await ctx.db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const old = snap.exists ? snap.data() : null;
        if (old && !['failed', 'waiting'].includes(old.status)) return old;
        tx.set(ref, { caller: ctx.caller, tool: toolName, status: 'pending', createdAt: new Date(),
          expiresAt: new Date(Date.now() + 30 * 86400000) });
        return null;
      });
      if (prior?.status === 'done') return prior.result;
      if (prior) return JSON.stringify({ error: 'This action is already running or its result is unknown. Check the saved record before starting another action.', outcome_unknown: true });
      const result = await executeToolCall(ctx, toolName, normalized, { ...opts, reserved: true, idempotent: false });
      let parsed;
      try { parsed = JSON.parse(result); } catch (_) { parsed = { outcome_unknown: true }; }
      const status = parsed.outcome_unknown ? 'unknown' : parsed.needs_confirmation ? 'waiting'
        : parsed.error || parsed.success === false ? 'failed' : 'done';
      const receipt = JSON.stringify(Object.fromEntries(Object.entries(parsed).filter(([key]) =>
        ['success', 'id', 'memory_id', 'title', 'fact', 'scheduled', 'error', 'outcome_unknown',
          'needs_confirmation', 'message', 'count', 'updated'].includes(key))));
      await ref.set({ status, result: receipt }, { merge: true });
      return result;
    } catch (e) {
      console.warn('[motchi action] receipt unavailable:', e.message);
      return JSON.stringify({ error: 'Could not confirm this action. Check the saved record before trying again.', outcome_unknown: true });
    }
  }
  if (ctx.uncertainWrites?.has(toolName)) {
    return JSON.stringify({ error: 'A previous write could not be confirmed. Check the saved record before trying again in a new request.', outcome_unknown: true });
  }

  const isIdempotent = shouldCheckIdempotency(toolName, normalized);
  let idempKey = null;
  if (isIdempotent && opts.idempotent !== false) {
    const title = String(normalized.title || normalized.name || normalized.note || normalized.fact || normalized.query || '').trim().toLowerCase();
    const date = String(normalized.remind_at || normalized.date || normalized.start_date || '').trim().toLowerCase();
    if (ctx.sessionId) {
      idempKey = writeIdempotencyKey(ctx.caller, toolName, normalized, ctx.sessionId);
      const cached = _idempotencyCache.get(idempKey);
      if (cached && (Date.now() - cached.ts) < IDEMPOTENCY_TTL_MS) {
        let parsed;
        try { parsed = JSON.parse(cached.result); } catch (_) { parsed = { success: true }; }
        return JSON.stringify({ ...parsed, already_done: true, note: 'Already completed earlier' });
      }
    } else {
      ctx.turnWrites ??= new Map();
      const turnKey = `${toolName}::${title}::${date}`;
      if (ctx.turnWrites.has(turnKey)) {
        let parsed;
        try { parsed = JSON.parse(ctx.turnWrites.get(turnKey)); } catch (_) { parsed = { success: true }; }
        return JSON.stringify({ ...parsed, already_done: true, note: 'Already completed earlier' });
      }
      idempKey = turnKey;
    }
  }

  const attempts = [];
  try {
    const resStr = await runToolAttempt(fn, ctx, normalized, attempts);
    if (isIdempotent && idempKey) {
      try {
        const parsed = JSON.parse(resStr);
        if (parsed.success === true || parsed.scheduled === true || parsed.id) {
          if (ctx.sessionId) {
            _setIdempotencyEntry(idempKey, resStr);
          } else if (ctx.turnWrites) {
            ctx.turnWrites.set(idempKey, resStr);
          }
        }
      } catch (_) {}
    }
    return resStr;
  } catch (e) {
    const msg = (e && e.message) || 'Tool execution failed';
    if (isWriteTool(toolName)) {
      ctx.uncertainWrites ??= new Set();
      ctx.uncertainWrites.add(toolName);
    }
    if (!isWriteTool(toolName) && opts.retry !== false && TRANSIENT_TOOL_ERROR_RE.test(msg)) {
      await attempts[0]?.catch(() => {});
      await new Promise((r) => setTimeout(r, 800));
      try {
        return await runToolAttempt(fn, ctx, normalized, attempts);
      } catch (e2) {
        return JSON.stringify({ error: (e2 && e2.message) || 'Tool execution failed' });
      }
    }
    return JSON.stringify({ error: msg, ...(isWriteTool(toolName) ? { outcome_unknown: true } : {}) });
  }
}

module.exports = {
  createToolCtx,
  executeToolCall,
  clearIdempotencyCache,
  _idempotencyCache,
  IDEMPOTENCY_MAX_ENTRIES,
  writeIdempotencyKey,
  visionMessageForResults,
  VISION_IMAGES_PER_ROUND,
  TOOL_EXECUTORS,
  levelForXp,
  XP_PER_LEVEL,
};
