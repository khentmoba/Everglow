'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { dedupeToolCalls, executeToolBatch, runNonStreamingTurn } = require('./motchi_turn.js');

test('runNonStreamingTurn enforces maxCalls budget and runs tool batches via adapter', async () => {
  let modelCalls = 0;
  const executed = [];
  const res = await runNonStreamingTurn({
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
    maxToolRounds: 8,
    maxCalls: 2,
    callModel: async () => {
      modelCalls++;
      if (modelCalls === 1) {
        return {
          ok: true,
          model: 'test-model',
          message: {
            content: null,
            tool_calls: [
              { id: 'c1', function: { name: 'get_trips', arguments: '{}' } },
              { id: 'c2', function: { name: 'get_trips', arguments: '{}' } }, // duplicate
            ],
          },
        };
      }
      return { ok: true, model: 'test-model', message: { content: 'All set!' } };
    },
    executeBatch: async (calls, tools) => {
      executed.push(...calls.map((c) => c.function.name));
      return executeToolBatch({
        calls,
        executeTool: async () => JSON.stringify({ trips: [] }),
        currentTools: tools,
      });
    },
  });

  assert.equal(res.firstRoundFailed, false);
  assert.equal(res.reply, 'All set!');
  assert.equal(res.interrupted, false);
  assert.equal(modelCalls, 2);
  assert.deepEqual(executed, ['get_trips'], 'duplicate tool call must be deduped');
});

test('runNonStreamingTurn stops when maxCalls budget is exhausted even if maxToolRounds is higher', async () => {
  let modelCalls = 0;
  const res = await runNonStreamingTurn({
    messages: [{ role: 'user', content: 'loop' }],
    tools: [],
    maxToolRounds: 8,
    maxCalls: 2,
    callModel: async () => {
      modelCalls++;
      return {
        ok: true,
        model: 'test-model',
        message: {
          content: null,
          tool_calls: [{ id: `c${modelCalls}`, function: { name: 'get_trips', arguments: `{"n":${modelCalls}}` } }],
        },
      };
    },
    executeBatch: async (calls, tools) =>
      executeToolBatch({
        calls,
        executeTool: async () => JSON.stringify({ ok: true }),
        currentTools: tools,
      }),
  });

  assert.equal(modelCalls, 2);
  assert.equal(res.interrupted, true);
});

test('runNonStreamingTurn marks interrupted when action-mismatch repair hits call budget', async () => {
  const res = await runNonStreamingTurn({
    messages: [{ role: 'user', content: 'add Inception' }],
    tools: [],
    maxToolRounds: 8,
    maxCalls: 1,
    callModel: async () => ({
      ok: true,
      model: 'test-model',
      message: { content: 'Added Inception to your watchlist!' },
    }),
    executeBatch: async () => ({ executedResults: [], nextTools: [] }),
    findActionMismatch: () => ({ name: 'watchlist', tool: 'add_to_watchlist' }),
  });

  assert.equal(res.firstRoundFailed, false);
  assert.equal(res.interrupted, true);
});

test('dedupeToolCalls drops identical tool+args pairs', () => {
  const seen = new Set();
  const calls = [
    { id: '1', function: { name: 'a', arguments: '{"x":1}' } },
    { id: '2', function: { name: 'a', arguments: '{"x":1}' } },
    { id: '3', function: { name: 'a', arguments: '{"x":2}' } },
  ];
  assert.deepEqual(dedupeToolCalls(calls, seen).map((c) => c.id), ['1', '3']);
});
