// Unified local verification entrypoint for Everglow.
// Checks node_modules (or installs them with --install), then runs react, functions, cloudflare, and tool/ci checks.
// Usage: node tool/ci/verify_all.mjs [--quick] [--changed] [--install] [--tool-tests]
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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
      const out = execFileSync('git', args, { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      for (const line of out.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) files.add(trimmed.replace(/\\/g, '/'));
      }
    } catch {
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

function runStepAsync(label, cmd, cmdArgs) {
  const start = Date.now();
  return new Promise((resolveStep) => {
    const child = spawn(cmd, cmdArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => chunks.push(d));
    child.on('error', (err) => {
      resolveStep({ label, status: 1, ms: Date.now() - start, output: String(err.message || err) });
    });
    child.on('close', (code) => {
      resolveStep({ label, status: code ?? 1, ms: Date.now() - start, output: Buffer.concat(chunks).toString('utf8') });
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
      'Usage: node tool/ci/verify_all.mjs [--quick] [--changed] [--install] [--tool-tests]\n' +
        '  --quick       Skip headless browser tests (react test + agent_smoke)\n' +
        '  --changed     Skip functions/cloudflare checks when those directories have no changes vs origin/main\n' +
        '  --install     Run npm ci in parallel for any package missing node_modules before checking\n' +
        '  --tool-tests  Run only discovered tool/*.test.mjs and tool/ci/*.test.mjs unit tests',
    );
    process.exit(0);
  }

  const toolUnitTests = listToolUnitTests();
  if (args.has('--tool-tests')) {
    const res = spawnSync(process.execPath, ['--test', '--test-reporter=dot', ...toolUnitTests], {
      stdio: 'inherit',
    });
    process.exit(res.status ?? 1);
  }

  const quick = args.has('--quick');
  const changedOnly = args.has('--changed');
  const autoInstall = args.has('--install');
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

  // Phase 1: run typecheck -> vite build -> regression guards (needs react/dist) alongside independent checks.
  const typecheckAndBuild = (async () => {
    const tc = await runStepAsync('react typecheck', npmCmd, npmArgs('--prefix', 'react', 'run', 'typecheck'));
    printStepResult(tc);
    if (tc.status !== 0) return [tc];
    const build = await runStepAsync('react build', npmCmd, npmArgs('--prefix', 'react', 'run', 'build:vite'));
    printStepResult(build);
    if (build.status !== 0) return [tc, build];
    const guards = await runStepAsync('regression guards', process.execPath, ['tool/ci/run_checks.mjs']);
    printStepResult(guards);
    return [tc, build, guards];
  })();

  const parallelStatic = [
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

  const [buildChain, ...staticResults] = await Promise.all([typecheckAndBuild, ...staticPromises]);
  const phase1Failed = [...buildChain, ...staticResults].find((r) => r.status !== 0);
  if (phase1Failed) {
    console.error(`\n[verify_all] FAILED at: ${phase1Failed.label}`);
    process.exit(phase1Failed.status);
  }

  // Phase 2: browser suites after react/dist is built (run sequentially to avoid Chrome CPU contention).
  if (!quick) {
    const browserSteps = [
      ['react browser tests', npmCmd, npmArgs('--prefix', 'react', 'test')],
      ['agent smoke unit test', process.execPath, ['--test', '--test-reporter=dot', 'tool/ci/agent_smoke.test.mjs']],
      ['agent smoke', process.execPath, ['tool/agent_smoke.mjs', 'react/dist']],
    ];
    for (const [label, cmd, cmdArgs] of browserSteps) {
      const res = await runStepAsync(label, cmd, cmdArgs);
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
