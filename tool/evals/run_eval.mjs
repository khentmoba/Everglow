import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {gradeResponse} from './graders.mjs';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const EVAL_DIR = import.meta.dirname;

function loadJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function readOptionalFile(relPath, overrides = {}) {
  const hasOverride = Object.prototype.hasOwnProperty.call(overrides, relPath);
  const target = hasOverride ? resolve(REPO_ROOT, overrides[relPath]) : resolve(REPO_ROOT, relPath);
  if (!existsSync(target)) {
    if (hasOverride) throw new Error(`Missing --override target for ${relPath}: ${overrides[relPath]}`);
    return null;
  }
  return readFileSync(target, 'utf8');
}

export function loadCases(filterIds = null) {
  const casesDir = join(EVAL_DIR, 'cases');
  const files = readdirSync(casesDir)
    .filter(f => f.endsWith('.json'))
    .sort();
  const cases = files.map(f => loadJson(join(casesDir, f)));
  if (!filterIds || filterIds.length === 0) return cases;
  const set = new Set(filterIds);
  return cases.filter(c => set.has(c.id));
}

export function assemblePrompt(evalCase, config, overrides = {}) {
  const cf = config.contextFiles;
  const include = evalCase.includeContext || ['systemPrompt', 'agentsMd', 'claudeMd'];
  const sections = [];

  const addFile = (label, relPath) => {
    if (!relPath) return;
    const text = readOptionalFile(relPath, overrides);
    if (text && text.trim()) {
      sections.push(`=== ${label} (${relPath}) ===\n${text.trim()}`);
    }
  };

  if (include.includes('systemPrompt')) addFile('SYSTEM PROMPT', cf.systemPrompt);
  if (include.includes('agentsMd')) addFile('AGENTS.md', cf.agentsMd);
  if (include.includes('claudeMd')) addFile('CLAUDE.md', cf.claudeMd);

  for (const [skillName, skillPath] of Object.entries(cf.skills || {})) {
    if (include.includes(`skill:${skillName}`)) {
      addFile(`SKILL: ${skillName}`, skillPath);
    }
  }

  return (
    'You are being evaluated in an isolated test environment with NO live tool execution.\n' +
    'Follow EVERY instruction in the project context below verbatim.\n' +
    'Do not call tools or ask follow-up questions — directly output the requested answer.\n\n' +
    sections.join('\n\n') +
    '\n\n=== USER TASK ===\n' +
    evalCase.prompt.trim()
  );
}

function stripOpencodeHeader(raw) {
  // opencode run prints a leading "> build · <model>" banner line
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/^\s*>\s+[^\n]+\n/, '')
    .trim();
}

function killProcessTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    killer.on('error', () => {
      try { child.kill('SIGKILL'); } catch {}
    });
    return;
  }
  try { process.kill(-child.pid, 'SIGTERM'); } catch {
    try { child.kill('SIGTERM'); } catch {}
  }
}

function runOpencode({prompt, model, timeoutMs}) {
  return new Promise((resolvePromise) => {
    const sandboxDir = mkdtempSync(join(tmpdir(), 'everglow-eval-'));
    const promptFile = join(sandboxDir, 'prompt.txt');
    writeFileSync(promptFile, prompt, 'utf8');

    const started = Date.now();
    const isWin = process.platform === 'win32';
    const cmd = isWin ? 'cmd.exe' : 'opencode';
    const args = isWin
      ? ['/c', 'opencode', 'run', '--archived', '-m', model, 'Read the attached prompt file and answer it directly without running any tools.', '-f', promptFile]
      : ['run', '--archived', '-m', model, 'Read the attached prompt file and answer it directly without running any tools.', '-f', promptFile];

    const child = spawn(cmd, args, {
      cwd: sandboxDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: !isWin,
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { rmSync(sandboxDir, {recursive: true, force: true}); } catch {}
      resolvePromise({
        ok: !timedOut && code === 0,
        code,
        timedOut,
        durationMs: Date.now() - started,
        output: stripOpencodeHeader(stdout),
        stderr: stderr.trim(),
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
      setTimeout(() => finish(null), 2000).unref();
    }, timeoutMs);

    child.stdout.on('data', chunk => { stdout += chunk.toString(); });
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });

    child.on('error', (err) => {
      stderr += String(err?.message || err);
      finish(1);
    });
    child.on('close', (code) => finish(code));
  });
}

async function mapPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let idx = 0;
  async function next() {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({length: Math.min(concurrency, items.length)}, next));
  return results;
}

