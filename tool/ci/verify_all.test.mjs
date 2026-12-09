import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BROWSER_STEP_TIMEOUT_MS,
  listToolUnitTests,
  runStepAsync,
  selectScopes,
  STEP_TIMEOUT_MS,
  TOOL_TEST_TIMEOUT_MS,
} from './verify_all.mjs';
import { checkDist, computeSourceFingerprint } from '../../react/tools/check_dist.mjs';

test('listToolUnitTests discovers tool and tool/ci tests and excludes browser-only agent_smoke.test.mjs', () => {
  const files = listToolUnitTests();
  assert.ok(files.includes('tool/capture_proof.test.mjs'), 'should include tool/capture_proof.test.mjs');
  assert.ok(files.includes('tool/migrate_journal_dates.test.mjs'), 'should include tool/migrate_journal_dates.test.mjs');
  assert.ok(files.includes('tool/ci/run_checks.test.mjs'), 'should include tool/ci/run_checks.test.mjs');
  assert.ok(files.includes('tool/ci/verify_all.test.mjs'), 'should auto-discover itself');
  assert.ok(!files.includes('tool/ci/agent_smoke.test.mjs'), 'should leave browser-only agent_smoke.test.mjs to the browser stage');
});

test('selectScopes skips untouched backend packages and enables all on tool/ci, unknown, or empty diffs', () => {
  assert.deepEqual(selectScopes(['react/src/App.tsx']), { functions: false, cloudflare: false });
  assert.deepEqual(selectScopes(['functions/index.js']), { functions: true, cloudflare: false });
  assert.deepEqual(selectScopes(['functions/hls_player.js']), { functions: true, cloudflare: true });
  assert.deepEqual(selectScopes(['cloudflare/src/index.js']), { functions: false, cloudflare: true });
  assert.deepEqual(selectScopes(['tool/ci/verify_all.mjs']), { functions: true, cloudflare: true });
  assert.deepEqual(selectScopes(['infra/new.tf']), { functions: true, cloudflare: true });
  assert.deepEqual(selectScopes(null), { functions: true, cloudflare: true });
});

test('runStepAsync kills a hung step instead of hanging forever (B3)', async () => {
  const started = Date.now();
  const res = await runStepAsync(
    'hung-step',
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000)'],
    400,
  );
  const elapsed = Date.now() - started;
  assert.equal(res.status, 1, 'timed-out step must fail');
  assert.match(res.output, /timed out after/);
  assert.ok(elapsed < 5000, `step should be killed promptly, took ${elapsed}ms`);
  assert.ok(STEP_TIMEOUT_MS >= 60_000 && BROWSER_STEP_TIMEOUT_MS >= STEP_TIMEOUT_MS && TOOL_TEST_TIMEOUT_MS >= 60_000);
});

test('checkDist uses source fingerprint across react/src, config, assets, and web while ignoring env/dotfiles', () => {
  const repo = mkdtempSync(join(tmpdir(), 'check-dist-'));
  const root = join(repo, 'react');
  try {
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'dist'), { recursive: true });
    mkdirSync(join(repo, 'assets'), { recursive: true });
    mkdirSync(join(repo, 'web'), { recursive: true });
    writeFileSync(join(root, 'index.html'), '<html></html>');
    writeFileSync(join(root, 'tsconfig.json'), '{}');
    writeFileSync(join(root, 'package-lock.json'), '{}');
    writeFileSync(join(root, 'src', 'main.ts'), 'export const v = 1;');
    writeFileSync(join(repo, 'assets', 'seed.json'), '{"v":1}');
    writeFileSync(join(repo, 'web', 'embed.js'), 'console.log(1);');
    writeFileSync(join(root, 'dist', 'version.json'), JSON.stringify({ build: '6.4.0-deadbeef' }));
    writeFileSync(join(root, 'dist', '.source-fingerprint'), `${computeSourceFingerprint(root)}\n`);

    assert.equal(checkDist(root), null, 'matching fingerprint should pass regardless of git SHA');

    writeFileSync(join(repo, 'assets', 'env.txt'), 'SECRET=1');
    writeFileSync(join(repo, 'assets', '.DS_Store'), 'x');
    assert.equal(checkDist(root), null, 'local env.txt and dotfiles must not affect fingerprint');

    for (const [file, next] of [
      [join(root, 'src', 'main.ts'), 'export const v = 2;'],
      [join(root, 'tsconfig.json'), '{"compilerOptions":{}}'],
      [join(root, 'package-lock.json'), '{"lockfileVersion":3}'],
      [join(repo, 'assets', 'seed.json'), '{"v":2}'],
      [join(repo, 'web', 'embed.js'), 'console.log(2);'],
    ]) {
      writeFileSync(file, next);
      assert.match(checkDist(root) ?? '', /changed after react\/dist was built/, `mutating ${file} should invalidate dist`);
      writeFileSync(join(root, 'dist', '.source-fingerprint'), `${computeSourceFingerprint(root)}\n`);
      assert.equal(checkDist(root), null);
    }
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
