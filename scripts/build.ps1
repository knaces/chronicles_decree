#!/usr/bin/env pwsh
# Root build: primary UI (ui/nuxtui) build + server cross-build per target, dist/<os>-<arch>/ assembly.
# Intermediates are project-local: ui/nuxtui/dist/ (UI build) and server/build/<os>-<arch>/ (Go cross-build).
# Completed release bundles live in dist/ (all generated output is gitignored). No network access.
# Only the files of a bundle are replaced there; data beside them stays (bundle.mjs).
param(
    [Parameter(Position = 0)]
    [string]$Target = '',
    [string]$Version = ''
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root 'server'
$UiDir = Join-Path $Root 'ui/nuxtui'
$CompanionDir = Join-Path $Root 'companion'
$PackagingDir = Join-Path $Root 'packaging'
$ServerBuildRoot = Join-Path $ServerDir 'build'
$DistRoot = Join-Path $Root 'dist'

function Copy-Tree {
    param([string]$SourceDir, [string]$DestDir, [string[]]$Exclude = @())
    New-Item -ItemType Directory -Force -Path $DestDir | Out-Null
    Get-ChildItem -LiteralPath $SourceDir -Force | ForEach-Object {
        if ($Exclude -contains $_.Name) { return }
        $dest = Join-Path $DestDir $_.Name
        if ($_.PSIsContainer) {
            Copy-Tree -SourceDir $_.FullName -DestDir $dest -Exclude $Exclude
        }
        else {
            Copy-Item -LiteralPath $_.FullName -Destination $dest -Force
        }
    }
}

if (Test-Path 'C:\Program Files\Go\bin') {
    $env:PATH = "C:\Program Files\Go\bin;$env:PATH"
}

if ($Target -ne '' -and $Target -notmatch '^[a-z0-9]+-[a-z0-9]+$') {
    Write-Host "invalid -Target '$Target' (expected <os>-<arch>, e.g. linux-amd64)" -ForegroundColor Red
    exit 2
}
if ($Target -ne '') {
    $targets = @($Target)
}
else {
    $targets = @('linux-amd64', 'windows-amd64')
}

# The root VERSION file is the only source of the version. A build of the commit
# tagged v<version> carries it as it is; every other build adds +<commit>.
if ($Version -eq '') {
    $Version = (Get-Content -LiteralPath (Join-Path $Root 'VERSION') -TotalCount 1).Trim()
    if ($Version -notmatch '^\d+\.\d+\.\d+(-(alpha|beta)\.\d+)?$') {
        Write-Host "invalid VERSION file '$Version' (expected e.g. 1.0.0-beta.1)" -ForegroundColor Red
        exit 2
    }
    $commit = & git -C $Root rev-parse --short=8 HEAD 2>$null
    if ($LASTEXITCODE -eq 0 -and $commit) {
        $changed = & git -C $Root status --porcelain --untracked-files=no 2>$null
        $tags = & git -C $Root tag --points-at HEAD 2>$null
        if ($changed) {
            $Version = "$Version+$commit.dirty"
        }
        elseif (@($tags) -notcontains "v$Version") {
            $Version = "$Version+$commit"
        }
    }
}
if ($Version -eq '' -or $Version -match '[\s\x00-\x1F\x7F]') {
    Write-Host "invalid version '$Version' (expected non-empty single token without whitespace or control characters)" -ForegroundColor Red
    exit 2
}

$requiredDirs = @(
    (Join-Path $Root 'server/defaults')
)
$requiredFiles = @(
    (Join-Path $Root 'server/go.mod'),
    (Join-Path $Root 'LICENSE'),
    (Join-Path $Root 'server/THIRD_PARTY_NOTICES.txt'),
    (Join-Path $Root 'ui/nuxtui/package.json'),
    (Join-Path $CompanionDir 'package.json'),
    (Join-Path $CompanionDir 'package-lock.json'),
    (Join-Path $CompanionDir 'build.mjs')
)
foreach ($dir in $requiredDirs) {
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
        Write-Host "missing required input: $dir" -ForegroundColor Red
        exit 1
    }
}
foreach ($file in $requiredFiles) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) {
        Write-Host "missing required input: $file" -ForegroundColor Red
        exit 1
    }
}

