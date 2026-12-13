# CAD Check-in Synchronization Protocol

Status: proposed v1 contract  
Scope: native CAD clients synchronizing a checked-out assembly and its referenced Parts with Cascadia PLM.

## 1. Core rules

1. A vault file version and a Part revision are different records with different lifecycles.
2. The server computes SHA-256 from uploaded bytes. A digest supplied by a client is only a preflight hint and is never trusted as the stored hash.
3. A byte-identical check-in does not create a new File Version.
4. A changed file creates a new File Version in the checked-out branch context. It does not, by itself, release a new Part revision.
5. A Part revision is created by the existing ECO/release lifecycle. Only affected Parts receive new revisions; unchanged Parts are not revised merely because an ancestor assembly changed.
6. CAD component names, filenames, and paths are descriptive hints, not PLM identity. The durable identity is `plmItemMasterId`; the branch-specific row is `plmItemId`.
7. An unmapped CAD component is unresolved. The server must not silently create a Part or guess identity from a filename.
8. Omission from a manifest is not permission to delete an attachment. Deletions must be explicit.
9. A Check-in is applied to a working branch. It does not publish directly to released/main state.

## 2. Entities in the exchange

- **File** — one stored binary attachment. A File Version is an immutable byte sequence with a server-computed SHA-256.
- **Part** — a logical PLM item. `masterId` survives its revisions; `itemId` identifies a particular revision or branch working copy.
- **BOM Usage** — the relationship from a parent Part to a child Part, including quantity, reference designator, find number, option condition, and target execution.
- **CAD occurrence** — one instance in the CAD assembly tree. Multiple occurrences may resolve to the same PLM Part and are aggregated into BOM quantities.
- **CAD Check-in Manifest** — the complete, versioned description of the files and component occurrences submitted by a CAD adapter.

The existing `cad_model_node_links` mapping is a viewer-side correction keyed by assembly master and converted node key. It remains useful for 3D viewer selection, but a CAD adapter must send PLM identities explicitly when it knows them. Viewer node names are not a substitute for authoring-system occurrence IDs.

## 3. Manifest v1

The shared runtime contract is `@cascadia/commons/vault/cad-checkin`.

Top-level fields:

- `protocolVersion`: exactly `1`.
- `checkout`: server-issued checkout session ID, branch ID, root working item ID, stable root master ID, and optional base commit ID.
- `source`: CAD application and version, plus an optional native document identifier.
- `files`: the complete file inventory in the checkout scope.
- `occurrences`: the complete component-occurrence tree below the root Part.
- `deletedFiles`: explicit tombstones naming the base file ID and version to delete.

Each file entry includes a client-local ID, PLM owner master/item IDs, relative workspace path, filename, MIME type, byte size, role, and client SHA-256. Existing files also include a `base` tuple (file ID, version, hash). The server compares the base tuple with the current branch head to detect stale edits before accepting bytes.

Each occurrence includes a stable CAD-adapter occurrence ID, optional parent occurrence ID, display name/path, optional CAD definition ID, and optional PLM mapping (`plmItemMasterId`, `plmItemId`, and `plmRelationshipId`). It may also carry BOM-line attributes: reference designator, find number, option condition, and target make code. A new/unmapped component is represented without a PLM identity and is returned as unresolved for explicit user resolution.

The manifest lists individual occurrences, not pre-aggregated quantities. The server aggregates occurrences by parent Part master, child Part master, reference designator, option condition, and target make code to calculate BOM lines. This preserves repeated instances and supports nested assemblies.

## 4. Check-in is a two-phase operation

### Phase A — prepare

The client submits the manifest without file bytes.

The server:
- validates the checkout session, branch, user permissions, and root item;
- validates manifest structure and stable IDs;
- checks each base file tuple against the current branch head;
- compares client digests as an optimization only;
- returns a check-in session ID and a per-file plan: `reuse`, `upload`, or `conflict`;
- returns structural differences and unresolved component mappings.

A stale base version is a conflict (HTTP 409), not an overwrite.

### Phase B — transfer and finalize

The client uploads only files marked `upload`, then asks the server to finalize.

The server:
- recomputes SHA-256 from every received byte stream;
- reuses existing File Versions when the verified hash is identical;
- creates a new File Version only when the verified bytes differ;
- validates explicit file tombstones;
- compares the occurrence tree with the branch BOM;
- refuses automatic application while any required component mapping is unresolved or any branch/edit-lock rule fails;
- applies accepted BOM changes to the working branch and records a Commit;
- releases the checkout session only after the operation is committed.

Blob writes happen before the database transaction. If the database transaction fails, newly written unreferenced blobs are discarded, following the existing vault storage pattern.

### HTTP API v1

