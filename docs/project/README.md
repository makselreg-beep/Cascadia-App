# Abelle PLM project — operating guide

This directory is the durable handover record for the Abelle PLM implementation based on Cascadia. It exists so work can continue across chats, desktop sessions, and coding agents without relying on conversation history.

## Read order at the start of a session

1. [PROJECT_STATE.md](PROJECT_STATE.md) — where the work stands now.
2. [TODO.md](TODO.md) — next actions and priorities.
3. [DEVELOPMENT_LOG.md](DEVELOPMENT_LOG.md) — what has actually happened.
4. [ARCHITECTURE.md](ARCHITECTURE.md) — current implementation and intended boundaries.
5. [DECISIONS.md](DECISIONS.md) — decisions that should not be casually reopened.
6. [DEPLOYMENT_STATUS.md](DEPLOYMENT_STATUS.md) — local environment and deployment state.

For code changes, also follow the repository root [AGENTS.md](../../AGENTS.md) and the relevant existing development guide under `docs/development/`.

## Source-of-truth hierarchy

When sources disagree, use this order:

1. Current source code, schema, migrations, tests, and Git history for facts about implementation.
2. Current deployment configuration and observed runtime output for facts about the local installation.
3. These project documents for the current handover, intent, and accepted decisions.
4. Conversation history for background only.

If a document is stale, correct it in the same work session. Do not silently treat a plan as implemented.

## Status vocabulary

Use these terms consistently:

- **Implemented** — code exists in the repository.
- **Typechecked** — strict TypeScript check passed for the stated commit.
- **Built** — production build passed for the stated commit.
- **Tested** — named tests completed successfully for the stated commit.
- **Deployed** — the service is running in the target environment.
- **Planned** — not implemented yet.
- **Unverified** — not yet checked or evidence is incomplete.

A successful typecheck is not proof of runtime correctness. A successful build is not proof of deployment.

## Session closeout

Before ending a substantial session, update the handover files and push/commit the documentation with the code changes where practical. The final response should state:

- what changed and commit SHA;
- what checks actually ran and their outcomes;
- what remains next;
- the exact next action, without asking the owner to repeat completed diagnostics.

## Project owner and working context

The project owner is developing an engineering PLM environment for Abelle. The stated business goal is to make product-matrix expansion and transfer of products into production faster and more flexible. The initial CAD integration target discussed in the project is KOMPAS-3D.

The owner works locally on Windows PowerShell 5.1 and uses Docker for Node-based project commands. Keep instructions compatible with that environment unless the owner changes it.

## Start the next session

Use `feature/cad-checkin-sync` at the published handover checkpoint. The running single-server application and database are recorded in [deployment status](DEPLOYMENT_STATUS.md). Begin with the first open stability item in [TODO](TODO.md). Use approved test records for any live write and keep large test runs off the working database.
