<#
.SYNOPSIS
Backs up the system DB, every profile space, and the shared folder.

.EXAMPLE
scripts/backup.ps1 -Data data -Out backups\2026-11-14
#>
[CmdletBinding()]
param(
    [string]$Data = "data",
    [string]$Out = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
if (-not [System.IO.Path]::IsPathRooted($Data)) { $Data = Join-Path $repo $Data }
if (-not $Out) {
    $Out = Join-Path $repo ("backups\" + (Get-Date -Format "yyyyMMdd-HHmmss"))
}
elseif (-not [System.IO.Path]::IsPathRooted($Out)) {
    $Out = Join-Path $repo $Out
}

function Resolve-Command {
    param([string]$Name, [string]$Fallback = "")
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    if ($Fallback -and (Test-Path $Fallback)) { return $Fallback }
    throw "required command not found: $Name"
}

$go = Resolve-Command "go" "C:\Program Files\Go\bin\go.exe"
Push-Location (Join-Path $repo "server")
try {
    & $go run ./cmd/dbtool -data $Data -out $Out
    if ($LASTEXITCODE -ne 0) { throw "backup failed" }
}
finally {
    Pop-Location
}
