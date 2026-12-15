# Project backlog

## Next Abelle task · 2026-12-15

**5.7.3a — diagnose shared CAD document bindings and Files display.** PN-000172 shows НШВ_НШВИ.m3d in Files. PN-000216 shows an empty list. First verify whether the two Parts share a document and identify their bound versions and embodiments. Compare those bindings with the data returned to each Part card and the rows it displays. The cause remains unknown. Final v0.3.1 acceptance is pending.

## Earlier backlog

Last reconciled: 2026-12-11

1. **Next — stabilize the deployed PLM.** Verify Part and ECO/release flows, foreign-owner checkout status, individual and assembly checkout/check-in, and Move to Design using approved test records. Run the focused PostgreSQL races for overlapping assembly checkout, lock takeover and BOM replacement in an approved isolated test target. Record the observed results in the development log.
2. **CAD Check-in.** Exercise prepare, upload, finalize, abort, retry, tombstone races and storage failure recovery with PostgreSQL and fault-injected storage. Define a durable application journal and cleanup strategy before broadening finalize. Keep CAD-driven BOM writes disabled until transactional diff, explicit completeness, and concurrent-edit protection are verified.
3. **Windows CAD Bridge.** Define the local workspace and persist original checkout generations. Build the manifest adapter around stable PLM and occurrence IDs. Handle required uploads, conflicts, unresolved mappings and abort.
4. **KOMPAS-3D.** Implement the adapter using the supported KOMPAS API. Prove one end-to-end Part check-in and one assembly check-in.
5. **Assemblies and file dependencies.** Verify nested cross-Design BOM, Library behavior, moved File Versions, and the ability to open an assembly with its exact component references and historical versions.
6. **Manufacturing.** Run the existing PostgreSQL rollback and concurrency scenarios for instructions, operations, steps and Part attachments. Verify the edited instruction and downstream work-order flow before expanding production integration.

Checkout generations, the group checkout implementation, the Parts UI, transactional Design transfer, shared BOM locking and migrations through 0020 are implemented. Implementation, isolated validation and live verification are tracked separately in [project state](PROJECT_STATE.md).

2026-12-13 — Offline Windows assembly snapshot acquisition and JSON export complete (5570364). Next Bridge milestone is the workspace and stable PLM identity mapping described above.

2026-12-13 — Read-only Bridge import planning implemented from 85528e1. Complete interactive acceptance with the selected Design. Before any write workflow define persistent CAD document/embodiment-to-Part identity and confirmation semantics.

2026-12-13 — v0.2.1 implements per-Part Design choices and scoped batch version lookup on c45e301. Complete authenticated acceptance on existing engineering data. Deploy the read-only API through the normal rollout before relying on full historical coverage.

2026-12-13 — v0.2.2 supports shared Vault documents and version-scoped Part embodiment bindings. Next: approved migration/rollout, coordinated editing, and confirmed server-side validation of KOMPAS embodiment catalogues before enabling an import writer.

2026-12-13 — Production rollout and authenticated v0.2.2 planning acceptance completed (a3456f7 rollout). Remaining production validation: confirm that a known accessible, byte-identical Vault version appears with the correct version and available Part/embodiment links.

2026-12-13 — Step 5.1 implementation and isolated restart check complete (base c63430ed). For manual acceptance, review a small control plan on a test server and check the confirmation dialog, progress and journal location.

2026-12-13 — Step 5.2 implemented and checked against bridge052. Manual WinForms confirmation, progress and a protected parent requiring checkout remain outside the automated fixture.

2026-12-14 — Step 5.3 built and checked on an isolated Vault. Manual WinForms review of owner selection and progress remains open. Additional embodiment bindings and existing-document reuse are outside this step.

2026-12-14 — Step 5.4 completed on the isolated fixture. Production use requires a separately authorized API update. WinForms confirmation/progress and protected working-copy scenarios remain outside this acceptance run.

2026-12-14 — Mixed reuse (5.5) accepted through the compiled client operations on bridge055. Manual WinForms selection/summary and a live historical-version selection remain outside this fixture.

2026-12-14 — Recovery and ambiguous-upload blocking checked on an isolated Vault. Manual UI acceptance and administrative reconciliation of ambiguous writes remain separate from the automated fixture.

2026-12-14 — Step 5.6.2 implemented and exercised through the compiled orchestration code. Manual WinForms confirmation, owner selection and progress display remain outside the automated fixture.

2026-12-14 — Step 5.7.1a release preparation complete. Deployment of the app image remains a separate operation. No migration or worker update is required.

2026-12-15 — 5.7.2a journal opening and read-only reconciliation completed. Handle HTTP 429 and safe resolution of the pending BOM separately before resuming the production import.

2026-12-15 — 5.7.2b completed and checked locally. A subsequent authorized operator session can reopen the production journal and review fresh server reconciliation before deciding whether to continue.

2026-12-15 — 5.7.2c complete. The stopped production import can be reviewed using the journal summary before a separately authorized continuation.
