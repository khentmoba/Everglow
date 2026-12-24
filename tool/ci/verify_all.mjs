// Unified local verification entrypoint for Everglow.
// Checks node_modules (or installs them with --install), then runs react, functions, cloudflare, and tool/ci checks.
// Usage: node tool/ci/verify_all.mjs [--quick] [--changed] [--install] [--tool-tests]
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDist } from '../../react/tools/check_dist.mjs';

const BROWSER_ONLY_TOOL_TESTS = new Set(['tool/ci/agent_smoke.test.mjs']);

export function listToolUnitTests(rootDir = process.cwd()) {
  const found = [];
  const visit = (absDir, relDir) => {
    if (!existsSync(absDir)) return;
    for (const name of readdirSync(absDir).sort()) {
      if (name === 'node_modules') continue;
      const absPath = join(absDir, name);
      const relPath = `${relDir}/${name}`;
      if (statSync(absPath).isDirectory()) visit(absPath, relPath);
      else if (name.endsWith('.test.mjs') && !BROWSER_ONLY_TOOL_TESTS.has(relPath)) found.push(relPath);
    }
  };
  visit(resolve(rootDir, 'tool'), 'tool');
  return found.sort();
}

export function listChangedFiles(rootDir = process.cwd()) {
  const files = new Set();
  const collect = (args) => {
    try {
      const out = execFileSync('git', args, { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 });
      for (const line of out.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) files.add(trimmed.replace(/\\/g, '/'));
      }
    } catch (e) {
      // A timeout is a hung git, not "no such ref": fail loudly instead of
      // guessing change scopes from an empty set.
      if (e && e.code === 'ETIMEDOUT') {
        throw new Error(`git ${args.join(' ')} timed out after 30s (hung git?)`);
      }
      return false;
    }
    return true;
  };
  const hasBase = collect(['diff', '--no-renames', '--name-only', 'origin/main...HEAD']);
  collect(['diff', '--no-renames', '--name-only']);
  collect(['diff', '--no-renames', '--name-only', '--cached']);
  collect(['ls-files', '--others', '--exclude-standard']);
  return hasBase ? [...files] : null;
}

export function selectScopes(changedFiles) {
  if (!changedFiles || changedFiles.length === 0) {
    return { functions: true, cloudflare: true };
  }
  let functions = false;
  let cloudflare = false;
  for (const p of changedFiles) {
    if (p.startsWith('tool/ci/') || p.startsWith('.github/')) return { functions: true, cloudflare: true };
    if (p === 'functions/hls_player.js') {
      // Shipped by both Firebase Functions and the Cloudflare Worker.
      functions = true;
      cloudflare = true;
    } else if (p.startsWith('functions/') || p === 'firebase.json') {
      functions = true;
    } else if (p.startsWith('cloudflare/')) {
      cloudflare = true;
    } else if (
      p.startsWith('react/') ||
      p.startsWith('assets/') ||
      p.startsWith('web/') ||
      p.startsWith('docs/') ||
      p.startsWith('tool/') ||
      p.startsWith('.agents/') ||
      /^[^/]+\.md$/.test(p) ||
      ['.gitignore', '.gitattributes', '.editorconfig', 'LICENSE'].includes(p)
    ) {
      // Known non-backend path.
    } else {
      return { functions: true, cloudflare: true };
    }
  }
  return { functions, cloudflare };
}

function depsStale(dir) {
  const modulesDir = resolve(dir, 'node_modules');
  if (!existsSync(modulesDir)) return true;
  const marker = resolve(modulesDir, '.package-lock.json');
  const lock = resolve(dir, 'package-lock.json');
  if (!existsSync(marker) || !existsSync(lock)) return true;
  return statSync(lock).mtimeMs > statSync(marker).mtimeMs;
}

// Per-step timeouts: a hung step (stuck Chrome, stalled npm ci, deadlocked
// test) must fail the gate with the step label instead of hanging
// verify_all forever and orphaning processes that hold ports/profiles.
// Generous defaults (10 min) so a slow CI box never trips them; the browser
// steps get a longer budget since they launch Chrome.
export const STEP_TIMEOUT_MS = 10 * 60 * 1000;
export const BROWSER_STEP_TIMEOUT_MS = 15 * 60 * 1000;
export const TOOL_TEST_TIMEOUT_MS = 5 * 60 * 1000;

