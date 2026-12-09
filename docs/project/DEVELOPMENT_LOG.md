# Development log

This is a concise chronological record of work that has been verified. Newest entries go first.

## 2026-12-10 — CAD Check-in P0 protective restrictions

- On `feature/cad-checkin-sync`, blocked CAD Check-in on `main` and disabled CAD-driven BOM writes, including replacement plans from older sessions. The manifest accepts explicit `leaf`, `assembly_partial`, and `assembly_complete` states. A partial or leaf parent is outside its own BOM comparison scope. Any detected change for a complete or legacy comparison scope returns a conflict.
- Bound tombstones to the current item row, session branch and exact latest file version. The conditional soft-delete, file event, audit entry and CAD Commit share the final PostgreSQL transaction. No storage delete is performed for a tombstone.
- Added regressions for branch restrictions, manifest completeness, legacy finalize, tombstone scope and conditional deletion. The two commons CAD suites and the mocked service suite passed (30 tests) with a temporary Vitest configuration without database hooks. Scoped ESLint, Prettier and `git diff --check` passed. The new PostgreSQL race test requires a separately authorized test target and was not run.
- `npm run typecheck` passed for all projects. The final API patch also passed a focused `tsc --noEmit -p cascadia-api/tsconfig.json`.
- This change needs no migration. Checkout generations, shared BOM writer serialization, and recovery of partial file publication remain follow-up work.

## 2026-12-09 — Persistent project handover added

- Added root `AGENTS.md` for Codex/AI agent operating rules.
- Added `docs/project/` with project state, architecture, accepted decisions, development log, TODO, and deployment status.
- Updated Draft PR #1 to include the handover entry point and accurately state validation status.
- Latest docs commit at this reconciliation: `a6d0870996e89cf87b46bde657d6e5d9ad0a4f21` (the project-state file update follows in the next commit).

## 2026-12-09 — CAD Check-in server implementation and handover

Repository: `makselreg-beep/Cascadia-App`  
Branch: `feature/cad-checkin-sync`

### Existing implementation found on branch

- Added persistent `cad_checkin_sessions` and `cad_checkin_uploads` tables through migrations 0017 and 0018.
- Added authenticated routes under `/api/v1/cad-checkins`: prepare, raw-byte upload, finalize, abort.
- Added `CadCheckinService` with manifest validation, checkout/branch checks, file staging and SHA-256 verification, file version handling, BOM synchronization, Commit creation, retry and idempotency behavior.
- Added/updated shared CAD Check-in contract and protocol documentation.

### Commits observed

- `2844d67` — `fix(cad-checkin): retry root checkout release safely`.
  - Hardened repeated finalize: if a prior finalize committed but root checkout release failed, a replay can retry release only when the checkout still belongs to the same session; a later checkout by the same user must not be cleared.
- `cd5f0b4` — `fix(cad-checkin): include session creation timestamp in row type`.
  - Added `createdAt` to `SessionRow`, fixing TypeScript errors at the retry-release logic.

### Checks run by owner

- `npm run build` passed at `2844d67`. Vite client, API server, jobs worker and third-party notices completed. Non-fatal bundle-size and build warnings were emitted.
- `npm run typecheck` passed at `2844d67`.
- After pulling `cd5f0b4`, `npm run typecheck` passed for all projects.
- `npm run db:check-migrations` was invoked but stopped with the script's requirement for both `MIGRATED_DATABASE_URL` and `PUSHED_DATABASE_URL`. No migration comparison was completed by that command.
- A targeted `npm test` invocation did not produce a valid test run: Vitest reported no test files for the supplied filters and its bootstrap reported `DATABASE_URL` missing. Do not record these tests as passed.

### GitHub work

- PR #1 remains an open Draft targeting `abelle/pdm-server`.
- The PR description was updated to distinguish implemented server work from missing validation and the out-of-scope Windows CAD Bridge.
- The local working tree had two untracked single-server deployment files; preserve them.

## Earlier verified build baseline

The owner previously ran the full production build and strict typecheck before the latest two small fixes. The full build has not yet been repeated on `cd5f0b4`; repeat it only if needed after focused validation or before deployment.
