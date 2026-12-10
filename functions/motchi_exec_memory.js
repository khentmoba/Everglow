'use strict';

const { isSafeDocId } = require('./common.js');
const { parseFactStructure, rankMemories, findContradiction, simpleEmbedding, tokenize, monthDayOf } = require('./motchi_core.js');
const { loadMemoryFacts, invalidateMemoryCache } = require('./motchi_memory.js');

// Tool args arrive as strings; readers assume a Firestore Timestamp
// (`.toDate?.()`), so normalise to one, or null when unparseable.
function normalizeOccurredAt(ctx, value) {
    if (value == null || value === '') return null;
    if (value && typeof value.toDate === 'function') return value;
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return null;
    return ctx.admin.firestore.Timestamp.fromDate(d);
}

async function exec_remember_fact(ctx, args) {
    const fact = (args.fact || '').trim();
    if (!fact) return JSON.stringify({ error: 'No fact provided' });
    const occurredTs = normalizeOccurredAt(ctx, args.occurred_at || args.occurredAt || null);
    const factMonthDay = monthDayOf(occurredTs?.toDate?.() || new Date());
    const parsed = parseFactStructure(fact);
    if (parsed.subject && parsed.relation) {
      try {
        const factsCol = ctx.db.collection('ai_memories').doc('shared').collection('facts');
        const snap = await factsCol.where('subject', '==', parsed.subject).limit(15).get();
        const cands = (snap.docs || []).map((d) => {
          const v = (d.data && d.data()) || {};
          return { id: d.id, fact: v.fact || '', category: v.category || 'fact' };
        });
        const hit = findContradiction(parsed, fact, cands);
        if (hit && hit.id) {
          await factsCol.doc(hit.id).update({
            fact,
            category: args.category || hit.category || 'fact',
            monthDay: factMonthDay,
            object: parsed.object || null,
            confidence: 1.0,
            provenance: 'explicit',
            source: ctx.caller,
            sourceText: (ctx.userMessage || '').slice(0, 800),
            updatedAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
            embedding: simpleEmbedding(fact),
          });
          invalidateMemoryCache();
          return JSON.stringify({ success: true, updated: true, id: hit.id, fact, previous: hit.fact });
        }
      } catch (_) {}
    }
    const emb = simpleEmbedding(fact);
    await ctx.db.collection('ai_memories').doc('shared').collection('facts').add({
      fact,
      category: args.category || 'fact',
      subject: args.subject || parsed.subject || null,
      relation: args.relation || parsed.relation || null,
      object: args.object || parsed.object || null,
      occurredAt: occurredTs,
      monthDay: factMonthDay,
      addedBy: ctx.callerUid || 'motchi',
      createdAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
      confidence: 1.0,
      provenance: 'explicit',
      sourceText: (ctx.userMessage || '').slice(0, 800),
      accessCount: 0,
      lastAccessed: null,
      pinned: false,
      source: ctx.callerUid || 'motchi',
      embedding: emb,
    });
    invalidateMemoryCache();
    return JSON.stringify({
      success: true,
      fact,
      subject: args.subject || parsed.subject,
      relation: args.relation || parsed.relation,
      object: args.object || parsed.object,
    });
}

async function exec_read_memories(ctx, args) {
    const limit = Math.min(args.limit || 20, 50);
    let facts = (await loadMemoryFacts(ctx.db)).map((data) => ({
      id: data.id,
      fact: data.fact,
      category: data.category || 'fact',
      subject: data.subject || null,
      relation: data.relation || null,
      object: data.object || null,
      occurredAt: (data.occurredAt?.toDate?.() || data.occurredAt)?.toISOString?.() || null,
      pinned: data.pinned === true,
      provenance: data.provenance || null,
      source: data.source || null,
      sourceText: data.sourceText || null,
    }));
    if (args.category) {
      facts = facts.filter(f => f.category === args.category);
    }
    if (args.query) {
      const queryLower = String(args.query).toLowerCase();
      facts = rankMemories(facts, queryLower, limit);
    } else {
      facts = facts.slice(0, limit);
    }
    return JSON.stringify({ memories: facts, count: facts.length });
}

