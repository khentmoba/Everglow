#!/usr/bin/env node
// Local receiver & inspector for Everglow TV's opt-in self-vision telemetry bridge.
// Authenticates as the TV account (via TV_USERNAME + TV_PASSWORD env vars) and reads
// live DOM/focus/key/player/error telemetry from Firestore `users/{uid}/progress/tv_debug_telemetry`.
//
// Usage:
//   TV_USERNAME=<user> TV_PASSWORD=<pass> node tool/tv_inspect.mjs read [--json]
//   TV_USERNAME=<user> TV_PASSWORD=<pass> node tool/tv_inspect.mjs watch [--interval 600]
//   TV_USERNAME=<user> TV_PASSWORD=<pass> node tool/tv_inspect.mjs ping [--timeout 10000]
//   TV_USERNAME=<user> TV_PASSWORD=<pass> node tool/tv_inspect.mjs navigate /anime?tv=1
//   TV_USERNAME=<user> TV_PASSWORD=<pass> node tool/tv_inspect.mjs render --out wireframe.html
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BASE_URL = (process.env.EVERGLOW_URL || 'https://everglow-1c6db.web.app').replace(/\/$/, '');

function readFirebaseWebConfig() {
  const src = readFileSync(join(ROOT, 'react', 'src', 'core', 'services', 'firebaseApp.ts'), 'utf8');
  const apiKey = src.match(/apiKey:\s*'([^']+)'/)?.[1];
  const projectId = src.match(/projectId:\s*'([^']+)'/)?.[1];
  if (!apiKey || !projectId) throw new Error('Could not parse Firebase config from firebaseApp.ts');
  return { apiKey, projectId };
}

async function authenticate() {
  const username = process.env.TV_USERNAME || '';
  const password = process.env.TV_PASSWORD || '';
  if (!username || !password) {
    throw new Error('Set TV_USERNAME and TV_PASSWORD environment variables');
  }
  const { apiKey, projectId } = readFirebaseWebConfig();
  const loginRes = await fetch(`${BASE_URL}/api/loginAccount`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const loginData = await loginRes.json();
  const customToken = loginData.token || loginData.customToken;
  if (!loginRes.ok || !customToken) {
    throw new Error(`loginAccount failed (${loginRes.status}): ${loginData.error || 'missing token'}`);
  }
  const tokenRes = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    },
  );
  const tokenData = await tokenRes.json();
  if (!tokenRes.ok || !tokenData.idToken) {
    throw new Error(`signInWithCustomToken failed (${tokenRes.status}): ${tokenData.error?.message || 'auth failed'}`);
  }
  const jwtPart = String(tokenData.idToken).split('.')[1] || '';
  const claims = JSON.parse(Buffer.from(jwtPart, 'base64url').toString('utf8'));
  const uid = tokenData.localId || claims.user_id || claims.sub;
  if (!uid) throw new Error('Could not resolve uid from Firebase ID token');
  return { projectId, idToken: tokenData.idToken, uid };
}

