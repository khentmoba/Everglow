# Everglow

Private couple web app for Khent (dev) and Clair (phone ~430px first, tablet ~820px). Live at https://everglow-1c6db.web.app.

## How to work

- Ambitious ideas, simple systems, obvious software (YAGNI). Cinema is Netflix-inspired.
- **Trust code over docs.** When a doc disagrees, say `Stale doc: <path> says X, code does Y.` Prompt overrides defaults.
- **Skills & standards:** `.agents/skills/everglow-pr/SKILL.md`, `.agents/skills/everglow-release/SKILL.md`, `CODING_STANDARDS.md`, `DESIGN.md`.

## Non-negotiables

- **Never push to `main`** (auto-deploys live). Branch from `origin/main` (`git fetch origin && git checkout -b <prefix>/<slug> origin/main`).
- **Verify after your final edit:** `node tool/ci/verify_all.mjs` (`--install` in fresh worktree; never `--quick` as final check). Also `npm --prefix functions run verify` for `functions/`, and `npm --prefix cloudflare test` + `npm --prefix cloudflare run smoke` for `cloudflare/`.
- **PRs need proof:** SHA-pinned shot in `docs/pr-proof/pr-<number>/` (`?agent=1&hud=0` + `node tool/capture_proof.mjs`, never ad-hoc Playwright) or `Proof: N/A — <reason>`. In worktrees: write PR body to `$(git rev-parse --git-path pr-body.md)`, merge with `gh pr merge --subject` (never `--title`, omit `--delete-branch`), clean up via `node tool/remove_worktree.mjs`.
- **Privacy & secrets:** Couple data (chat, gallery, notes, garden, AI memories) is Khent + Clair only; approved members are movies-only; Cinema copy stays neutral for family guests. Re-check `firestore.rules` on Firestore/`functions/` changes. Never read/copy/commit `assets/env.txt`, create SA keys, deploy temp rules, run `wrangler deploy` by hand (merging deploys), or change IAM — ask Khent first.
- **Streaming Worker (`cloudflare/`):** Test providers via `wrangler dev --remote` or `npm --prefix cloudflare run smoke` — residential IPs pass where edge gets 403.
- **Fragile areas:** Together zone (reproduce in Chrome, finite lists, avoid large blur & jumping pinned headers). Redesigns keep `DESIGN.md` identity and improve page bodies with before/after shots. Score loops: independent diff review by round 5, stop after 3 flat rounds (±0.3).
- **Ref docs:** `docs/ARCHITECTURE.md` §6.5, `docs/TV_MODE.md`, `docs/CI_TROUBLESHOOTING.md`, `docs/WORKTREE_CLEANUP.md`.

## Conventions & style

- Tokens from `react/src/core/theme/` and `react/src/shared/widgets/` — never hardcode colors.
- Live data uses `Source` (`react/src/core/utils/liveSource.ts`) + `useSource`/`useInstantSource`/`useSourceState`; `watch*`/`get*Stream` return `Source`; log errors with `Logger.e`. PascalCase `.tsx` (`*Page` for routes), camelCase `.ts`.
- Plain, simple words; results and numbers first; say what happened, why it matters for Clair, and next step.
