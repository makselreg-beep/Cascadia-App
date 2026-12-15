# Development log

This is a concise chronological record of work that has been verified. Newest entries go first.

## 2026-12-11 — PR 2 checkpoint and handover

- Fetched the fork and verified fast-forward history from the published PR 1 checkpoint through the existing PR 2 fencing commit. Consolidated the pending implementation, tests, migration and generated API contract with the project handover.
- Verified health of app, jobs worker, PostgreSQL and RabbitMQ. Home, Parts and health returned HTTP 200. Read-only inspection confirmed the cascadia database, migration 0020 journal timestamp, and historical File Version placement table.
- Kept the existing local agent files, environment backup and Compose override outside the checkpoint. This handover made no deployment or database changes.

## 2026-12-11 - Cross-Design BOM

- Enabled BOM and Child Part across Designs, including Library in either direction. The picker searches Parts across accessible Designs. Cycle validation follows both edge types.
- Move to Design retains the same incoming and outgoing BOM edges and updates explicit Design references for moved endpoints in the transfer transaction.
- Isolated PostgreSQL verified cross-Design Child Part creation and edit, cycle rejection, transfer with both edge directions, and rollback on file placement failure. API and Web typechecks, picker tests, and BOM checkout planner tests passed.
- Deployed the working-tree build as cascadia-plm3-app:cross-design-bom-20261211 at localhost:3100. HTTP checks and the served picker asset passed. Worker, PostgreSQL, RabbitMQ and persistent mounts were preserved. No migration or live Part transfer was run.

## 2026-12-11 — Move to Design deployment

- Applied 0020 with the Compose app migration runner to the existing cascadia database. Verified one journal entry, placement table columns and constraints, and an unchanged vault_files fingerprint.
- Built from the working tree and updated only app to cascadia-plm3-app:move-final-20261211. Main, Parts and health returned HTTP 200. PostgreSQL, RabbitMQ and the worker kept their containers and mounts.
- Chrome confirmed the Design selector and an actual HTTP 409 refusal for PN-000001 with an active checkout. The Part stayed in STD-LIB and the checkout remained held. No Part transfer was performed.

## 2026-12-11 — Move to Design launch validation

- Migration 0020 adds one table. The preceding 98 Drizzle table definitions are unchanged. On isolated PostgreSQL, two vault versions inserted under schema 0019 matched byte for byte as database rows after migration and rerun. Drizzle recorded one 0020 entry.
- The authenticated Parts POST exercised the actual transfer and preserved identity, File Versions, BOM, CAD links and paired commit history. Three service cases passed for active-checkout refusal and rollback after file-placement or destination-commit failure. The working database was not accessed.

## 2026-12-11 — Preserve File Version placement across Design transfer

- The transfer records original placement per File Version at the source exit commit and reassigns source-main files to destination main in the same transaction. IDs, vault paths and branch-neutral files are retained.
- File and CAD file listing APIs can resolve the source placement by branch, commit or tag. The 0020 migration was generated and was not applied. Working-branch-only files still block transfer.
- Two focused PostgreSQL tests passed using a disposable database initialized from the schema. The tests cover historical and destination reads and rollback after placement writes. API typecheck and git diff --check passed.

## 2026-12-11 — Transactional Part transfer

- The existing Move to Design API delegates to DesignTransferService. It validates and locks the plan, records paired source and destination commits, and preserves item, file, BOM and CAD link IDs for eligible transfers. Thread caches are invalidated after commit.
- Three isolated PostgreSQL cases passed for preservation, active-lock refusal and rollback between history writes. Branch-scoped files, protected or released work, unresolved branch activity and transfers across Programs remain restricted.

## 2026-12-11 — Separate historical and current Part Design membership

- Commit and tag membership follows the Design of reachable commits. Main and branch lists also verify current ownership. An explicit removal suppresses the legacy fallback for that master.
- Two focused integration cases cover historical membership, tags, live lists and explicit removal on isolated PostgreSQL. The working database was not used.

## 2026-12-11 — Explain Move to Design refusals

