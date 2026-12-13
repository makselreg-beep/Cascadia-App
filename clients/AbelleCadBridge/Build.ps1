$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    $compiler = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    $automation = [System.Management.Automation.PowerShell].Assembly.Location
    & $compiler /nologo /target:winexe /platform:x64 /codepage:65001 /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "/r:$automation" /out:AbelleCadBridge.exe Bridge.cs
    if ($LASTEXITCODE) { throw "csc.exe exit $LASTEXITCODE" }
} finally { Pop-Location }
