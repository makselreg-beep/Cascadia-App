# Project state

## Abelle checkpoint · 2026-12-15

Work paused on `codex/abelle-cad-bridge-v01` after client commit `b1253707e9a98f3953911674c3fd2185ccc6e272`. The completed Residental R310 V journal records final server reconciliation at 08:51:52 UTC. All 661 operations were confirmed. The operator reports zero remaining operations and zero known blocks. Recovery, HTTP 429 handling and progress display were verified on the real product. The Files discrepancy between PN-000172 and PN-000216 keeps v0.3.1 acceptance open. Resume with 5.7.3a. [Import quantities](../../clients/AbelleCadBridge/README.md)

## Earlier project state

Last reconciled: 2026-12-11

BOM and Child Part can connect Parts in any readable Design, including
Library in either direction. Move to Design preserves both edge directions
and updates explicit Design references for the moved endpoints in the same
transaction. Group checkout still resolves external Design versions on
their own branches and skips Library components. The Cross-Design BOM build is live at localhost:3100.

Historical Part membership is resolved from reachable commits in their
Design. Current lists also check the item's current owner. An explicit
removal suppresses the legacy fallback. Transactional transfer now supports
eligible parts with history, branch-neutral and source-main files, and
outgoing and incoming BOM edges across Design boundaries. Migration 0020 stores original File Version placement
for historical reads. Migration and repeat execution passed on isolated
PostgreSQL with two pre-existing vault versions. The authenticated Parts API
transfer and three refusal or rollback cases passed. The existing cascadia database
is now on 0020 and app runs the Move to Design build at localhost:3100.
Browser verification covered the checkout refusal without transferring user
data. Branch-only drafts and immutable historical content remain outside
the transfer scope.

The Part card offers Move to Design from main. The service preserves history
through linked commits on the source and destination main branches. Web behavior is covered
by focused tests. The original action was deployed and its HTTP 409 refusal
for PN-000003 was confirmed against the running instance. The current deployment includes the progress indicator and detailed refusal
messages.
The transfer passed focused tests on isolated PostgreSQL.

The Parts grid shows linked Design names and live checkout statuses. The
general grid supports Design name sorting and filtering. Checkout statuses
are resolved in one server request per visible page and contain no fencing
generations.

PR 3 has a server-side recursive BOM checkout planner. It preserves BOM
occurrences and metadata, rejects cycles and inaccessible or deleted items,
and returns unique non-Library candidates by branch and item master. External
Designs use their own main branches. The checkout service exposes an internal
acquisition primitive for caller-owned transactions. It preserves existing
same-user claims and emits an event only for a new claim. PostgreSQL
integration validation of rollback remains pending. Working-copy creation
also accepts a caller-owned transaction, including ECO registration and
branch history. Thread cache invalidation is deferred until commit for this
path.

BOM mutations use shared transaction-scoped parent-version locks. The
server-side assembly checkout now uses the same locks and revalidates its
plan in a SERIALIZABLE transaction. Existing claims keep their generations.
`POST /api/v1/items/checkout-assembly` exposes that operation with typed
success and conflict responses. The Part card offers both checkout modes,
retains per-item generations, and reports Library exclusions. PostgreSQL
concurrency validation remains pending.

PR 2 is in local development on `feature/cad-checkin-sync`. The published base
is `6e60ab09afe832a2b3e9b08d565b422dd13efc9d`. The local checkpoint
`6e8e39ada08cb816662281b168aad51d07671f7f` was deployed to the existing
`cascadia` database with migrations 0017–0019 applied and verified.
The standalone Checkout and Check-in controls for the Part detail toolbar
are local changes pending deployment.
The resumed review closed additional paths through file checkout and deletion,
branch tracking removal, ECO conflict resolution, and batch editing. The
repeated offline run passed 31 CAD tests and one browser hook test. The
repository typecheck and scoped ESLint passed. Checkout
and CAD race tests and full UI workflows await verification.
System Architecture's three port endpoints forward the checkout generation
to the item write guard. The System Element detail panel also forwards the
generation captured when its port dialog opens. The block diagram likewise
captures generations per element and creates ports for interface connections
through the fenced port endpoints before linking their IDs. A failed link can
leave ports behind. The server's separate inline `newPort` path still does
not forward generations for other callers.
Manufacturing operation, step and part attachment mutations check checkout
generations in their writing transactions. Delayed step and attachment edits
retain the originating session's generation. Output attachment promotion and
the instruction's design update commit together. PostgreSQL verification is
pending.
Scope and verification details are in the development log.

