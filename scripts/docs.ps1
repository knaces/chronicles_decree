#!/usr/bin/env pwsh
# Root docs generation: run the server docsgen against the repo root.
# Generate by default; pass -Check (or positional -check/--check/check) to fail on drift.
param(
    [Parameter(Position = 0)]
    [string]$Mode = '',
    [switch]$Check
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root 'server'
$DocsgenDir = Join-Path $ServerDir 'cmd\docsgen'

if (Test-Path 'C:\Program Files\Go\bin') {
    $env:PATH = "C:\Program Files\Go\bin;$env:PATH"
}

if ($Mode -in @('check', '-check', '--check')) {
    $Check = $true
}
elseif ($Mode -ne '') {
    Write-Host "unknown argument: $Mode (use -Check)" -ForegroundColor Red
    exit 2
}

$docsgenGo = @(Get-ChildItem -LiteralPath $DocsgenDir -Filter '*.go' -File -ErrorAction SilentlyContinue)
if ($docsgenGo.Count -eq 0) {
    Write-Host "docsgen not found: $DocsgenDir has no Go files" -ForegroundColor Red
    exit 1
}

$goArgs = @('run', './cmd/docsgen', '-root', '..')
if ($Check) {
    $goArgs += '-check'
    Write-Host '==> docsgen (check)'
}
else {
    Write-Host '==> docsgen'
}

Push-Location $ServerDir
try {
    & go @goArgs
    if ($LASTEXITCODE -ne 0) {
        Write-Host "docsgen failed (exit $LASTEXITCODE)" -ForegroundColor Red
        exit $LASTEXITCODE
    }
}
finally {
    Pop-Location
}
