<#
.SYNOPSIS
Regenerates docs/generated or verifies it is current.

.EXAMPLE
scripts/docs.ps1
scripts/docs.ps1 -Check
#>
[CmdletBinding()]
param(
    [switch]$Check
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$server = Join-Path $repo "server"

function Resolve-Command {
    param([string]$Name, [string]$Fallback = "")
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    if ($Fallback -and (Test-Path $Fallback)) { return $Fallback }
    throw "required command not found: $Name"
}

$go = Resolve-Command "go" "C:\Program Files\Go\bin\go.exe"
$docArgs = @("run", "./cmd/docsgen", "-root", "..")
if ($Check) { $docArgs += "-check" }

Push-Location $server
try {
    & $go @docArgs
    if ($LASTEXITCODE -ne 0) { throw "docsgen failed" }
}
finally {
    Pop-Location
}