The server exposes the protocol under `/api/v1/cad-checkins`:

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/prepare` | Submit the manifest and receive a persistent session, per-file plan, and BOM preview |
| PUT | `/:sessionId/files/:clientFileId` | Upload raw binary bytes for one file whose plan is `upload` |
| POST | `/:sessionId/finalize` | Verify staged bytes, apply file and BOM changes, create the branch Commit, and release the root checkout |
| POST | `/:sessionId/abort` | Abandon a prepared session, remove staged blobs, and release file locks acquired by that session |

The upload request body is the file itself (not multipart form data). The current per-file upload limit is 100 MiB. Sessions expire after two hours. A client must upload only entries returned with `uploadRequired: true`; entries planned as `reuse` require no transfer.

The `clientFileId` path segment must be URL-encoded by the client. If prepare reports unresolved occurrences or conflicting BOM attributes, do not upload or finalize that session: abort it, resolve the mappings/attributes in the CAD adapter, and submit a new manifest. The session manifest is immutable after prepare.

Prepare also verifies that the root checkout belongs to the caller and that every active BOM parent is editable on the same branch. This means a nested subassembly whose own BOM is being synchronized must have its branch working copy checked out by the caller. A changed existing vault file is locked during prepare; abort releases only locks that the session itself acquired.

### Persistence and retry behavior

Session manifests and file plans are persisted in PostgreSQL. Uploaded bytes are stored under a session-specific staging path and are not visible as ordinary vault attachments. The server verifies size and SHA-256 both when receiving the upload and again during finalize.

Vault file writes use deterministic target IDs from the session plan, so retrying finalize after a partial failure reuses an already-created file row/version rather than creating a duplicate. BOM replacement is performed through the relationship batch service: all active parent BOMs, including parents whose proposed BOM is empty, are replaced in one database transaction. The final branch Commit and the session's finalized marker are written in one transaction.

The storage backend and PostgreSQL cannot participate in one distributed ACID transaction. Staged blobs are therefore retained when finalize fails so the same session can be retried; successfully applied file writes are idempotent. The BOM replacement itself is atomic. This is an explicit saga-style boundary, not a claim that filesystem/S3 writes and every vault row update share one database transaction.

## 5. Structural comparison

Occurrences are compared by `occurrenceId`. The server reports added, removed, and changed occurrences. For BOM synchronization, each occurrence must resolve to a PLM Part master. Unmapped occurrences are reported separately and are never inferred from a filename alone.

The normalized BOM comparison key is:

`parentMasterId + childMasterId + referenceDesignator + option + targetMakeCode`

Quantity is the number of active occurrences represented by that key. The server preserves find number and other line metadata and reports conflicting values rather than selecting one arbitrarily.

A CAD assembly can contain non-BOM objects (fixtures, weld beads, imported geometry, packaging, etc.). Such nodes must be explicitly marked as excluded/non-Part by the adapter or resolved by a user; they must not become Parts automatically.

## 6. Version and revision policy

| Situation | Result |
|---|---|
| File bytes unchanged | Reuse current File Version |
| File bytes changed | Create a new File Version |
| New attachment | Create initial File record/version |
| Explicit attachment deletion | Soft-delete after validation |
| CAD geometry changed for a Part | Mark that Part as changed in the working branch |
| BOM membership or quantity changed | Update the parent Part's working BOM |
| Check-in completed | Persist branch changes and Commit; no release revision is minted here |
| ECO released | Existing lifecycle creates revisions for affected Parts only |

A file hash detects byte changes, not geometric meaning. A CAD adapter may later supply a normalized geometry fingerprint to distinguish geometry changes from metadata/re-save changes, but it cannot replace the authoritative file hash.

## 7. Error and conflict behavior

- `400`: malformed manifest, duplicate IDs, broken occurrence parent references, invalid paths or unsupported protocol version.
- `403`: user lacks access or does not own the checkout.
- `404`: checkout, item, file, or branch does not exist.
- `409`: stale base file version, branch changed since checkout, another writer won, or the manifest cannot be reconciled with current state.
- `422`: unresolved component mapping, invalid BOM target, cycle, or invalid CAD-to-PLM relationship.

The client must display unresolved mappings and conflicts for user action. It must not retry a 409 blindly.

## 8. Implementation sequence

1. Add the shared v1 manifest schema and contract tests.
2. Add prepare/transfer/finalize API endpoints and persistent check-in session records.
3. Add server-side file hash comparison and idempotent no-op check-in behavior.
4. Add branch-aware occurrence/BOM diff and a preview response.
5. Apply validated BOM changes atomically and record a Commit.
6. Add CAD-adapter support for persistent PLM IDs and occurrence IDs.
7. Add UI for unresolved mappings, exclusions, and conflict resolution.

The first implementation slice should not change the ECO/release revision engine. It should feed its existing working-branch and release mechanisms.
