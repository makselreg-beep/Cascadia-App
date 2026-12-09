# Project backlog

Last reconciled: 2026-12-09

Statuses: `NEXT`, `IN PROGRESS`, `BLOCKED`, `DONE`, `LATER`.

## P0 — Prove the current server Check-in implementation

- [ ] **NEXT** Inspect the actual Vitest workspace configuration and API test bootstrap. Determine why the attempted file filters did not select tests and why bootstrap requires `DATABASE_URL`.
- [ ] Inspect `cascadia-api/src/__tests__/global-setup.ts`, `setup.ts`, `helpers/db.ts`, and the test README to understand which tests use committed connections, transactions, cleanup, or resets.
- [ ] Confirm the exact PostgreSQL target currently configured for the local Cascadia deployment. Do not ask the owner to recreate the repository/environment inventory.
- [ ] Use the owner's existing empty PLM database as the intended validation database, as requested. Do not create a second database by default. First prove that the selected test commands will not destroy required state.
- [ ] Run the actual existing CAD manifest/diff and checkout/file race tests using their verified paths and correct environment.
- [ ] Add dedicated `CadCheckinService` tests for prepare, upload, finalize, abort, conflict handling, retries/idempotency, file hash mismatch, explicit deletion, unresolved occurrences, and root checkout release.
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
