import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

function walk(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, exts, out);
    else if (exts.some((e) => name.endsWith(e))) out.push(full);
  }
  return out;
}

function checkFirebaseHosting() {
  const cfg = JSON.parse(readFileSync('firebase.json', 'utf8'));
  const hosting = cfg.hosting;
  assert.equal(hosting.public, 'react/dist', 'firebase.json hosting.public must be "react/dist"');
  const headers = hosting.headers ?? [];
  const hasCache = (source, pred) =>
    headers.some((h) => h.source === source && (h.headers ?? []).some((kv) => kv.key === 'Cache-Control' && pred(kv.value)));
  assert.ok(hasCache('/assets/**', (v) => v.includes('immutable') && /max-age=\d+/.test(v)), '/assets/** must be immutable');
  for (const src of ['/', '/index.html', '/sw.js', '/firebase-messaging-sw.js', '/version.json', '/manifest{,_screen}.json']) {
    assert.ok(hasCache(src, (v) => v.includes('no-cache')), `${src} must have Cache-Control: no-cache`);
  }
  console.log('[hosting] OK: firebase.json points to react/dist with proper cache rules.');
}

/** `functions/common.js` APP_VERSION ('X.Y.Z+N') must carry the app version. */
export function functionsVersionMatches(commonJs, ver) {
  const appVersion = /APP_VERSION\s*=\s*['"]([^'"]+)['"]/.exec(commonJs)?.[1];
  return appVersion?.split('+')[0] === ver;
}

/** Blank out // and block comments (same length, newlines kept) so indexes still align. */
export function blankComments(src) {
  let out = '';
  let state = 'code';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const n = src[i + 1] ?? '';
    if (state === 'code') {
      if (c === '/' && n === '/') { out += '  '; i++; state = 'line'; }
      else if (c === '/' && n === '*') { out += '  '; i++; state = 'block'; }
      else if (c === "'") { out += c; state = 'single'; }
      else if (c === '"') { out += c; state = 'double'; }
      else if (c === '`') { out += c; state = 'template'; }
      else out += c;
    } else if (state === 'line') {
      out += c === '\n' ? '\n' : ' ';
      if (c === '\n') state = 'code';
    } else if (state === 'block') {
      if (c === '*' && n === '/') { out += '  '; i++; state = 'code'; }
      else out += c === '\n' ? '\n' : ' ';
    } else {
      out += c;
      if (c === '\\') { out += n; i++; }
      else if ((state === 'single' && c === "'") || (state === 'double' && c === '"') || (state === 'template' && c === '`')) state = 'code';
      else if (c === '\n' && state !== 'template') state = 'code';
    }
  }
  return out;
}

/**
 * Blank the CONTENT of string/template literals (same length, delimiters kept)
 * so a scanner that looks for call syntax (`fetch(`, `<img`, `getDocs(`)
 * never matches inside a string, and a real call hidden in a string can't
 * false-negative. Comment-aware: runs on the already comment-blanked source.
 * Template `${...}` interpolations stay live (they contain real code).
 *
 * Frame-stack lexer: code / single / double / template, with `${` pushing a
 * code frame that carries its own brace depth. An object literal inside an
 * interpolation (`${f({a:1})}`) or a nested template inside an object arg
 * (`${f({p: `${q}`})}`) must not close the interpolation early — the previous
 * single-level state machine desynced on exactly those, silently treating
 * real code after the interpolation as string text (D1).
 *
 * Known blind spots (D7, accepted): no regex-literal or JSX-text awareness —
 * `/a"b/` or a JSX-text apostrophe (`don't`) can desync the quote tracking,
 * and `/}/` inside an interpolation can pop a frame early. Whole-repo
 * differential shows zero impact today (4/4 real fetch sites visible); a
 * future desync fails the fetch scan open (missed detection), never closed.
 */
export function blankStringContents(src) {
  let out = '';
  // Frames: {kind:'code'|'single'|'double'|'template', depth?:number}
  const stack = [{ kind: 'code', depth: 0 }];
  const top = () => stack[stack.length - 1];
  const blankEscape = (i) => {
    // Backslash + next char (already consumed): blank both, keep newlines.
    out += ' ';
    if (i + 1 < src.length) { out += src[i + 1] === '\n' ? '\n' : ' '; return i + 1; }
    return i;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    const n = src[i + 1] ?? '';
    const t = top();
    if (t.kind === 'code') {
      if (c === "'") { out += c; stack.push({ kind: 'single' }); }
      else if (c === '"') { out += c; stack.push({ kind: 'double' }); }
      else if (c === '`') { out += c; stack.push({ kind: 'template' }); }
      else if (c === '{') { out += c; t.depth += 1; }
      else if (c === '}') {
        out += c;
        if (t.depth > 0) t.depth -= 1;
        else if (stack.length > 1) stack.pop(); // closes the ${ that pushed this frame
      }
      else out += c;
    } else if (t.kind === 'single' || t.kind === 'double') {
      const close = t.kind === 'single' ? "'" : '"';
      if (c === '\\') i = blankEscape(i);
      else if (c === close) { out += c; stack.pop(); }
      else if (c === '\n') { out += c; stack.pop(); }
      else out += ' ';
    } else {
      // template text
      if (c === '\\') i = blankEscape(i);
      else if (c === '`') { out += c; stack.pop(); }
      else if (c === '$' && n === '{') { out += '${'; i++; stack.push({ kind: 'code', depth: 0 }); }
      else out += c === '\n' ? '\n' : ' ';
    }
  }
  return out;
}