export function killStepTree(child) {
  if (!child || child.exitCode != null || child.signalCode != null) return;
  if (process.platform === 'win32' && child.pid) {
    // child.kill() on Windows only kills the direct process; taskkill /T
    // takes the whole tree (npm -> node -> chrome) down with it. If taskkill
    // fails or exits non-zero, still fall through to child.kill() below so
    // at least the direct child dies.
    try {
      const res = spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      if (res.status === 0) return;
    } catch {
      // fall through to child.kill()
    }
  } else if (child.pid) {
    // POSIX: steps are spawned detached (their own process group), so
    // killing -pid takes npm -> node -> chrome down together instead of
    // orphaning grandchildren that keep ports/profiles for later steps.
    try {
      process.kill(-child.pid, 'SIGKILL');
      return;
    } catch {
      // fall through to child.kill()
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // already gone
  }
}

export function runStepAsync(label, cmd, cmdArgs, timeoutMs = STEP_TIMEOUT_MS) {
  const start = Date.now();
  return new Promise((resolveStep) => {
    let settled = false;
    const finish = (status, output) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveStep({ label, status, ms: Date.now() - start, output });
    };
    // Detached (own process group) off-Windows so killStepTree can take the
    // whole tree down; on Windows taskkill /T already handles the tree.
    const child = spawn(cmd, cmdArgs, {
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    // Tail-only buffer: a verbose or hung step must not grow runner memory
    // until its 10-15min timeout. Keep the last ~2MB (the part anyone reads).
    const MAX_TAIL_BYTES = 2 * 1024 * 1024;
    let tail = Buffer.alloc(0);
    let truncated = false;
    const pushChunk = (d) => {
      const buf = Buffer.isBuffer(d) ? d : Buffer.from(String(d));
      tail = Buffer.concat([tail, buf]);
      if (tail.length > MAX_TAIL_BYTES) {
        truncated = true;
        tail = tail.subarray(tail.length - MAX_TAIL_BYTES);
      }
    };
    const tailText = () =>
      (truncated ? '[verify_all] earlier output truncated (tail shown)\n' : '') + tail.toString('utf8');
    child.stdout.on('data', pushChunk);
    child.stderr.on('data', pushChunk);
    const timer = setTimeout(() => {
      const secs = Math.round(timeoutMs / 1000);
      const partial = tailText();
      killStepTree(child);
      finish(1, `${partial}\n[verify_all] step "${label}" timed out after ${secs}s and was killed`);
    }, timeoutMs);
    timer.unref?.();
    child.on('error', (err) => {
      finish(1, String(err.message || err));
    });
    child.on('close', (code) => {
      finish(code ?? 1, tailText());
    });
  });
}

function printStepResult(res) {
  const secs = (res.ms / 1000).toFixed(1);
  const tag = res.status === 0 ? 'OK' : 'FAILED';
  console.log(`\n=== ${res.label} (${secs}s, ${tag}) ===`);
  if (res.output.trim()) process.stdout.write(res.output.endsWith('\n') ? res.output : `${res.output}\n`);
}

async function main() {
  const totalStart = Date.now();
  const args = new Set(process.argv.slice(2));
  if (args.has('--help') || args.has('-h')) {
    console.log(
      'Usage: node tool/ci/verify_all.mjs [--quick] [--changed] [--install] [--force-build] [--tool-tests]\n' +
        '  --quick        Skip headless browser tests (react test + agent_smoke)\n' +
        '  --changed      Skip functions/cloudflare checks when those directories have no changes vs origin/main\n' +
        '  --install      Run npm ci in parallel for any package missing node_modules before checking\n' +
        '  --force-build  Always run vite build even when react/dist matches the current source fingerprint\n' +
        '  --tool-tests   Run only discovered tool/*.test.mjs and tool/ci/*.test.mjs unit tests',
    );
    process.exit(0);
  }

  const toolUnitTests = listToolUnitTests();
  if (args.has('--tool-tests')) {
    const res = spawnSync(process.execPath, ['--test', '--test-reporter=dot', ...toolUnitTests], {
      stdio: 'inherit',
      timeout: TOOL_TEST_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    });
    if (res.error && res.error.code === 'ETIMEDOUT') {
      console.error(`\n[verify_all] tool unit tests timed out after ${TOOL_TEST_TIMEOUT_MS / 1000}s`);
      process.exit(1);
    }
    process.exit(res.status ?? 1);
  }

  const quick = args.has('--quick');
  const changedOnly = args.has('--changed');
  const autoInstall = args.has('--install');
  const forceBuild = args.has('--force-build') || Boolean(process.env.CI);
  const scopes = changedOnly ? selectScopes(listChangedFiles()) : { functions: true, cloudflare: true };
  const npmCmd = process.platform === 'win32' ? 'cmd.exe' : 'npm';
  const npmArgs = (...a) => (process.platform === 'win32' ? ['/d', '/s', '/c', 'npm', ...a] : a);

  const requiredDirs = ['react', ...(scopes.functions ? ['functions'] : []), ...(scopes.cloudflare ? ['cloudflare'] : [])];
  const missingDeps = requiredDirs.filter(
    (dir) => !existsSync(resolve(dir, 'node_modules')) || (autoInstall && depsStale(dir)),
  );
  if (missingDeps.length > 0) {
    if (!autoInstall) {
      console.error(
        `[verify_all] missing node_modules in: ${missingDeps.join(', ')}.\n` +
          `Run: node tool/ci/verify_all.mjs --install (or ${missingDeps.map((d) => `npm --prefix ${d} ci`).join(' && ')})`,
      );
      process.exit(1);
    }
    const installResults = await Promise.all(
      missingDeps.map((dir) =>
        runStepAsync(`install ${dir}`, npmCmd, npmArgs('--prefix', dir, 'ci', '--prefer-offline', '--no-audit', '--no-fund')),
      ),
    );
    for (const res of installResults) {
      printStepResult(res);
      if (res.status !== 0) {
        console.error(`\n[verify_all] FAILED at: ${res.label}`);
        process.exit(res.status);
      }
    }
  }

  // Phase 1: run vite build -> regression guards (needs react/dist) in parallel with typecheck, lint, and backend checks.
  // Skip vite build locally when react/dist already matches the exact SHA-256 source fingerprint.
  const buildAndGuards = (async () => {
    const results = [];
    const distFresh = !forceBuild && checkDist(resolve('react')) === null;
    if (distFresh) {
      const skipped = {
        label: 'react build (cached)',
        status: 0,
        ms: 0,
        output: '[dist] OK: react/dist matches the current source fingerprint; skipping vite build.\n',
      };
      printStepResult(skipped);
      results.push(skipped);
    } else {
      const build = await runStepAsync('react build', npmCmd, npmArgs('--prefix', 'react', 'run', 'build:vite'));
      printStepResult(build);
      results.push(build);
      if (build.status !== 0) return results;
    }
    const guards = await runStepAsync('regression guards', process.execPath, ['tool/ci/run_checks.mjs']);
    printStepResult(guards);
    results.push(guards);
    return results;
  })();

  const parallelStatic = [
    ['react typecheck', npmCmd, npmArgs('--prefix', 'react', 'run', 'typecheck')],
    ['react lint', npmCmd, npmArgs('--prefix', 'react', 'run', 'lint')],
    ['tool unit tests', process.execPath, ['--test', '--test-reporter=dot', ...toolUnitTests]],
    ['verify-gate rules', process.execPath, ['--experimental-strip-types', '--test', '--test-reporter=dot', '.pi/extensions/everglow_verify_gate/rules.test.ts']],
  ];
  if (scopes.functions) parallelStatic.push(['functions verify', npmCmd, npmArgs('--prefix', 'functions', 'run', 'verify')]);
  if (scopes.cloudflare) parallelStatic.push(['cloudflare tests', npmCmd, npmArgs('--prefix', 'cloudflare', 'test')]);

  const staticPromises = parallelStatic.map(async ([label, cmd, cmdArgs]) => {
    const res = await runStepAsync(label, cmd, cmdArgs);
    printStepResult(res);
    return res;
  });

  const [buildChain, ...staticResults] = await Promise.all([buildAndGuards, ...staticPromises]);
  const phase1Failed = [...buildChain, ...staticResults].find((r) => r.status !== 0);
  if (phase1Failed) {
    console.error(`\n[verify_all] FAILED at: ${phase1Failed.label}`);
    process.exit(phase1Failed.status);
  }

  // Phase 2: browser suites after react/dist is built. Run react browser tests first
  // to avoid Chrome CPU contention, then run the two lightweight CDP smoke steps in parallel.
  if (!quick) {
    const reactBrowser = await runStepAsync(
      'react browser tests',
      npmCmd,
      npmArgs('--prefix', 'react', 'test'),
      BROWSER_STEP_TIMEOUT_MS,
    );
    printStepResult(reactBrowser);
    if (reactBrowser.status !== 0) {
      console.error(`\n[verify_all] FAILED at: ${reactBrowser.label}`);
      process.exit(reactBrowser.status);
    }

    const smokeResults = await Promise.all([
      runStepAsync('agent smoke unit test', process.execPath, ['--test', '--test-reporter=dot', 'tool/ci/agent_smoke.test.mjs'], BROWSER_STEP_TIMEOUT_MS),
      runStepAsync('agent smoke', process.execPath, ['tool/agent_smoke.mjs', 'react/dist'], BROWSER_STEP_TIMEOUT_MS),
    ]);
    for (const res of smokeResults) {
      printStepResult(res);
      if (res.status !== 0) {
        console.error(`\n[verify_all] FAILED at: ${res.label}`);
        process.exit(res.status);
      }
    }
  }

  const totalSec = ((Date.now() - totalStart) / 1000).toFixed(1);
  const flags = [quick && '--quick', changedOnly && '--changed'].filter(Boolean).join(', ');
  console.log(`\n[verify_all] ALL CHECKS PASSED in ${totalSec}s.${flags ? ` (${flags})` : ''}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
