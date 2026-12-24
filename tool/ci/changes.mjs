import {execFileSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const keys = ['app', 'browser', 'web', 'backend', 'security', 'audit'];
const full = () => Object.fromEntries(keys.map(key => [key, true]));

export function selectChecks(paths) {
  if (paths == null) return full();
  const checks = {app:true, browser:false, web:true, backend:true, security:false, audit:true};
  const enable = (...names) => names.forEach(name => { checks[name] = true; });
  for (const path of paths) {
    if (path.startsWith('.github/workflows/') || path.startsWith('tool/ci/')) return full();
    if (path.startsWith('functions/')) {
      enable('backend', 'security');
      if (/^functions\/package(?:-lock)?\.json$/.test(path)) enable('audit');
    } else if (['firebase.json', '.firebaserc'].includes(path)) {
      enable('web', 'backend', 'security');
    } else if (['firestore.rules', 'storage.rules', 'firestore.indexes.json', 'firebase.emulators.json'].includes(path)) {
      enable('security');
    } else if (path.startsWith('react/src/')) {
      enable('app', 'browser', 'web');
      if (/auth|access|permission|firebase|notifications/.test(path)) enable('security');
    } else if (path.startsWith('react/tools/')) {
      enable('app', 'web');
      if (path === 'react/tools/shell.test.mjs') enable('browser');
    } else if (path.startsWith('assets/') || path.startsWith('web/') || /^react\/(?:package(?:-lock)?\.json|vite\.config\.ts|tsconfig.*\.json|index\.html)$/.test(path)) {
      enable('app', 'browser', 'web');
    } else if (path === 'tool/agent_smoke.mjs') {
      enable('web');
    } else if (path.startsWith('cloudflare/')) {
      // Streaming Worker tests run unconditionally in the changes job; skip
      // Firestore/Storage emulator setup for Worker-only PRs.
    } else if (path.startsWith('tool/perf/') || path.startsWith('docs/') ||
        (path.startsWith('.agents/skills/') && path.endsWith('.md')) || /^[^/]+\.md$/.test(path) ||
        ['.gitignore', '.gitattributes', '.editorconfig', 'LICENSE', '.github/pull_request_template.md'].includes(path)) {
      // Guards still run; agents run browser tooling checks when these tools change.
    } else {
      return full();
    }
  }
  return checks;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let paths = null;
  if (process.env.BASE_SHA) {
    try {
      paths = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', process.env.BASE_SHA, 'HEAD', '--'],
        {encoding:'utf8', stdio:['ignore', 'pipe', 'pipe']}).split('\0').filter(Boolean);
    } catch {
      process.stderr.write('Could not read the PR diff; running all checks.\n');
    }
  }
  const output = Object.entries(selectChecks(paths)).map(([key, value]) => `${key}=${value}\n`).join('');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, output);
  process.stdout.write(output);
}
