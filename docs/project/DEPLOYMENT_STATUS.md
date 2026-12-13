# Local deployment status

Last verified: 2026-12-11

| Component   | Running configuration                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------- |
| Web and API | [localhost:3100](http://localhost:3100), `cascadia-plm3-app-1`, image `cascadia-plm3-app:cross-design-bom-20261211` |
| Jobs        | `cascadia-plm3-jobs-worker-1`, image `cascadia-plm3-jobs-worker:child-part-fix-20261211`                            |
| PostgreSQL  | `cascadia-plm3-postgres-1`, PostgreSQL 18, database `cascadia`                                                      |
| RabbitMQ    | `cascadia-plm3-rabbitmq-1`, RabbitMQ 3                                                                              |
| Compose     | Project `cascadia-plm3`, [single-server deployment](../orchestration/deployments/single-server/)                    |
| Source      | `feature/cad-checkin-sync`, working tree built over `6e8e39ada08cb816662281b168aad51d07671f7f`                      |
| Build       | Windows PowerShell and Docker, `node:22-bookworm`, dependency volume `cascadia-plm3-node-modules`                   |

All four services reported healthy. The root page, `/parts` and `/api/v1/health` returned HTTP 200. Drizzle reports 21 migrations through `0020_vault_file_transfer_placements`, and the placement table exists. The app exposes Move to Design in OpenAPI and serves the cross-Design picker bundle. This rollout replaced only app and preserved the other container IDs and persistent mounts.

## Repeat the local deployment

1. Review the branch and working tree. Archive tracked files and intended new source/migration files from the working tree. Exclude local environmental configuration, overrides and backups.
2. Run `npm run build` in the existing Node build image. Copy cached dependencies into a temporary writable volume mounted at `/app/node_modules`; Vite writes `.vite-temp`. Preserve the original dependency volume. Package `dist/cascadia`, `.output/cascadia` and the migration directory into the app image.
3. Use the existing single-server Compose project, local env/override and a final app image override. Before rollout confirm that the effective database target and startup command match the running app. For a release with no pending migrations, use the existing serve-only startup and `docker compose up -d --no-deps --no-build --pull never --wait app` with that Compose configuration. Rebuild and deploy the worker separately only when required.
4. Compare container IDs and mounts and check root, Parts and health responses, live OpenAPI and served assets.

Migration upgrades use `npm run db:migrate` under the existing app configuration and require explicit authorization against the verified target. Keep database secrets and local overrides out of Git. Do not use reset, schema push, or volume removal against the working stack. See the [upgrade guide](../deployment/upgrading.md).