$goCmd = Get-Command go -ErrorAction SilentlyContinue
if (-not $goCmd) {
    Write-Host 'go not found on PATH' -ForegroundColor Red
    exit 1
}
$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue
if (-not $npm) {
    $npm = Get-Command npm -ErrorAction SilentlyContinue
}
if (-not $npm) {
    Write-Host 'npm not found on PATH' -ForegroundColor Red
    exit 1
}

foreach ($currentTarget in $targets) {
    & node (Join-Path $Root 'scripts/bundle.mjs') check (Join-Path $DistRoot $currentTarget)
    if ($LASTEXITCODE -ne 0) { exit 1 }
}

# UI build is target-independent: one npm run build with an explicit root base.
$oldUiBase = $env:UI_BASE
try {
    $env:UI_BASE = '/'
    Push-Location $UiDir
    try {
        Write-Host '==> ui (npm run build, UI_BASE=/)'
        & $npm.Source run build
        $uiExit = $LASTEXITCODE
        if ($uiExit -ne 0) {
            Write-Host "ui build failed (exit $uiExit)" -ForegroundColor Red
            exit $uiExit
        }
    }
    finally {
        Pop-Location
    }
}
finally {
    if ($null -eq $oldUiBase) { Remove-Item Env:UI_BASE -ErrorAction SilentlyContinue } else { $env:UI_BASE = $oldUiBase }
}

$uiDist = Join-Path $UiDir 'dist'
$uiIndex = Join-Path $uiDist 'index.html'
if (-not (Test-Path -LiteralPath $uiIndex -PathType Leaf)) {
    Write-Host "missing UI build output: $uiIndex" -ForegroundColor Red
    exit 1
}
$uiIndexHtml = Get-Content -LiteralPath $uiIndex -Raw
if ($uiIndexHtml -notmatch '(?:src|href)="/assets/') {
    Write-Host "UI build base mismatch: $uiIndex must reference /assets/ (check UI_BASE and MSYS path conversion)" -ForegroundColor Red
    exit 1
}

$hostGoos = (& $goCmd.Source env GOHOSTOS | Out-String).Trim()
$hostGoarch = (& $goCmd.Source env GOHOSTARCH | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $hostGoos -eq '' -or $hostGoarch -eq '') {
    Write-Host 'failed to query go env GOHOSTOS/GOHOSTARCH' -ForegroundColor Red
    exit 1
}

# The bundle ships the built sidecar; `-companion-setup` installs its packages.
Push-Location $CompanionDir
try {
    Write-Host '==> companion (npm ci, npm run build)'
    & $npm.Source ci --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { Write-Host 'companion npm ci failed' -ForegroundColor Red; exit 1 }
    & $npm.Source run build
    if ($LASTEXITCODE -ne 0) { Write-Host 'companion build failed' -ForegroundColor Red; exit 1 }
}
finally {
    Pop-Location
}
$companionFiles = @('package.json', 'package-lock.json', 'dist/compressor_server.mjs')

