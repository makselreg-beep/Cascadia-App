# Project state

Last reconciled: 2026-12-10

The P0 protective restrictions are recorded in this commit, based on the synchronized
fork snapshot `178cca8831fc907f3be8ad365b3446af0ddffbec`. CAD Check-in now
rejects `main`, blocks BOM writes pending shared writer serialization, and
binds tombstones to an exact branch item and current file version. No migration
is required for this slice. See the development log for validation.

The project continuity documents and root agent instructions were added in commits through `e79cd68`. PR #1 description now links to the handover entry point.  
Repository: `makselreg-beep/Cascadia-App`  
Local working directory reported by owner: `C:\PLM\cascadia-plm3-source`

## Current Git position

| Field | Value |
|---|---|
| Working branch | `feature/cad-checkin-sync` |
| Verified base for P0 protections | `178cca8831fc907f3be8ad365b3446af0ddffbec` |
| Fork remote | `fork` → `https://github.com/makselreg-beep/Cascadia-App` |
| Active PR | [#1 — Draft: CAD check-in synchronization API and BOM sync](https://github.com/makselreg-beep/Cascadia-App/pull/1) |
| PR base | `abelle/pdm-server` |
| PR state | Open, Draft |
| Base branch HEAD observed | `abc052c9816cfa06e6e0c4a21abc6b1a19e2684c` |

Always re-check the current branch and HEAD before acting; this record is a handover snapshot, not a live query.

## Verified local environment

- Windows PowerShell 5.1.
- Docker Engine reported as 29.10.1.
- Docker Compose reported as v5.8.1.
- Build and checks run using `node:22-bookworm`.
- Docker dependency volume: `cascadia-plm3-node-modules`.

## Verified results

| Check | Commit | Result | Evidence |
|---|---|---|---|
| Full `npm run build` | `2844d67` | Passed | Vite client, API server, jobs worker and notices completed |
| `npm run typecheck` | `2844d67` | Passed | All projects passed after route tree generation |
| `npm run typecheck` | `cd5f0b4` | Passed | All projects passed after SessionRow type fix |
| `npm run db:check-migrations` | `cd5f0b4` | Not run to completion | Script stopped because `MIGRATED_DATABASE_URL` and `PUSHED_DATABASE_URL` were not set |
| Targeted Vitest command | `2844d67` | Failed before useful test execution | Supplied file filters did not resolve as expected; Vitest bootstrap also reported missing `DATABASE_URL` |
| CAD Check-in regressions | P0 protective restrictions | 30 tests passed without PostgreSQL | Mocked service and commons suites. PostgreSQL tombstone race and full CAD integration tests still require validation |
| Runtime deployment | — | Unverified | No successful application startup or browser login recorded |

The first typecheck at `2844d67` passed before the retry-release hardening's missing type field was found. Commit `cd5f0b4` added `createdAt` to `SessionRow`; strict typecheck then passed.

## Local-only files reported by owner

The local Git working tree showed these untracked files. They were not confirmed in GitHub and must be preserved:

- `docs/orchestration/deployments/single-server/.env.backup`
- `docs/orchestration/deployments/single-server/docker-compose.override.yml`

Do not read secrets into chat, commit either file, delete them, or overwrite them without a specific reason and owner approval.

## Current implementation focus

Complete and verify the server-side CAD Check-in protocol on `feature/cad-checkin-sync`, then proceed to the Windows CAD Bridge and KOMPAS-3D integration. Do not jump to CAD automation before the server protocol has reliable tests and a working deployment.