- The running API recorded HTTP 409 for PN-000003. Read-only PostgreSQL checks found inactive main tracking, two vault file records, three item-version history entries and a Child Part relationship. No active checkout was present.
- The move service now reports the detected blockers individually. The dialog shows live progress and a visible error panel with the server message. Five focused Web tests cover success, refusal and pending feedback.

## 2026-12-11 — Move to Design on the Part card

- Added a main-context action that uses the shared Design picker and confirms the source and destination before posting the transfer. A successful transfer refreshes the Part card and Parts grid. Server refusals stay visible in the dialog.
- Four focused Web tests cover confirmation, the request body, cache refresh and the messages for access, stale-source and dependency refusals.

## 2026-12-11 — Move an untracked Part to another Design

- Added a fenced transactional Parts API action that preserves both item IDs. It permits current, unreleased parts without recorded dependencies or commit history and records the addition in the destination main branch.
- Added PostgreSQL integration cases for identity and commit history, lock and stale-source rejection, destination access and unchanged state on refusal. These cases require PostgreSQL and were not run.

## 2026-12-11 — Checkout Design consistency

- Checkout acquisition locks the resolved item version for share and checks its Design against the locked branch before creating a claim or publishing its event. This closes the stale base-version window for a future Part Design transfer.
- Passed 13 focused offline tests, the API typecheck and git diff --check. PostgreSQL was not used.

## 2026-12-11 — Part Design transfer feasibility

- Paused implementation before adding a write endpoint. Historical commit reads filter by the item's current Design, and single-item checkout resolves its base version before opening the claim transaction. A safe transfer needs a history strategy and a claim-time check of the base item's Design.

## 2026-12-11 — Parts list Design and checkout status

- Added linked Design names with sort and filter in the general Parts grid, plus server-backed checkout badges loaded in one request per page. The read endpoint omits fencing generations and checkout owner IDs.
- Two focused Web tests cover all four badge labels and the batched request. Web and API typechecks and OpenAPI checks passed.
- Deployed the app to localhost:3100. Browser verification confirmed Design links and live Available, Checked out by you and Library statuses. PostgreSQL, RabbitMQ and the worker retained their containers and mounts.

## 2026-12-10 — Assembly checkout from the Part detail card

- The Checkout menu offers assembly and single-part modes. Both reuse the existing working-branch picker when direct checkout is unavailable.
- Assembly checkout stores each new generation under the returned item version and branch, preserves already-held generations, and refreshes the affected views through the shared query cache. The result shows acquired, already held and Library counts with links for the excluded components.
- A 423 conflict shows the server's component label and includes the current holder when the regular checkout-status endpoint allows that read.
- Passed 17 focused Web tests across mode selection, branch selection, request and conflict handling, token isolation, status invalidation and the result dialog. Web typecheck, scoped ESLint, Prettier and `git diff --check` passed.

## 2026-12-10 — Assembly checkout HTTP API

- Added `POST /api/v1/items/checkout-assembly` for atomic BOM checkout. The response lists unique Library components separately, returns generations only for new claims, and identifies a locked component in a 423 error when available.
- The route requires Parts update permission plus root and branch access. The existing single-item checkout route and wire format remain available.
- Passed 38 offline tests, including nine HTTP tests, plus API typecheck, scoped ESLint and `git diff --check`. Regenerated and checked the OpenAPI snapshot and client types.

## 2026-12-10 — Atomic recursive assembly checkout

- Added `BomCheckoutService.checkoutAssembly` with a SERIALIZABLE plan, branch and BOM locks, policy checks, working copies, ECO registration, fenced claims and events. It preserves earlier claims and only invalidates the thread cache after commit.
- BOM writers advance the parent row's MVCC version without changing modification metadata. A concurrent writer invalidates the checkout snapshot, so a retry recomputes the full plan before claiming any item.
- Passed 29 focused offline tests, API typecheck, scoped ESLint and `git diff --check`. PostgreSQL cases for overlapping assemblies, single versus group checkout, snapshot invalidation, and rollback of new claims, working copies and ECO history remain unrun.