foreach ($currentTarget in $targets) {
    $parts = $currentTarget.Split('-')
    $goos = $parts[0]
    $goarch = $parts[1]
    $targetBuild = Join-Path $ServerBuildRoot $currentTarget
    $targetDist = Join-Path $targetBuild 'bundle'
    $exeName = 'chronicles-decree'
    if ($goos -eq 'windows') {
        $exeName = 'chronicles-decree.exe'
    }
    $binary = Join-Path $targetBuild $exeName

    if (Test-Path -LiteralPath $targetDist) {
        Remove-Item -LiteralPath $targetDist -Recurse -Force
    }
    New-Item -ItemType Directory -Force -Path $targetBuild | Out-Null
    New-Item -ItemType Directory -Force -Path $targetDist | Out-Null

    $oldCgo = $env:CGO_ENABLED
    $oldGoos = $env:GOOS
    $oldGoarch = $env:GOARCH
    Push-Location $ServerDir
    try {
        $env:CGO_ENABLED = '0'
        $env:GOOS = $goos
        $env:GOARCH = $goarch
        Write-Host "==> build chronicles-decree ($Version, $currentTarget)"
        & $goCmd.Source build -ldflags "-X main.version=$Version" -o $binary ./cmd/chronicles
        $buildExit = $LASTEXITCODE
        if ($buildExit -ne 0) {
            Write-Host "go build failed for $currentTarget (exit $buildExit)" -ForegroundColor Red
            exit $buildExit
        }
    }
    finally {
        Pop-Location
        if ($null -eq $oldCgo) { Remove-Item Env:CGO_ENABLED -ErrorAction SilentlyContinue } else { $env:CGO_ENABLED = $oldCgo }
        if ($null -eq $oldGoos) { Remove-Item Env:GOOS -ErrorAction SilentlyContinue } else { $env:GOOS = $oldGoos }
        if ($null -eq $oldGoarch) { Remove-Item Env:GOARCH -ErrorAction SilentlyContinue } else { $env:GOARCH = $oldGoarch }
    }

    if ($goos -eq $hostGoos -and $goarch -eq $hostGoarch) {
        $actualLines = & $binary '-version'
        $versionExit = $LASTEXITCODE
        $actual = ($actualLines | Out-String).Trim()
        if ($versionExit -ne 0 -or $actual -cne $Version) {
            Write-Host "version mismatch for $binary (exit $versionExit): expected '$Version', actual '$actual'" -ForegroundColor Red
            exit 1
        }
    }
    else {
        $aboutLines = & $goCmd.Source version -m $binary
        $aboutExit = $LASTEXITCODE
        $about = ($aboutLines | Out-String).Trim()
        $expectedQuote = "-X main.version=$Version`""
        $expectedSpace = "-X main.version=$Version "
        $matched = $false
        if ($aboutExit -eq 0) {
            foreach ($line in $aboutLines) {
                if ($line -isnot [string]) { continue }
                if (-not $line.Contains('-ldflags=')) { continue }
                if ($line.Contains($expectedQuote) -or $line.Contains($expectedSpace)) {
                    $matched = $true
                    break
                }
            }
        }
        if (-not $matched) {
            Write-Host "version mismatch for ${binary}: expected ldflags containing '-X main.version=$Version`"', binary about:`n$about" -ForegroundColor Red
            exit 1
        }
    }

    Write-Host "==> assemble $currentTarget"
    Copy-Item -LiteralPath $binary -Destination (Join-Path $targetDist $exeName) -Force
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText((Join-Path $targetDist 'VERSION'), "$Version`n", $utf8NoBom)
    Copy-Item -LiteralPath (Join-Path $Root 'LICENSE') -Destination $targetDist -Force
    & node (Join-Path $Root 'scripts/notices.mjs') --target $currentTarget --out (Join-Path $targetDist 'THIRD_PARTY_NOTICES.txt')
    if ($LASTEXITCODE -ne 0) { Write-Host 'third-party notices failed' -ForegroundColor Red; exit 1 }
    Copy-Tree -SourceDir (Join-Path $ServerDir 'defaults') -DestDir (Join-Path $targetDist 'defaults') -Exclude @('AGENTS.md')
    if (Test-Path -LiteralPath (Join-Path $targetDist 'defaults/AGENTS.md')) {
        Write-Host "bundle defaults must not ship AGENTS.md: $targetDist/defaults" -ForegroundColor Red
        exit 1
    }
    Copy-Tree -SourceDir $uiDist -DestDir (Join-Path $targetDist 'themes/nuxtui')
    $distCompanion = Join-Path $targetDist 'companion'
    New-Item -ItemType Directory -Force -Path (Join-Path $distCompanion 'dist') | Out-Null
    foreach ($name in $companionFiles) {
        Copy-Item -LiteralPath (Join-Path $CompanionDir $name) -Destination (Join-Path $distCompanion $name) -Force
    }
    $overlayDir = Join-Path $PackagingDir $goos
    if (Test-Path -LiteralPath $overlayDir -PathType Container) {
        Copy-Tree -SourceDir $overlayDir -DestDir $targetDist
    }
    if ($goos -eq 'darwin') {
        Copy-Item -LiteralPath (Join-Path $PackagingDir 'linux/install_companion.sh') -Destination $targetDist -Force
    }
    $finalDist = Join-Path $DistRoot $currentTarget
    & node (Join-Path $Root 'scripts/bundle.mjs') place $targetDist $finalDist
    if ($LASTEXITCODE -ne 0) { exit 1 }
    Write-Host "built $finalDist"
}
