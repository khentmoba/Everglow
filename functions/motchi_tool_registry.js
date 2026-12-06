'use strict';

// Single deep tool-definition & policy registry derived directly from MOTCHI_TOOLS.
// Replaces duplicated TOOL_NAMES arrays and scattered name-regex policy checks.
const { MOTCHI_TOOLS } = require('./motchi_tool_schemas.js');

const WRITE_PREFIX_RE = /^(add_|save_|set_|create_|edit_|update_|delete_|remove_|cancel_|complete_|mark_|log_|pin_|send_|remember_)/;
const CONFIRMATION_TOOLS = new Set(['save_profile_note']);
const CONFIRMATION_PREFIX_RE = /^(delete_|remove_|cancel_)/;
const IDEMPOTENT_CREATE_NAMES = new Set([
  'add_to_watchlist',
  'create_reminder',
  'add_calendar_event',
  'save_to_starlight_jar',
  'create_journal_entry',
  'add_bucket_item',
  'add_trip',
  'add_trip_pin',
  'add_subscription',
  'remember_fact',
]);

const TOOL_REGISTRY = new Map();

for (const entry of MOTCHI_TOOLS) {
  const fn = entry?.function;
  if (!fn || !fn.name) continue;
  const name = fn.name;
  TOOL_REGISTRY.set(name, Object.freeze({
    name,
    schema: entry,
    isWrite: WRITE_PREFIX_RE.test(name),
    requiresConfirmation: CONFIRMATION_PREFIX_RE.test(name) || CONFIRMATION_TOOLS.has(name),
    idempotentCreate: IDEMPOTENT_CREATE_NAMES.has(name),
  }));
}

const TOOL_NAMES = Object.freeze([...TOOL_REGISTRY.keys()]);

function getToolDefinition(name) {
  return TOOL_REGISTRY.get(String(name)) || null;
}

function isWriteTool(name) {
  const def = TOOL_REGISTRY.get(String(name));
  return def ? def.isWrite : WRITE_PREFIX_RE.test(String(name));
}

function requiresToolConfirmation(name) {
  const def = TOOL_REGISTRY.get(String(name));
  return def ? def.requiresConfirmation : false;
}

function isIdempotentCreateTool(name) {
  const def = TOOL_REGISTRY.get(String(name));
  return def ? def.idempotentCreate : false;
}

module.exports = {
  TOOL_REGISTRY,
  TOOL_NAMES,
  getToolDefinition,
  isWriteTool,
  requiresToolConfirmation,
  isIdempotentCreateTool,
};