function docUrl(projectId, uid, docId) {
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/users/${encodeURIComponent(uid)}/progress/${docId}`;
}

async function readTelemetry(session) {
  const res = await fetch(docUrl(session.projectId, session.uid, 'tv_debug_telemetry'), {
    headers: { Authorization: `Bearer ${session.idToken}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Firestore read failed (${res.status}): ${await res.text()}`);
  const doc = await res.json();
  const raw = doc.fields?.payloadJson?.stringValue;
  return raw ? JSON.parse(raw) : null;
}

async function sendCommand(session, type, extra = {}) {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const fields = {
    id: { stringValue: id },
    type: { stringValue: type },
    sentAtMs: { integerValue: String(Date.now()) },
  };
  if (extra.path) fields.path = { stringValue: extra.path };
  const res = await fetch(docUrl(session.projectId, session.uid, 'tv_debug_command'), {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${session.idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields }),
  });
  if (!res.ok) throw new Error(`Firestore command write failed (${res.status}): ${await res.text()}`);
  return id;
}

function formatSummary(snap) {
  if (!snap) return 'No TV telemetry snapshot found yet. Launch Everglow TV with ?tv=1&debug=1 first.';
  const ageSec = ((Date.now() - snap.timestampMs) / 1000).toFixed(1);
  const lines = [
    `=== EVERGLOW TV TELEMETRY (seq=${snap.seq}, trigger=${snap.trigger}, age=${ageSec}s) ===`,
    `Session : ${snap.sessionId}`,
    `Route   : ${snap.route} (${snap.url})`,
    `TV Mode : data-tv-mode="${snap.tvMode}" | Viewport: ${snap.viewport.width}x${snap.viewport.height} @${snap.viewport.dpr}x (scrollY=${snap.viewport.scrollY})`,
    `UA      : ${snap.userAgent}`,
  ];
  const a = snap.activeElement;
  if (a) {
    lines.push(
      `Focus   : <${a.tag}> label="${a.ariaLabel}" text="${a.text}" testId="${a.testId}" rect=(${a.rect.x},${a.rect.y} ${a.rect.w}x${a.rect.h})`,
      `          outline="${a.styles.outline}" bg="${a.styles.backgroundColor}" color="${a.styles.color}"`,
      `          ancestors=[${a.ancestors.join(' > ')}]`,
    );
  } else {
    lines.push('Focus   : (none)');
  }
  const p = snap.player;
  if (p.hasTvOverlay || p.iframes.length || p.videos.length) {
    lines.push(
      `Player  : overlay=${p.hasTvOverlay} menuVisible=${p.tvMenuVisible} feedback=${p.tvFeedback ?? 'none'} animeFull=${p.hasAnimeFullscreen}`,
    );
    for (const f of p.iframes) {
      lines.push(`  iframe: ${f.src} rect=(${f.rect.x},${f.rect.y} ${f.rect.w}x${f.rect.h}) tabIndex=${f.tabIndex}`);
    }
    for (const v of p.videos) {
      lines.push(`  video : paused=${v.paused} time=${v.currentTime}/${v.duration}s ready=${v.readyState}`);
    }
  }
  if (snap.recentKeys.length) {
    lines.push('Recent Keys (newest last):');
    for (const k of snap.recentKeys.slice(-8)) {
      lines.push(`  key="${k.key}" code="${k.code}" keyCode=${k.keyCode} prevented=${k.defaultPrevented} target=<${k.targetTag}> "${k.targetLabel}"`);
    }
  }
  if (snap.errors.length) {
    lines.push(`Errors (${snap.errors.length}):`);
    for (const e of snap.errors.slice(-6)) {
      lines.push(`  [${e.source}] ${e.message}`);
    }
  } else {
    lines.push('Errors  : 0');
  }
  lines.push(`Visible Interactive (${snap.visibleInteractive.length}):`);
  for (const el of snap.visibleInteractive.slice(0, 12)) {
    const mark = el.focused ? '* ' : '  ';
    lines.push(`${mark}<${el.tag}> "${el.ariaLabel || el.text || el.testId}" (${el.rect.x},${el.rect.y} ${el.rect.w}x${el.rect.h})`);
  }
  return lines.join('\n');
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderWireframeHtml(snap) {
  const vw = snap.viewport.width || 1920;
  const vh = snap.viewport.height || 1080;
  const boxes = [];
  for (const f of snap.player.iframes) {
    boxes.push(
      `<rect x="${f.rect.x}" y="${f.rect.y}" width="${f.rect.w}" height="${f.rect.h}" fill="rgba(56,189,248,0.12)" stroke="#38bdf8" stroke-width="3" stroke-dasharray="10 6"/>` +
        `<text x="${f.rect.x + 14}" y="${f.rect.y + 30}" fill="#7dd3fc" font-size="20" font-family="monospace">IFRAME: ${esc(f.src)}</text>`,
    );
  }
  for (const el of snap.visibleInteractive) {
    const stroke = el.focused ? '#ffffff' : 'rgba(255,255,255,0.32)';
    const fill = el.focused ? 'rgba(229,9,20,0.38)' : 'rgba(255,255,255,0.06)';
    const sw = el.focused ? 5 : 2;
    const label = esc((el.ariaLabel || el.text || el.testId || el.tag).slice(0, 28));
    boxes.push(
      `<rect x="${el.rect.x}" y="${el.rect.y}" width="${el.rect.w}" height="${el.rect.h}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>` +
        `<text x="${el.rect.x + 8}" y="${el.rect.y + Math.min(24, Math.max(16, el.rect.h / 2))}" fill="${el.focused ? '#fff' : '#cbd5e1'}" font-size="16" font-family="system-ui">${label}</text>`,
    );
  }
  if (snap.activeElement) {
    const r = snap.activeElement.rect;
    boxes.push(
      `<rect x="${r.x - 4}" y="${r.y - 4}" width="${r.w + 8}" height="${r.h + 8}" rx="8" fill="none" stroke="#facc15" stroke-width="5"/>`,
    );
  }
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Everglow TV Self-Vision Wireframe</title>
<style>body{margin:0;background:#0b0c10;color:#f1f5f9;font-family:system-ui,sans-serif;padding:16px}
.meta{font-size:13px;color:#94a3b8;margin-bottom:10px;font-family:monospace}
svg{width:100%;max-width:1280px;height:auto;background:#050608;border:1px solid #334155;border-radius:10px;display:block}
pre{background:#11131a;border:1px solid #1e293b;border-radius:8px;padding:12px;font-size:12px;overflow:auto;max-width:1280px}</style>
</head><body>
<div class="meta">Route: ${esc(snap.route)} | seq=${snap.seq} | Viewport: ${vw}x${vh} | UA: ${esc(snap.userAgent)}</div>
<svg viewBox="0 0 ${vw} ${vh}">${boxes.join('')}</svg>
<pre>${esc(formatSummary(snap))}</pre>
</body></html>`;
}

async function main() {
  const [cmd = 'read', ...rest] = process.argv.slice(2);
  const session = await authenticate();

  if (cmd === 'read') {
    const snap = await readTelemetry(session);
    if (rest.includes('--json')) console.log(JSON.stringify(snap, null, 2));
    else console.log(formatSummary(snap));
    return;
  }

  if (cmd === 'ping') {
    const timeoutIdx = rest.indexOf('--timeout');
    const timeoutMs = timeoutIdx >= 0 ? Number(rest[timeoutIdx + 1]) || 10000 : 10000;
    const before = await readTelemetry(session);
    const beforeSeq = before?.seq ?? 0;
    const beforeTs = before?.timestampMs ?? 0;
    await sendCommand(session, 'snapshot');
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 400));
      const snap = await readTelemetry(session);
      if (snap && (snap.seq > beforeSeq || snap.timestampMs > beforeTs)) {
        console.log(formatSummary(snap));
        return;
      }
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for TV telemetry reply`);
  }

  if (cmd === 'navigate') {
    const path = rest[0];
    if (!path || !path.startsWith('/')) throw new Error('Usage: node tool/tv_inspect.mjs navigate /anime?tv=1');
    await sendCommand(session, 'navigate', { path });
    console.log(`Sent navigate command: ${path}`);
    return;
  }

  if (cmd === 'render') {
    const outIdx = rest.indexOf('--out');
    const outPath = outIdx >= 0 && rest[outIdx + 1] ? resolve(rest[outIdx + 1]) : resolve('tv_wireframe.html');
    const snap = await readTelemetry(session);
    if (!snap) throw new Error('No TV telemetry snapshot found');
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, renderWireframeHtml(snap), 'utf8');
    console.log(`WIREFRAME_SAVED: ${outPath}`);
    return;
  }

  if (cmd === 'watch') {
    const intIdx = rest.indexOf('--interval');
    const intervalMs = intIdx >= 0 ? Math.max(300, Number(rest[intIdx + 1]) || 600) : 600;
    let lastKey = '';
    console.log('Watching TV telemetry (Ctrl+C to stop)...');
    for (;;) {
      const snap = await readTelemetry(session);
      const key = snap ? `${snap.sessionId}:${snap.seq}:${snap.timestampMs}` : 'none';
      if (key !== lastKey) {
        lastKey = key;
        console.log('\n' + formatSummary(snap));
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }

  throw new Error(`Unknown command "${cmd}". Use: read | watch | ping | navigate <path> | render --out <file>`);
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
