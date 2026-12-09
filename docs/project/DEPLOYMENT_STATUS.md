# Local deployment status

Last reconciled: 2026-12-09

## Environment

| Component | Recorded value |
|---|---|
| Host OS / shell | Windows, PowerShell 5.1 |
| Repository path | `C:\PLM\cascadia-plm3-source` |
| Docker Engine | 29.10.1 |
| Docker Compose | v5.8.1 |
| Build container | `node:22-bookworm` |
| Node modules volume | `cascadia-plm3-node-modules` |
| Compose file | `docker-compose.yml` |
| Single-server deployment directory | `docs/orchestration/deployments/single-server/` |

## Compose topology observed in repository

The main `docker-compose.yml` defines at least:
- `postgres` — PostgreSQL 18, persistent `postgres_data` volume, loopback-bound host port by default;
- `app` — production Cascadia application, persistent app storage and vault volumes, waits for PostgreSQL health, runs `scripts/boot-migrate.ts` before `npm run serve`;
- `rabbitmq` — message broker with persistent volume and loopback-bound ports by default;
- `jobs-worker` — background jobs and default Node/OCCT CAD conversion;
- additional development/profile services for CAD conversion, CAD generation, FreeCAD, KiCad, firmware, simulation, and pgAdmin.

This is a source configuration summary, not a statement that the containers are currently running.

## Current deployment state

- Production build succeeded at commit `2844d67`.
- Strict typecheck succeeded at commit `cd5f0b4`.
- No successful first application startup or browser login has been recorded.
- No successful application of migrations 0017/0018 to the local PLM database has been recorded in this handover.
- The owner states that the existing PLM database is empty and wants it reused rather than creating another database.
- Current PostgreSQL container status and actual connection URL have not yet been verified in this session.

## Local-only deployment files

The owner reported these untracked files in the local working tree:
- `docs/orchestration/deployments/single-server/.env.backup`
- `docs/orchestration/deployments/single-server/docker-compose.override.yml`

They may contain deployment-specific settings or secrets. Do not commit, print, delete, or overwrite them. The GitHub copy of the override was not established as present.

## Database and migration rules

- Never place secret values or connection strings in this document.
- The repository's `docs/deployment/upgrading.md` says fresh installs use `npm run db:migrate`; `db:push` is for development/CI/throwaway demo databases, not the released upgrade path.
- Main Compose app startup runs the guarded `scripts/boot-migrate.ts` before serving.
- `db:check-migrations` is a schema-equivalence check that requires two database URLs and writes to both; it is not a prerequisite for starting the local empty instance.
- Do not run `db:drop`, `db:reset`, `db:reset:seed`, `db:push --force`, or `docker compose down -v` without explicit confirmation of the exact target and effect.
- Before running tests against the existing database, inspect test bootstrap and cleanup behavior. The owner prefers reusing the existing empty database and does not want an extra test database created by default.

## Next deployment action

Inspect the already prepared single-server configuration and the actual running Compose/PostgreSQL state. Then bring up the intended stack and let the documented boot migration guard handle the fresh database. Do not restart from scratch or regenerate environment files.
