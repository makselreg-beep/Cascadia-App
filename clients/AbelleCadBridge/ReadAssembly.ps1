param()
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'connector\Abelle.KOMPAS.Connector.psm1') -Force
$null = Initialize-AbelleKOMPASConnector
$snapshot = Get-AbelleKOMPASAssemblySnapshot -SkipApiInventory
ConvertTo-Json -InputObject $snapshot -Depth 40
