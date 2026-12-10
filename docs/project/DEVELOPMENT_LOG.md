# Development log

This is a concise chronological record of work that has been verified. Newest entries go first.

## 2026-12-10 — Manufacturing part attachment checkout fencing

- POST, PATCH and DELETE use the shared checkout transaction and validate the instruction and target part. Output promotion and the instruction's design update commit together. Duplicate POST requests preserve the existing attachment.
- The panel retains its edit session's generation. The detail page also retains the branch used to acquire checkout so it can release it after an output part moves the instruction to another design. DELETE accepts the part ID in either the query or JSON body.
- Passed 31 offline route and editor tests, the Manufacturing typecheck, scoped ESLint, Prettier and `git diff --check`. Regenerated OpenAPI and client types for DELETE's optional query and body. The PostgreSQL rollback scenario for output promotion was added and was not run.

## 2026-12-10 — Manufacturing step checkout fencing

- The four step mutations reuse the operation transaction guard. Step creation and update verify the operation belongs to the instruction, and creation validates before shifting positions. Step deletion and renumbering share a transaction.
- The editor retains the session-bound submit callback with each queued edit, and the request carries the generation as a mutation argument. All 22 offline tests, the Manufacturing typecheck, scoped ESLint and `git diff --check` passed. PostgreSQL rollback regressions for step deletion and reorder were added and were not run.

## 2026-12-10 — Manufacturing operation checkout fencing

- The four operation mutation routes share a transaction that locks the branch, verifies the instruction version and original checkout generation, and scopes operation writes to that instruction. Deletion, clearing step references through the foreign key and renumbering commit together.
- Both operation editors send the generation captured by the existing edit session. Nine offline route regressions, the Manufacturing typecheck, scoped ESLint, Prettier and `git diff --check` passed. The PostgreSQL integration scenario injects failures before commit to verify reorder and deletion rollback. It was not run.

## 2026-12-10 — Manufacturing checkout audit

- The eight operation and step mutations and three part attachment mutations check editability before writing. They neither compare the checkout generation nor hold the checkout row through the write. Attachment promotion also updates the instruction's design.
- StepEditor sends queued edits and unmount flushes through the latest update callback. The fix must capture the generation with each queued edit so a later editing session cannot supply its token. Step insertion can shift order before validating the operation, and step update does not check that the supplied operation belongs to the same instruction.

## 2026-12-10 — Block diagram port checkout generation

- Diagram dialogs capture the acquired generation per element and branch. Port writes use the captured header, and a missing required generation blocks the dialog before any port write.
- Connecting elements or attaching an interface through new ports creates the ports through the fenced endpoints first, then submits their IDs to the existing interface API. Retrying from the same dialog reuses the created port IDs. Port creation and interface linking are separate requests, so a failed link can leave ports behind.
- Twelve offline tests passed across the diagram port writes, the detail panel and the edit-lock hook. The System Architecture typecheck, scoped ESLint and `git diff --check` passed.

## 2026-12-10 — System Element port editor checkout generation

- The detail-page port editor captures the active branch and the originally acquired generation when opening a dialog. It sends that generation on POST, PUT and DELETE and blocks protected writes without a captured token. Writes that do not require checkout remain available.
- Six port-editor tests and the edit-lock polling regression passed offline. The block diagram and inline port creation from interface connections are separate callers.

## 2026-12-10 — System Architecture port write fencing

- Port POST, PUT and DELETE forward the caller's checkout generation to the existing item write guard. Branch working-copy resolution is unchanged.
- Six offline HTTP tests, the System Architecture typecheck, scoped ESLint and formatting checks passed. The PostgreSQL integration scenario covers valid, missing and stale generations, branch isolation and writes permitted without a checkout. It still needs the agreed test target. Port editors and inline port creation from interface connections still need to forward their tokens.

## 2026-12-10 — PR 2 fencing review and regression updates

- Bound ordinary file checkout to the authorized item and branch inside the locking transaction. Made soft deletion conditional on the file remaining unlocked and in the same scope.
- Guarded physical item deletion and removal of branch tracking against protected locks. Routed ECO conflict-skip cleanup through the shared branch release operation and guarded the merge deletion arm against an active main checkout.
- Passed per-item generations through batch save and delete. Regenerated the OpenAPI snapshot and browser types. Updated existing checkout, merge, conflict, vault and Requirements test callers to retain the generation returned on acquisition.
- Re-ran the offline CAD and browser hook suites. All 32 tests passed. The PostgreSQL-backed tests and migration 0019 still require an agreed test target.
- The repository typecheck passed across all projects. Scoped ESLint and `git diff --check` passed. The direct Requirements compiler invocation lacks the router augmentation supplied by the repository check.
- The vault race suite now also covers force-unlock against transfer to a new owner and runs the expiry sweep alongside renew and reacquire.

## 2026-12-10 — PR 2 recovery review

- Reconciled the existing worktree against `6e60ab09afe832a2b3e9b08d565b422dd13efc9d`. The patch contained 59 modified tracked files and six new PR files. Preserved local configuration and the saved agent instructions.
- Confirmed the earlier offline results of 31 CAD tests and one UI hook test. The interrupted lint run reported two shadowed names in `useEditLock`. The final cross-project check and PostgreSQL race verification were still outstanding.
- Identified checkout transitions through ordinary file deletion, removal of item tracking and the ECO conflict-skip fallback for follow-up.

## 2026-12-10 — P0 checkout fencing implementation

- A. Generated migration `0019_checkout_generations` and its Drizzle snapshot offline. It adds a bigint sequence, lock generations, a file checkout deadline, CAD attempt fields and release receipts. Active locks receive generations during migration. Existing CAD sessions do not receive one.
- B–D. Added common generation predicates and receipt helpers. Branch checkout/save/cancel, vault checkout/renew/check-in/force-unlock, and direct item lock routes use generation checks. System branch release and workspace adoption invalidate the previous fence.
- E. CAD reserves a session by checkout generation and fences writes by both the root checkout and finalize attempt. Temporary objects for competing writes use separate keys. Cleanup uses the stored file generation when releasing a session-owned checkout.
- F. Checkout responses supply decimal strings. Item edit and vault UI send the originally acquired generation. Status polling does not update it.
- G. Added regression tests for stale release, renew and force-unlock, expiry, workspace transfer, UI token retention and competing CAD sessions. An initial offline check passed 31 CAD tests and API/web typechecks. Database-backed tests and migration application were not run.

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