async function exec_search_sessions(ctx, args) {
    const query = String(args.query || '').trim();
    if (!query) return JSON.stringify({ error: 'No query provided' });
    const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 10);
    const tokens = tokenize(query);
    if (tokens.length === 0) return JSON.stringify({ turns: [], count: 0 });
    const snap = await ctx.db.collection('motchi_sessions')
      .orderBy('updatedAt', 'desc').limit(12).get();
    if (snap.empty) return JSON.stringify({ turns: [], count: 0 });
    const hits = [];
    for (const d of snap.docs) {
      const v = (d.data && d.data()) || {};
      const turns = Array.isArray(v.turns) ? v.turns : [];
      for (const t of turns) {
        const user = String(t.userMessage || '');
        const reply = String(t.assistantReply || '');
        const hay = (user + ' ' + reply).toLowerCase();
        let score = 0;
        for (const tok of tokens) if (hay.includes(tok)) score += 1;
        if (score === 0) continue;
        hits.push({
          score,
          when: t.timestamp || v.updatedAtIso || null,
          who: v.caller || null,
          user: user.slice(0, 300),
          motchi: reply.slice(0, 300),
        });
      }
    }
    hits.sort((a, b) => b.score - a.score);
    const top = hits.slice(0, limit).map((h) => ({ when: h.when, who: h.who, user: h.user, motchi: h.motchi }));
    return JSON.stringify({ turns: top, count: top.length });
}

async function exec_save_profile_note(ctx, args) {
    const note = String(args.note || '').trim();
    if (!note) return JSON.stringify({ error: 'No note provided' });
    if (note.length > 500) return JSON.stringify({ error: 'Note too long (max 500)' });
    if (!args.confirm) {
      return JSON.stringify({ needs_confirmation: true, message: `Save this to your core profile? "${note.slice(0, 180)}" — re-call save_profile_note with confirm:true to proceed.`, note });
    }
    const parsed = parseFactStructure(note);
    const factsCol = ctx.db.collection('ai_memories').doc('shared').collection('facts');
    if (parsed.subject && parsed.relation) {
      try {
        const snap = await factsCol.where('subject', '==', parsed.subject).limit(15).get();
        const cands = (snap.docs || []).map((d) => {
          const v = (d.data && d.data()) || {};
          return { id: d.id, fact: v.fact || '', category: v.category || 'fact' };
        });
        const hit = findContradiction(parsed, note, cands);
        if (hit && hit.id) {
          await factsCol.doc(hit.id).update({
            fact: note,
            category: 'profile',
            monthDay: monthDayOf(new Date()),
            object: parsed.object || null,
            confidence: 1.0,
            pinned: true,
            updatedAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
            embedding: simpleEmbedding(note),
          });
          invalidateMemoryCache();
          return JSON.stringify({ success: true, updated: true, id: hit.id, fact: note, previous: hit.fact });
        }
      } catch (_) {}
    }
    await factsCol.add({
      fact: note,
      category: 'profile',
      monthDay: monthDayOf(new Date()),
      subject: parsed.subject || null,
      relation: parsed.relation || null,
      object: parsed.object || null,
      topic: String(args.topic || '').trim().slice(0, 60) || null,
      addedBy: ctx.callerUid || 'motchi',
      createdAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
      confidence: 1.0,
      accessCount: 0,
      lastAccessed: null,
      pinned: true,
      source: ctx.callerUid || 'motchi',
      embedding: simpleEmbedding(note),
    });
    invalidateMemoryCache();
    return JSON.stringify({ success: true, fact: note });
}

async function exec_pin_memory(ctx, args) {
    const mid = String(args.memory_id || '').trim();
    if (!isSafeDocId(mid)) return JSON.stringify({ error: 'Valid memory_id required' });
    const pinned = !!args.pinned;
    const ref = ctx.db.collection('ai_memories').doc('shared').collection('facts').doc(mid);
    const snap = await ref.get();
    if (!snap.exists) return JSON.stringify({ error: `Memory ${mid} not found` });
    await ref.update({ pinned, lastAccessed: ctx.admin.firestore.FieldValue.serverTimestamp() });
    invalidateMemoryCache();
    return JSON.stringify({ success: true, memory_id: mid, pinned });
}

