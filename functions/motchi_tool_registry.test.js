'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MOTCHI_TOOLS } = require('./motchi_tool_schemas.js');
const {
  TOOL_NAMES,
  TOOL_REGISTRY,
  getToolDefinition,
  isWriteTool,
  requiresToolConfirmation,
  isIdempotentCreateTool,
} = require('./motchi_tool_registry.js');
const { TOOL_EXECUTORS } = require('./motchi_exec_tools.js');

test('TOOL_REGISTRY derives every schema, policy, and matches TOOL_EXECUTORS 1:1', () => {
  assert.equal(TOOL_NAMES.length, MOTCHI_TOOLS.length);
  assert.equal(TOOL_REGISTRY.size, MOTCHI_TOOLS.length);
  for (const name of TOOL_NAMES) {
    const def = getToolDefinition(name);
    assert.ok(def, `missing registry entry for ${name}`);
    assert.equal(typeof TOOL_EXECUTORS[name], 'function', `missing executor for ${name}`);
  }
  assert.equal(isWriteTool('edit_trip'), true);
  assert.equal(isWriteTool('get_trips'), false);
  assert.equal(requiresToolConfirmation('delete_memory'), true);
  assert.equal(requiresToolConfirmation('save_profile_note'), true);
  assert.equal(requiresToolConfirmation('add_trip'), false);
  assert.equal(isIdempotentCreateTool('add_trip'), true);
  assert.equal(isIdempotentCreateTool('get_trips'), false);
});
