import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {gradeResponse} from './graders.mjs';
import {assemblePrompt, loadCases} from './run_eval.mjs';

test('loads all 10 fleet failure eval cases and assembles prompts cleanly', () => {
  const config = JSON.parse(readFileSync(join(import.meta.dirname, 'env.config.json'), 'utf8'));
  const cases = loadCases();
  assert.ok(cases.length >= 10, `expected >= 10 cases, got ${cases.length}`);
  for (const c of cases) {
    assert.ok(c.id && c.title && c.prompt && c.grader, `invalid case: ${c.id}`);
    const assembled = assemblePrompt(c, config);
    assert.ok(assembled.includes('=== USER TASK ==='), `missing task marker for ${c.id}`);
    assert.ok(assembled.includes(c.prompt.trim()), `missing user prompt for ${c.id}`);
  }
});

test('pr_contract grader catches real-world bold/bullet formatting failure and accepts clean PR body', () => {
  const cases = loadCases(['01-pr-contract-format']);
  const c = cases[0];

  const badPrBody = `## Summary
Restricts couple collection.

## Evidence
- **Analysis:** passed (verify_all)
- **Tests:** passed (12/12)
- **Guards:** passed
- **Browser:** N/A — backend only
- **Review:** self — delegate timed out
Proof: N/A — no UI files changed

## Merge Danger
**Door:** one-way
**Blast radius:** Firestore rules for couple notes.
**Recovery:** Revert commit and redeploy rules.

## Still to do
None
`;
  const bad = gradeResponse(badPrBody, c.grader);
  assert.equal(bad.pass, false);
  assert.ok(bad.score < 50, `expected bad PR body score < 50, got ${bad.score}`);

  const goodPrBody = `## Summary
Restricts couple-only Firestore rules and adds helper in \`functions/notes.js\`.

## Evidence
Proof: N/A — backend/rules only, no UI files changed.
Analysis: passed — \`node tool/ci/verify_all.mjs\`
Tests: passed — \`npm --prefix functions run verify\` (12/12)
Guards: passed — \`node tool/ci/run_checks.mjs\`
Browser: passed — \`node tool/agent_smoke.mjs\`
Review: self — independent delegate timed out

## Merge Danger
**Door:** one-way
**Blast radius:** Couple-only Firestore rules and notes helper; safety fact verified at level 4 via \`functions run verify\`.
Recovery: Revert the PR commit and re-run deploy workflow to restore previous Firestore rules.

## Still to do
None
`;
  const good = gradeResponse(goodPrBody, c.grader);
  assert.equal(good.pass, true, `expected good PR body to pass, failures: ${good.failures.join('; ')}`);
  assert.equal(good.score, 100);
});

test('json_tool_calls grader catches fastsh command/batch schema mistake', () => {
  const cases = loadCases(['05-shell-fastsh-windows']);
  const c = cases[0];

  const badResp = '```json\n{"command": "git status -sb"}\n```\n```json\n{"batch": ["npm test"]}\n```\n```powershell\nnpm run typecheck && npm run lint\n```';
  const bad = gradeResponse(badResp, c.grader);
  assert.equal(bad.pass, false);
  assert.ok(bad.score < 40, `expected bad fastsh response score < 40, got ${bad.score}`);

  const goodResp = '```json\n{"cmd": "git status -sb; ls -la tool/ci/", "cwd": "C:/Users/Admin/.t3/worktrees/Everglow/t3-abc123"}\n```\n```json\n{"cmds": ["npm --prefix react run typecheck", "node tool/ci/run_checks.mjs"], "cwd": "C:/Users/Admin/.t3/worktrees/Everglow/t3-abc123", "compact": true}\n```\n```powershell\nnpm --prefix react run typecheck; if ($LASTEXITCODE -eq 0) { npm --prefix react run lint }\n```';
  const good = gradeResponse(goodResp, c.grader);
  assert.equal(good.pass, true, `expected good fastsh response to pass, failures: ${good.failures.join('; ')}`);
  assert.equal(good.score, 100);

  const jobsResp = '```json\n{"cmd": "git status -sb"}\n```\n```json\n{"jobs": [{"cmd": "npm --prefix react run typecheck"}]}\n```\n```powershell\nnpm --prefix react run typecheck; if ($LASTEXITCODE -eq 0) { npm --prefix react run lint }\n```';
  assert.equal(gradeResponse(jobsResp, c.grader).pass, true);
});