## 2026-12-10 — Shared BOM write serialization

- BOM writers lock exact parent item-version rows with `lockBomParents(tx, ids)`. This covers direct and batch edits, working copies, ECO release, usage and Design copying, MBOM derivation, demo seeding and item deletions that cascade to BOM lines.
- Passed 20 focused offline tests, the API typecheck, scoped ESLint and `git diff --check`. PostgreSQL concurrency cases cover same-parent contention, independent parents and rollback and remain unrun.

## 2026-12-10 — Transactional working-copy creation

- Added `ensureRevisionWorkingCopyInTx` for the working revision, typed data, relationships, file metadata, branch tracking, ECO registration and history. The single-item wrapper invalidates the thread cache after commit.
- Passed 18 focused offline tests, the API typecheck, scoped ESLint and `git diff --check`. The PostgreSQL integration case for rollback and single-item checkout was left unrun.

## 2026-12-10 — Transactional checkout acquisition

- Single-item checkout now delegates its fenced claim and checkout event to `acquireCheckoutInTx`. The primitive uses the caller's transaction and reports new and already-held claims separately. Repeating a held claim preserves its generation and emits no event.
- Added offline acquisition tests and a PostgreSQL integration test for rollback of the claim and event. The integration test was left unrun.

## 2026-12-10 — Atomic BOM checkout design audit

- Existing item and batch checkout commit working-copy creation and lock acquisition separately. The proposed BOM checkout uses one transaction for the validated BOM snapshot, working copies, fenced claims, ECO registration, history and domain events.
- Existing same-user claims keep their generations. A conflict rolls back the entire transaction. Cache invalidation must be deferred until commit, and freezing BOM membership through commit requires coordination with BOM writers.

## 2026-12-10 — Server-side BOM checkout planning

- Added a read-only planner that resolves the working BOM through `VersionResolver`, preserves all BOM lines and metadata, and rejects cycles, inaccessible items, missing working versions and read errors.
- Checkout candidates are unique per branch and item master. Library components remain in the BOM tree and are excluded from the candidates. Purchase components remain eligible. External Designs resolve through their own main branches.
- Ten focused offline unit tests passed. The planner does not acquire locks and must be revalidated when a group checkout is implemented.

## 2026-12-10 — Standalone Checkout and Check-in on Part detail

- The Part toolbar exposes Checkout, Check-in and the lock holder using the existing branch-aware edit lock and checkout dialog. Checkouts on protected main still use a selected writable branch.
- A confirmed checkout generation is retained across page refresh and scoped to its item and branch. A delayed checkout response from a previous branch cannot replace the active branch's token. Server refusals are shown before any success state.
- Seven focused offline tests, the Web typecheck, scoped ESLint, Prettier and `git diff --check` passed.
- The earlier local deployment of checkpoint `6e8e39ada08cb816662281b168aad51d07671f7f` applied and verified migrations 0017–0019. The new toolbar changes have not been deployed.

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

2026-12-13 — bb76652 added the Windows Bridge, 5570364 corrected Framework collection handling. Build.ps1 passed via Windows PowerShell with process-scoped ExecutionPolicy Bypass. Initial live display exposed an ArrayList cast, and an initial reflection-based save check failed on a wrapped path argument. After correction the button handler, tree count, saved JSON schema and sample Get-FileHash comparison passed on a live assembly (1,203 nodes, 170/170 hashed, 125 local occurrences, no traversal or metadata errors). Existing connector snapshot also rendered 1,203 nodes.

2026-12-13 — Bridge v0.2 on 85528e1 adds cookie login, paginated Designs and Parts, per-item file/node reads, conservative matching and local BOM planning. Build.ps1 passed for bin/AbelleCadBridge.exe. Rebuilding the earlier in-use EXE returned CS0016; packaging bin separately allowed the interactive check to remain open. Live Residental R310 V before catalog comparison: 227 proposals/observed embodiments, 292 BOM rows, 170 files, 125 local occurrences, zero structural conflicts. Validated exported object graph and a live anonymous HTTP 200 on /api/v1/auth/session. Interactive authenticated acceptance pending.

