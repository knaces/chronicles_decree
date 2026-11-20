<#
.SYNOPSIS
Runs the optional browser smoke harness (landing/universe + optional live reply).

Requires a built server (`scripts/build.ps1`) and Edge or Chrome.

.EXAMPLE
scripts/e2e/run.ps1
scripts/e2e/run.ps1 -RequireBrowser
scripts/e2e/run.ps1 -Reply
#>
[CmdletBinding()]
param(
    [int]$ServerPort = 18090,
    [int]$MockPort = 19000,
    [int]$DebugPort = 9226,
    [string]$Browser = "",
    [switch]$RequireBrowser,
    [switch]$Keep,
    [switch]$Reply
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$exe = $null
foreach ($candidate in @(
        (Join-Path $repo "builds\windows-amd64\chronicles-server.exe"),
        (Join-Path $repo "builds\chronicles-server.exe")
    )) {
    if (Test-Path $candidate) { $exe = $candidate; break }
}
if (-not $exe) {
    throw "no packaged server found (builds/windows-amd64/chronicles-server.exe); run scripts/build.ps1 first"
}

$nodeCmd = Get-Command "node" -ErrorAction SilentlyContinue
$node = if ($nodeCmd) { $nodeCmd.Source } else { "C:\Program Files\nodejs\node.exe" }
if (-not (Test-Path $node)) { throw "node not found" }

$browserPath = $Browser
if (-not $browserPath) {
    $candidates = @(
        "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        "C:\Program Files\Google\Chrome\Application\chrome.exe",
        "C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
    )
    $browserPath = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $browserPath) {
    if ($RequireBrowser) { throw "no Edge/Chrome found; set -Browser" }
    Write-Host "e2e: no browser found, skipping"
    exit 0
}

$root = Join-Path $env:TEMP ("chronicles-e2e-" + [guid]::NewGuid().ToString("N"))
$data = Join-Path $root "data"
$templates = Join-Path $root "templates"
$profile = Join-Path $root "browser"
$serverErr = Join-Path $root "server.err.log"
$mockErr = Join-Path $root "mock.err.log"
New-Item -ItemType Directory -Force -Path $data | Out-Null
Copy-Item -Recurse -Force (Join-Path $repo "templates") $templates

$mock = $null
$srv = $null
$br = $null
$failed = $false
try {
    $env:MOCK_PORT = "$MockPort"
    $mock = Start-Process -FilePath $node `
        -ArgumentList @((Join-Path $PSScriptRoot "mock-provider.mjs")) `
        -PassThru -WindowStyle Hidden -RedirectStandardError $mockErr

    $srv = Start-Process -FilePath $exe `
        -ArgumentList @(
            "-listen", "127.0.0.1:$ServerPort",
            "-data", $data,
            "-universe-root", (Join-Path $templates "universe"),
            "-character-root", (Join-Path $templates "character"),
            "-defaults", (Join-Path $templates "defaults.json")
        ) `
        -PassThru -WindowStyle Hidden -RedirectStandardError $serverErr

    $healthy = $false
    for ($i = 0; $i -lt 60; $i++) {
        try {
            $res = Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$ServerPort/healthz" -TimeoutSec 2
            if ($res.StatusCode -eq 200) { $healthy = $true; break }
        }
        catch { }
        Start-Sleep -Milliseconds 200
    }
    if (-not $healthy) { throw "server did not become healthy" }

    $br = Start-Process -FilePath $browserPath `
        -ArgumentList @(
            "--headless=new",
            "--disable-gpu",
            "--no-first-run",
            "--remote-debugging-port=$DebugPort",
            "--user-data-dir=$profile",
            "http://127.0.0.1:$ServerPort/default/"
        ) `
        -PassThru -WindowStyle Hidden
    Start-Sleep -Seconds 2

    $env:APP_PORT = "$ServerPort"
    $env:CDP_PORT = "$DebugPort"
    $env:MOCK_PORT = "$MockPort"

    & $node (Join-Path $PSScriptRoot "ui-smoke.mjs")
    if ($LASTEXITCODE -ne 0) { throw "ui-smoke failed" }
    if ($Reply) {
        # The reply smoke predates the tail-in-scroller layout; it is opt-in
        # until it is rewritten (see docs/deferred.md D-085).
        & $node (Join-Path $PSScriptRoot "ui-reply-smoke.mjs")
        if ($LASTEXITCODE -ne 0) { throw "ui-reply-smoke failed" }
    }
    else {
        Write-Host "e2e: reply smoke skipped (pass -Reply to run it)"
    }

    Write-Host "e2e: all smoke checks passed"
}
catch {
    $failed = $true
    throw
}
finally {
    foreach ($p in @($br, $srv, $mock)) {
        if ($p -and -not $p.HasExited) {
            Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
        }
    }
    if ($failed) {
        Write-Host "--- server stderr ---"
        if (Test-Path $serverErr) { Get-Content $serverErr | Select-Object -Last 20 }
        Write-Host "--- mock stderr ---"
        if (Test-Path $mockErr) { Get-Content $mockErr | Select-Object -Last 20 }
    }
    if ($Keep) {
        Write-Host "e2e: kept temp dir $root"
    }
    else {
        Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue
    }
}
