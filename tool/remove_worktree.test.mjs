import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkOwnership, removeWorktree} from './remove_worktree.mjs';

const now = Date.now();
const target = 'C:/Users/Admin/.t3/worktrees/Everglow/task';
const owner = {threadId:'owner',worktreePath:target,settled:false,archived:false,status:'completed'};
const inventory = (threads = [owner]) => ({complete:true,capturedAt:new Date(now).toISOString(),threads});

test('merged/idle/completed threads still own their folder until settled', () => {
  for (const status of ['idle', 'completed', 'running', 'waiting']) {
    assert.throws(() => checkOwnership(inventory([{...owner,status}]), target, now), /belongs to thread/);
  }
  assert.throws(() => checkOwnership(inventory(), target.replaceAll('/', '\\'), now), /belongs to thread/);
  assert.doesNotThrow(() => checkOwnership(inventory([{...owner,settled:true}]), target, now));
  assert.throws(() => checkOwnership(inventory([{...owner,settled:true,status:'running'}]), target, now), /belongs/);
});

test('removeWorktree rejects targets outside the T3 root and non-worktree folders', (t) => {
  const root = join(process.env.USERPROFILE || process.env.HOME, '.t3/worktrees/Everglow');
  if (!existsSync(root)) { t.skip('T3 worktree root not present on this machine'); return; }
  const outside = mkdtempSync(join(tmpdir(), 'rw-outside-'));
  try {
    assert.throws(() => removeWorktree(outside, 'unused.json'), /directly inside the Everglow T3 worktree folder/);
  } finally { rmSync(outside, {recursive: true, force: true}); }
  const inside = mkdtempSync(join(root, 'rw-test-'));
  try {
    assert.throws(() => removeWorktree(inside, 'unused.json'), /not a linked Git worktree/);
  } finally { rmSync(inside, {recursive: true, force: true}); }
});

test('missing, incomplete, stale and future inventories cannot authorize cleanup', () => {
  for (const value of [{}, {...inventory(),complete:false}, inventory([{}]),
    {...inventory(),capturedAt:new Date(now-31000).toISOString()},
    {...inventory(),capturedAt:new Date(now+1000).toISOString()}]) {
    assert.throws(() => checkOwnership(value, target, now));
  }
});
