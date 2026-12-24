import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {selectChecks} from './changes.mjs';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');

for (const paths of [[], ['README.md'], ['lib/features/anime/player.dart'], ['functions/index.js'], ['firestore.rules']]) {
  test(`deployment prerequisites cannot be skipped for ${JSON.stringify(paths)}`, () => {
    const checks = selectChecks(paths);
    for (const key of ['app', 'web', 'backend', 'audit']) assert.equal(checks[key], true, key);
  });
}

test('PR and deployment use the same backend verification and locked install', () => {
  for (const workflow of ['quality', 'deploy']) {
    const source = read(`.github/workflows/${workflow}.yml`);
    assert.match(source, /working-directory: functions\r?\n\s+run: npm ci/);
    assert.match(source, /run: npm run verify/);
    assert.doesNotMatch(source, /run: npm install\s*$/m);
    assert.doesNotMatch(source, /npm install -g firebase-tools\s*$/m);
    assert.match(source, /firebase-tools@15\b/);
  }
  const deploy = read('.github/workflows/deploy.yml');
  assert.match(deploy, /cancel-in-progress: false/);
  assert.match(deploy, /runs-on: ubuntu-24\.04/);
  assert.match(deploy, /timeout-minutes:/);
  const quality = read('.github/workflows/quality.yml');
  assert.match(quality, /working-directory: react\r?\n\s+run: npm audit --omit=dev --audit-level=moderate/);
  assert.match(read('.github/workflows/dependency_audit.yml'), /working-directory: react[\s\S]*?run: npm audit --omit=dev --audit-level=moderate/);
  const {scripts} = JSON.parse(read('functions/package.json'));
  assert.equal(scripts.verify, 'node verify.js', 'functions verify should run functions/verify.js');
  const verifySrc = read('functions/verify.js');
  for (const needle of ["'--max-warnings=0'", "'--test'", "'--check', 'index.js'", "'eval_gate.js'"]) {
    assert.ok(verifySrc.includes(needle), `functions/verify.js must run ${needle}`);
  }
  // npm audit stays out of the always-run verify (it needs network and
  // flakes the local gate); dependency_audit.yml owns it instead.
  assert.ok(!scripts.verify.includes('npm audit') && !verifySrc.includes('audit'), 'functions verify must not run npm audit; dependency_audit.yml owns it');
  assert.match(read('.github/workflows/dependency_audit.yml'), /working-directory: functions[\s\S]*?run: npm audit --omit=dev --audit-level=moderate/);
});

test('a merge to main deploys the streaming Worker, tested before and smoked after', () => {
  const source = read('.github/workflows/deploy_worker.yml');
  assert.match(source, /push:\s*\n\s+branches: \[main\]/);
  assert.match(source, /- 'cloudflare\/\*\*'/);
  assert.match(source, /- 'functions\/hls_player\.js'/);
  assert.match(source, /cancel-in-progress: false/);
  const order = ['run: npm ci', 'run: npm test', '--save "$RUNNER_TEMP/smoke-before.json"', 'npx wrangler deploy',
    '--compare "$RUNNER_TEMP/smoke-before.json"'].map(step => {
    const at = source.indexOf(step);
    assert.ok(at >= 0, `deploy_worker.yml must run ${step}`);
    return at;
  });
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'test, baseline smoke, deploy, then compare');
  const {scripts} = JSON.parse(read('cloudflare/package.json'));
  assert.match(scripts.test, /src\/\*\.test\.js/);
  assert.match(read('.github/workflows/quality.yml'), /node --test "cloudflare\/src\/\*\.test\.js"/);
});

test('a PR body edit re-runs only the contract, never the full Quality suite', () => {
  const quality = read('.github/workflows/quality.yml');
  const types = quality.match(/types: \[([^\]]*)\]/)[1];
  assert.doesNotMatch(types, /edited|ready_for_review|converted_to_draft/);
  assert.doesNotMatch(quality, /pr_contract\.mjs/);
  const contract = read('.github/workflows/pr_contract.yml');
  assert.match(contract.match(/types: \[([^\]]*)\]/)[1], /edited/);
  assert.match(contract, /run: node tool\/ci\/pr_contract\.mjs/);
});