async function exec_delete_memory(ctx, args) {
    const mid = String(args.memory_id || '').trim();
    if (!isSafeDocId(mid)) return JSON.stringify({ error: 'Valid memory_id required' });
    const ref = ctx.db.collection('ai_memories').doc('shared').collection('facts').doc(mid);
    const snap = await ref.get();
    if (!snap.exists) return JSON.stringify({ error: `Memory ${mid} not found` });
    const factText = snap.data()?.fact || '';
    if (!args.confirm) {
      return JSON.stringify({ needs_confirmation: true, message: `Delete this memory? "${factText.slice(0,180)}" — re-call delete_memory with confirm:true to proceed.`, memory_id: mid, fact: factText });
    }
    try {
      await ctx.db.collection('ai_memories_trash').add({
        originalId: mid,
        fact: factText,
        category: snap.data()?.category || 'fact',
        deletedBy: ctx.callerUid,
        deletedAt: ctx.admin.firestore.FieldValue.serverTimestamp(),
        originalData: snap.data(),
      });
    } catch (_) {}
    await ref.delete();
    invalidateMemoryCache();
    return JSON.stringify({ success: true, memory_id: mid, fact: factText, undo_hint: 'Use undo if needed within 7 days' });
}

async function exec_edit_memory(ctx, args) {
    const mid = String(args.memory_id || '').trim();
    const fact = String(args.fact || '').trim();
    if (!isSafeDocId(mid) || !fact) return JSON.stringify({ error: 'Valid memory_id and fact required' });
    if (fact.length > 500) return JSON.stringify({ error: 'Fact too long (max 500)' });
    const ref = ctx.db.collection('ai_memories').doc('shared').collection('facts').doc(mid);
    const snap = await ref.get();
    if (!snap.exists) return JSON.stringify({ error: `Memory ${mid} not found` });
    const parsed = parseFactStructure(fact);
    const update = {
      fact,
      provenance: 'explicit',
      source: ctx.caller,
      sourceText: (ctx.userMessage || '').slice(0, 800),
      confidence: 1.0,
      subject: parsed.subject || snap.data()?.subject || parseFactStructure(snap.data()?.fact || '').subject || null,
      relation: parsed.relation || null,
      object: parsed.object || null,
      lastAccessed: ctx.admin.firestore.FieldValue.serverTimestamp(),
      embedding: simpleEmbedding(fact),
    };
    if (args.category) update.category = String(args.category).trim().toLowerCase();
    await ref.update(update);
    invalidateMemoryCache();
    return JSON.stringify({ success: true, memory_id: mid, fact, category: update.category || snap.data()?.category || 'fact' });
}

async function exec_save_to_starlight_jar(ctx, args) {
    await ctx.db.collection('starlight_jar').add({
      content: args.note,
      author: ctx.callerUid,
      timestamp: ctx.admin.firestore.FieldValue.serverTimestamp(),
      writtenBy: 'Motchi 🍡',
    });
    return JSON.stringify({ success: true });
}

async function exec_read_starlight_jar(ctx, args) {
    const limit = Math.min(args.limit || 10, 25);
    const snapshot = await ctx.db.collection('starlight_jar')
      .orderBy('timestamp', 'desc')
      .limit(limit)
      .get();
    const notes = snapshot.docs.map(d => {
      const data = d.data();
      return {
        content: (data.content || '').slice(0, 300),
        author: data.author || 'motchi',
        time: data.timestamp?.toDate?.()?.toISOString() || null,
      };
    });
    return JSON.stringify({ notes, count: notes.length });
}

