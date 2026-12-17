#!/usr/bin/env pwsh
# Rotates docs/changelog/ by date group: keeps the newest N date groups (default 5)
# and moves older groups to docs/archive/changelog/. One date group is the daily
# index YYYY-MM-DD.md plus any same-day deep-dive files YYYY-MM-DD-<reference>.md;
# same-day files always stay together. Non-dated files (e.g. AGENTS.md) stay put.
param(
    [int]$Keep = 5,
    [string]$Root = ''
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ($Keep -lt 1) {
    Write-Host "invalid -Keep '$Keep' (must be >= 1)" -ForegroundColor Red
    exit 2
}
if ($Root -eq '') {
    $Root = Split-Path -Parent $PSScriptRoot
}
$src = Join-Path $Root 'docs\changelog'
$dst = Join-Path $Root 'docs\archive\changelog'
if (-not (Test-Path -LiteralPath $src -PathType Container)) {
    Write-Host "rotate-changelogs: changelog directory not found: $src"
    exit 0
}

$groups = @{}
foreach ($file in @(Get-ChildItem -LiteralPath $src -File)) {
    if ($file.Name -notmatch '^(\d{4}-\d{2}-\d{2})(?:-.+)?\.md$') {
        continue
    }
    $date = $Matches[1]
    $parsed = [datetime]::MinValue
    if (-not [datetime]::TryParseExact($date, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture,
            [Globalization.DateTimeStyles]::None, [ref]$parsed)) {
        Write-Host "rotate-changelogs: invalid date in filename: $($file.Name)" -ForegroundColor Red
        exit 1
    }
    if (-not $groups.ContainsKey($date)) {
        $groups[$date] = @()
    }
    $groups[$date] += $file
}
if ($groups.Count -eq 0) {
    Write-Host 'rotate-changelogs: nothing to rotate'
    exit 0
}

$dates = @($groups.Keys | Sort-Object -Descending)
if ($dates.Count -le $Keep) {
    Write-Host "rotate-changelogs: $($dates.Count) date group(s), nothing to archive (keep $Keep)"
    exit 0
}

$stale = @($dates | Select-Object -Skip $Keep)
New-Item -ItemType Directory -Force -Path $dst | Out-Null
$moved = 0
foreach ($date in $stale) {
    foreach ($file in @($groups[$date] | Sort-Object Name)) {
        Move-Item -LiteralPath $file.FullName -Destination (Join-Path $dst $file.Name) -Force
        Write-Host "rotate-changelogs: moved $($file.Name) -> docs/archive/changelog/"
        $moved++
    }
}
Write-Host "rotate-changelogs: kept $Keep date group(s), archived $($stale.Count) group(s)/$moved file(s)"
