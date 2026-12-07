// Fails fast when react/dist is missing or older than the code, so the browser
// suites never report a stale build as a test failure.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIST = join(ROOT, 'dist');
const FINGERPRINT_FILE = '.source-fingerprint';
const fix = 'Run `npm --prefix react run build` first.';

function newestMtime(dir) {
  let newest = 0;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    newest = Math.max(newest, st.isDirectory() ? newestMtime(full) : st.mtimeMs);
  }
  return newest;
}

function walkFilesSorted(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.') || name === 'env.txt' || /\.env(?:$|\.)/i.test(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkFilesSorted(full, out);
    else out.push(full);
  }
  return out;
}

/** Deterministic SHA-256 of the source, config, asset, and web shell inputs that determine `react/dist`. */
export function computeSourceFingerprint(reactRoot = ROOT) {
  const hash = createHash('sha256');
  const rootAbs = resolve(reactRoot);
  const repoAbs = resolve(rootAbs, '..');
  const topFiles = ['index.html', 'vite.config.ts', 'tsconfig.json', 'package.json', 'package-lock.json'].map((f) =>
    join(rootAbs, f),
  );
  const files = [
    ...topFiles,
    ...walkFilesSorted(join(rootAbs, 'src')),
    ...walkFilesSorted(join(repoAbs, 'assets')),
    ...walkFilesSorted(join(repoAbs, 'web')),
  ];
  for (const full of files) {
    if (!existsSync(full)) continue;
    const rel = relative(repoAbs, full).replace(/\\/g, '/');
    hash.update(rel);
    hash.update('\0');
    hash.update(readFileSync(full));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function checkDist(reactRoot = ROOT) {
  const distDir = join(resolve(reactRoot), 'dist');
  const versionFile = join(distDir, 'version.json');
  if (!existsSync(versionFile)) return 'react/dist/version.json is missing.';

  const fpFile = join(distDir, FINGERPRINT_FILE);
  if (existsSync(fpFile)) {
    const builtFp = readFileSync(fpFile, 'utf8').trim();
    const currentFp = computeSourceFingerprint(reactRoot);
    if (builtFp === currentFp) return null;
    return 'react source files changed after react/dist was built.';
  }

  const { build = '' } = JSON.parse(readFileSync(versionFile, 'utf8'));
  let sha = '';
  try {
    sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: reactRoot, encoding: 'utf8' }).trim();
  } catch {
    // outside git: the source-time check below still applies
  }
  if (sha && !build.includes(sha)) return `react/dist was built from another commit (${build}), HEAD is ${sha}.`;
  const builtAt = statSync(versionFile).mtimeMs;
  if (newestMtime(join(reactRoot, 'src')) > builtAt) return 'react/src changed after react/dist was built.';
  return null;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problem = checkDist(ROOT);
  if (problem) {
    console.error(`[dist] stale build: ${problem} ${fix}`);
    process.exit(1);
  }
  console.log('[dist] OK: react/dist matches the current code.');
}
