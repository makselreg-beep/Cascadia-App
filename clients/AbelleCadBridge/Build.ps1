param([string]$OutputDirectory = "bin")
$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $compiler = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    $automation = [System.Management.Automation.PowerShell].Assembly.Location
    $release = Join-Path $PSScriptRoot $OutputDirectory
    New-Item -Path $release -ItemType Directory -Force | Out-Null
    & $compiler /nologo /target:winexe /platform:x64 /codepage:65001 /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "/r:$automation" "/out:$release\AbelleCadBridge.exe" ImportProgress.cs RequestPacing.cs Bridge.cs ImportView.cs Cascadia.cs Planner.cs Review.cs PartImport.cs BomImport.cs VaultImport.cs CadBindings.cs Reuse.cs Recovery.cs AssemblyImport.cs
    if ($LASTEXITCODE) { throw "csc.exe exit $LASTEXITCODE" }
    Copy-Item -LiteralPath ReadAssembly.ps1 -Destination $release -Force
    Copy-Item -LiteralPath connector -Destination $release -Recurse -Force
} finally { Pop-Location }
