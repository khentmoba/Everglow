// Unified local verification entrypoint for Everglow.
// Checks node_modules (or installs them with --install), then runs react, functions, cloudflare, and tool/ci checks.
// Usage: node tool/ci/verify_all.mjs [--quick] [--install] [--tool-tests]
import { spawnSync } from 'node:child_process';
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

function depsStale(dir) {
  const modulesDir = resolve(dir, 'node_modules');
  if (!existsSync(modulesDir)) return true;
  const marker = resolve(modulesDir, '.package-lock.json');
  const lock = resolve(dir, 'package-lock.json');
  if (!existsSync(marker) || !existsSync(lock)) return true;
  return statSync(lock).mtimeMs > statSync(marker).mtimeMs;
}

function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--help') || args.has('-h')) {
    console.log(
      'Usage: node tool/ci/verify_all.mjs [--quick] [--install] [--tool-tests]\n' +
        '  --quick       Skip headless browser tests (react test + agent_smoke)\n' +
        '  --install     Run npm ci for any package missing node_modules before checking\n' +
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
  const autoInstall = args.has('--install');
  const npmCmd = process.platform === 'win32' ? 'cmd.exe' : 'npm';
  const npmArgs = (...a) => (process.platform === 'win32' ? ['/d', '/s', '/c', 'npm', ...a] : a);

  const missingDeps = ['react', 'functions', 'cloudflare'].filter(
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
    for (const dir of missingDeps) {
      console.log(`\n=== install ${dir} ===`);
      const res = spawnSync(npmCmd, npmArgs('--prefix', dir, 'ci'), { stdio: 'inherit' });
      if (res.status !== 0) {
        console.error(`\n[verify_all] FAILED at: install ${dir}`);
        process.exit(res.status ?? 1);
      }
    }
  }

  const steps = [
    ['react typecheck', npmCmd, npmArgs('--prefix', 'react', 'run', 'typecheck')],
    ['react lint', npmCmd, npmArgs('--prefix', 'react', 'run', 'lint')],
    ['react build', npmCmd, npmArgs('--prefix', 'react', 'run', 'build')],
    ['regression guards', process.execPath, ['tool/ci/run_checks.mjs']],
    ['tool unit tests', process.execPath, ['--test', '--test-reporter=dot', ...toolUnitTests]],
    ['verify-gate rules', process.execPath, ['--experimental-strip-types', '--test', '--test-reporter=dot', '.pi/extensions/everglow_verify_gate/rules.test.ts']],
    ['functions verify', npmCmd, npmArgs('--prefix', 'functions', 'run', 'verify')],
    ['cloudflare tests', npmCmd, npmArgs('--prefix', 'cloudflare', 'test')],
  ];

  if (!quick) {
    steps.push(
      ['react browser tests', npmCmd, npmArgs('--prefix', 'react', 'test')],
      ['agent smoke unit test', process.execPath, ['--test', '--test-reporter=dot', 'tool/ci/agent_smoke.test.mjs']],
      ['agent smoke', process.execPath, ['tool/agent_smoke.mjs', 'react/dist']],
    );
  }

  for (const [label, cmd, cmdArgs] of steps) {
    console.log(`\n=== ${label} ===`);
    const res = spawnSync(cmd, cmdArgs, { stdio: 'inherit' });
    if (res.status !== 0) {
      console.error(`\n[verify_all] FAILED at: ${label}`);
      process.exit(res.status ?? 1);
    }
  }

  console.log(quick ? '\n[verify_all] ALL CHECKS PASSED. (--quick: browser tests skipped)' : '\n[verify_all] ALL CHECKS PASSED.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