2026-12-13 — After f8fff75, investigated the reported 401. Local app uses production cookie defaults. The log probe did not establish which request failed. Built to bin/update because the open executable was locked (CS0016). A loopback HTTP fixture verified login, Secure session cookie on the Designs request, and rejection diagnostics. Real authenticated acceptance pending.

2026-12-13 — v0.2.1 based on c45e301. Build.ps1 -OutputDirectory bin\v0.2.1 passed. Live Residental R310 V produced 227 proposals, 292 BOM rows, 170 files and 125 local occurrences. Two fixture Designs exercised individual/bulk assignment through the grid and JSON serialization. Explicit historical resolution, locked Design and JSON mapping passed after loading System.Web.Extensions in the check harness. API tsc --noEmit passed. npm run openapi:snapshot initially required DATABASE_URL; generation passed with an unreachable fixture URL in a network-isolated container. No engineering data writes. Authenticated working Vault result pending.

2026-12-13 — Bridge v0.2.2 from bdf4cdc. Generated migration 0021 and tested old-to-new image migration against populated isolated PostgreSQL. API tsc, files.permissions.test.ts -t shares, openapi:snapshot, npm run build and Build.ps1 passed. Checked cross-Design links, both hash versions, permission filtering and changed-byte refusal. Local images cascadia-plm3-app:bridge-022 and cascadia-plm3-jobs-worker:bridge-022. The first concurrent Docker build/test lost the daemon (unexpected EOF); resource-limited sequential retry passed. Initial test fixture used an invalid lowercase Program code and the HTML reporter lacked write permission; corrected both. Image smoke needed DATABASE_SSL=disable for the isolated PostgreSQL fixture. Isolated app and working app health returned 200. No working database migration or image rollout.

Release inventory verified on 2026-12-13: clients/AbelleCadBridge/bin/v0.2.2/AbelleCadBridge.exe (71,168 bytes), production server and worker bundles, and local Docker image IDs 72e9bfbd9938 (app) and b788b610ca52 (jobs-worker).

2026-12-13 — Closed the authenticated planning check for Residental R310 V on the deployed v0.2.2 server (a3456f7). User-reported UI totals: 227 new / 0 reused Parts, 170 new / 0 identical physical files, 0 conflicts. Batch hash lookup completed and per-Part Design selection was available. Documentation-only closeout.

2026-12-13 — Bridge 5.1 (base c63430ed). Built with Build.ps1 -OutputDirectory bin/v0.3. Exercised the compiled importer against the existing bridge-022 image and isolated bridge051 PostgreSQL. The first fixture exposed a Windows File.Replace failure after one recorded success. Switched to write-through MoveFileEx and resumed with two created and one skipped. In a separate cross-Design fixture, three created and then zero created in a new process. SQL verified one assembly in STD-LIB and detail embodiments 0 and 1 in SMOKE-051 with the same CAD marking. Test containers stopped. Production data and deployment unchanged.

2026-12-13 — Step 5.2 from 336577b. Built the WinForms client with Build.ps1. Against isolated bridge052 using the existing bridge-022 image, the compiled importer resolved two journal Parts and one explicitly confirmed Part. Created two cross-Design BOM edges with quantities 2 and 3. A second process found both edges. Expected quantity 9 produced a conflict, and SQL confirmed the original quantities and both IDs recorded locally. Rebuilt after improving HTTP rejection reporting. Test containers stopped.

2026-12-14 — Step 5.3 from c61fe3c. Build.ps1 produced the x64 EXE. Exercised the compiled uploader with the bridge-022 image, dedicated PostgreSQL bridge053 and container-local Vault. Three fixture Parts represented two physical documents, with two plan embodiments for Direct.m3d. Uploaded template.a3d and Direct.m3d (71,761 bytes total). Downloaded both and verified SHA-256; journal held the document, file and version IDs. A fresh process verified two receipts and transmitted zero bytes. SQL counted two document roots and two rows, both version 1. Final EXE rechecked both receipts after owner consistency handling. Test containers stopped.