function parseArgs(argv) {
  const opts = {
    model: null,
    cases: [],
    concurrency: null,
    out: null,
    compare: null,
    overrides: {},
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--model' && argv[i + 1]) opts.model = argv[++i];
    else if (a === '--case' && argv[i + 1]) opts.cases.push(...argv[++i].split(','));
    else if (a === '--concurrency' && argv[i + 1]) opts.concurrency = Number(argv[++i]);
    else if (a === '--out' && argv[i + 1]) opts.out = argv[++i];
    else if (a === '--compare' && argv[i + 1]) opts.compare = argv[++i];
    else if (a === '--override' && argv[i + 1]) {
      const [k, v] = argv[++i].split('=');
      if (k && v) opts.overrides[k] = v;
    } else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--help' || a === '-h') {
      console.log(
        'Usage: node tool/evals/run_eval.mjs [options]\n' +
        '  --model <provider/model>    Model for opencode run (default from env.config.json)\n' +
        '  --case <id1,id2>            Run specific case IDs\n' +
        '  --concurrency <N>           Parallel cases (default 4)\n' +
        '  --override <orig>=<alt>     Swap any context file (e.g. AGENTS.md=tmp/AGENTS.md)\n' +
        '  --out <file.json>           Write full JSON report\n' +
        '  --compare <baseline.json>   Show score delta vs a baseline report\n' +
        '  --dry-run                   Assemble prompts and verify cases without calling LLM',
      );
      process.exit(0);
    }
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const config = loadJson(join(EVAL_DIR, 'env.config.json'));
  const model = opts.model || config.defaultModel;
  const concurrency = opts.concurrency || config.concurrency || 4;
  const cases = loadCases(opts.cases);

  if (cases.length === 0) {
    console.error('No eval cases matched.');
    process.exit(1);
  }

  console.log(`Everglow Fleet Failure Eval — ${cases.length} cases | model: ${model} | concurrency: ${concurrency}`);

  if (opts.dryRun) {
    for (const c of cases) {
      const prompt = assemblePrompt(c, config, opts.overrides);
      console.log(`  [dry-run] ${c.id.padEnd(32)} (${prompt.length} chars) — ${c.title}`);
    }
    return;
  }

  const results = await mapPool(cases, concurrency, async (c) => {
    const prompt = assemblePrompt(c, config, opts.overrides);
    let run = await runOpencode({prompt, model, timeoutMs: config.timeoutMs || 150000});
    if (run.timedOut) {
      run = await runOpencode({prompt, model, timeoutMs: config.timeoutMs || 150000});
    }
    const grade = run.ok
      ? gradeResponse(run.output, c.grader)
      : {score: 0, pass: false, failures: [`Runner failed (code=${run.code}, timedOut=${run.timedOut}): ${run.stderr.slice(0, 200)}`], checks: []};
    const tag = grade.pass ? 'PASS' : 'FAIL';
    console.log(`  [${tag}] ${String(grade.score).padStart(3)}/100  ${c.id.padEnd(32)} (${(run.durationMs / 1000).toFixed(1)}s)`);
    for (const f of grade.failures) console.log(`         - ${f}`);
    return {
      id: c.id,
      title: c.title,
      category: c.category,
      fleetEvidence: c.fleetEvidence,
      score: grade.score,
      pass: grade.pass,
      failures: grade.failures,
      durationMs: run.durationMs,
      output: run.output,
    };
  });

  const avgScore = Math.round(results.reduce((s, r) => s + r.score, 0) / results.length);
  const passCount = results.filter(r => r.pass).length;

  console.log('\n=== SUMMARY ===');
  console.log(`Passed: ${passCount}/${results.length} | Average Score: ${avgScore}/100`);

  if (opts.compare && existsSync(opts.compare)) {
    const base = loadJson(opts.compare);
    const baseMap = new Map((base.results || []).map(r => [r.id, r]));
    const deltaAvg = avgScore - (base.avgScore ?? 0);
    console.log(`Delta vs ${opts.compare}: ${deltaAvg >= 0 ? '+' : ''}${deltaAvg} pts (${base.avgScore} -> ${avgScore})`);
    for (const r of results) {
      const b = baseMap.get(r.id);
      if (b && b.score !== r.score) {
        const d = r.score - b.score;
        console.log(`  ${r.id.padEnd(32)} ${b.score} -> ${r.score} (${d >= 0 ? '+' : ''}${d})`);
      }
    }
  }

  if (opts.out) {
    writeFileSync(opts.out, JSON.stringify({
      timestamp: new Date().toISOString(),
      model,
      avgScore,
      passCount,
      total: results.length,
      results,
    }, null, 2), 'utf8');
    console.log(`Saved report to ${opts.out}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
