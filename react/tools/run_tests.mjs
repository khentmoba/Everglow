// Runs fast pure-JS tests at full parallelism, then caps headless Chrome test
// concurrency so local worktrees and CI runners avoid launching 8-10 browsers
// at once. Override the cap with EVERGLOW_BROWSER_CONCURRENCY=<n>.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS_DIR = fileURLToPath(new URL('.', import.meta.url));
const REACT_ROOT = fileURLToPath(new URL('../', import.meta.url));
const BROWSER_RE = /\bfrom\s+['"]playwright-core['"]|chromium\.launch\b|_harness\.mjs\b/;

const rawCap = Number(process.env.EVERGLOW_BROWSER_CONCURRENCY);
const browserConcurrency = Number.isInteger(rawCap) && rawCap > 0 ? rawCap : 3;

const allTests = readdirSync(TOOLS_DIR)
  .filter((name) => name.endsWith('.test.mjs'))
  .sort();

const unitTests = [];
const browserTests = [];
for (const name of allTests) {
  const src = readFileSync(join(TOOLS_DIR, name), 'utf8');
  if (BROWSER_RE.test(src)) browserTests.push(`tools/${name}`);
  else unitTests.push(`tools/${name}`);
}

function runSuite(label, files, extraArgs = []) {
  if (files.length === 0) return 0;
  const res = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--test', ...extraArgs, ...files],
    { cwd: REACT_ROOT, stdio: 'inherit' },
  );
  if (res.error) {
    console.error(`[react/test] failed to spawn ${label}: ${res.error.message}`);
    return 1;
  }
  return res.status ?? 1;
}

const unitStatus = runSuite('unit tests', unitTests);
if (unitStatus !== 0) process.exit(unitStatus);

const browserStatus = runSuite('browser tests', browserTests, [
  `--test-concurrency=${browserConcurrency}`,
]);
process.exit(browserStatus);