function firestoreLimitNames(cleanSrc) {
  const names = new Set(['limit', 'limitToLast']);
  const addFromList = (list) => {
    for (const part of list.split(',')) {
      const bits = part.trim().split(/\s+as\s+/);
      const orig = bits[0].trim();
      if (orig === 'limit' || orig === 'limitToLast') names.add(bits[1]?.trim() || orig);
    }
  };
  for (const m of cleanSrc.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]firebase\/firestore['"]/g)) addFromList(m[1]);
  for (const m of cleanSrc.matchAll(/\{([^}]*)\}\s*=\s*(?:await\s+)?import\(\s*['"]firebase\/firestore['"]\s*\)/g)) addFromList(m[1]);
  return names;
}

function hasLimitCall(windowSrc, names) {
  const re = new RegExp(`\\b(?:${[...names].join('|')})\\s*\\(`);
  return re.test(windowSrc);
}

/** A live collection stream must call limit(), an aliased import of it, or limitToLast() (in code, not comments). */
export function hasStreamLimit(src) {
  const clean = blankComments(src);
  return hasLimitCall(clean, firestoreLimitNames(clean));
}

/**
 * All function/method headers in `cleanSrc` before `upto`, each with its
 * body span (brace-matched). Grammar covers: `function` declarations,
 * parenthesised arrows `(...) => {` (incl. `= async (...) => {` and
 * callback `(x) => {}`), paren-less arrows `x => {}` / `async x => {}`,
 * and line-anchored methods with modifiers (`static`/`public`/`async`/
 * `get`/`set`) — `  static name(...): T {`. Return annotations between
 * `)`/`=>` and `{` are allowed. Dedupe by body brace (earliest header wins).
 */
function fnCandidates(cleanSrc, upto) {
  // Method arm deliberately omits the trailing `{`: depth-2 defaults
  // (`m(q = query(collection(...)))`) fall through to the forward-balance
  // rescue below, which requires `{` after the balanced `)`. The arm
  // pattern is a simple `name(` prefix only — paren balance happens in
  // code, never in the regex (nested patterns backtrack catastrophically).
  const fnRe =
    /(?:function\s+[A-Za-z_$][\w$]*\s*(?:<[^>]*>)?\s*\([^)]*\)|=>|=\s*(?:async\s+)?\((?:[^()]|\([^()]*\))*\)(?:\s*:\s*[\w$<>[\]., ]+?)?\s*=>\s*\{|^[ \t]*(?:(?:public|private|protected|static|async|get|set)\s+)*(?!(?:if|for|while|switch|catch)\b)[A-Za-z_$][\w$]*\s*\(|\(\s*async\s*\(\s*\)\s*=>\s*\{|[ \t;{](?:async\s+)?[A-Za-z_$][\w$]*\s*=>)/gm;
  const out = [];
  for (const m of cleanSrc.slice(0, upto).matchAll(fnRe)) {
    let braceIdx;
    if (m[0].endsWith('{')) {
      braceIdx = m.index + m[0].length - 1;
    } else if (m[0].endsWith('=>')) {
      // Bare arrow: headerStart is the match start (paren-less `x =>` or
      // the `=>` of `(...) =>` whose headerStart was already extended by
      // the `= (...)` arm when present). Only extend back when a `)`
      // directly precedes `=>` (modulo `: Type`); never cross `;`/`{}`.
      let headerStart = m.index;
      {
        let k = m.index - 1;
        while (k >= 0 && /\s/.test(cleanSrc[k])) k--;
        if (cleanSrc[k] === ')') {
          let depth = 0;
          for (; k >= 0; k--) {
            if (cleanSrc[k] === ';' || cleanSrc[k] === '{' || cleanSrc[k] === '}') break;
            if (cleanSrc[k] === ')') depth++;
            else if (cleanSrc[k] === '(') {
              depth--;
              if (depth === 0) {
                headerStart = k;
                break;
              }
            }
          }
        }
      }
      const afterStart = m.index + m[0].length;
      const bo = cleanSrc.indexOf('{', afterStart);
      let semi = -1;
      let pd = 0;
      for (let k = afterStart; k < cleanSrc.length; k++) {
        if (cleanSrc[k] === '(') pd++;
        else if (cleanSrc[k] === ')') pd--;
        else if (cleanSrc[k] === ';' && pd === 0) {
          semi = k;
          break;
        }
      }
      if (bo >= 0 && (semi < 0 || bo < semi) && /^\s*(?::\s*[\w$<>[\]., |&]*)?\s*$/.test(cleanSrc.slice(afterStart, bo))) {
        braceIdx = bo;
        m.index = headerStart;
      } else {
        out.push({ headerStart, braceIdx: afterStart, bodyEnd: semi >= 0 ? semi : cleanSrc.length, exprBody: true });
        continue;
      }
    } else {
      // Header spans to its closing `)` — balance parens forward (defaults
      // like `q = query(collection(db, 'x'))` nest), then allow only
      // whitespace / `: ReturnType` before the body `{`.
      const openParen = cleanSrc.indexOf('(', m.index);
      if (openParen < 0) continue;
      let d = 0;
      let k;
      for (k = openParen; k < cleanSrc.length; k++) {
        if (cleanSrc[k] === '(') d++;
        else if (cleanSrc[k] === ')') {
          d--;
          if (d === 0) break;
        }
      }
      if (d !== 0) continue;
      const afterParen = cleanSrc.slice(k + 1, k + 201);
      const braceOff = afterParen.indexOf('{');
      if (braceOff < 0) continue;
      if (!/^\s*(?::\s*[\w$<>[\]., |&]*)?\s*$/.test(afterParen.slice(0, braceOff))) continue;
      braceIdx = k + 1 + braceOff;
    }
    if (braceIdx < 0 || braceIdx >= upto) continue;
    let depth = 0;
    let bodyEnd = cleanSrc.length;
    for (let k = braceIdx; k < cleanSrc.length; k++) {
      if (cleanSrc[k] === '{') depth++;
      else if (cleanSrc[k] === '}') {
        depth--;
        if (depth === 0) {
          bodyEnd = k;
          break;
        }
      }
    }
    out.push({ headerStart: m.index, braceIdx, bodyEnd });
  }
  const byBrace = new Map();
  for (const c of out) {
    const prev = byBrace.get(c.braceIdx);
    if (!prev || c.headerStart < prev.headerStart) byBrace.set(c.braceIdx, c);
  }
  return [...byBrace.values()];
}

/** True when `pos` lies inside `cand`'s header (headerStart .. body brace). */
function inHeader(cand, pos) {
  return pos >= cand.headerStart && pos < cand.braceIdx;
}

/** True when `pos` lies inside `cand`'s body span. */
function bodyOpenAt(cand, pos) {
  return pos >= cand.braceIdx && pos < cand.bodyEnd;
}

/** Candidates whose body contains `pos`, deepest brace last. */
function containingCandidates(cands, pos) {
  return cands.filter((c) => bodyOpenAt(c, pos)).sort((a, b) => a.braceIdx - b.braceIdx);
}

/** Innermost enclosing candidate at `idx` (deepest open brace), or null at top level. */
function enclosingCandidate(cands, idx) {
  const inner = containingCandidates(cands, idx);
  return inner.length ? inner[inner.length - 1] : null;
}

/**
 * True when `pos` is inside a candidate body that is NOT the enclosing
 * candidate or one of its ancestors. Ancestor = body contains the
 * enclosing body's brace. At top level (enc null), any body excludes.
 */
function insideOtherBody(cands, pos, enc) {
  for (const c of cands) {
    if (enc !== null && c.braceIdx === enc.braceIdx) continue;
    if (!bodyOpenAt(c, pos)) continue;
    if (enc !== null && bodyOpenAt(c, enc.braceIdx)) continue; // ancestor
    return true;
  }
  return false;
}

/** True when the expression at `idx` is a getDocs(query(...limit...)) one-off read. */
export function getDocsCallIsBounded(cleanSrc, idx, limitNames) {
  let i = cleanSrc.indexOf('(', idx);
  if (i < 0) return false;
  i++;
  let depth = 1;
  let end = i;
  for (; end < cleanSrc.length; end++) {
    const c = cleanSrc[end];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) break;
    }
  }
  const arg = cleanSrc.slice(i, end);
  // A doc() reference is a single-document read: bounded by definition.
  if (/^\s*(?:[\w$]+\.)*doc\s*\(/.test(arg)) return true;
  // A limited collectionGroup read is bounded when the query carries an
  // explicit limit(); the collectionGroup( check above still requires a
  // // ci:collection-group waiver so the choice stays visible in review.
  const isCollGroup = /\bcollectionGroup\s*\(/.test(arg);
  if (hasLimitCall(arg, limitNames)) return true;
  // startAfter alone reads the whole tail — only bounded alongside limit().
  // A `where(...,'in',ids)` query needs an explicit .slice(0, N) cap, as the
  // onSnapshot guard requires: the id list itself can grow unbounded.
  const hasInSlice = /\bwhere\s*\(\s*(?:[\w$.]+\s*(?:\([^)]*\))?\s*,\s*)?['"]in['"]/.test(arg) && /\.slice\s*\(\s*0\s*,/.test(arg);
  if (hasInSlice) return true;
  // Chunked id var: `const chunk = ids.slice(i, i + 10)` then `where(..,'in',chunk)`
  // in the same enclosing block (academyService.getQuestionsByIds), and not
  // inside a different (closed or sibling) function.
  const cands = fnCandidates(cleanSrc, idx);
  const enc = enclosingCandidate(cands, idx);
  // Scan from file top: ancestor/top-level defs vouch, closed-sibling
  // bodies/headers are excluded by the gates below.
  const winStart = 0;
  if (/\bwhere\s*\(\s*(?:[\w$.]+\s*(?:\([^)]*\))?\s*,\s*)?['"]in['"]/.test(arg)) {
    const chunkVar = arg.match(/['"]in['"]\s*,\s*([A-Za-z_$][\w$]*)/)?.[1];
    if (chunkVar) {
      const win = cleanSrc.slice(winStart, idx);
      const chunkRe = new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+${chunkVar}\\b[^;]*\\.slice\\s*\\(`, 'g');
      for (const cm of win.matchAll(chunkRe)) {
        const abs = winStart + cm.index;
        if (enc !== null && inHeader(enc, abs)) continue;
        if (cands.some((c) => c.braceIdx !== enc?.braceIdx && inHeader(c, abs))) continue;
        if (insideOtherBody(cands, abs, enc)) continue;
        return true;
      }
    }
  }
  // Indirect single-identifier query (getDocs(q)) — resolve ONLY the latest
  // definition before the call; an earlier bounded definition must not vouch
  // for a reassigned unbounded one.
  const ident = arg.trim().match(/^[A-Za-z_$][\w$]*$/);
  if (!ident) return false;
  const name = ident[0];
  // Latest assignment (decl or plain) before the call wins, scoped to the
  // enclosing function: an earlier bounded definition must not vouch for a
  // reassigned unbounded one, and a definition in another function must not
  // vouch at all.
  // Search from the outermost ancestor header so nested calls see outer
  // defs. A DECLARATION counts only outside other functions' bodies/headers;
  // a plain REASSIGNMENT inside a nested body still updates latest-wins
  // (closure write), so it counts wherever it appears before the call.
  const re = new RegExp(`(?<![\\w$.])((?:const|let|var)\\s+)?${name}\\b\\s*=(?![=>])[^;]{0,2000}`, 'g');
  let latest = null;
  for (const m of cleanSrc.slice(winStart, idx).matchAll(re)) {
    const abs = winStart + m.index;
    const isDecl = m[1] !== undefined;
    // An assign to `name` in enc's own header shadows outer defs: it becomes
    // latest (unbounded unless it has its own limit — still never vouches,
    // matching the pinned top-level default-param rule).
    if (enc !== null && inHeader(enc, abs)) {
      latest = m;
      continue;
    }
    // Header exclusion applies to plain assigns too (a sibling default must
    // not count as a reassignment); body exclusion applies to declarations.
    // Plain reassignments in nested bodies still count (closure writes).
    // Ancestor bodies are in scope (insideOtherBody allows them); a decl at
    // true top level (inside no body) counts too. A match before winStart's
    // own header span is never inside another candidate's header.
    if (cands.some((c) => c.braceIdx !== enc?.braceIdx && c.headerStart >= winStart && inHeader(c, abs))) continue;
    if (isDecl && insideOtherBody(cands, abs, enc)) continue;
    latest = m;
  }
  if (!latest) return false;
  const def = latest[0];
  // A latest that is the ENCLOSING function's own default param never
  // vouches (pinned rule), even though it carries a limit(): header spans
  // include expr-body arrow headers whose braceIdx is the `=>` position.
  // Other headers already excluded their matches above.
  if (enc !== null && inHeader(enc, winStart + latest.index)) return false;
  if (/\bcollectionGroup\s*\(/.test(def)) return false;
  if (hasLimitCall(def, limitNames)) return true;
  if (/\bwhere\s*\(\s*(?:[\w$.]+\s*(?:\([^)]*\))?\s*,\s*)?['"]in['"]/.test(def) && /\.slice\s*\(\s*0\s*,/.test(def)) return true;
  // Chunked id vars: `const chunk = ids.slice(i, i + 10)` then `where(..,'in',chunk)`.
  if (/\bwhere\s*\(\s*(?:[\w$.]+\s*(?:\([^)]*\))?\s*,\s*)?['"]in['"]/.test(def)) {
    const chunkVar = def.match(/['"]in['"]\s*,\s*([A-Za-z_$][\w$]*)/)?.[1];
    if (chunkVar) {
      const win = cleanSrc.slice(winStart, winStart + latest.index);
      const chunkRe = new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+${chunkVar}\\b[^;]*\\.slice\\s*\\(`, 'g');
      for (const cm of win.matchAll(chunkRe)) {
        const abs = winStart + cm.index;
        if (enc !== null && inHeader(enc, abs)) continue;
        if (cands.some((c) => c.braceIdx !== enc?.braceIdx && inHeader(c, abs))) continue;
        if (insideOtherBody(cands, abs, enc)) continue;
        return true;
      }
    }
  }
  // startAfter counts only alongside limit (already checked above).
  return false;
}

/** Pin the stream files this guard actually covers, so the count in the OK line stays honest when a file drops out of scope. */
export function streamGuardCoveredFiles(files) {
  return files.filter((f) => blankComments(f.content).includes('onSnapshot(')).map((f) => f.path);
}

/** Every one-off getDocs() must be bounded by limit() (startAfter alone reads the whole tail; 'in' needs a slice cap), matching the onSnapshot guard. */
export function findUnboundedGetDocs(src) {
  const clean = blankComments(src);
  const names = firestoreLimitNames(clean);
  const violations = [];
  for (const m of clean.matchAll(/\bgetDocs\s*\(/g)) {
    let i = clean.indexOf('(', m.index);
    if (i < 0) continue;
    i++;
    let depth = 1;
    let end = i;
    for (; end < clean.length; end++) {
      const c = clean[end];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    const arg = clean.slice(i, end);
    // A waiver only counts on the call line or the line directly above it:
    // an old comment must not vouch for an unrelated call added later.
    if (waivedNearLine(src, lineOfIndex(clean, m.index), 'ci:unbounded-getdocs', 1)) continue;
    // Indirect reads (getDocs(q), getDocs(mod.query(...))): resolve via
    // getDocsCallIsBounded, which also accepts identifier definitions.
    // A bare collection (getDocs(collection(...))) without query() is
    // unbounded by construction.
    const isRefOnly = /^\s*(?:[\w$]+\.)*(?:collection|collectionGroup)\s*\(/.test(arg) && !/\bquery\s*\(/.test(arg);
    if (isRefOnly) {
      violations.push(lineOfIndex(clean, m.index) + 1);
      continue;
    }
    if (!getDocsCallIsBounded(clean, m.index, names)) {
      violations.push(lineOfIndex(clean, m.index) + 1);
    }
  }
  return violations;
}

/**
 * Every live onSnapshot() stream must be bounded, including files that
 * receive their query via injection (no collection() call in the same file).
 * An injected dep (`deps.datedPage2Query(cursor)`) resolves one hop: the
 * caller's construction site must build the query with limit().
 */
export function findUnboundedStreamsInFiles(files) {
  // files: [{ path, content }] with content still carrying comments (waivers
  // live in comments). Tests pass inline fixtures; the repo scan passes every
  // react/src .ts/.tsx file so injected queries resolve across files.
  const violations = [];
  const allFiles = files.map((f) => ({ path: f.path, clean: blankComments(f.content), src: f.content }));
  const defSlice = (clean, name, beforeIdx = Infinity) => {
    const re = new RegExp(`(?:function\\s+${name}\\b|(?:const|let|var)\\s+${name}\\b|\\b${name}\\s*=|\\b${name}\\s*\\([^)]*\\)\\s*\\{)`, 'g');
    let chosen = null;
    for (const m of clean.matchAll(re)) {
      if (m.index <= beforeIdx) chosen = m;
      else break;
    }
    if (!chosen) return '';
    let depth = 0;
    let sawBrace = false;
    let end = chosen.index;
    for (let i = chosen.index; i < clean.length; i++) {
      const c = clean[i];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === '{') {
        if (!sawBrace && depth === 0) { sawBrace = true; depth = 1; } else depth++;
      } else if (c === '}') {
        if (sawBrace && depth === 1) { end = i + 1; break; }
        depth--;
      } else if (c === ';' && depth === 0 && !sawBrace) { end = i + 1; break; }
      end = i + 1;
    }
    return clean.slice(chosen.index, end);
  };
  const isDocBounded = (expr, clean, names) => {
    const def = defSlice(clean, expr, Infinity);
    if (/\bdoc\s*\(/.test(def) && !/\bcollection(?:Group)?\s*\(/.test(def)) return true;
    return hasLimitCall(def, names);
  };
  const injectedQueryBounded = (depName) => {
    // One hop: find `<depName>:` or `<depName>,` passed into a deps object in
    // any scanned file; the definition in that file must call limit().
    for (const cand of allFiles) {
      const names = firestoreLimitNames(cand.clean);
      const re = new RegExp(`\\b${depName}\\s*[,}]`);
      const hit = cand.clean.match(re);
      if (!hit) continue;
      if (isDocBounded(depName, cand.clean, names)) return true;
      const d = defSlice(cand.clean, depName, Infinity);
      if (hasLimitCall(d, names)) return true;
    }
    return false;
  };
  for (const f of allFiles) {
    const { clean, src, path } = f;
    if (!clean.includes('onSnapshot(')) continue;
    const names = firestoreLimitNames(clean);
    const firstArgOf = (callIdx) => {
      let i = clean.indexOf('(', callIdx);
      if (i < 0) return '';
      const start = i + 1;
      i++;
      let depth = 0;
      for (; i < clean.length; i++) {
        const c = clean[i];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth--; }
        else if (c === ',' && depth === 0) break;
      }
      return clean.slice(start, i).trim();
    };
    for (const m of clean.matchAll(/onSnapshot\s*\(/g)) {
      const lineIdx = lineOfIndex(src, m.index);
      if (waivedNearLine(src, lineIdx, 'ci:unbounded-stream', 1)) continue;
      const argExpr = firstArgOf(m.index);
      let ok = hasLimitCall(argExpr, names) || /^(?:[\w$]+\.)*doc\s*\(/.test(argExpr);
      if (!ok) {
        const arg = argExpr;
        if (/^[A-Za-z_$][\w$]*$/.test(arg)) {
          const def = defSlice(clean, arg, m.index);
          if (/\bdoc\s*\(/.test(def) && !/\bcollection(?:Group)?\s*\(/.test(def)) ok = true;
          else if (hasLimitCall(def, names)) ok = true;
          else if (/\bwhere\s*\(\s*(?:[\w$.]+\s*(?:\([^)]*\))?\s*,\s*)?['"]in['"]/.test(def) && /\.slice\s*\(\s*0\s*,/.test(def)) ok = true;
          else {
            const callee = def.match(/=\s*(?:[\w$.]+\s*\.\s*)?([A-Za-z_$][\w$]*)\s*\(/);
            if (callee && !/^(query|collection|collectionGroup)$/.test(callee[1])) {
              const inner = defSlice(clean, callee[1], m.index);
              if ((/\bdoc\s*\(/.test(inner) && !/\bcollection(?:Group)?\s*\(/.test(inner)) || hasLimitCall(inner, names)) ok = true;
            }
          }
        } else if (/^[A-Za-z_$][\w$]*\s*\(/.test(arg) && !/^(query|collection|collectionGroup|doc)\s*\(/.test(arg)) {
          const fn = arg.match(/^([A-Za-z_$][\w$]*)/)[1];
          const def = defSlice(clean, fn, m.index);
          if ((/\bdoc\s*\(/.test(def) && !/\bcollection(?:Group)?\s*\(/.test(def)) || hasLimitCall(def, names)) ok = true;
        } else if (/^(?:this|[A-Za-z_$][\w$]*)\.[A-Za-z_$][\w$]*\s*\(/.test(arg)) {
          const callee = arg.match(/\.([A-Za-z_$][\w$]*)\s*\(/)?.[1];
          if (callee) {
            const def = defSlice(clean, callee, m.index);
            if ((/\bdoc\s*\(/.test(def) && !/\bcollection(?:Group)?\s*\(/.test(def)) || hasLimitCall(def, names)) ok = true;
            else if (injectedQueryBounded(callee)) ok = true;
          }
        }
        // Injected dep call: `deps.datedPage2Query(cursor)` — no local def;
        // the construction site in the caller file must be bounded.
        if (!ok) {
          const dep = argExpr.match(/\.([A-Za-z_$][\w$]*)\s*\(/)?.[1];
          if (dep && injectedQueryBounded(dep)) ok = true;
        }
      }
      if (!ok) violations.push(`${path}:${lineIdx + 1}: live collection onSnapshot() without limit() nearby`);
    }
  }
  return violations;
}

function waivedNearLine(content, lineIdx, token, before = 3, after = 0) {
  const lines = content.split(/\r?\n/);
  for (let i = Math.max(0, lineIdx - before); i <= Math.min(lines.length - 1, lineIdx + after); i++) {
    if (lines[i].includes(token)) return true;
  }
  return false;
}

function lineOfIndex(src, idx) {
  return src.slice(0, idx).split('\n').length - 1;
}

function checkReleaseSync() {
  const pkg = JSON.parse(readFileSync('react/package.json', 'utf8'));
  const ver = String(pkg.version ?? '').trim();
  assert.match(ver, /^\d+\.\d+\.\d+$/, `react/package.json version "${ver}" must be X.Y.Z`);
  const changelog = readFileSync('CHANGELOG.md', 'utf8');
  const firstEntry = /^## \[([^\]]+)\]/m.exec(changelog)?.[1];
  assert.equal(firstEntry, ver, `CHANGELOG.md newest entry [${firstEntry}] != react/package.json (${ver})`);
  const readme = readFileSync('README.md', 'utf8');
  assert.ok(readme.includes(`v${ver}`), `README.md must mention v${ver}`);
  assert.ok(
    functionsVersionMatches(readFileSync('functions/common.js', 'utf8'), ver),
    `functions/common.js APP_VERSION must start with ${ver}`,
  );
  console.log(`[release] OK: react/package.json, CHANGELOG.md, README.md, and functions/common.js synced at v${ver}.`);
}

function checkDemoPrivacy() {
  let tracked = '';
  let gitOk = true;
  let gitTimedOut = false;
  try {
    tracked = execFileSync('git', ['ls-files', 'assets/env.txt'], { encoding: 'utf8', timeout: 30_000 }).trim();
  } catch (e) {
    // A timeout is a hung git, not "no git": fail loudly instead of
    // silently skipping the env.txt-tracked assert (vacuous pass).
    if (e && e.code === 'ETIMEDOUT') gitTimedOut = true;
    else gitOk = false; // outside a git checkout; the assert below only runs when git answered
  }
  assert.ok(!gitTimedOut, 'git ls-files timed out after 30s (hung git?) — privacy check cannot pass vacuously');
  if (gitOk) {
    assert.equal(tracked, '', 'assets/env.txt must never be git-tracked');
  }
  const forbidden = /(?:CLAIR|KHENT|BREYAN|OCTAGRAM)_(?:PASSCODE|PASSWORD|EMAIL)/;
  const scanFiles = [
    ...walk('react/src', ['.ts', '.tsx', '.css']),
    'react/vite.config.ts',
    'react/package.json',
    ...(existsSync('react/index.html') ? ['react/index.html'] : []),
  ];
  for (const file of scanFiles) {
    const src = readFileSync(file, 'utf8');
    assert.ok(!forbidden.test(src), `${file}: forbidden secret identifier detected`);
  }
  console.log('[privacy] OK: no tracked env.txt or credential literals in React app.');
}

function checkNoAds() {
  const banned = ['googlesyndication', 'doubleclick', 'admob', 'unityads', 'applovin', 'ironsource'];
  const files = [
    ...walk('react/src', ['.ts', '.tsx', '.css']),
    'react/package.json',
    ...(existsSync('react/index.html') ? ['react/index.html'] : []),
  ];
  for (const f of files) {
    const lower = readFileSync(f, 'utf8').toLowerCase();
    for (const b of banned) {
      assert.ok(!lower.includes(b), `${f}: banned ad dependency/domain "${b}"`);
    }
  }
  console.log(`[no-ads] OK: ${files.length} files clean.`);
}

function checkFirestoreCollectionsAndLimits() {
  const rules = readFileSync('firestore.rules', 'utf8');
  const ruleCollections = new Set(
    [...rules.matchAll(/match \/([^/{\s]+)/g)].map((m) => m[1]),
  );
  const srcFiles = walk('react/src', ['.ts', '.tsx']);
  let collRefs = 0;
  let streamFiles = 0;

  for (const file of srcFiles) {
    const src = readFileSync(file, 'utf8');
    const constStrings = new Map();
    for (const m of src.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*['"`]([^'"`${}]+)['"`]/g)) {
      constStrings.set(m[1], m[2]);
    }
    for (const m of src.matchAll(/(?:collection|doc)\(\s*db\s*,\s*['"`]([^'"`${}]+)['"`]/g)) {
      collRefs++;
      assert.ok(ruleCollections.has(m[1]), `${file}: collection "${m[1]}" missing from firestore.rules`);
    }
    for (const m of src.matchAll(/(?:collection|doc)\(\s*db\s*,\s*([A-Za-z_$][\w$]*)\s*[,)]/g)) {
      const name = constStrings.get(m[1]);
      if (name == null) continue;
      collRefs++;
      assert.ok(ruleCollections.has(name), `${file}: collection "${name}" (via ${m[1]}) missing from firestore.rules`);
    }
    // Blind spots the same-file const pass above cannot resolve, closed here:
    // (1) destructured `fs.*` calls — `fs.collection(db, 'x')` never matches the
    // bare-name regexes; (2) a plain identifier with no same-file const string
    // (e.g. `collection(db, name)` in a chunked-delete helper) — such a call
    // must carry an explicit waiver until same-file resolution covers it.
    for (const m of src.matchAll(/\bfs\.collection\(\s*db\s*,\s*['"`]([^'"`${}]+)['"`]/g)) {
      collRefs++;
      assert.ok(ruleCollections.has(m[1]), `${file}: collection "${m[1]}" (via fs.collection) missing from firestore.rules`);
    }
    for (const m of src.matchAll(/\bfs\.collection\(\s*db\s*,\s*([A-Za-z_$][\w$]*)\s*[,)]/g)) {
      const name = constStrings.get(m[1]);
      if (name == null) continue;
      collRefs++;
      assert.ok(ruleCollections.has(name), `${file}: collection "${name}" (via fs.collection) missing from firestore.rules`);
    }
    for (const m of src.matchAll(/\bfs\.doc\(\s*db\s*,\s*['"`]([^'"`${}]+)['"`]/g)) {
      collRefs++;
      assert.ok(ruleCollections.has(m[1]), `${file}: collection "${m[1]}" (via fs.doc) missing from firestore.rules`);
    }
    for (const m of src.matchAll(/\bfs\.doc\(\s*db\s*,\s*([A-Za-z_$][\w$]*)\s*[,)]/g)) {
      const name = constStrings.get(m[1]);
      if (name == null) continue;
      collRefs++;
      assert.ok(ruleCollections.has(name), `${file}: collection "${name}" (via fs.doc) missing from firestore.rules`);
    }
    for (const m of src.matchAll(/\b(?:collection|doc)\(\s*db\s*,\s*([A-Za-z_$][\w$]*)\s*[,)]/g)) {
      if (constStrings.has(m[1])) continue;
      const lineIdx = lineOfIndex(src, m.index);
      assert.ok(
        waivedNearLine(src, lineIdx, 'ci:dynamic-collection', 4),
        `${file}:${lineIdx + 1}: ${m[0].split('(')[0]}(db, ${m[1]}) with no same-file collection-name const — add // ci:dynamic-collection <name> or a const string`,
      );
      collRefs++;
    }
    // Same dynamic-name blind spot through the destructured fs.* module.
    for (const m of src.matchAll(/\bfs\.(?:collection|doc)\(\s*db\s*,\s*([A-Za-z_$][\w$]*)\s*[,)]/g)) {
      if (constStrings.has(m[1])) continue;
      const lineIdx = lineOfIndex(src, m.index);
      assert.ok(
        waivedNearLine(src, lineIdx, 'ci:dynamic-collection', 4),
        `${file}:${lineIdx + 1}: fs.${m[0].split('.')[1].split('(')[0]}(db, ${m[1]}) with no same-file collection-name const — add // ci:dynamic-collection <name> or a const string`,
      );
      collRefs++;
    }
    const clean = blankComments(src);
    const names = firestoreLimitNames(clean);
    // One-off reads and collectionGroup are banned/gated for EVERY file, not
    // only files that also stream: a reader-only service (no onSnapshot) is
    // exactly where a whole-collection getDocs would otherwise ship green.
    // Why collectionGroup is referenced by the getDocs guard below: a
    // collectionGroup read has no single-collection limit() equivalent in
    // scope, so it must never pass the bounded check (0 uses today).
    for (const m of clean.matchAll(/collectionGroup\s*\(/g)) {
      const lineIdx = lineOfIndex(src, m.index);
      if (!waivedNearLine(src, lineIdx, 'ci:collection-group', 1)) {
        assert.fail(`${file}:${lineIdx + 1}: collectionGroup() is banned (fails closed — add // ci:collection-group with an explicit limit() in the same query only if a cross-collection read is ever truly needed).`);
      }
    }
    for (const m of clean.matchAll(/\bgetDocs\s*\(/g)) {
      const lineIdx = lineOfIndex(src, m.index);
      if (waivedNearLine(src, lineIdx, 'ci:unbounded-getdocs', 1)) continue;
      let gi = clean.indexOf('(', m.index);
      if (gi < 0) continue;
      gi++;
      let gdepth = 1;
      let gend = gi;
      for (; gend < clean.length; gend++) {
        const c = clean[gend];
        if (c === '(' || c === '[' || c === '{') gdepth++;
        else if (c === ')' || c === ']' || c === '}') {
          gdepth--;
          if (gdepth === 0) break;
        }
      }
      const garg = clean.slice(gi, gend);
      // Identifiers (getDocs(q)) resolve through getDocsCallIsBounded;
      // anything else must literally name a collection/query.
      if (!/^[A-Za-z_$][\w$]*$/.test(garg.trim()) && !/\b(?:collection|collectionGroup|query)\s*\(/.test(garg)) continue;
      assert.ok(
        getDocsCallIsBounded(clean, m.index, names),
        `${file}:${lineIdx + 1}: one-off getDocs() without limit()/startAfter bounds the whole collection`,
      );
    }
  }
  // Cross-file pass: every file with onSnapshot is checked, including ones
  // whose query arrives via injection (no collection() in the same file).
  // Injected deps resolve to their construction site's limit().
  const allFiles = srcFiles.map((f) => ({ path: f, content: readFileSync(f, 'utf8') }));
  const streamViolations = findUnboundedStreamsInFiles(allFiles);
  for (const v of streamViolations) assert.fail(v);
  streamFiles = streamGuardCoveredFiles(allFiles).length;
  console.log(`[firestore] OK: ${collRefs} collection refs match rules; ${streamFiles} live collection stream files bounded.`);
}

const MAX_CHUNK_RAW_BYTES = 600 * 1024;
const MAX_ENTRY_RAW_BYTES = 1200 * 1024;
const ENTRY_PREFIXES = ['index-', 'react-vendor-', 'firebase-core-', 'firebase-firestore-', 'firebase-messaging-', 'firebase-storage-'];

/** Pure budget check (exported for unit tests): [{name, bytes}] -> violations. */
export function bundleBudgetViolations(files) {
  const violations = [];
  for (const f of files) {
    if (f.bytes > MAX_CHUNK_RAW_BYTES) {
      violations.push(`${f.name} is ${Math.round(f.bytes / 1024)} KB raw (budget ${Math.round(MAX_CHUNK_RAW_BYTES / 1024)} KB). Split the route chunk or lazy-load the heavy part.`);
    }
  }
  const entryBytes = files
    .filter((f) => ENTRY_PREFIXES.some((p) => f.name.startsWith(p)))
    .reduce((sum, f) => sum + f.bytes, 0);
  if (entryBytes > MAX_ENTRY_RAW_BYTES) {
    violations.push(`entry + vendor chunks total ${Math.round(entryBytes / 1024)} KB raw (budget ${Math.round(MAX_ENTRY_RAW_BYTES / 1024)} KB).`);
  }
  return violations;
}

function checkBundleBudgets() {
  const assetsDir = resolve('react/dist/assets');
  if (!existsSync(assetsDir)) return;
  const files = readdirSync(assetsDir)
    .filter((n) => n.endsWith('.js'))
    .map((n) => ({ name: n, bytes: statSync(join(assetsDir, n)).size }))
    .sort((a, b) => b.bytes - a.bytes);
  const violations = bundleBudgetViolations(files);
  for (const v of violations) assert.fail(`[bundle] ${v}`);
  const largest = files.slice(0, 3).map((f) => `${f.name} ${Math.round(f.bytes / 1024)}KB`).join(', ');
  console.log(`[bundle] OK: ${files.length} JS chunks within budget (largest: ${largest}).`);
}

function checkBuiltDistIfPresent(skipDist = false) {
  const dist = resolve('react/dist');
  if (!existsSync(dist)) {
    assert.ok(skipDist, 'react/dist is missing: run `npm --prefix react run build` first (or pass --skip-dist to run_checks.mjs).');
    console.log('[dist] skipped (--skip-dist).');
    return;
  }
  for (const name of ['index.html', 'version.json', 'sw.js', 'manifest.json', 'firebase-messaging-sw.js', 'embed.html']) {
    assert.ok(existsSync(join(dist, name)), `react/dist/${name} missing`);
  }
  console.log('[dist] OK: react/dist contains required SPA, PWA, SW, and embed outputs.');
  checkBundleBudgets();
}

const OUTLINE_NONE_BASELINE_MAX = 3;

/** Pure mechanical-guard scanner (exported for unit tests). */
export function findMechanicalViolations({
  rules = '',
  mediaProxyFiles = [],
  functionsFiles = [],
  cloudflareFiles = [],
  reactFiles = [],
  testToolFiles = [],
  cinemaAnimeJs,
  cinemaPlayerTsx,
  outlineNoneMax = OUTLINE_NONE_BASELINE_MAX,
} = {}) {
  const errors = [];
  if (/\.data\.size\(\)/.test(rules)) {
    errors.push('firestore.rules: banned .data.size() (counts map keys, not bytes).');
  }
  for (const { path, content } of mediaProxyFiles) {
    if (/Access-Control-Allow-Origin['"\s:,]+\*/i.test(content)) {
      errors.push(`${path}: banned wildcard Access-Control-Allow-Origin (*).`);
    }
    for (const m of content.matchAll(/\bfetch\s*\(/g)) {
      if (!waivedNearLine(content, lineOfIndex(content, m.index), 'ci:raw-fetch-allow', 4)) {
        errors.push(`${path}: raw fetch() in media_proxy_*.js (use fetchPublicUrl or add // ci:raw-fetch-allow near the call).`);
        break;
      }
    }
  }
  for (const { path, content } of functionsFiles) {
    if (/Access-Control-Allow-Origin['"\s:,]+\*/i.test(content)) {
      errors.push(`${path}: banned wildcard Access-Control-Allow-Origin (*) (use applyCors).`);
    }
    for (const m of content.matchAll(/\.verifyIdToken\s*\(([^)]*)\)/g)) {
      if (!/,\s*true\s*$/.test(m[1]) && !waivedNearLine(content, lineOfIndex(content, m.index), 'ci:skip-revocation-check', 3)) {
        errors.push(`${path}: verifyIdToken() without checkRevoked=true (pass literal true as 2nd arg or // ci:skip-revocation-check near the call).`);
        break;
      }
    }
    const joinedContent = content.replace(/\s+/g, ' ');
    const wildcardVars = [...joinedContent.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*['"`]\*['"`]/g)].map((m) => m[1]);
    const pmRe = wildcardVars.length
      ? new RegExp(`postMessage\\s*\\([\\s\\S]*?(?:['"\`]\\*['"\`]|\\b(?:${wildcardVars.join('|')})\\b)`)
      : /postMessage\s*\([\s\S]*?['"`]\*['"`]/;
    for (const m of content.matchAll(new RegExp(pmRe.source, 'g'))) {
      if (!waivedNearLine(content, lineOfIndex(content, m.index), 'ci:postmessage-wildcard', 3)) {
        errors.push(`${path}: banned postMessage(..., '*') (use explicit origin or // ci:postmessage-wildcard near the call).`);
        break;
      }
    }
    for (const m of joinedContent.matchAll(/console\.(?:warn|log|error)\s*\(([^;]{0,300})/g)) {
      const args = m[1];
      if (!/\[spotify/i.test(args)) continue;
      const commaCount = (args.match(/,/g) ?? []).length;
      if (/\b(?:res|response|r)\.text\s*\(/.test(args) || /\btext\b/.test(args) || commaCount >= 2) {
        errors.push(`${path}: Spotify token-endpoint error bodies must not be logged (log the status only).`);
        break;
      }
    }
    if (path !== 'functions/common.js') {
      const lines = content.split(/\r?\n/);
      const authCallLines = [];
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (/^\s*\/\//.test(line) || /\bfunction\s+(?:requireAuth|requireCoupleAuth)\b/.test(line)) continue;
        if (/\b(?:requireAuth|requireCoupleAuth)\s*\(/.test(line)) authCallLines.push(i);
      }
      for (let idx = 0; idx < authCallLines.length; idx++) {
        const lineIdx = authCallLines[idx];
        const prevLimit = idx > 0 ? authCallLines[idx - 1] + 1 : 0;
        const nextLimit = idx + 1 < authCallLines.length ? authCallLines[idx + 1] : lines.length;
        const winStart = Math.max(prevLimit, lineIdx - 35);
        const winEnd = Math.min(nextLimit, lineIdx + 15);
        const slice = lines.slice(winStart, winEnd).join('\n');
        if (slice.includes('ci:public-cache-ok')) continue;
        if (!/private,\s*no-store/i.test(slice)) {
          errors.push(
            `${path}:${lineIdx + 1}: auth-gated handler missing Cache-Control: private, no-store (set res.set('Cache-Control', 'private, no-store') or // ci:public-cache-ok).`,
          );
        }
        if (!/['"]Vary['"]\s*,\s*['"][^'"]*Authorization[^'"]*['"]/i.test(slice)) {
          errors.push(
            `${path}:${lineIdx + 1}: auth-gated handler missing Vary: Origin, Authorization (set res.set('Vary', 'Origin, Authorization') or // ci:public-cache-ok).`,
          );
        }
      }
    }
    if (path !== 'functions/common.js') {
      for (const m of joinedContent.matchAll(/\bhttpRoute\s*\(/g)) {
        const braceStart = joinedContent.indexOf('{', m.index + m[0].length);
        if (braceStart < 0) continue;
        // Balanced-brace scan: a lazy match stops at the nested rateLimit {}.
        let depth = 0;
        let braceEnd = -1;
        for (let i = braceStart; i < joinedContent.length; i++) {
          const ch = joinedContent[i];
          if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) { braceEnd = i; break; }
          }
        }
        if (braceEnd < 0) continue;
        const spec = joinedContent.slice(braceStart + 1, braceEnd);
        if (spec.includes('ci:public-cache-ok')) continue;
        const authMatch = spec.match(/\bauth\s*:\s*['"](auth|media|admin)['"]/);
        if (!authMatch) continue;
        const hasVaryAuth = /\bvaryAuth\s*:\s*true\b/.test(spec);
        const hasPublic = /cache\s*:\s*['"][^'"]*public/i.test(spec);
        const nextRoute = joinedContent.indexOf('httpRoute(', braceEnd + 1);
        const windowEnd = nextRoute >= 0 ? nextRoute : joinedContent.length;
        const handlerWindow = joinedContent.slice(braceEnd, windowEnd);
        const handlerSetsVary = /res\.set\(\s*['"]Vary['"]\s*,\s*['"][^'"]*Authorization[^'"]*['"]\s*\)/.test(handlerWindow);
        if (!hasVaryAuth && !handlerSetsVary && !hasPublic) {
          errors.push(
            `${path}: httpRoute auth '${authMatch[1]}' missing varyAuth or Vary: Origin, Authorization (set varyAuth: true in spec or res.set('Vary', 'Origin, Authorization') or // ci:public-cache-ok).`,
          );
          break;
        }
      }
    }
  }
  for (const { path, content } of cloudflareFiles) {
    const joinedContent = content.replace(/\s+/g, ' ');
    const wildcardVars = [...joinedContent.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*['"`]\*['"`]/g)].map((m) => m[1]);
    const pmRe = wildcardVars.length
      ? new RegExp(`postMessage\\s*\\([\\s\\S]*?(?:['"\`]\\*['"\`]|\\b(?:${wildcardVars.join('|')})\\b)`)
      : /postMessage\s*\([\s\S]*?['"`]\*['"`]/;
    for (const m of content.matchAll(new RegExp(pmRe.source, 'g'))) {
      if (!waivedNearLine(content, lineOfIndex(content, m.index), 'ci:postmessage-wildcard', 3)) {
        errors.push(`${path}: banned postMessage(..., '*') (use explicit origin or // ci:postmessage-wildcard near the call).`);
        break;
      }
    }
  }
  const outlineNoneFiles = [];
  const auditPathGuards = [
    {
      path: 'react/src/features/books/BookReaderPage.tsx',
      pattern: /if\s*\(\s*synced\.(?:bookmarks|highlights)\.length\s*(?:\)|>\s*0\b|!==?\s*0\b)/,
      message: 'conditional synced bookmark/highlight replace resurrects deletions from the other device (replace unconditionally once remote settles).',
    },
    {
      path: 'react/src/features/books/booksService.ts',
      pattern: /updatedAt:\s*Date\.now\(\)/,
      message: 'reader_state updatedAt must be a server timestamp, not the writer device clock.',
    },
    {
      path: 'react/src/features/cinema/tmdbService.ts',
      pattern: /\bawait\s+migrateWatchListOwnership\s*\(/,
      message: 'watchlist ownership migration must not be awaited in the stream (fire-and-forget; the listener picks up patched docs).',
    },
    {
      path: 'react/src/features/manga/katanaService.ts',
      pattern: /updatedAt:\s*(?:Date\.now\(\)|mod\.Timestamp\.now\(\))/,
      message: 'manga meta updatedAt must be a server timestamp, not the writer device clock.',
    },
  ];

  const LOGOUT_READER_PREFIXES = [
    'reader_progress::',
    'reader_bookmarks::',
    'reader_highlights::',
    'katana_reader_resume_v1_',
    'katana_reader_page_bm_v1_',
    'katana_reader_series_v3_',
    'katana_reader_aspects_v1_',
    'katana_reader_ch_filter_v1_',
    'recent_book_searches',
    'katana_reader_settings_v3',
    'reader_settings',
    'katana_reader_hint_seen_v1',
    'everglow_katana_recent_searches_v1',
  ];
  const bannedClientApiHosts = [
    'api.themoviedb.org',
    'ws.audioscrobbler.com',
    'api.jikan.moe',
    'api.openai.com',
    'api.anthropic.com',
    'generativelanguage.googleapis.com',
  ];
  for (const { path, content } of reactFiles) {
    const wildcardVars = [...content.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*['"`]\*['"`]/g)].map((m) => m[1]);
    const pmRe = wildcardVars.length
      ? new RegExp(`postMessage\\s*\\([^)]*(?:['"\`]\\*['"\`]|\\b(?:${wildcardVars.join('|')})\\b)`)
      : /postMessage\s*\([^)]*['"`]\*['"`]/;
    for (const m of content.matchAll(new RegExp(pmRe.source, 'g'))) {
      if (!waivedNearLine(content, lineOfIndex(content, m.index), 'ci:postmessage-wildcard', 3)) {
        errors.push(`${path}: banned postMessage(..., '*') (use explicit origin or // ci:postmessage-wildcard near the call).`);
        break;
      }
    }
    // Client-only ban (old iOS Safari lacks AbortSignal.any). Server code
    // (functions/, cloudflare/src/) runs on runtimes that support it, so it
    // is intentionally not scanned here.
    if (/\bAbortSignal\.any\b/.test(content)) {
      errors.push(`${path}: banned AbortSignal.any() (unsupported on older iOS Safari).`);
    }
    for (const m of content.matchAll(/\boutline\s*:\s*['"]?none\b/g)) {
      if (!waivedNearLine(content, lineOfIndex(content, m.index), 'ci:outline-none', 1)) {
        outlineNoneFiles.push(path);
        break;
      }
    }
    if (/^react\/src\/features\/.*service[^/]*\.ts$/i.test(path)) {
      for (const m of content.matchAll(/from\s+['"][^'"]*core\/services\/auth['"]/g)) {
        if (!waivedNearLine(content, lineOfIndex(content, m.index), 'ci:auth-import-allow', 2)) {
          errors.push(
            `${path}: feature service imports core/services/auth (causes circular-init mount crashes; listen to 'everglow:logout' or use clearOnLogout() from react/src/core/utils/boundedCache.ts).`,
          );
          break;
        }
      }
    }
    for (const guard of auditPathGuards) {
      if (path === guard.path && guard.pattern.test(content)) {
        errors.push(`${path}: ${guard.message}`);
      }
    }
    if (path === 'react/src/core/services/auth.ts') {
      const missingPrefix = LOGOUT_READER_PREFIXES.find((prefix) => !content.includes(`'${prefix}'`));
      if (missingPrefix) {
        errors.push(`${path}: logout() must clear personal reader Prefs; missing '${missingPrefix}' (all of ${LOGOUT_READER_PREFIXES.join(', ')}).`);
      }
    }
    const joined = content.replace(/(['"])\s*\+\s*(['"])/g, '');
    for (const host of bannedClientApiHosts) {
      const at = joined.indexOf(host);
      if (at >= 0 && !waivedNearLine(content, lineOfIndex(joined, at), 'ci:direct-api-allow', 2)) {
        errors.push(
          `${path}: direct third-party API host "${host}" (route through Cloud Functions / proxyCatalog with a Firebase ID token).`,
        );
      }
    }
    for (const m of joined.matchAll(/\bfetch\s*\([^)]*https?:\/\/(?:www\.)?openlibrary\.org/gi)) {
      if (!waivedNearLine(content, lineOfIndex(joined, m.index), 'ci:direct-api-allow', 2)) {
        errors.push(
          `${path}: direct fetch() to openlibrary.org (route through proxyCatalog with a Firebase ID token).`,
        );
        break;
      }
    }
    // Raw fetch() outside abortTimeout.ts must use fetchBounded (split
    // header/body budgets) or carry a // ci:raw-fetch-allow waiver near the
    // call for the managed-stream/wrapper patterns (offlinePhotos split
    // budget, catalogProxy wrapIdleTimeoutBody, aiChat managed stream).
    const cleanForFetch = blankStringContents(blankComments(content));
    const rawFetchRe = /(?<![\w$.])fetch\s*\(/g;
    for (const m of cleanForFetch.matchAll(rawFetchRe)) {
      if (path === 'react/src/core/utils/abortTimeout.ts') break;
      if (!waivedNearLine(content, lineOfIndex(content, m.index), 'ci:raw-fetch-allow', 4)) {
        errors.push(`${path}:${lineOfIndex(content, m.index) + 1}: raw fetch() (use fetchBounded()/wrapIdleTimeoutBody() or add // ci:raw-fetch-allow near the call).`);
        break;
      }
    }
    // Below-fold/list <img> without loading/decoding hints waste mobile data
    // and decode jank. Hero/first-paint images keep eager loading but must
    // carry decoding="async" (see DashboardPage logo) or a waiver. Waivers
    // are only honored when the match is real JSX (chevron included), so a
    // waiver in a nearby comment cannot bless a comment mention.
    // String contents are NOT blanked here: the loading/decoding hint check
    // reads attribute values ('lazy') out of the tag text, so blanking would
    // also erase the very values it accepts. Instead the scraper skip below
    // still drops literal-built "<img" patterns (e.g. a regex in a string).
    const cleanForImg = blankComments(content);
    const imgRe = /<img\b[^>]*>/g;
    for (const m of cleanForImg.matchAll(imgRe)) {
      // HTML-scraping regexes contain '<img' inside a string literal; the
      // string scanners above don't blank strings, so a match whose tag
      // contains an unescaped quote-space (src= pattern) is a scraper, not
      // JSX. Real JSX in this codebase never has a bare quote before '>'.
      if (/\[|\*/.test(m[0]) || /["']\s*>/.test(m[0])) {
        if (!/\bon[A-Z]/.test(m[0])) continue;
      }
      const tag = m[0];
      const hasLazy = /\bloading\s*=\s*["']lazy["']/i.test(tag) || /\bloading\s*=\s*\{\s*["']lazy["']\s*\}/.test(tag);
      const hasDecoding = /\bdecoding\s*=\s*["']async["']/i.test(tag) || /\bdecoding\s*=\s*\{\s*["']async["']\s*\}/.test(tag);
      if (hasLazy || hasDecoding) continue;
      const ln = lineOfIndex(content, m.index);
      if (!waivedNearLine(content, ln, 'ci:eager-img', 3)) {
        errors.push(`${path}:${ln + 1}: <img> without loading/decoding hints (add loading="lazy" decoding="async" for list images, decoding="async" for heroes, or // ci:eager-img).`);
      }
    }
    if (path.startsWith('react/src/features/')) {
      const cacheRe = /^(?:export\s+)?(?:const|let|var)\s+(\w*[Cc]ache\w*)\s*=\s*new\s+Map\b/gm;
      for (const m of content.matchAll(cacheRe)) {
        const cacheName = m[1];
        const declLine = lineOfIndex(content, m.index);
        const bounded =
          new RegExp(`setBoundedCache\\(\\s*${cacheName}\\b`).test(content) ||
          waivedNearLine(content, declLine, 'ci:unbounded-cache', 5, 5);
        if (!bounded) {
          errors.push(`${path}: module-level *Cache Map without setBoundedCache() (use react/src/core/utils/boundedCache.ts or // ci:unbounded-cache near the declaration).`);
        }
        const logoutSafe =
          [...content.matchAll(/clearOnLogout\s*\(([^;]*?)\)\s*;/gs)].some((call) =>
            new RegExp(`\\b${cacheName}\\b`).test(call[1]),
          ) ||
          waivedNearLine(content, declLine, 'everglow:logout', 5, 5) ||
          waivedNearLine(content, declLine, 'ci:logout-safe-cache', 5, 5);
        if (!logoutSafe) {
          errors.push(`${path}: module-level *Cache Map without clearOnLogout()/everglow:logout cleanup (use react/src/core/utils/boundedCache.ts or // ci:logout-safe-cache near the declaration).`);
        }
      }
    }
  }
  if (outlineNoneFiles.length > outlineNoneMax) {
    errors.push(
      `react/src: outline: 'none' file count (${outlineNoneFiles.length}) exceeded baseline (${outlineNoneMax}); use :focus-visible or add // ci:outline-none.`,
    );
  }
  for (const { path, content } of testToolFiles) {
    if (/\bwaitForFunction\s*\([^,]+,\s*\{\s*timeout\b/.test(content)) {
      errors.push(`${path}: 2-arg waitForFunction(fn, { timeout }) ignores timeout; pass null as 2nd arg.`);
    }
    for (const m of content.matchAll(/\.launch\s*\(/g)) {
      const windowSrc = content.slice(m.index, m.index + 400);
      const nextLaunch = windowSrc.indexOf('.launch(', 1);
      const scoped = nextLaunch > 0 ? windowSrc.slice(0, nextLaunch) : windowSrc;
      if (!scoped.includes('--mute-audio') && !waivedNearLine(content, lineOfIndex(content, m.index), 'ci:allow-sound', 2)) {
        errors.push(`${path}: browser launch without --mute-audio (tests must never reach the user's speakers).`);
        break;
      }
    }
  }
  if (cinemaAnimeJs !== undefined || cinemaPlayerTsx !== undefined) {
    if (!cinemaAnimeJs || !cinemaPlayerTsx) {
      errors.push('cinema timeout guard: cloudflare/src/anime.js or react/src/features/cinema/VideoPlayerPage.tsx is missing or empty.');
    }
  }
  if (cinemaAnimeJs && cinemaPlayerTsx) {
    const parseMs = (src, name) => {
      const m = new RegExp(`const\\s+${name}\\s*=\\s*(\\d[\\d_]*)\\s*;`).exec(src);
      return m ? Number(m[1].replace(/_/g, '')) : NaN;
    };
    const loadTimeout = parseMs(cinemaPlayerTsx, 'LOAD_TIMEOUT');
    if (!Number.isFinite(loadTimeout)) {
      errors.push('react/src/features/cinema/VideoPlayerPage.tsx: LOAD_TIMEOUT constant not found or not a plain ms literal.');
    }
    for (const name of ['CINEMA_BUDGET_MS', 'CINEMA_PICK_BUDGET_MS']) {
      const budget = parseMs(cinemaAnimeJs, name);
      if (!Number.isFinite(budget)) {
        errors.push(`cloudflare/src/anime.js: ${name} constant not found or not a plain ms literal.`);
      } else if (Number.isFinite(loadTimeout) && budget >= loadTimeout - 5000) {
        errors.push(`cloudflare/src/anime.js: ${name} (${budget}ms) must stay at least 5s under VideoPlayerPage.tsx LOAD_TIMEOUT (${loadTimeout}ms).`);
      }
    }
  }
  return errors;
}

function checkMechanicalGuards() {
  const rules = readFileSync('firestore.rules', 'utf8');
  const functionsFiles = walk('functions', ['.js'])
    .filter((p) => !p.replace(/\\/g, '/').endsWith('.test.js'))
    .map((p) => ({ path: p.replace(/\\/g, '/'), content: readFileSync(p, 'utf8') }));
  const mediaProxyFiles = functionsFiles.filter((f) => /\/media_proxy_[^/]*\.js$/.test(f.path));
  const cloudflareFiles = walk('cloudflare/src', ['.js'])
    .filter((p) => !p.replace(/\\/g, '/').endsWith('.test.js'))
    .map((p) => ({ path: p.replace(/\\/g, '/'), content: readFileSync(p, 'utf8') }));
  const reactFiles = walk('react/src', ['.ts', '.tsx', '.css']).map((p) => ({
    path: p.replace(/\\/g, '/'),
    content: readFileSync(p, 'utf8'),
  }));
  const testToolFiles = [...walk('react/tools', ['.mjs']), ...walk('tool', ['.mjs'])]
    .map((p) => p.replace(/\\/g, '/'))
    .filter((p) => p !== 'tool/ci/run_checks.mjs' && p !== 'tool/ci/run_checks.test.mjs')
    .map((p) => ({ path: p, content: readFileSync(p, 'utf8') }));
  const cinemaAnimeJs = existsSync('cloudflare/src/anime.js') ? readFileSync('cloudflare/src/anime.js', 'utf8') : '';
  const cinemaPlayerTsx = existsSync('react/src/features/cinema/VideoPlayerPage.tsx')
    ? readFileSync('react/src/features/cinema/VideoPlayerPage.tsx', 'utf8')
    : '';
  const errors = findMechanicalViolations({
    rules,
    mediaProxyFiles,
    functionsFiles,
    cloudflareFiles,
    reactFiles,
    testToolFiles,
    cinemaAnimeJs,
    cinemaPlayerTsx,
  });
  assert.equal(errors.length, 0, errors.join('\n'));
  console.log(
    `[mechanical] OK: firestore.rules, ${functionsFiles.length} functions files, ${cloudflareFiles.length} cloudflare files, ${reactFiles.length} React files, and ${testToolFiles.length} tool scripts clean.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  checkFirebaseHosting();
  checkReleaseSync();
  checkDemoPrivacy();
  checkNoAds();
  checkFirestoreCollectionsAndLimits();
  checkMechanicalGuards();
  checkBuiltDistIfPresent(process.argv.includes('--skip-dist'));
}
