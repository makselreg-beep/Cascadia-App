# Architecture and system boundaries

Last reconciled: 2026-12-11

This document separates the product direction from what the current branch implements.

## 1. Product direction

Abelle's stated objective for PLM is a flexible engineering data backbone that supports:

- fast expansion of the product matrix;
- rapid engineering changes and transfer of products into production;
- structured product data and BOM;
- controlled CAD files, drawings, and related documents;
- later integration with ERP and manufacturing/automation processes.

The owner has described the logical engineering atom as a Part represented by a 3D model, with associated drawings, flat patterns, and other technical files. Assemblies must retain resolvable references to their component files when retrieved from central storage. This is a product requirement, not a claim that all of these workflows are already implemented.

Initial CAD target discussed: KOMPAS-3D. The Windows CAD Bridge and KOMPAS automation are not part of the current server-side Check-in PR.

## 2. PLM identity and versioning

The CAD Check-in contract uses:

- `plmItemMasterId` as the stable identity of a logical PLM item;
- `plmItemId` as the branch-specific working/revision row;
- `plmRelationshipId` where a specific PLM relationship is known.

Names, filenames, CAD display names, and paths are descriptive metadata only. They must not be used to guess PLM identity.

File Version and Part Revision are separate:

- changed bytes create a new vault File Version;
- unchanged bytes reuse the existing version;
- a File Version change does not automatically mint a Part revision;
- Part revisions remain controlled by the existing ECO/release lifecycle.

## 3. CAD Check-in v1 data flow

The shared manifest schema is `@cascadia/commons/vault/cad-checkin`. The protocol document is [cad-checkin-protocol.md](../architecture/cad-checkin-protocol.md).

1. CAD adapter prepares a complete manifest for the checked-out assembly scope.
2. `POST /api/v1/cad-checkins/prepare` validates checkout ownership, branch context, permissions, stable identities, base file versions, and proposed occurrence/BOM state. It persists a session and returns a file plan.
3. Client uploads only files requiring upload using raw bytes via `PUT /api/v1/cad-checkins/:sessionId/files/:clientFileId`.
4. Server verifies size and computes SHA-256 from received bytes.
5. `POST /api/v1/cad-checkins/:sessionId/finalize` verifies staged bytes again, applies permitted file changes, creates a branch Commit, and releases the root checkout after commit.
6. `POST /api/v1/cad-checkins/:sessionId/abort` abandons a prepared session and cleans up staged data/locks acquired by that session.

The route enforces a 100 MiB per-file upload limit. The protocol document states a two-hour session expiry.

## 4. Atomicity and recovery boundary

Do not describe the whole operation as one distributed ACID transaction.

- File/blob writes occur outside the PostgreSQL transaction.
- The service uses deterministic target IDs and persisted application markers to make retries idempotent.
- CAD-driven BOM mutations are rejected in this release. Prepare validates the manifest and protects against destructive replacement from incomplete composition.
- The branch Commit and finalized session marker are recorded in one database transaction.
- Staged blobs are retained when finalize fails so the same session can be retried.
- A repeated finalize can retry safe root-checkout release without clearing a later checkout.

This is a saga-style recovery boundary between object storage and PostgreSQL.

## 5. BOM and occurrence handling

The manifest describes individual CAD occurrences, not pre-aggregated quantities. The server aggregates them into BOM lines. The documented comparison key is based on parent/child master IDs, reference designator, option condition, and target make code. Quantity represents the number of active occurrences for the key.

Unmapped occurrences remain unresolved. The server must not create Parts or infer mappings from filenames. Omission from a manifest does not authorize file deletion; explicit tombstones are required.

## 6. Current server implementation versus planned client

Implemented on the current feature branch:

- manifest contract and diff logic in commons;
- persistent Check-in session/upload schema and migrations 0017/0018;
- authenticated prepare/upload/finalize/abort routes;
- server-side validation, staged upload, SHA-256 verification, file version handling, BOM validation, branch Commit handling, and retry/idempotency behavior.

Not implemented by the current PR:

- Windows CAD Bridge;
- KOMPAS-3D automation/API adapter;
- end-to-end interactive workflow in the CAD application.

These boundaries must remain explicit in status reports.

## Checkout fencing and Manufacturing

Migration 0019 creates a PostgreSQL BIGINT sequence for checkout generations across `branch_items`, `vault_files` and `items`. The API transports generations as decimal strings. Protected operations compare the captured generation inside the write transaction. Releasing or expiring one claim cannot release a later one. Polling observes status and cannot refresh a session's token. CAD uses a separate generation to fence a finalize attempt.

Manufacturing operation create/update/delete/reorder, step create/update/delete/reorder and Part attachment create/update/delete validate the instruction, branch and original generation in their write transaction. Delete/reorder and attachment promotion keep associated changes inside that transaction. Queued edits retain their original token. System Architecture port writes also forward their captured generation.

## Atomic recursive BOM checkout

`POST /api/v1/items/checkout-assembly` calls `BomCheckoutService`. `BomCheckoutPlanner` uses `VersionResolver` to resolve versions in branch context and uses an external Design's main when no branch context for that Design exists. The planner retains occurrence metadata and deduplicates checkout candidates by branch and master ID. A cycle or inaccessible component fails planning. Library Parts remain in the traversal and are excluded from locking.

The service locks BOM parents with `lockBomParents`, revalidates the plan, and creates working copies, ECO records and new claims within one SERIALIZABLE transaction. Shared BOM writers serialize on the same parent locks. A conflict aborts the whole operation. Existing same-owner claims retain their generation and cache invalidation follows commit.

## Cross-Design BOM and Move to Design

Both BOM and Child Part can span Designs. `DesignTransferService` serves `POST /api/v1/parts/:id/move-to-design`. Its transaction retains the Part ID, master ID, number and revision and records departure and arrival in paired main-branch commits. Current reads follow the current owner; historical membership follows the reachable commit history, and an explicit exit suppresses fallback in later source snapshots.

The transfer retains BOM and CAD link identities. Migration 0020 adds historical File Version placements so original and destination contexts can open the same File Version IDs without copying physical files. Access, main protection, concurrent changes, active checkout or CAD work, unsupported working copies or dependencies, and cross-Program transfers can cause refusal.

The Part card exposes individual and assembly Checkout, Check-in and Move to Design. The Parts table displays the owning Design and server-provided batch checkout status without exposing fencing tokens.

Vault document identity, version-scoped Part embodiments and the write guard are described in [Shared CAD documents](CAD_BRIDGE_022_UPGRADE.md).
