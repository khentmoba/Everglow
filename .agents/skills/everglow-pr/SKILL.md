---
name: everglow-pr
description: >
  Opening a PR, committing a change, or merging in Everglow, and any
  "is this done?" judgement. `main` auto-deploys live to Clair, so this
  carries the branch rules, the checks that must pass first, the proof
  screenshot, and the PR body shape: summary, before/after evidence, and
  whether the merge is a one-way or two-way door.
---

# Everglow PR

Agreed with Khent. `main` auto-deploys live to Clair, so every change
travels by PR with proof. The three rules that never bend stay in
AGENTS.md; this is everything else.

Written for EVERY agent (Pi, Codex, OpenCode, Antigravity). No
harness-specific tools required.

## 1. Branch & history

- Check `git status --short --branch` first. Never edit on `main`.
- Branch from `origin/main` (not stale local `main`): `git fetch origin && git checkout -b <prefix>/<slug> origin/main` (`fix/`, `feat/`, `docs/`, `style/`). One task per branch; don't mix uncommitted work.
- Worktree cleanup: follow `docs/WORKTREE_CLEANUP.md` via `node tool/remove_worktree.mjs`. Keep T3 worktrees under `C:/Users/Admin/.t3/worktrees/Everglow/...`, never beside `C:/APPLICATIONS`.
- Small conventional commits (`fix(dashboard): ...`), one fix per commit. Never "fix live by redeploying to see" and never add `continue-on-error`.

## 2. Before every PR — run the checks

Red locally means don't open the PR yet:

0. **Code hygiene:** Run the `no-comments` skill (load its discovered global path; fallback `C:/Users/Admin/.agents/skills/no-comments/SKILL.md`) to remove redundant comments only within the task diff. Preserve constraints and tool directives; propose behavioral changes separately.
1. Run `node tool/ci/verify_all.mjs` (runs typecheck, lint, build, Chrome tests, `run_checks.mjs`, `agent_smoke.mjs`, and `tool/ci/*.test.mjs`; pass `--install` in a fresh worktree). To rerun browser checks on Linux CI: `gh workflow run browser_checks.yml --ref <branch> -f suite=all --repo khentmoba/Everglow`.
2. If you touched `functions/`: `npm --prefix functions ci` and `npm --prefix functions run verify`.
3. If you touched `cloudflare/`: `npm --prefix cloudflare ci`, `npm --prefix cloudflare test`, and `npm --prefix cloudflare run smoke`. Paste the smoke table in Evidence and copy outage warnings to Still to do. Never run `wrangler deploy` by hand (merging deploys via `deploy_worker.yml`).
4. Before opening or marking ready: write the PR body to `$(git rev-parse --git-path pr-body.md)` (`.git` is a file in worktrees) and validate with `node tool/ci/pr_contract.mjs --body <file>`.

Record commands, pass/fail counts, environment, and any blockers in the PR. Speed claims need measurements, not passing tests.

## 3. Every PR shows proof

- The repo is public: couple screens use fake demo data only (`?agent=1&hud=0`, fixtures in `react/src/core/agent/fixtures.ts`, aliases in `agentMode.ts`). Never real couple data.
- There are no PR previews. Capture from a local release build with `tool/capture_proof.mjs` (never ad-hoc Playwright scripts):
  ```bash
  npm --prefix react run build
  node tool/capture_proof.mjs --route "/books?agent=1&hud=0" --viewport phone --out docs/pr-proof/pr-<number>/shot.png
  # Multi-shot pack:
  node tool/capture_proof.mjs --pack pack.json
  ```
- Open as draft to get the PR number, commit shots under `docs/pr-proof/pr-<number>/`, push, embed the 40-char SHA-pinned raw URL (enforced by `tool/ci/pr_contract.mjs`), then mark ready. State that shots came from a local build.
- **iPhone Home Screen changes** (status bar, bottom strip, installed launch): Chrome cannot prove these. Serve `react/dist` on the LAN with an SPA fallback (`tool/perf/_harness.mjs` is loopback-only), have Khent test `http://<pc-lan-ip>:<port>/?agent=1` via Safari Add to Home Screen, and keep the PR draft as "unverified on iPhone" until confirmed.
- **PR tooling notes:** T3 PR tools need `repository: "khentmoba/Everglow"` when passing `number`. With `gh pr merge`, use `--subject` (not `--title`) and omit `--delete-branch` inside a worktree.

## 4. Write the PR body

Use `.github/pull_request_template.md` (`tool/ci/pr_contract.mjs` enforces all required fields; run `node tool/ci/pr_contract.mjs --template` for the exact skeleton) and follow the **unslop** skill (`C:/Users/Admin/.agents/skills/unslop/SKILL.md`).

**Exact `pr_contract.mjs` format (column-1 plain text — NO bullets, NO bold on `Analysis:`, `Tests:`, `Guards:`, `Browser:`, `Review:`, `Proof:`, or `Recovery:`):**

```markdown
## Summary
<one concise view — plain steps, small file tree, or short diff>

## Evidence
Proof: N/A — <reason>   <!-- OR: ![After](https://raw.githubusercontent.com/khentmoba/Everglow/<40-char-sha>/docs/pr-proof/pr-<number>/shot.png) -->
Analysis: passed — <command/result>
Tests: passed — <command/result>
Guards: passed — <command/result>
Browser: passed — <command/result>
Review: independent — <reviewer>   <!-- OR: Review: self — <why no independent review ran> -->

## Merge Danger
**Door:** two-way   <!-- OR: **Door:** one-way -->
**Blast radius:** <core safety fact, verification level 1–5 + proof or Unproven>
Recovery: <plain column-1 line required ONLY for one-way doors>

## Still to do
None
```

- **Summary:** pick ONE view (plain steps, small component/file tree, or short diff) — never list every file.
- **Evidence:** inspect every screenshot (must show the changed screen, not the gateway; always use `?agent=1&hud=0`, never invented `?agent=<name>` params). A screenshot proves look, not behavior — list interaction steps for behavior claims. Record `Review:` honestly (`self` if an independent reviewer failed).
- **Merge Danger:** classify `two-way` (safe `git revert`) vs `one-way` (live data, Firestore/rules, `functions/`, releases, migrations). Assess **Blast radius** via the **blast-radius** skill (`C:/Users/Admin/.agents/skills/blast-radius/SKILL.md`): state the one core safety fact, verification level (1–5) + proof or **Unproven**. One-way doors need a plain-text column-1 `Recovery:` line.
- **Still to do:** list post-merge actions for Khent, or `None`.

## Definition of done — proof over confidence

- Never invent a verification command — check `tool/ci/` first.
- Reproduce bugs before fixing, then re-verify from both fresh and existing state. If blocked, state what is missing.
- Cite code you actually read; label untested explanations as hypotheses.
- App-wide behavior claims (copy, selection, focus, back) require checking every claimed surface (page, dialog, bottom sheet, phone, tablet).
- Verify existing patterns aren't obsolete workarounds before copying; fix causes, not symptoms.
- Keep scope proportional; note unrelated debt instead of detouring.
- For performance work, measure the target interaction before building tooling, and report tooling fixes separately from user-visible gains.
- Multi-session work keeps its checklist in the repo; tick items only with the check that proved them.
- Report exact checks run, results, evidence paths, and anything unverified. Worker-reported success you did not verify is not your evidence.
- Turn recurring mistakes into types, architecture changes, or `tool/ci/run_checks.mjs` guards — prose is the last resort.
