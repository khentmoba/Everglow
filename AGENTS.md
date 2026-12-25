# Everglow

A private couple web app for Khent (developer) and Clair (primary user, phone ~430px first, tablet ~820px second). Live at https://everglow-1c6db.web.app.

## Khent's note (how to work)

- Ambitious ideas, simple systems, obvious software. Do not preserve complexity or add unnecessary machinery. Measure twice, cut once; fight scope creep (YAGNI).
- Cinema is Netflix-inspired because Clair loves watching movies and series.
- **Trust the code over the docs.** Check real files first; when a doc disagrees with code, say: `Stale doc: <path> says X, code does Y.`
- Preferences in the prompt override defaults here.

## Workflow

Ship via `.agents/skills/everglow-pr/SKILL.md`, review against `CODING_STANDARDS.md`, and cut releases via `.agents/skills/everglow-release/SKILL.md`.

Three rules never bend:

- **Never push to `main`.** It auto-deploys live to Clair. One task, one branch.
- **Run checks before every PR:** `node tool/ci/verify_all.mjs` (pass `--install` in a fresh worktree). Mechanical guards live in `tool/ci/run_checks.mjs`.
- **Every PR shows proof:** a screenshot in `docs/pr-proof/pr-<number>/` (fake demo data only via `?agent=1&hud=0` + `node tool/capture_proof.mjs`), or an honest N/A.

## Operational & security guardrails

- **Privacy first:** couple-only data (chat, gallery, notes, garden, AI memories) is Khent + Clair only. Breyan / Octagram / approved member accounts are movies-only. Cinema is shared with family guests — keep its copy neutral (no couple or romance framing). Re-check `firestore.rules` when touching Firestore or `functions/`.
- **Secrets & production:** `assets/env.txt` is local only — never read, copy, or commit it. Never create service-account keys, deploy temporary/diagnostic rules to production, run `wrangler deploy` by hand (merging deploys the Worker), or change IAM, even during an outage. Ask Khent first.
- **Streaming Worker (`cloudflare/`):** test new stream providers through `wrangler dev --remote` or `npm --prefix cloudflare run smoke` before wiring — residential IPs pass where Cloudflare's edge gets 403.
- **Together zone (main screen):** fragile on web (grey covers, mount crashes). Reproduce in Chrome first; keep lists finite, avoid blur-over-big-area and jumping pinned headers.
- **Redesigns keep the identity:** read `DESIGN.md` first. Improve page bodies, not just shared headers, and show before/after shots.
- **Score loops stop:** run an independent diff review by round 5 and stop after 3 flat rounds within ±0.3.
- **Reference docs:** hidden contracts (`docs/ARCHITECTURE.md` §6.5), Smart TV / VIDAA mode (`docs/TV_MODE.md`), CI/runner recovery (`docs/CI_TROUBLESHOOTING.md`), worktree removal (`docs/WORKTREE_CLEANUP.md`).

## Conventions (not lint-enforced)

- Use `react/src/core/theme/` tokens and `react/src/shared/widgets/` primitives — never hardcode colors.
- Live data uses `Source` (`react/src/core/utils/liveSource.ts`) with `useSource` / `useInstantSource` / `useSourceState`; services return `Source`s from `watch*` / `get*Stream` methods (no state libraries). Log failures with `Logger.e` (`react/src/core/system/logger.ts`).
- Components are PascalCase `.tsx` (routed pages end in `Page`); services/helpers are camelCase `.ts`.

## How to talk

- Plain, simple words — no jargon unless Khent asks.
- Say what happened, why it matters for Clair, and what to do next.
- Put results and numbers in plain text in the reply first.
