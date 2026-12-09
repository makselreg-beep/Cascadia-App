# Project backlog

Last reconciled: 2026-12-10

Statuses: `NEXT`, `IN PROGRESS`, `BLOCKED`, `DONE`, `LATER`.

## P0 — Prove the current server Check-in implementation

- [x] Audit Vitest projects, bootstrap and database helpers. The app bootstrap imports the database-backed module registry before core validates a missing `TEST_DATABASE_URL`. Exact historical filters were unavailable. Current CAD file paths are known.
- [x] Restrict CAD Check-in to working branches, block BOM mutations through CAD pending serialization, and make tombstones conditional and branch-scoped.
- [ ] **NEXT** Implement checkout generations and fence release, expiry, and retry. Add real concurrency tests for a later checkout held by the same user.
- [ ] Introduce shared serialization for BOM writers and a transaction-aware diff that preserves unchanged edges. Enable CAD BOM writes only after these protections pass.
- [ ] Add the finalize attempt journal and durable storage cleanup. Reconcile legacy sessions with partially applied content before switching protocols.
- [ ] Confirm the exact PostgreSQL target currently configured for the local Cascadia deployment. Do not ask the owner to recreate the repository/environment inventory.
- [ ] Use the owner's existing empty PLM database as the intended validation database, as requested. Do not create a second database by default. First prove that the selected test commands will not destroy required state.
- [ ] Run the actual existing CAD manifest/diff and checkout/file race tests using their verified paths and correct environment.
- [ ] Extend `CadCheckinService` coverage to real PostgreSQL and fault-injected storage for upload, finalize, abort, retries, file hash mismatch, tombstone races, unresolved occurrences, and root checkout release. Run the new conditional-deletion test in `FileService.race.test.ts`.
- [ ] Run strict typecheck and the relevant test suite; record exact commands and results.
- [ ] Review migration 0017/0018 against the schema and apply the committed migrations to the intended empty PLM database using the repository's documented migration workflow.

## P1 — Deploy and verify Cascadia locally

- [ ] Inspect the already prepared single-server deployment configuration without exposing secrets or overwriting local-only files.
- [ ] Confirm Docker Compose environment and required secrets from variable names only.
- [ ] Start the intended services using the repository's documented Compose workflow.
- [ ] Verify PostgreSQL and RabbitMQ health, app startup, migration result, jobs worker health, and browser login.
- [ ] Create/verify an initial admin account using the documented seed/setup path.
- [ ] Record container names, ports, volumes, and health in `DEPLOYMENT_STATUS.md` (never credentials).

## P2 — Complete the CAD client bridge

- [ ] Define the Windows CAD Bridge boundary and local workspace model.
- [ ] Build a manifest adapter that preserves stable PLM IDs and CAD occurrence IDs.
- [ ] Integrate KOMPAS-3D through its supported API/automation interface.
- [ ] Implement prepare → upload-required files → finalize and abort on unresolved/conflict outcomes.
- [ ] Test assembly dependency transfer and path/reference resolution on a representative real assembly.
- [ ] Ensure library definitions are not unnecessarily locked; lock only editable working Parts/Usage required by the operation.

## P3 — Broader PLM rollout

- [ ] Validate Part, Document, Assembly, BOM, File Vault, version, ECO and release workflows.
- [ ] Define product engineering roles and permissions for the initial technical team.
- [ ] Plan ERP integration and manufacturing/automation interfaces after the PLM data model and workflows are stable.

## Backlog discipline

Move an item to DONE only when there is evidence (commit, successful test, deployment observation, or accepted decision). Keep the next action small and executable. Do not add speculative tasks to the P0 queue.
