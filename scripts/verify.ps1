#!/usr/bin/env pwsh
# Root verification: call project verify scripts (server, then every UI project
# that exposes one) without duplicating their internal steps.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Root = Split-Path -Parent $PSScriptRoot
$PwshExe = (Get-Process -Id $PID).Path

function Invoke-Checked {
    param([string]$Label, [string[]]$Command)
    Write-Host "==> $Label"
    $exe = $Command[0]
    $rest = @($Command[1..($Command.Length - 1)])
    & $exe @rest
    if ($LASTEXITCODE -ne 0) {
        Write-Host "$Label failed (exit $LASTEXITCODE)" -ForegroundColor Red
        exit $LASTEXITCODE
    }
}

$serverVerify = Join-Path $Root 'server\scripts\verify.ps1'
if (-not (Test-Path -LiteralPath $serverVerify -PathType Leaf)) {
    Write-Host "missing server verify script: $serverVerify" -ForegroundColor Red
    exit 1
}
Invoke-Checked 'server verify' @($PwshExe, '-NoProfile', '-File', $serverVerify)

$uiRoot = Join-Path $Root 'ui'
if (Test-Path -LiteralPath $uiRoot -PathType Container) {
    $projects = @(Get-ChildItem -LiteralPath $uiRoot -Directory | Sort-Object Name)
    foreach ($project in $projects) {
        $psVerify = Join-Path $project.FullName 'scripts\verify.ps1'
        $shVerify = Join-Path $project.FullName 'scripts\verify.sh'
        if (Test-Path -LiteralPath $psVerify -PathType Leaf) {
            Invoke-Checked "ui/$($project.Name) verify" @($PwshExe, '-NoProfile', '-File', $psVerify)
        }
        elseif (Test-Path -LiteralPath $shVerify -PathType Leaf) {
            $bash = Get-Command bash -ErrorAction SilentlyContinue
            if (-not $bash) {
                Write-Host "==> ui/$($project.Name) verify skipped (scripts/verify.sh present, bash not on PATH)" -ForegroundColor Yellow
                continue
            }
            Invoke-Checked "ui/$($project.Name) verify" @($bash.Source, $shVerify)
        }
    }
}

Invoke-Checked 'bundle test' @('node', '--test', (Join-Path $Root 'scripts/bundle.test.mjs'))

Write-Host 'verify: ok'
