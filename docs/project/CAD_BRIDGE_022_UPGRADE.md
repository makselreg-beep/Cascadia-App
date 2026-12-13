# Shared CAD documents, Bridge v0.2.2

A Vault version with no document_root_id is its own document root. A successor carries the root UUID of its predecessor. Item working-copy/revision file copies retain that UUID and their own version/branch identifiers. The integer fileVersion is not globally unique across branches. Use versionId when binding. Bytes, version records and storage paths remain in Vault.

Migration 0021 adds a nullable root column/index and cad_part_embodiments. Its primary key is (version_id, part_id). The index of the embodiment is scoped to that immutable version. The migration follows explicit file.checked_in predecessor events for consecutive versions on the same item. Legacy rows without sufficient evidence retain separate identities. Filename and SHA-256 cannot reconcile those rows. The API records a caller-supplied nonnegative index; the server has no verified KOMPAS catalogue to validate that the index exists. Part links reference concrete item rows, survive a move of that item and are carried when the existing version-copy workflow copies its content.

| Authorized endpoint | Result |
|---|---|
| GET /api/v1/files/cad-documents/{documentId} | Accessible versions and separately access-filtered Part/embodiment bindings. 404 when no version is visible. |
| POST /api/v1/files/search-by-sha256 | Existing batch search, including historical matches. Each row now carries documentId and bindings for that version. |
| POST /api/v1/files/cad-documents/{documentId}/bindings | Body contains versionId, partId and embodimentIndex. Requires document read, access to the specific version and the target Part's normal edit permission, branch and checkout policy. An identical retry returns the link. A conflicting assignment returns 409. |

A document-level PostgreSQL transaction advisory lock serializes binding creation with version replacement and deletion. A binding to another Part lineage blocks changed-byte check-in and machine content replacement. A pinned document is protected from Vault deletion and CAD tombstones. File checkout and identical-byte lock release retain their existing semantics. There is no coordinated multi-Part editor, automatic rebind to a later version, binding removal or assembly import in this release.

## Local single-server update (Windows PowerShell 5.1)

The two local images are already built. The commands below target the existing cascadia-plm3 installation. Run the read-only preflight first. Run the maintenance block only after approval for the working database, quiescing other writers, and arranging a verified backup of PostgreSQL and the Vault. The app and worker should be rolled out together because workers also replace Vault content.

```powershell
Set-Location C:\PLM\cascadia-plm3-source
$labels = docker inspect cascadia-plm3-app-1 --format '{{json .Config.Labels}}' | ConvertFrom-Json
if ($labels.'com.docker.compose.project' -ne 'cascadia-plm3') { throw 'Unexpected Compose project' }
$configs = @($labels.'com.docker.compose.project.config_files' -split ',')
$overlay = (Resolve-Path docs/project/compose.cad-bridge-022.yml).Path
$args022 = @('compose','-p','cascadia-plm3')
foreach ($file in @(($configs + $overlay) | Select-Object -Unique)) {
    if (!(Test-Path -LiteralPath $file)) { throw "Missing Compose file $file" }
    $args022 += @('-f',$file)
}
function Invoke-BridgeCompose {
    & docker @args022 @args
    if ($LASTEXITCODE) { throw 'Compose command failed' }
}
docker image inspect cascadia-plm3-app:bridge-022 cascadia-plm3-jobs-worker:bridge-022 --format '{{.Id}}'
if ($LASTEXITCODE) { throw 'Missing local release image' }
Invoke-BridgeCompose config --images
Invoke-BridgeCompose run --rm --no-deps -T app node -e "const u=new URL(process.env.DATABASE_URL);console.log(u.hostname,u.pathname);if(u.pathname!='/cascadia')process.exit(1)"
```

Confirm that the printed hostname is the intended local PostgreSQL service and the database is /cascadia. Preserve the existing Compose inputs, named volumes and credentials. After approval, use the same PowerShell session.

```powershell
Invoke-BridgeCompose stop jobs-worker app
# Complete and verify the maintenance-window backup before the next command.
Invoke-BridgeCompose run --rm --no-deps -T app npm run db:migrate
Invoke-BridgeCompose up -d --no-deps --no-build --pull never --wait app jobs-worker
Invoke-BridgeCompose ps app jobs-worker
(Invoke-WebRequest -UseBasicParsing http://localhost:3100/api/v1/health).StatusCode
$spec = Invoke-RestMethod http://localhost:3100/openapi.json
if (!$spec.paths.'/api/v1/files/cad-documents/{documentId}/bindings') { throw 'Missing CAD binding API' }
```

If migration or verification fails, keep engineering writes paused and inspect the failure. An old app/worker pair does not enforce shared-document protection. After bindings have been created, reopening writes on the old code requires a coordinated recovery decision. The repository [upgrade guide](../deployment/upgrading.md) describes migration and recovery conventions.

## Verification on 2026-12-13

The focused Hono/real-PostgreSQL test covered authenticated cross-Design binding for two Parts and indices 0 and 1, one history with two versions, hashing both versions, unauthorized and out-of-scope reads, incompatible rebinding, deletion, and changed-byte check-in refusal. A separate upgrade of a populated disposable 0020 database verified explicit predecessor backfill and separation of a same-name/same-hash row. API typecheck, OpenAPI generation, npm run build, Windows client compilation and local client choice verification passed. The packaged app returned HTTP 200 for health and served the new OpenAPI from its isolated instance.