async function exec_create_journal_entry(ctx, args) {
    const title = String(args.title||'').trim();
    const content = String(args.content||'').trim();
    if (!title || !content) return JSON.stringify({ error: 'title and content required' });
    if (content.length > 5000) return JSON.stringify({ error: 'content too long (max 5000)' });
    const cat = ['daily','gratitude','memory','letter','dream','idea'].includes(String(args.category||'')) ? String(args.category) : 'daily';
    const moodVal = String(args.mood||'').trim().toLowerCase();
    const validMoods = ['happy','calm','loved','excited','tired','sad','stressed','neutral'];
    const now = new Date();
    const entry = {
      title,
      content,
      author: ctx.callerUid.toLowerCase(),
      createdAt: ctx.admin.firestore.Timestamp.fromDate(now),
      updatedAt: ctx.admin.firestore.Timestamp.fromDate(now),
      category: cat,
      tags: Array.isArray(args.tags) ? args.tags.map(String).slice(0,10) : [],
      isPinned: false,
      isLocked: false,
      wordCount: content.trim().split(/\s+/).filter(Boolean).length,
      monthDay: monthDayOf(now),
      searchKey: `${title.toLowerCase()} ${content.toLowerCase().slice(0,500)}`,
    };
    if (validMoods.includes(moodVal)) entry.mood = moodVal;
    const ref = await ctx.db.collection('journal_entries').add(entry);
    return JSON.stringify({ success: true, id: ref.id, title });
}

async function exec_get_journal_entries(ctx, args) {
    const limit = Math.min(Math.max(Number(args.limit)||5,1),10);
    const cat = String(args.category||'all').toLowerCase();
    let q = ctx.db.collection('journal_entries').orderBy('createdAt','desc').limit(limit);
    if (['daily','gratitude','memory','letter','dream','idea'].includes(cat)) q = ctx.db.collection('journal_entries').where('category','==',cat).orderBy('createdAt','desc').limit(limit);
    const snap = await q.get();
    if (snap.empty) return JSON.stringify({ entries: [], count: 0 });
    const entries = snap.docs.map(d => {
      const v=d.data();
      return { id: d.id, title: v.title || '', category: v.category || 'daily',
        preview: v.isLocked ? '[Sealed]' : (v.content || '').slice(0, 150), author: v.author || '', isLocked: !!v.isLocked };
    });
    return JSON.stringify({ entries, count: entries.length, note: 'Call read_journal_entry with entry id to read the full unabridged content.' });
}

async function exec_search_journal_entries(ctx, args) {
    const query = String(args.query || '').trim().toLowerCase();
    const cat = String(args.category || 'all').toLowerCase();
    const author = String(args.author || '').trim().toLowerCase();
    const tag = String(args.tag || '').trim().toLowerCase();
    const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 20);

    let q = ctx.db.collection('journal_entries');
    const validCategories = ['daily', 'gratitude', 'memory', 'letter', 'dream', 'idea'];
    if (validCategories.includes(cat)) {
      q = q.where('category', '==', cat);
    }
    q = q.orderBy('createdAt', 'desc').limit(100);
    const snap = await q.get();
    if (snap.empty) return JSON.stringify({ entries: [], count: 0, query });

    const queryTokens = query ? query.split(/\s+/).filter(Boolean) : [];

    const matched = snap.docs.map((d) => {
      const v = d.data();
      const title = String(v.title || '');
      const content = v.isLocked ? '' : String(v.content || '');
      const entryAuthor = String(v.author || '').toLowerCase();
      const tags = !v.isLocked && Array.isArray(v.tags) ? v.tags.map((t) => String(t).toLowerCase()) : [];
      const category = String(v.category || 'daily');
      const mood = v.mood || null;
      const createdAt = v.createdAt?.toDate?.()?.toISOString()?.slice(0, 10) || null;

      if (author && !entryAuthor.includes(author)) return null;
      if (tag && !tags.some((t) => t.includes(tag))) return null;

      let score = 0;
      let snippet = '';

      if (queryTokens.length > 0) {
        const lowerTitle = title.toLowerCase();
        const lowerContent = content.toLowerCase();

        if (lowerTitle.includes(query)) score += 10;
        if (lowerContent.includes(query)) {
          score += 5;
          const idx = lowerContent.indexOf(query);
          const start = Math.max(0, idx - 40);
          const end = Math.min(content.length, idx + query.length + 80);
          snippet = (start > 0 ? '...' : '') + content.slice(start, end).replace(/\n/g, ' ') + (end < content.length ? '...' : '');
        }
        if (tags.some((t) => t.includes(query))) score += 7;

        for (const tok of queryTokens) {
          if (lowerTitle.includes(tok)) score += 3;
          if (tags.some((t) => t.includes(tok))) score += 2;
          if (lowerContent.includes(tok)) score += 1;
        }

        if (score === 0) return null;
      } else {
        score = 1;
      }

      if (!snippet) {
        snippet = content.slice(0, 150).replace(/\n/g, ' ') + (content.length > 150 ? '...' : '');
      }

      return {
        id: d.id,
        title: title || 'Untitled',
        date: createdAt,
        author: v.author || '',
        category,
        mood,
        tags: v.isLocked ? [] : v.tags || [],
        wordCount: v.isLocked ? 0 : v.wordCount || content.split(/\s+/).filter(Boolean).length,
        snippet: v.isLocked ? '[Sealed]' : snippet,
        isLocked: !!v.isLocked,
        score,
      };
    }).filter(Boolean);

    matched.sort((a, b) => b.score - a.score);
    const results = matched.slice(0, limit);

    return JSON.stringify({
      entries: results,
      count: results.length,
      totalMatches: matched.length,
      note: 'To read the complete unabridged text of any entry, call read_journal_entry with its id.'
    });
}

