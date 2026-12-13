'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const systemFunctions = require('./system_functions');
const indexExports = require('./index');

test('system group exposes health + presence sweeper', () => {
  assert.equal(typeof systemFunctions.health, 'function');
  assert.equal(typeof systemFunctions.sweepStalePresence, 'function');
});

test('index re-exports the system group without renaming', () => {
  assert.equal(indexExports.health, systemFunctions.health);
  assert.equal(indexExports.sweepStalePresence, systemFunctions.sweepStalePresence);
});

test('old-session prune bounds endedAt on both sides so nulls cannot starve the limit', () => {
  const wheres = [];
  const query = {
    where(field, op, value) {
      wheres.push([field, op, value]);
      return query;
    },
    limit(n) {
      wheres.push(['limit', n]);
      return query;
    },
  };
  const db = {
    collection(name) {
      wheres.push(['collection', name]);
      return query;
    },
  };
  const epoch = { kind: 'epoch' };
  const cutoff = { kind: 'cutoff' };
  const built = systemFunctions.oldClosedSessionPruneQuery(db, epoch, cutoff);
  assert.equal(built, query);
  assert.deepEqual(wheres, [
    ['collection', 'presence_sessions'],
    ['endedAt', '>', epoch],
    ['endedAt', '<', cutoff],
    ['limit', 250],
  ]);
});

test('orphan active session query bounds lastSeenAt so stale sessions can be pruned', () => {
  const wheres = [];
  const query = {
    where(field, op, value) {
      wheres.push([field, op, value]);
      return query;
    },
    limit(n) {
      wheres.push(['limit', n]);
      return query;
    },
  };
  const db = {
    collection(name) {
      wheres.push(['collection', name]);
      return query;
    },
  };
  const cutoff = { kind: 'cutoff' };
  const built = systemFunctions.orphanActiveSessionQuery(db, cutoff);
  assert.equal(built, query);
  assert.deepEqual(wheres, [
    ['collection', 'presence_sessions'],
    ['lastSeenAt', '<', cutoff],
    ['limit', 250],
  ]);
});

test('deploy surface still includes core + system functions', () => {
  const names = Object.keys(indexExports);
  for (const expected of [
    'health',
    'sweepStalePresence',
    'proxyTmdb',
    'proxyLastfm',
    'proxyAIv2',
    'verifyPasscode',
  ]) {
    assert.ok(names.includes(expected), `missing export: ${expected}`);
  }
});