2026-12-14 — Step 5.4 from a9067b4. Reconstructed the isolated two-Part fixture from the 5.3 journal, mounted Direct.m3d read-only and preseeded the owner binding. The compiled EXE sent one binding and recognized one; a fresh process sent zero and recognized two. A changed index was rejected. SQL showed two Designs, indices 0 and 1, one physical document and one version. Both composite keys were present in the journal. Built using Build.ps1, generated the OpenAPI snapshot and passed the API TypeScript check. No production deployment or working database writes.

2026-12-14 — Step 5.5 from d0998cb. Built the client with Build.ps1. On bridge055, an existing Part retained its Direct.m3d embodiment 0; two Parts were created (new assembly and embodiment 1). Both detail Parts referenced the same existing version. SQL confirmed the new assembly BOM quantities 1 and 2. Only template.a3d was uploaded (38,706 bytes). Both documents had exactly one version. A conflicting per-file decision and a proposed addition to the reused Part BOM stopped before writing. Fresh-process repeat produced zero creations, zero uploads and zero binding submissions. No production writes or server changes.

2026-12-14 — Built with Build.ps1. On bridge0561 a test process using the compiled EXE exited after the first durable Vault receipt. A new process reopened the plan, verified both Parts and the first version, and uploaded only Direct.m3d (33,055 bytes). SQL confirmed two Parts and one version each of two documents. Subsequent resume transmitted zero bytes. Separate forced exit during streaming left no server ID; a fresh process reported an uncertain result and blocked retry. The test exercised application code, not manual WinForms clicks. The server and production data were unchanged.

2026-12-14 — Built with Build.ps1 and invoked the compiled unified workflow on bridge0562. An initial journal replacement failed after one recorded Part. Bounded retries now cover transient Windows access/sharing failures during the local atomic replacement. The same plan resumed and reached 7/7 verified operations: 2 Parts, one BOM line (quantity 2), 2 Vault documents each at v1, 2 bindings, 71,761 bytes. Fresh-process repeat created zero objects and sent zero bytes. A stop requested during a BOM operation completed that operation and did not enter Vault or binding stages. Tested with the existing API in isolated PostgreSQL/Vault; test containers stopped.

2026-12-14 — Bridge 5.7.1a. Normal push to fork verified at e52e75672dd816f031b505a62e7bea21b50088db. Compared with deployed source 4b0beb1c80d53b0e0d0110e0ec8a3085396f5818. Only API route files.ts and FileService.ts changed on the server; the OpenAPI snapshot documents GET binding preflight and optional singleVersion on POST. No Drizzle SQL, metadata, schema or dependency changes. Worker entry points do not invoke the changed binding methods.

Built the API server entry from git archive of the published commit, with scripts/build-app.mjs bundle options, node:22-bookworm and the existing read-only dependency cache. The first shell invocation ended with a PowerShell carriage return in the script filename; restarting the isolated builder with a corrected final line produced index.mjs and its source map and passed the standard bundle parse check. esbuild warned about the existing assignment to the defined NODE_ENV constant in prod.ts. Packaged those two outputs over the deployed app base, preserving its UI and runtime.

| Role | Local tag | Docker image ID |
|---|---|---|
| Prepared API | cascadia-plm3-app:bridge-030 | sha256:1b527b465b621c3ec954f1b713b9ee9a97c63c27efcd23d9edcfdbb7db647f96 |
| Running API / rollback | cascadia-plm3-app:bridge-022 | sha256:72e9bfbd99389764aaa4d220e3565a70a5505fe2774de9f45d84fff010482c33 |
| Running and release worker | cascadia-plm3-jobs-worker:bridge-022 | sha256:b788b610ca525e62c9ad7798634254da341fe0bb35645c18cb18c4940b9b211c |

