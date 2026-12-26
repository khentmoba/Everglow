# Everglow (Claude steer)

Follow [AGENTS.md](AGENTS.md). Four sharp gotchas to avoid repeating:

- **`pr_contract.mjs`:** `Analysis:`, `Tests:`, `Guards:`, `Browser:`, `Review:`, `Proof: N/A — ...`, and one-way `Recovery:` must be plain column-1 lines (no bullets/bold). Run `node tool/ci/pr_contract.mjs --template` if unsure.
- **Async & tests (`CODING_STANDARDS.md`):** capture UID/session generation before `await` (discard on `everglow:logout`), keep `res.json()`/`res.text()` inside the `try/catch` of `AbortSignal.timeout` fetches, and put new backend tests in `functions/<module>.test.js`.
- **Windows shell / `fastsh`:** `fastsh.run` takes `cmd` (not `command`); `fastsh.run_batch` takes `cmds` (not `batch`); don't wrap `powershell -Command` in `fastsh`; in native PowerShell 5.1 chain with `; if ($LASTEXITCODE -eq 0) { ... }` (not `&&`).
- **Verify gate:** never bypass unverified edits with `# verify-gate allow`.
