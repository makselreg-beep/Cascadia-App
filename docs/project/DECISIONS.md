# Architecture and workflow decisions

Last reconciled: 2026-12-11

These decisions summarize agreements made during the Abelle PLM project. Revisit them only when new evidence or a changed requirement justifies doing so; record superseding decisions here.

## D-001 — Cascadia is the PLM foundation

Use the existing Cascadia application as the foundation for Abelle PLM customization. Do not create a parallel PLM database/client that competes with Cascadia as the system of record.

## D-002 — PLM identity is not a filename

Stable PLM IDs identify Parts and relationships. CAD names, filenames, and workspace paths are not reliable identity and must not be used to infer a Part mapping.

## D-003 — File versions and Part revisions are separate

A changed CAD/document file creates a new File Version. It does not automatically create a Part revision. ECO/release remains responsible for Part revisions.

## D-004 — Check-in is branch-scoped

CAD Check-in applies changes to a working branch and creates a branch Commit. It does not publish directly to released/main state.

## D-005 — Deletion must be explicit

A missing attachment in a submitted manifest is not a delete request. File deletions require explicit tombstones and server validation.

## D-006 — Server-computed hashes are authoritative

A client hash can be used as a preflight hint only. The server computes SHA-256 from the received bytes and verifies the bytes again during finalize.

## D-007 — No guessed Parts for unresolved CAD components

Unmapped CAD occurrences are returned as unresolved. The server must not create a Part or guess identity based on a filename. Resolution belongs in an explicit user/adapter workflow.

## D-008 — Storage and database are not one distributed transaction

The file storage backend and PostgreSQL cannot participate in one distributed ACID transaction. Implement retries/idempotency and a documented saga boundary; do not claim global atomicity.

## D-009 — Work in focused branches and preserve local state

Use focused Git branches and pull requests. Do not reset, clean, or overwrite local user files/configuration. Do not merge PRs or retarget their base without explicit owner approval.

## D-010 — Preserve the existing working database

Use the existing database cascadia for the deployment. It now contains user data. Test cleanup needs a separately approved isolated target. Live changes to user data require explicit authorization.

## D-011 — Repository docs are the cross-session memory

The durable project state belongs in `docs/project/` and agent instructions in root `AGENTS.md`. Update these records after meaningful implementation, testing, deployment, or architecture decisions. Chat history is not the authoritative project ledger.

## D-012 — A checkout belongs to its original generation

Every new claim gets a new sequence generation. Mutation and release use the original token captured for that session. Polling may report lock status but cannot replace the token. CAD finalize attempts have a separate fence.

## D-013 — Assembly checkout is atomic

Resolve the BOM, serialize against BOM writers, and create working copies, ECO entries and new claims in a PostgreSQL transaction. A conflict rolls back new work. Existing claims held by the same user retain their generation. Library Parts remain in the structure and are excluded from locking.

## D-014 — BOM spans Designs

BOM and Child Part may connect Parts across Design boundaries in either direction, including Library, subject to access, version resolution and cycle checks. A Design transfer preserves edge identities, endpoints and occurrence metadata.

## D-015 — Design transfer preserves identity and historical context

Source and destination membership changes are recorded in paired commits. Current lists follow the new owner. Historical views follow commit membership. Placement rows preserve access to File Versions from the original context, while the destination sees the same File Versions and physical bytes. Unsupported dependencies or active work cause atomic refusal.

## Shared CAD document identity (2026-12-13)

Use the root Vault version UUID as document identity, propagate it explicitly, and pin each Part version to an exact Vault version and embodiment index. A shared document requires coordinated editing before content replacement can be enabled. See [model and API](CAD_BRIDGE_022_UPGRADE.md).

2026-12-14 — Bridge 5.4 (base a9067b4) uses an opt-in single-version rule on the existing binding endpoint. The version-scoped database primary key cannot detect a Part binding on another version. A read-only preflight checks by Part and the server repeats that check under the Part row lock at write time. Other callers retain version-scoped semantics. Conflicts disclose no identifiers of other documents.

2026-12-14 — From Bridge 5.6.1, plan, decisions and receipts share one atomic import-specific file. The canonical import ID, authenticated server/user and plan digest are checked on read. Exclusive session ownership prevents concurrent editing. Legacy server-only journals cannot establish this identity and are not adopted automatically.
