# Engineering instructions for AI agents and contributors

This file is the repository entry point for Codex and other coding agents.

## Before changing code

1. Read [Project operating guide](docs/project/README.md).
2. Read [Current project state](docs/project/PROJECT_STATE.md).
3. Read [Architecture](docs/project/ARCHITECTURE.md) and [Decisions](docs/project/DECISIONS.md) for work in those areas.
4. Read [TODO](docs/project/TODO.md) and [Development log](docs/project/DEVELOPMENT_LOG.md).
5. For deployment work, read [Deployment status](docs/project/DEPLOYMENT_STATUS.md) and the repository's deployment documentation.
6. Inspect the current Git branch, working tree, and recent commits. Do not assume the recorded commit is still HEAD.

## Non-negotiable workflow

- Treat the source code, migrations, tests, and current Git history as authoritative for implementation facts. Project docs are the handover and decision record; update them when facts change.
- Distinguish implemented, tested, deployed, planned, and merely proposed. Never describe code as working only because it compiles.
- Do not repeat checks that have a recorded successful result unless relevant code or configuration changed.
- Prefer focused tests and typechecks before expensive full builds.
- Use the package scripts and repository conventions. Do not invent file paths, scripts, API routes, schema fields, or test names; inspect them first.
- Preserve unrelated user changes and untracked files. Never run `git reset --hard`, `git clean`, destructive checkout commands, or overwrite local configuration as a shortcut.
- Never print, commit, or copy secrets from `.env`, backups, credentials, tokens, or local overrides. Record variable names, not values.
- Never run destructive database commands (`db:drop`, `db:reset`, `db:reset:seed`, `db:push --force`, volume deletion, or equivalent) without explaining the exact target and obtaining explicit approval.
- Follow the repository's migration policy. For a fresh install, use the documented migration path; do not silently substitute schema push for migrations.
- Before running tests, inspect their configured database target and cleanup behavior. The project owner has stated that the current PLM database is empty and prefers using the existing database rather than creating a second one. Do not create another database by default; do not point destructive tests at a database until the exact effects are understood.
- Make changes in a focused branch and commit with a descriptive message. Do not merge a PR or change its base without explicit approval.
- When a check fails, report the actual failing command and cause. Do not say later commands ran if shell chaining stopped before them.

## CAD Check-in domain rules

- PLM identity comes from stable PLM IDs, not CAD filenames, display names, or filesystem paths.
- File versions and Part revisions are separate lifecycles.
- A changed file creates a File Version; it does not automatically release a Part revision.
- Part revisions remain governed by the existing ECO/release workflow.
- Manifest omission is not deletion. Deletions must be explicit tombstones and validated.
- Client-provided hashes are hints only. The server computes SHA-256 from received bytes.
- Byte-identical uploads should reuse the current File Version.
- Unresolved CAD component mappings must not be guessed or auto-created from filenames.
- Check-in applies to a working branch; it must not publish directly to released/main state.
- Preserve the documented saga boundary between object storage and PostgreSQL. Do not claim a distributed ACID transaction where none exists.

## Required handover update

At the end of a meaningful work session, update the relevant files under `docs/project/`:
- `PROJECT_STATE.md`: current branch, HEAD, PR, verified status.
- `DEVELOPMENT_LOG.md`: changes, commits, commands and outcomes.
- `TODO.md`: completed items and next actionable tasks.
- `DEPLOYMENT_STATUS.md`: only when deployment state changes.
- `DECISIONS.md`: only when a decision is made or superseded.

Keep entries concise and factual. Include dates and commit SHAs. Never store secrets.
