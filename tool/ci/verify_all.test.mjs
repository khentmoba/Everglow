import test from 'node:test';
import assert from 'node:assert/strict';
import { listToolUnitTests } from './verify_all.mjs';

test('listToolUnitTests discovers tool and tool/ci tests and excludes browser-only agent_smoke.test.mjs', () => {
  const files = listToolUnitTests();
  assert.ok(files.includes('tool/capture_proof.test.mjs'), 'should include tool/capture_proof.test.mjs');
  assert.ok(files.includes('tool/migrate_journal_dates.test.mjs'), 'should include tool/migrate_journal_dates.test.mjs');
  assert.ok(files.includes('tool/ci/run_checks.test.mjs'), 'should include tool/ci/run_checks.test.mjs');
  assert.ok(files.includes('tool/ci/verify_all.test.mjs'), 'should auto-discover itself');
  assert.ok(!files.includes('tool/ci/agent_smoke.test.mjs'), 'should leave browser-only agent_smoke.test.mjs to the browser stage');
});
