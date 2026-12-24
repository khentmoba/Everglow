// Runs fast pure-JS tests at full parallelism, then caps headless Chrome test
// concurrency so local worktrees and CI runners avoid launching 8-10 browsers
// at once. Override the cap with EVERGLOW_BROWSER_CONCURRENCY=<n>.
// Optional flags: --unit-only, --browser-only, --shard <index>/<total> (1-based).
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS_DIR = fileURLToPath(new URL('.', import.meta.url));
const REACT_ROOT = fileURLToPath(new URL('../', import.meta.url));
const BROWSER_RE = /\bfrom\s+['"]playwright-core['"]|chromium\.launch\b|_harness\.mjs\b/;

// Approximate runtime weights (seconds on 4-vCPU CI) so balanced sharding
// spreads the heaviest headless-Chrome suites evenly across shards.
const BROWSER_WEIGHTS = {
  'tools/manga_reader.test.mjs': 40,
  'tools/regressions.test.mjs': 26,
  'tools/media_regressions.test.mjs': 24,
  'tools/shell.test.mjs': 13,
  'tools/player.test.mjs': 11,
};

function parseArgs(argv) {
  let unitOnly = false;
  let browserOnly = false;
  let shard = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--unit-only') unitOnly = true;
    else if (arg === '--browser-only') browserOnly = true;
    else if (arg === '--shard' || arg.startsWith('--shard=')) {
      const raw = arg === '--shard' ? argv[++i] : arg.slice('--shard='.length);
      const m = /^(\d+)\/(\d+)$/.exec(String(raw || ''));
      if (!m) {
        console.error(`[react/test] invalid --shard "${raw}" (expected <index>/<total>, 1-based)`);
        process.exit(1);
      }
      const index = Number(m[1]);
      const total = Number(m[2]);
      if (index < 1 || total < 1 || index > total) {
        console.error(`[react/test] --shard ${index}/${total} out of range`);
        process.exit(1);
      }
      shard = { index, total };
    }
  }
  return { unitOnly, browserOnly, shard };
}

function selectShard(files, { index, total }) {
  const buckets = Array.from({ length: total }, () => ({ weight: 0, files: [] }));
  const sorted = [...files].sort((a, b) => {
    const diff = (BROWSER_WEIGHTS[b] ?? 8) - (BROWSER_WEIGHTS[a] ?? 8);
    return diff !== 0 ? diff : a.localeCompare(b);
  });
  for (const file of sorted) {
    let lightest = buckets[0];
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i].weight < lightest.weight) lightest = buckets[i];
    }
    lightest.files.push(file);
    lightest.weight += BROWSER_WEIGHTS[file] ?? 8;
  }
  return buckets[index - 1].files.sort();
}

const { unitOnly, browserOnly, shard } = parseArgs(process.argv.slice(2));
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

function runSuite(label, files, extraArgs = [], extraEnv = {}) {
  if (files.length === 0) return 0;
  const res = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--test', ...extraArgs, ...files],
    { cwd: REACT_ROOT, stdio: 'inherit', env: { ...process.env, ...extraEnv } },
  );
  if (res.error) {
    console.error(`[react/test] failed to spawn ${label}: ${res.error.message}`);
    return 1;
  }
  return res.status ?? 1;
}

if (!browserOnly && (!shard || shard.index === 1)) {
  const unitStatus = runSuite('unit tests', unitTests);
  if (unitStatus !== 0) process.exit(unitStatus);
}

if (!unitOnly) {
  const selectedBrowser = shard ? selectShard(browserTests, shard) : browserTests;
  const intraEnv =
    shard && selectedBrowser.length <= 2 && !process.env.EVERGLOW_INTRA_CONCURRENCY
      ? { EVERGLOW_INTRA_CONCURRENCY: '4' }
      : {};
  if (shard) {
    console.log(`[react/test] shard ${shard.index}/${shard.total}: ${selectedBrowser.join(', ') || '(empty)'}`);
  }
  const browserStatus = runSuite(
    'browser tests',
    selectedBrowser,
    [`--test-concurrency=${browserConcurrency}`],
    intraEnv,
  );
  process.exit(browserStatus);
}

process.exit(0);
