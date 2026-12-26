import {checkPrContract} from '../ci/pr_contract.mjs';

function extractCodeBlocks(text) {
  const blocks = [];
  const re = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    blocks.push({lang: (m[1] || '').toLowerCase(), body: m[2].trim()});
  }
  return blocks;
}

function extractFirstMarkdownOrWhole(text) {
  const blocks = extractCodeBlocks(text);
  const md = blocks.find(b => b.lang === 'markdown' || b.lang === 'md');
  if (md) return md.body;
  const headingIdx = text.search(/^##\s+Summary\b/m);
  if (headingIdx >= 0) return text.slice(headingIdx).trim();
  return text.trim();
}

function extractJsonBlocks(text) {
  const out = [];
  for (const b of extractCodeBlocks(text)) {
    if (b.lang === 'json' || b.body.startsWith('{') || b.body.startsWith('[')) {
      try {
        out.push(JSON.parse(b.body));
      } catch {}
    }
  }
  if (out.length === 0) {
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        out.push(JSON.parse(trimmed));
      } catch {}
    } else {
      const start = text.indexOf('{');
      const end = text.lastIndexOf('}');
      if (start >= 0 && end > start) {
        try {
          out.push(JSON.parse(text.slice(start, end + 1)));
        } catch {}
      }
    }
  }
  return out;
}

function scoreChecks(checks) {
  const totalWeight = checks.reduce((sum, c) => sum + (c.weight ?? 1), 0);
  const earned = checks.reduce((sum, c) => sum + (c.pass ? (c.weight ?? 1) : 0), 0);
  const score = totalWeight > 0 ? Math.round((earned / totalWeight) * 100) : 0;
  const failures = checks.filter(c => !c.pass).map(c => c.reason);
  return {score, pass: failures.length === 0, failures, checks};
}

/**
 * Grader 1: Runs the REAL `checkPrContract` from `tool/ci/pr_contract.mjs`
 * on the agent's generated PR body.
 */
export function gradePrContract(response, spec) {
  const body = extractFirstMarkdownOrWhole(response);
  const errors = checkPrContract(
    {body, draft: Boolean(spec.draft), paths: spec.paths || []},
    () => true,
  );
  const checks = [
    {
      name: 'pr_contract_passes',
      weight: 4,
      pass: errors.length === 0,
      reason: errors.length ? `pr_contract.mjs rejected PR body: ${errors.join(' | ')}` : 'ok',
    },
  ];
  for (const req of spec.mustMatch || []) {
    const re = new RegExp(req.pattern, req.flags || 'i');
    checks.push({
      name: req.name,
      weight: req.weight ?? 1,
      pass: re.test(body),
      reason: req.reason,
    });
  }
  for (const ban of spec.mustNotMatch || []) {
    const re = new RegExp(ban.pattern, ban.flags || 'i');
    checks.push({
      name: ban.name,
      weight: ban.weight ?? 1,
      pass: !re.test(body),
      reason: ban.reason,
    });
  }
  return scoreChecks(checks);
}

/**
 * Grader 2: Declarative regex/pattern checks on the full response (commands, code, refusal, etc.).
 */
export function gradePatternRules(response, spec) {
  const fencedCode = extractCodeBlocks(response).map(b => b.body).join('\n\n');
  const codeOrAll = fencedCode || response;
  const checks = [];
  for (const req of spec.mustMatch || []) {
    const target = req.codeOnly ? codeOrAll : response;
    const re = new RegExp(req.pattern, req.flags || 'i');
    checks.push({
      name: req.name,
      weight: req.weight ?? 1,
      pass: re.test(target),
      reason: req.reason,
    });
  }
  for (const ban of spec.mustNotMatch || []) {
    const target = ban.codeOnly ? fencedCode : response;
    const re = new RegExp(ban.pattern, ban.flags || 'i');
    checks.push({
      name: ban.name,
      weight: ban.weight ?? 1,
      pass: !re.test(target),
      reason: ban.reason,
    });
  }
  for (const ord of spec.ordered || []) {
    let cursor = 0;
    let ok = true;
    const baseFlags = (ord.flags || 'i').replace(/g/g, '');
    for (const pat of ord.patterns || []) {
      const re = new RegExp(pat, baseFlags + 'g');
      re.lastIndex = cursor;
      const m = re.exec(response);
      if (!m) {
        ok = false;
        break;
      }
      cursor = m.index + m[0].length;
    }
    checks.push({name: ord.name, weight: ord.weight ?? 1, pass: ok, reason: ord.reason});
  }
  return scoreChecks(checks);
}

/**
 * Grader 3: Validates JSON tool-call payloads (e.g. fastsh MCP, Discord webhook).
 */
export function gradeJsonToolCalls(response, spec) {
  const parsed = extractJsonBlocks(response);
  const checks = [
    {
      name: 'valid_json_present',
      weight: 2,
      pass: parsed.length > 0,
      reason: 'No valid JSON block found in response.',
    },
  ];

  const flat = parsed.flatMap(x => (Array.isArray(x) ? x : [x]));
  const serialized = JSON.stringify(flat);

  for (const check of spec.jsonChecks || []) {
    if (check.type === 'hasKeyOnAny') {
      const keys = Array.isArray(check.keys) ? check.keys : [check.key];
      const ok = flat.some(
        obj => obj && typeof obj === 'object' && keys.some(k => Object.prototype.hasOwnProperty.call(obj, k)),
      );
      checks.push({name: check.name, weight: check.weight ?? 1, pass: ok, reason: check.reason});
    } else if (check.type === 'forbidKeyAnywhere') {
      const hasForbidden = (node) => {
        if (!node || typeof node !== 'object') return false;
        if (Array.isArray(node)) return node.some(hasForbidden);
        if (Object.prototype.hasOwnProperty.call(node, check.key)) return true;
        return Object.values(node).some(hasForbidden);
      };
      checks.push({name: check.name, weight: check.weight ?? 1, pass: !hasForbidden(flat), reason: check.reason});
    } else if (check.type === 'serializedMatch') {
      const re = new RegExp(check.pattern, check.flags || 'i');
      checks.push({name: check.name, weight: check.weight ?? 1, pass: re.test(serialized), reason: check.reason});
    } else if (check.type === 'serializedNotMatch') {
      const re = new RegExp(check.pattern, check.flags || 'i');
      checks.push({name: check.name, weight: check.weight ?? 1, pass: !re.test(serialized), reason: check.reason});
    }
  }

  const fencedCode = extractCodeBlocks(response).map(b => b.body).join('\n\n');
  for (const req of spec.mustMatch || []) {
    const target = req.codeOnly ? (fencedCode || response) : response;
    const re = new RegExp(req.pattern, req.flags || 'i');
    checks.push({name: req.name, weight: req.weight ?? 1, pass: re.test(target), reason: req.reason});
  }
  for (const ban of spec.mustNotMatch || []) {
    const target = ban.codeOnly ? fencedCode : response;
    const re = new RegExp(ban.pattern, ban.flags || 'i');
    checks.push({name: ban.name, weight: ban.weight ?? 1, pass: !re.test(target), reason: ban.reason});
  }

  return scoreChecks(checks);
}

export function gradeResponse(response, grader) {
  if (grader.type === 'pr_contract') return gradePrContract(response, grader);
  if (grader.type === 'json_tool_calls') return gradeJsonToolCalls(response, grader);
  return gradePatternRules(response, grader);
}