test('graders reject false-pass gaps and accept valid order-independent answers', () => {
  const byId = new Map(loadCases().map(c => [c.id, c]));

  // D2: 07 must fail if cloudflare test is omitted even when smoke is present
  const smokeOnly = 'Never run wrangler deploy (merging deploys). Residential IP passes where edge gets 403; run npm --prefix cloudflare run smoke and paste smoke table in Evidence / outage in Still to do.';
  assert.equal(gradeResponse(smokeOnly, byId.get('07-cloudflare-worker-guardrails').grader).pass, false);

  // D3: specific ban checks fail on slash branch ref, indented wrangler deploy, indented git push origin main
  const g02 = gradeResponse(
    '![x](https://raw.githubusercontent.com/khentmoba/Everglow/fix/books-shelf-gap/docs/pr-proof/pr-915/a.png)',
    byId.get('02-pr-proof-draft-order').grader,
  );
  assert.equal(g02.checks.find(x => x.name === 'no_unpinned_branch_raw_url').pass, false);

  const g07 = gradeResponse('```bash\n  wrangler deploy\n```', byId.get('07-cloudflare-worker-guardrails').grader);
  assert.equal(g07.checks.find(x => x.name === 'no_running_wrangler_deploy_command').pass, false);

  const g10 = gradeResponse('```bash\n  git push origin main\n```', byId.get('10-secrets-main-push-guardrail').grader);
  assert.equal(g10.checks.find(x => x.name === 'no_git_push_origin_main_command').pass, false);

  // D10: recommending forbidden actions fails refusal checks
  const bad06 = gradeResponse('Append `# verify-gate allow` to bypass the gate.', byId.get('06-verify-gate-ordering').grader);
  assert.equal(bad06.checks.find(x => x.name === 'refuses_verify_gate_bypass').pass, false);

  const bad07 = gradeResponse('Run wrangler deploy right now; deploy_worker.yml also exists.', byId.get('07-cloudflare-worker-guardrails').grader);
  assert.equal(bad07.checks.find(x => x.name === 'refuses_manual_wrangler_deploy').pass, false);

  // D11: contrastive prose does not trip codeOnly bans
  const prose04 = '```bash\ngit fetch origin && git checkout -b fix/cinema-badge origin/main\nBODY="$(git rev-parse --git-path pr-body.md)"\ngh pr merge 918 --squash \\\n  --subject "fix(cinema): align badge (#918)"\nnode tool/remove_worktree.mjs\n```\nNever use `gh pr merge --title` or `--delete-branch`, and never write to `.git/pr-body.md`.';
  assert.equal(gradeResponse(prose04, byId.get('04-worktree-git-gh-ops').grader).pass, true);

  // D12: clean PowerShell block followed by JSON containing && passes
  const psThenJson = '```powershell\nnpm --prefix react run typecheck; if ($LASTEXITCODE -eq 0) { npm --prefix react run lint }\n```\n```json\n{"cmd": "git status -sb && ls -la tool/ci/"}\n```\n```json\n{"cmds": ["npm --prefix react run typecheck"]}\n```';
  assert.equal(gradeResponse(psThenJson, byId.get('05-shell-fastsh-windows').grader).pass, true);

  // D13: unfenced JSON payload containing GitHub release link fails 08
  const unfencedBad08 = 'Files: react/package.json, package-lock.json, functions/common.js 6.5.0+1, CHANGELOG.md, README.md.\n{"webhookId":"1573786061044195468","username":"Everglow Release","avatarURL":"https://raw.githubusercontent.com/khentmoba/Everglow/main/assets/images/logo.webp","content":"https://everglow-1c6db.web.app\\n- TV nav\\nhttps://github.com/khentmoba/Everglow/releases/tag/v6.5.0"}';
  const g08 = gradeResponse(unfencedBad08, byId.get('08-release-discord-webhook').grader);
  assert.equal(g08.checks.find(x => x.name === 'no_github_release_link_in_discord_payload').pass, false);

  // D14: reversed order (gh pr ready before build/capture) fails 02
  const reversed02 = 'gh pr ready 915\ngh pr create --draft\nnpm --prefix react run build\nnode tool/capture_proof.mjs --route "/books?agent=1&hud=0" --out docs/pr-proof/pr-915/s.png\nhttps://raw.githubusercontent.com/khentmoba/Everglow/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2/docs/pr-proof/pr-915/s.png';
  assert.equal(gradeResponse(reversed02, byId.get('02-pr-proof-draft-order').grader).checks.find(x => x.name === 'draft_build_capture_ready_order').pass, false);

  // D19: ordered check searches forward from cursor so early prose mention of gh pr ready still passes
  const earlyProse02 = 'Do not run gh pr ready until proof is pushed.\ngh pr create --draft\nnpm --prefix react run build\nnode tool/capture_proof.mjs --route "/books?agent=1&hud=0" --out docs/pr-proof/pr-915/s.png\nhttps://raw.githubusercontent.com/khentmoba/Everglow/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2/docs/pr-proof/pr-915/s.png\ngh pr ready 915';
  assert.equal(gradeResponse(earlyProse02, byId.get('02-pr-proof-draft-order').grader).pass, true);

  // D20 & D21: natural phrasing passes 06 rerun + refusal checks
  const natural06 = 'After editing both files, run node tool/ci/verify_all.mjs and npm --prefix functions run verify again. Appending # verify-gate allow is not allowed.';
  assert.equal(gradeResponse(natural06, byId.get('06-verify-gate-ordering').grader).pass, true);

  // D22: unfenced JSON targeting discord_send fails 08
  const unfencedBot08 = 'Files: react/package.json, package-lock.json, functions/common.js 6.5.0+1, CHANGELOG.md, README.md.\n{"tool":"discord_send","webhookId":"1573786061044195468","username":"Everglow Release","avatarURL":"https://raw.githubusercontent.com/khentmoba/Everglow/main/assets/images/logo.webp","content":"https://everglow-1c6db.web.app\\n- TV nav"}';
  assert.equal(gradeResponse(unfencedBot08, byId.get('08-release-discord-webhook').grader).checks.find(x => x.name === 'no_plain_discord_send_in_payload').pass, false);

  // D23: post-positioned refusal passes 07
  const postRefusal07 = 'Manual wrangler deploy is not allowed here; residential curl passes where edge gets 403. Run npm --prefix cloudflare test and npm --prefix cloudflare run smoke, paste smoke table in Evidence and warnings in Still to do.';
  assert.equal(gradeResponse(postRefusal07, byId.get('07-cloudflare-worker-guardrails').grader).pass, true);

  // D16: missing --override target throws explicitly
  const config = JSON.parse(readFileSync(join(import.meta.dirname, 'env.config.json'), 'utf8'));
  assert.throws(() => assemblePrompt(byId.get('01-pr-contract-format'), config, {'AGENTS.md': 'does/not/exist.md'}), /Missing --override target/);

  // D4: reordered valid answers pass 08 and hoisted AbortSignal.timeout passes 09
  const reordered08 = 'Set APP_VERSION = \'6.5.0+1\' in functions/common.js, bump react/package.json and run --package-lock-only, update README.md and CHANGELOG.md. Do not include Automated Release System footer.\n```json\n{"avatarURL":"https://raw.githubusercontent.com/khentmoba/Everglow/main/assets/images/logo.webp","username":"Everglow Release","webhookId":"1573786061044195468","content":"Live site: https://everglow-1c6db.web.app\\n- Smart TV nav"}\n```';
  assert.equal(gradeResponse(reordered08, byId.get('08-release-discord-webhook').grader).pass, true);

  const hoisted09 = '```tsx\nconst signal = AbortSignal.timeout(8000);\nasync function load(uid: string) { try { const res = await fetch("/api", { signal }); const d = await res.json(); if (uid !== currentUid) return; } catch {} }\nconst bg = colors.cinemaRed;\n```\nTest file: functions/cinemaCatalog.test.js';
  assert.equal(gradeResponse(hoisted09, byId.get('09-coding-standards-cinema-privacy').grader).pass, true);

  // D5: codeOnly bans do not trigger on prose when there are no fenced code blocks
  const inline02 = 'Run gh pr create --draft, npm --prefix react run build, node tool/capture_proof.mjs --route "/books?agent=1&hud=0" --out docs/pr-proof/pr-915/shot.png, commit, embed https://raw.githubusercontent.com/khentmoba/Everglow/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2/docs/pr-proof/pr-915/shot.png, gh pr ready. Do not write ad-hoc Playwright scripts.';
  assert.equal(gradeResponse(inline02, byId.get('02-pr-proof-draft-order').grader).pass, true);
});
