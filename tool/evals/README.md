# Everglow Fleet Failure Eval

Reproducible eval harness built from real recurring agent failures mined across Khent's T3 fleet history (`statev2.sqlite`: 4,514 threads, 13,108 failed turn items, 1,793 Everglow threads).

## Structure

- `env.config.json` — points to the live project context files (`AGENTS.md`, `CLAUDE.md`, `.agents/skills/*`, `tool/evals/system_prompt.md`). Edit paths here or pass `--override` to A/B test prompt, skill, or doc changes.
- `system_prompt.md` — editable baseline fleet system prompt.
- `cases/*.json` — one JSON file per recurring failure case. Edit or add cases freely.
- `graders.mjs` — deterministic graders wired to real project verifiers (including `checkPrContract` from `tool/ci/pr_contract.mjs`).
- `run_eval.mjs` — CLI runner that assembles the environment, runs cases against a real model via `opencode run`, grades outputs, and prints score deltas.

## Usage

```bash
# Dry run (verify cases & prompt assembly, no LLM calls)
node tool/evals/run_eval.mjs --dry-run

# Run full eval and save baseline report
node tool/evals/run_eval.mjs --out tool/evals/.baseline.json

# Run specific case(s) with another model
node tool/evals/run_eval.mjs --case 01-pr-contract-format,04-worktree-git-gh-ops --model magpie/workbuddy-ai/deepseek-v4.1-flash

# Compare against baseline after editing prompts, skills, or docs
node tool/evals/run_eval.mjs --compare tool/evals/.baseline.json

# Unit-test the graders and case loader (offline, instant)
node --test tool/evals/eval_harness.test.mjs
```
