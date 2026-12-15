<#
.SYNOPSIS
Runs the local quality gate: formatting, vet, tests, coverage floors, lint, docs, flow ids, webui.

.EXAMPLE
scripts/check.ps1
scripts/check.ps1 -SkipWebUI
scripts/check.ps1 -SkipCoverage
scripts/check.ps1 -Race
#>
[CmdletBinding()]
param(
    [switch]$SkipWebUI,
    [switch]$SkipLint,
    [switch]$SkipCoverage,
    [switch]$Race
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$server = Join-Path $repo "server"
$webui = Join-Path $repo "webui"

function Resolve-Command {
    param([string]$Name, [string]$Fallback = "")
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    if ($Fallback -and (Test-Path $Fallback)) { return $Fallback }
    throw "required command not found: $Name"
}

function Invoke-Step {
    param([string]$Label, [scriptblock]$Step)
    Write-Host "==> $Label"
    & $Step
    if ($LASTEXITCODE -ne 0) { throw "$Label failed" }
}

$go = Resolve-Command "go" "C:\Program Files\Go\bin\go.exe"
$goDir = Split-Path -Parent $go
if ($env:Path -notlike "*$goDir*") { $env:Path = "$goDir;$env:Path" }
$gofmt = Resolve-Command "gofmt" "C:\Program Files\Go\bin\gofmt.exe"
$npm = Resolve-Command "npm.cmd" "C:\Program Files\nodejs\npm.cmd"
$nodeDir = Split-Path -Parent $npm
if ($env:Path -notlike "*$nodeDir*") { $env:Path = "$nodeDir;$env:Path" }

Push-Location $server
try {
    Write-Host "==> gofmt"
    $unformatted = & $gofmt -l src cmd
    if ($unformatted) {
        $unformatted | ForEach-Object { Write-Host $_ }
        throw "gofmt found unformatted files"
    }
    Invoke-Step "go vet" { & $go vet ./... }
    if ($Race) {
        # -race needs CGO and a C compiler; a box without one skips cleanly
        # instead of failing the gate (CI runs the race suite on Linux).
        $cgo = (& $go env CGO_ENABLED).Trim()
        if ($cgo -eq "1") {
            Invoke-Step "go test -race" { & $go test -race ./... }
        }
        else {
            Write-Host "==> go test -race (CGO disabled: install a C compiler or set CGO_ENABLED=1; skipped)"
        }
    }
    if ($SkipCoverage) {
        Invoke-Step "go test" { & $go test ./... }
    }
    else {
        Invoke-Step "go test" { & $go test "-coverprofile=coverage.out" ./... }
        Invoke-Step "coverage floors" { & $go run ./cmd/covercheck -profile coverage.out }
    }
    if (-not $SkipLint) {
        $lintCmd = Get-Command "golangci-lint" -ErrorAction SilentlyContinue
        $lintPath = if ($lintCmd) { $lintCmd.Source } else { "" }
        if (-not $lintPath) {
            $fallback = Join-Path $env:USERPROFILE "go\bin\golangci-lint.exe"
            if (Test-Path $fallback) { $lintPath = $fallback }
        }
        if ($lintPath) {
            Invoke-Step "golangci-lint" { & $lintPath run ./... }
        }
        else {
            Write-Host "==> golangci-lint (not installed, skipped)"
        }
    }
    Invoke-Step "docs check" { & $go run ./cmd/docsgen -root .. -check }
    Invoke-Step "turnflow ids" { & (Join-Path $repo "scripts\check-turnflow-ids.ps1") }
}
finally {
    Pop-Location
}

if (-not $SkipWebUI) {
    Push-Location $webui
    try {
        $testScript = if ($SkipCoverage) { "test" } else { "run test:coverage" }
        $testCmd = '"' + $npm + '" ' + $testScript + ' 2>&1'
        $unusedCmd = '"' + $npm + '" run lint:unused 2>&1'
        $buildCmd = '"' + $npm + '" run build 2>&1'
        Invoke-Step "webui tests" { & cmd.exe /d /c $testCmd }
        Invoke-Step "webui unused symbols" { & cmd.exe /d /c $unusedCmd }
        Invoke-Step "webui build" { & cmd.exe /d /c $buildCmd }
    }
    finally {
        Pop-Location
    }
}

Write-Host "all checks passed"