The P0 protective restrictions are recorded in this commit, based on the synchronized
fork snapshot `178cca8831fc907f3be8ad365b3446af0ddffbec`. CAD Check-in now
rejects `main`, blocks BOM writes pending shared writer serialization, and
binds tombstones to an exact branch item and current file version. No migration
is required for this slice. See the development log for validation.

The project continuity documents and root agent instructions were added in commits through `e79cd68`. PR #1 description now links to the handover entry point.  
Repository: `makselreg-beep/Cascadia-App`  
Local working directory reported by owner: `C:\PLM\cascadia-plm3-source`

## Git and verification baseline

- Branch `feature/cad-checkin-sync` tracks the [Abelle fork](https://github.com/makselreg-beep/Cascadia-App). The prior checkpoint is `6e8e39ada08cb816662281b168aad51d07671f7f`. The handover commit is the commit containing this record.
- Before the handover, `git fetch fork` confirmed remote head `6e60ab09afe832a2b3e9b08d565b422dd13efc9d`, one commit behind the local checkpoint with no divergence. Recheck live refs before publishing further changes.
- [GitHub PR #1](https://github.com/makselreg-beep/Cascadia-App/pull/1) is the earlier publication context. Verify its current state and base on GitHub before any PR action.

## Verification by environment

| Area                       | Evidence                                                                                                                                                                  | Remaining                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Deployment                 | Four containers healthy, HTTP 200 for home, Parts and health, Drizzle through 0020                                                                                        | See [deployment status](DEPLOYMENT_STATUS.md)                                                |
| Parts UI                   | Browser confirmed Design links and Available, owned and Library states. Move dialog surfaced live 409 for a checked-out Part. Updated picker JS served with HTTP 200      | Validate foreign owner display and authenticated group checkout on an approved test assembly |
| Design transfer and BOM    | Isolated PostgreSQL verified transfer with history, File Versions, CAD links and both BOM directions, rollback, cross-Design Child Part creation/edit and cycle rejection | Exercise a representative transfer and historical CAD retrieval on approved test records     |
| Checkout and Manufacturing | Focused offline suites and relevant typechecks are recorded in the development log                                                                                        | Complete PostgreSQL race/rollback coverage                                                   |
| CAD Check-in               | Protective and fencing regressions run offline                                                                                                                            | Real CAD workflow and storage failure recovery remain open                                   |

The live stack uses database `cascadia`. No user Part was transferred during the cross-Design BOM rollout or handover validation.

## Local files to preserve

Keep `.agents/`, `AGENTS.local-before-sync-cd5f0b4.md`, the single-server `.env.backup` and `docker-compose.override.yml` outside the checkpoint. Local credentials, environment settings and build artifacts stay outside Git.

2026-12-13 — Windows client branch codex/abelle-cad-bridge-v01, implementation HEAD 5570364, local only, no Bridge PR. Built and verified live against KOMPAS v21 (1,203 occurrences, 170 hashed files, 125 local occurrences). See clients/AbelleCadBridge/README.md.

2026-12-13 — codex/abelle-cad-bridge-v01 advanced locally from 85528e1 (server base 209a8b4), no Bridge PR. Windows Bridge v0.2 built. Live COM and local planning passed, anonymous Cascadia session endpoint responded. Authenticated Design comparison pending. See clients/AbelleCadBridge/README.md.

2026-12-13 — Bridge follow-up on f8fff75 handles production Secure session cookies on loopback and distinguishes login rejection from catalog 401. Built and fixture-verified on Windows; user login pending.

2026-12-13 — Local codex/abelle-cad-bridge-v01 v0.2.1 work from c45e301, no PR. Per-embodiment Design assignments and explicit version decisions implemented. Live CAD read and fixture-backed GUI/JSON checks passed. Scoped Vault hash search implemented in source and OpenAPI; no production rollout or migration. Production authenticated comparison pending.

2026-12-13 — Local codex/abelle-cad-bridge-v01 v0.2.2 from bdf4cdc, no PR. Shared-document API, migration 0021 and Bridge planning implemented. Isolated PostgreSQL acceptance, production build, client build and packaged app health/OpenAPI passed. Local app/worker images bridge-022 prepared; working database not migrated. [Rollout](CAD_BRIDGE_022_UPGRADE.md).

2026-12-13 — v0.2.2 production acceptance on codex/abelle-cad-bridge-v01 (implementation 4b0beb1, rollout a3456f7). The user authenticated and prepared the Residental R310 V plan. The UI reported 227 new Parts, 0 reused Parts, 170 new physical files, 0 identical files and 0 conflicts. Batch SHA-256 lookup completed and individual Design selection was available. No import was performed. Positive hash matching in production remains unverified.

2026-12-13 — On codex/abelle-cad-bridge-v01, based on c63430ed, Bridge v0.3 step 5.1 creates Parts in individually assigned Designs and records returned item and master IDs locally. Windows EXE built. Isolated API/database check passed for three Parts across two Designs and a second process skipped all three. Manual WinForms acceptance remains open.

2026-12-13 — Bridge v0.3 step 5.2 on codex/abelle-cad-bridge-v01 (base 336577b) supports confirmed, additive BOM creation. The isolated cross-Design check passed. The client build is available under clients/AbelleCadBridge/bin/v0.3.

2026-12-14 — CAD Bridge 5.3 on codex/abelle-cad-bridge-v01, based on c61fe3c. Physical-file upload and receipt verification passed against the isolated bridge053 service. Built EXE is in clients/AbelleCadBridge/bin/v0.3.

2026-12-14 — Bridge 5.4 on codex/abelle-cad-bridge-v01, based on a9067b4. Built client and verified embodiment linking against the updated API running from source in an isolated environment. Deployment requires the updated API; no schema migration.

2026-12-14 — Bridge 5.5 on codex/abelle-cad-bridge-v01 (base d0998cb) executes explicit Part and version reuse across the four individual operations. Mixed-plan acceptance passed against the isolated step 5.4 API.

2026-12-14 — Bridge 5.6.1 on codex/abelle-cad-bridge-v01, base 7658c9a. The built client can reopen a plan and reconcile its import-specific journal against the authenticated server. Isolated process-interruption acceptance passed.

2026-12-14 — Bridge 5.6.2 on codex/abelle-cad-bridge-v01 (base 64d21ec). One confirmed workflow runs the four existing import stages and verifies the plan against the server. Built EXE is in clients/AbelleCadBridge/bin/v0.3. Isolated acceptance passed.

2026-12-14 — Prepared local bridge-030 API image from published e52e75672dd816f031b505a62e7bea21b50088db on codex/abelle-cad-bridge-v01. Isolated startup and Compose image selection verified. Production app and worker still run bridge-022.

2026-12-15 — Production app runs bridge-030. Bridge v0.3.1 (branch codex/abelle-cad-bridge-v01, base e069f37) restores the real journal from the exported plan. Production read-only reconciliation matched 227 Parts and 30 verified BOMs. One pending BOM remains unresolved.

2026-12-15 — Bridge 5.7.2b (codex/abelle-cad-bridge-v01, base badb6b4): client pacing, cancellable 429 delays and guarded recovery of the audited pending BOM are in bin/v0.3.1. Isolated HTTP verification passed. The production import remains paused.

2026-12-15 — Bridge 5.7.2c, branch codex/abelle-cad-bridge-v01, base 4b0882e. Compiled v0.3.1 opened the original journal offline: 257/661 operations recorded, 404 remaining. The view separates journal receipts, current-session verification and the transfer counter. Production import remains stopped.
