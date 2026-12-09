# Architecture and workflow decisions

Last reconciled: 2026-12-09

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

## D-010 — Current empty database is the intended working database

The owner has stated that the currently configured PLM database is empty and prefers using it for this deployment and validation rather than creating an additional database. Respect this preference. Before running tests, inspect their cleanup/reset behavior and verify the exact connection target. Do not silently create a second database or run destructive commands against an unknown target.

## D-011 — Repository docs are the cross-session memory

The durable project state belongs in `docs/project/` and agent instructions in root `AGENTS.md`. Update these records after meaningful implementation, testing, deployment, or architecture decisions. Chat history is not the authoritative project ledger.
