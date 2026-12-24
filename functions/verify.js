'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const eslintBin = path.join(__dirname, 'node_modules', 'eslint', 'bin', 'eslint.js');

const steps = [
  {
    label: 'lint',
    args: [eslintBin, '.', '--cache', '--cache-location', 'node_modules/.cache/.eslintcache', '--max-warnings=0'],
  },
  { label: 'test', args: ['--test'] },
  { label: 'syntax', args: ['--check', 'index.js'] },
  { label: 'eval_gate', args: ['eval_gate.js'] },
];

function runStep(step) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, step.args, { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', (error) => {
      resolve({ label: step.label, status: 1, out, err: `${err}${error.message}\n` });
    });
    child.on('close', (code) => {
      resolve({ label: step.label, status: code ?? 1, out, err });
    });
  });
}

Promise.all(steps.map(runStep)).then((results) => {
  let exitCode = 0;
  for (const res of results) {
    if (res.out) process.stdout.write(res.out);
    if (res.err) process.stderr.write(res.err);
    if (res.status !== 0 && exitCode === 0) exitCode = res.status;
  }
  process.exitCode = exitCode;
});