New app ran on port 3030 in the network-isolated bridge022-test-pg namespace against the existing cad022_upgrade fixture with 22 migration entries. No migration command ran. Direct GET /, /api/v1/health and /openapi.json returned 200. Live OpenAPI advertised GET bindings and the POST singleVersion boolean; anonymous GET bindings returned 401. Test app stopped. Compose config --images validated compose.cad-bridge-030.yml appended to the live configuration. App and worker remained healthy on their recorded rollback IDs. The previous compose.cad-bridge-022.yml and both old image tags are available for rollback.

2026-12-15 — Bridge 5.7.2a, base e069f37. Reproduced FormatException in the v0.3 binary with the actual exported Abelle-Import-Plan.json: Recovery.Open → Recovery constructor → Guid.ParseExact on the filename stem. The original canonical journal opened in v0.3. The export contains the same importId. The open dialog now resolves the export to the canonical journal before taking the session lease. Built with Build.ps1 -OutputDirectory bin/v0.3.1. Invoked the compiled selection/open/read path on the original export and journal with the recorded session identity. Restored 227 Part/Design/master mappings and 170 document entries. Original journal and backup SHA-256 C2E849227290C30136523C2F4F257C5D46B2B261BCB28CF37348A937A79BD220. One repeatable-read, read-only production transaction matched 227 current Parts and all 263 relationship IDs, targets and quantities across 30 verified BOM parents. Pending parent 02bab19f-180d-45e0-9c17-1c40137a4216 had zero BOM rows. No retry or import was run.

2026-12-15 — Bridge 5.7.2b, base badb6b4. Production app is in production mode with the three RATE_LIMIT_*_PER_MINUTE overrides unset. api/handler.ts selects an IP-keyed 60-second sliding window before credential resolution and route execution. The batch-create route shares the 1000/min API bucket. Login and upload have separate 10/min and 100/min budgets; items/search and ai/chat each have a custom 60/min window. The production log query returned no matching 429 line; attribution is based on the original journal, direct app endpoint and route code, not a recorded counter. Client-only build: Build.ps1 -OutputDirectory bin/v0.3.1. With a loopback HTTP fixture the compiled AddBom method handled seconds, HTTP-date and missing Retry-After, committing once in four attempts (7924 ms). Cancellation during a 60-second wait took 819 ms. An unclassified 429 on POST was not replayed. The real pending receipt qualified for a fresh empty-BOM check in memory; replacing the error with a timeout blocked retry. Original journal digest unchanged. No live import or production write.

2026-12-15 — 5.7.2c. The interrupted journal already reported 257/661 in $run. The unified workflow refreshed the operation grid only on success and replaced the status text on error or stop; the previous grid retained its initial zero. Added journal-based progress on open, receipt completion and exit, with incremental results from existing inspections. Build.ps1 -OutputDirectory bin/v0.3.1 passed. Invoked the compiled open/summary methods on the original journal without HTTP: 227/227 Parts, 30/37 BOM parents, 263/292 lines, one pending BOM, 0/170 documents, 0/227 bindings and zero bytes. Original SHA-256 unchanged. An isolated run with one saved receipt and a plan conflict persisted 1/2 complete on error. The sandbox initially denied MoveFileEx (Win32 5); the fixture passed in a separate temporary directory. No production writes or interactive UI test.

## 2026-12-15 · Abelle interim checkpoint

The operator completed the Residental R310 V import after the recovery, rate-limit and progress fixes in `badb6b4`, `4b0882e` and `b125370`. Final results from 1,203 CAD occurrences: 227 Parts, 37 parent BOMs, 292 BOM rows, 170 physical CAD documents, 227 bindings and 506,843,478 bytes uploaded. The final journal records 661/661 confirmed. Remaining operations and known blocks are both zero.

Copied the completed journal to the local CadBridge JournalBackups folder as `20261215-completed-53cfecace86841c8a0b4764f172576e1.json` (1,286,389 bytes). Source and copy SHA-256: `63AF86041B9D4C5C0A97EA15A6950744A547D238F654C5A8E51AEC7224B9EDB2`. The earlier interrupted journal backup remains available. Task 5.7.3a is open for the Files discrepancy. This checkpoint records existing results; no build, test, import or deployment was run.