async function exec_read_journal_entry(ctx, args) {
    const id = String(args.id || args.entry_id || args.entryId || '').trim();
    const title = String(args.title || '').trim();

    let doc = null;
    if (id) {
      if (!isSafeDocId(id)) return JSON.stringify({ error: 'Invalid journal entry id' });
      const docSnap = await ctx.db.collection('journal_entries').doc(id).get();
      if (docSnap.exists) {
        doc = docSnap;
      }
    }

    if (!doc && title) {
      const titleLower = title.toLowerCase();
      const snap = await ctx.db.collection('journal_entries').orderBy('createdAt', 'desc').limit(50).get();
      doc = snap.docs.find((d) => String(d.data().title || '').trim().toLowerCase() === titleLower)
         || snap.docs.find((d) => String(d.data().title || '').toLowerCase().includes(titleLower));
    }

    if (!doc) {
      return JSON.stringify({
        error: `Journal entry not found with ${id ? `id "${id}"` : ''}${id && title ? ' or ' : ''}${title ? `title "${title}"` : ''}. Use search_journal_entries to find the correct entry id.`
      });
    }

    const v = doc.data();
    if (v.isLocked && args.confirm !== true) {
      return JSON.stringify({ needs_confirmation: true, id: doc.id, title: v.title || 'Untitled',
        message: 'This entry is sealed. Ask the user whether to open it; only then re-call with confirm:true.' });
    }
    const content = String(v.content || '');
    return JSON.stringify({
      success: true,
      id: doc.id,
      title: v.title || 'Untitled',
      content: content,
      author: v.author || '',
      category: v.category || 'daily',
      mood: v.mood || null,
      tags: Array.isArray(v.tags) ? v.tags : [],
      createdAt: v.createdAt?.toDate?.()?.toISOString() || null,
      updatedAt: v.updatedAt?.toDate?.()?.toISOString() || null,
      wordCount: v.wordCount || content.split(/\s+/).filter(Boolean).length,
      isPinned: Boolean(v.isPinned),
      isLocked: Boolean(v.isLocked),
    });
}

