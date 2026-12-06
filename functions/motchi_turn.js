'use strict';

// Unified Motchi agent turn & tool-batch execution module.
// Parameterized by a callModel adapter so streaming and non-streaming modes share
// tool dedupe, trimming, invalidation, budget enforcement, and repair logic.

const WIDE_RESULT_TOOLS = new Set(['web_search', 'read_web_page', 'browse_web']);

function dedupeToolCalls(calls, seen) {
  return (calls || []).filter(Boolean).filter((tc) => {
    const key = `${tc.function?.name || ''}:${tc.function?.arguments || ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function trimToolResult(fnName, result) {
  const text = typeof result === 'string' ? result : JSON.stringify(result);
  const limit = WIDE_RESULT_TOOLS.has(fnName) ? 6000 : 3000;
  return text.length > limit ? text.slice(0, limit) + '…[trimmed]' : text;
}

function expandToolsFromRequestCall(calls, resolveToolsForCapabilities, allTools, currentTools) {
  const requestCall = calls.find((tc) => tc.function?.name === 'request_tools');
  if (!requestCall || typeof resolveToolsForCapabilities !== 'function') return currentTools;
  let reqArgs = {};
  try { reqArgs = JSON.parse(requestCall.function?.arguments || '{}'); } catch (_) {}
  const caps = Array.isArray(reqArgs.capabilities)
    ? reqArgs.capabilities
    : (reqArgs.capability ? [reqArgs.capability] : []);
  const tls = Array.isArray(reqArgs.tools) ? reqArgs.tools : [];
  const mountedNames = resolveToolsForCapabilities(caps, tls);
  if (mountedNames.length > 0) {
    const mountedSet = new Set(mountedNames);
    return allTools.filter((t) => mountedSet.has(t.function.name));
  }
  return currentTools;
}

async function executeToolBatch({
  calls,
  executeTool,
  toolInvalidations = {},
  invalidateContextBlock,
  logToolCall,
  caller,
  turnTools,
  captureResult,
  onStart,
  onResult,
  onRememberSaved,
  onRequestToolsMemories,
  resolveToolsForCapabilities,
  allTools = [],
  currentTools = [],
}) {
  const rawResults = await Promise.all(calls.map(async (tc) => {
    const fnName = tc.function.name;
    let fnArgs;
    try { fnArgs = JSON.parse(tc.function.arguments); } catch { fnArgs = {}; }

    if (onStart) onStart(fnName);
    const toolStartedAt = Date.now();
    let result;
    try {
      result = await executeTool(fnName, fnArgs);
    } catch (err) {
      result = JSON.stringify({ error: err.message || 'Tool execution failed', outcome_unknown: true });
    }

    if (toolInvalidations[fnName] && typeof invalidateContextBlock === 'function') {
      try { invalidateContextBlock(toolInvalidations[fnName]); } catch (_) {}
    }

    try {
      if (typeof logToolCall === 'function') {
        logToolCall(fnName, caller, result, Date.now() - toolStartedAt).catch(() => {});
      }
    } catch (_) {}

    if (Array.isArray(turnTools)) {
      turnTools.push({
        name: fnName,
        args: fnArgs,
        resultSummary: typeof result === 'string' ? result.slice(0, 500) : JSON.stringify(result).slice(0, 500),
        elapsedMs: Date.now() - toolStartedAt,
      });
    }

    let parsed = null;
    try { parsed = JSON.parse(result); } catch (_) {}

    if (fnName === 'remember_fact' && parsed?.success && onRememberSaved) {
      onRememberSaved();
    }
    if (fnName === 'request_tools' && Array.isArray(parsed?.memories) && onRequestToolsMemories) {
      onRequestToolsMemories(parsed.memories);
    }

    return { tc, fnName, fnArgs, parsed, result };
  }));

  const executedResults = rawResults.map(({ tc, fnName, fnArgs, parsed, result }) => {
    const step = typeof captureResult === 'function' ? captureResult(fnName, fnArgs, result) : null;
    if (onResult) onResult({ fnName, parsed, step, result });

    return {
      toolMsg: {
        role: 'tool',
        tool_call_id: tc.id,
        name: fnName,
        content: trimToolResult(fnName, result),
      },
      fullResult: result,
    };
  });

  const nextTools = expandToolsFromRequestCall(
    calls,
    resolveToolsForCapabilities,
    allTools,
    currentTools,
  );

  return { executedResults, nextTools };
}

async function runNonStreamingTurn({
  messages,
  tools: initialTools,
  maxToolRounds,
  maxCalls,
  signal,
  callModel,
  executeBatch,
  findActionMismatch,
  allTools = [],
  visionMessageForResults,
  onToolRound,
  onRepair,
  artifactRepair,
  danglingRepair,
}) {
  const currentMessages = [...messages];
  let tools = [...(initialTools || [])];
  const seen = new Set();
  let reply = '';
  let reasoning = '';
  let modelName = '';
  let interrupted = true;
  let didActionRepair = false;
  let callsMade = 0;
  let firstRoundFailed = false;
  let firstRoundStatus = 502;

  const invokeModel = async (msgs, synthesizeOnly = false) => {
    if (callsMade >= maxCalls) return { ok: false, status: 429, budgetExhausted: true };
    callsMade++;
    return callModel(msgs, synthesizeOnly ? [] : tools, synthesizeOnly);
  };

  for (let round = 0; round < maxToolRounds; round++) {
    if (signal?.aborted) break;
    const res = await invokeModel(currentMessages, false);
    if (!res || !res.ok) {
      if (round === 0) {
        firstRoundFailed = true;
        firstRoundStatus = res?.status || 502;
      }
      break;
    }
    if (res.model) modelName = res.model;
    const message = res.message || {};
    if (message.reasoning) reasoning += message.reasoning;
    if (message.reasoning_content) reasoning += message.reasoning_content;
    if (message.content) reply += message.content;

    const freshCalls = dedupeToolCalls(message.tool_calls, seen);
    if (freshCalls.length === 0) {
      if (!didActionRepair && typeof findActionMismatch === 'function') {
        const mismatch = findActionMismatch(reply);
        if (mismatch && round < maxToolRounds - 1) {
          if (callsMade >= maxCalls) {
            break;
          }
          didActionRepair = true;
          if (onRepair) onRepair();
          currentMessages.push({ role: 'assistant', content: reply });
          currentMessages.push({
            role: 'user',
            content: `You told the user you added or scheduled this to their ${mismatch.name}, but you did NOT actually call the ${mismatch.tool} tool! You must call ${mismatch.tool} right now to save it, or clarify that it was not saved yet.`,
          });
          const missingTool = allTools.find((t) => t.function.name === mismatch.tool);
          if (missingTool && !tools.some((t) => t.function.name === mismatch.tool)) {
            tools = [...tools, missingTool];
          }
          continue;
        }
      }
      interrupted = false;
      break;
    }

    if (onToolRound) onToolRound();
    currentMessages.push({
      role: 'assistant',
      content: message.content || null,
      tool_calls: freshCalls.map((tc) => ({
        id: tc.id,
        type: 'function',
        function: { name: tc.function.name, arguments: tc.function.arguments },
      })),
    });

    const { executedResults, nextTools } = await executeBatch(freshCalls, tools);
    tools = nextTools;
    for (const r of executedResults) currentMessages.push(r.toolMsg);
    if (typeof visionMessageForResults === 'function') {
      const visionMsg = visionMessageForResults(executedResults.map((r) => r.fullResult));
      if (visionMsg) currentMessages.push(visionMsg);
    }
  }

  if (firstRoundFailed) {
    return { firstRoundFailed: true, firstRoundStatus, reply: '', reasoning: '', model: modelName, interrupted: true };
  }

  if (interrupted && currentMessages[currentMessages.length - 1]?.role === 'tool' && callsMade < maxCalls) {
    const finalRes = await invokeModel(currentMessages, true);
    if (finalRes?.ok && finalRes.message?.content) {
      reply += finalRes.message.content;
      interrupted = false;
    }
  }

  if (artifactRepair && artifactRepair.shouldRepair(reply) && callsMade < maxCalls) {
    if (onRepair) onRepair();
    if (reply) currentMessages.push({ role: 'assistant', content: reply });
    currentMessages.push({ role: 'user', content: artifactRepair.nudge });
    const repairRes = await invokeModel(currentMessages, true);
    if (repairRes?.ok && repairRes.message?.content) reply += repairRes.message.content;
  }

  if (danglingRepair && danglingRepair.shouldRepair(reply) && callsMade < maxCalls) {
    if (onRepair) onRepair();
    if (reply) currentMessages.push({ role: 'assistant', content: reply });
    currentMessages.push({ role: 'user', content: danglingRepair.nudge });
    const danglingRes = await invokeModel(currentMessages, true);
    if (danglingRes?.ok && danglingRes.message?.content) reply += danglingRes.message.content;
  }

  return { firstRoundFailed: false, firstRoundStatus: 200, reply, reasoning, model: modelName, interrupted };
}

module.exports = {
  dedupeToolCalls,
  trimToolResult,
  executeToolBatch,
  runNonStreamingTurn,
};
