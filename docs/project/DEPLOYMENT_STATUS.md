# Local deployment status

Deployment checkpoint: 2026-12-15 (last rollout 2026-12-14)

| Component   | Running configuration                                                                                               |
| ----------- | ------------------------------------------------------------------------------------------------------------------- |
| Web and API | [localhost:3100](http://localhost:3100), `cascadia-plm3-app-1`, image `cascadia-plm3-app:bridge-030` |
| Jobs        | `cascadia-plm3-jobs-worker-1`, image `cascadia-plm3-jobs-worker:bridge-022`                            |
| PostgreSQL  | `cascadia-plm3-postgres-1`, PostgreSQL 18, database `cascadia`                                                      |
| RabbitMQ    | `cascadia-plm3-rabbitmq-1`, RabbitMQ 3                                                                              |
| Compose     | Project `cascadia-plm3`, [single-server deployment](../orchestration/deployments/single-server/)                    |
| Source      | `codex/abelle-cad-bridge-v01`, app image source `e52e756`, release preparation `e069f37`                      |
| Build       | Windows PowerShell and Docker, `node:22-bookworm`, dependency volume `cascadia-plm3-node-modules`                   |

The 14 December rollout updated only the app using the bridge-030 Compose override. All four services were healthy after rollout. The worker, PostgreSQL, RabbitMQ and Vault volumes were retained. Migration history remained at 0021. The 15 December checkpoint records the completed production import and the open Files display issue (5.7.3a). No deployment or migration was performed for the checkpoint.

## Historical bridge-022 rollout · 2026-12-13

All four Compose services were healthy. App and jobs-worker were recreated from their existing release images. PostgreSQL and RabbitMQ retained their container IDs. All volume names and mount destinations, including the shared Vault, match the pre-deployment inventory.

The production target was verified as postgres:5432/cascadia both in the running app and in the migration image. With app and worker stopped, pg_dump created a custom-format backup (355,814 bytes). pg_restore read the complete archive to /dev/null; the SHA-256 of the Windows copy matched the container copy. Backup: %LOCALAPPDATA%\Cascadia\Backups\cascadia-before-0021-20261213-210352.dump. SHA-256: 77bef39aa23704acbee7cf0779564f88238ed6204157884729c7843d2e4cb78d.

The release image ran npm run db:migrate. The journal advanced from 21 entries through 0020 to 22 through 0021_shared_cad_documents. The cad_part_embodiments table exists. After rollout, / and /parts served HTML with application scripts and /api/v1/health returned HTTP 200. Live OpenAPI contains the CAD document, embodiment binding and batch SHA-256 search routes. Verification used read-only requests.

## Repeat the local deployment

1. Review the branch and working tree. Archive tracked files and intended new source/migration files from the working tree. Exclude local environmental configuration, overrides and backups.
2. Run `npm run build` in the existing Node build image. Copy cached dependencies into a temporary writable volume mounted at `/app/node_modules`; Vite writes `.vite-temp`. Preserve the original dependency volume. Package `dist/cascadia`, `.output/cascadia` and the migration directory into the app image.
3. Use the existing single-server Compose project, local env/override and a final app image override. Before rollout confirm that the effective database target and startup command match the running app. For a release with no pending migrations, use the existing serve-only startup and `docker compose up -d --no-deps --no-build --pull never --wait app` with that Compose configuration. Rebuild and deploy the worker separately only when required.
4. Compare container IDs and mounts and check root, Parts and health responses, live OpenAPI and served assets.

Migration upgrades use `npm run db:migrate` under the existing app configuration and require explicit authorization against the verified target. Keep database secrets and local overrides out of Git. Do not use reset, schema push, or volume removal against the working stack. See the [upgrade guide](../deployment/upgrading.md).