async function exec_edit_journal_entry(ctx, args) {
  const id = String(args.id || args.entry_id || '').trim();
  const title = String(args.title || '').trim();
  if (!id && !title) return JSON.stringify({ error: 'Provide id or title' });
  if (id && !isSafeDocId(id)) return JSON.stringify({ error: 'Invalid journal entry id' });
  let ref = id ? ctx.db.collection('journal_entries').doc(id) : null;
  if (!ref) {
    const snap = await ctx.db.collection('journal_entries').limit(20).get();
    const qLower = title.toLowerCase();
    const matches = snap.docs.filter((d) => {
      const t = (d.data().title || '').trim().toLowerCase();
      return t.length > 0 && (t.includes(qLower) || qLower.includes(t));
    });
    if (matches.length === 0) return JSON.stringify({ error: `No journal entry found for "${title}"` });
    if (matches.length > 1) {
      const cands = matches.slice(0, 5).map((d) => ({ id: d.id, title: d.data().title || '' }));
      return JSON.stringify({ needs_confirmation: true, message: `Which entry? Re-call edit_journal_entry with one of these ids: ${cands.map((c) => c.title).join(', ')}.`, candidates: cands });
    }
    ref = matches[0].ref;
  }
  const snap = await ref.get();
  if (!snap.exists) return JSON.stringify({ error: `Journal entry ${id} not found` });
  const update = { updatedAt: ctx.admin.firestore.Timestamp.fromDate(new Date()) };
  if (args.new_title !== undefined) {
    const t = String(args.new_title).trim();
    if (!t) return JSON.stringify({ error: 'new_title must not be empty' });
    update.title = t;
  }
  if (args.content !== undefined) {
    const c = String(args.content).trim();
    if (!c) return JSON.stringify({ error: 'content must not be empty' });
    if (c.length > 5000) return JSON.stringify({ error: 'content too long (max 5000)' });
    update.content = c;
    update.wordCount = c.split(/\s+/).filter(Boolean).length;
  }
  if (args.category !== undefined) {
    const cat = String(args.category);
    if (!['daily','gratitude','memory','letter','dream','idea'].includes(cat)) {
      return JSON.stringify({ error: `Invalid category: ${cat}` });
    }
    update.category = cat;
  }
  if (args.tags !== undefined) {
    update.tags = Array.isArray(args.tags) ? args.tags.map(String).slice(0, 10) : [];
  }
  if (args.mood !== undefined) {
    const moodVal = String(args.mood).trim().toLowerCase();
    if (!['happy','calm','loved','excited','tired','sad','stressed','neutral'].includes(moodVal)) {
      return JSON.stringify({ error: `Invalid mood: ${moodVal}` });
    }
    update.mood = moodVal;
  }
  const finalTitle = update.title || snap.data()?.title || '';
  const finalContent = update.content || snap.data()?.content || '';
  update.searchKey = `${finalTitle.toLowerCase()} ${finalContent.toLowerCase().slice(0, 500)}`;
  await ref.update(update);
  return JSON.stringify({ success: true, id: ref.id, title: finalTitle });
}

async function exec_delete_journal_entry(ctx, args) {
  const id = String(args.id || '').trim();
  const title = String(args.title || '').trim();
  if (!id && !title) return JSON.stringify({ error: 'Provide id or title' });
  if (id && !isSafeDocId(id)) return JSON.stringify({ error: 'Invalid journal entry id' });
  let ref = id ? ctx.db.collection('journal_entries').doc(id) : null;
  if (!ref) {
    const snap = await ctx.db.collection('journal_entries').limit(20).get();
    const qLower = title.toLowerCase();
    const matches = snap.docs.filter((d) => {
      const t = (d.data().title || '').trim().toLowerCase();
      return t.length > 0 && (t.includes(qLower) || qLower.includes(t));
    });
    if (matches.length === 0) return JSON.stringify({ error: `No journal entry found for "${title}"` });
    if (matches.length > 1) {
      const cands = matches.slice(0, 5).map((d) => ({ id: d.id, title: d.data().title || '' }));
      return JSON.stringify({ needs_confirmation: true, message: `Which entry? Re-call delete_journal_entry with one of these ids: ${cands.map((c) => c.title).join(', ')}.`, candidates: cands });
    }
    ref = matches[0].ref;
  }
  const snap = await ref.get();
  if (!snap.exists) return JSON.stringify({ error: `Journal entry ${id} not found` });
  const entryTitle = snap.data()?.title || '';
  if (!args.confirm) {
    return JSON.stringify({ needs_confirmation: true, message: `Delete the journal entry "${entryTitle}"? Re-call delete_journal_entry with confirm:true to proceed.`, id: ref.id, title: entryTitle });
  }
  const en = snap.data() || {};
  await ref.delete();
  return JSON.stringify({ success: true, id: ref.id, title: entryTitle, deleted: {
    title: en.title || entryTitle,
    content: en.content || '',
    category: en.category || 'daily',
    mood: en.mood || null,
    tags: en.tags || [],
  } });
}

module.exports = {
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
};
