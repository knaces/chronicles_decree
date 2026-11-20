# Builds the server binary and packages a runtime folder.
#
# Usage:
#   scripts/build.ps1                              # host target (builds/windows-amd64)
#   scripts/build.ps1 -Target linux-amd64          # cross-build a Linux package
#   scripts/build.ps1 -Target linux-amd64 -Tar     # ... plus a .tar.gz
#   scripts/build.ps1 -Clean                       # wipe the target + built UI first
#   scripts/build.ps1 -Version 1.2.3 -KeepSymbols
[CmdletBinding()]
param(
    [string]$Target = "",
    [string]$Version = "",
    [switch]$Tar,
    [switch]$Clean,
    [switch]$KeepSymbols,
    [switch]$SkipTests,
    [switch]$SkipWebUI
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$server = Join-Path $repo "server"
$webui = Join-Path $repo "webui"
$builds = Join-Path $repo "builds"

function Resolve-Command {
    param([string]$Name, [string]$Fallback = "")
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    if ($Fallback -and (Test-Path $Fallback)) { return $Fallback }
    throw "required command not found: $Name"
}

# Go and Node are not always on PATH in non-interactive shells.
$go = Resolve-Command "go" "C:\Program Files\Go\bin\go.exe"
$npm = Resolve-Command "npm.cmd" "C:\Program Files\nodejs\npm.cmd"
# npm.cmd shells out to `node`, which must be on PATH too.
$nodeDir = Split-Path -Parent $npm
if ($env:Path -notlike "*$nodeDir*") { $env:Path = "$nodeDir;$env:Path" }

$hostTarget = "windows-amd64"
if (-not $Target) { $Target = $hostTarget }
$goos, $goarch = $Target -split "-", 2
if ($goos -notin @("linux", "windows", "darwin")) {
    throw "unsupported target os: $goos"
}
if ($goarch -notin @("amd64", "arm64", "arm")) {
    throw "unsupported target arch: $goarch"
}

if (-not $Version) {
    try {
        $Version = (& git -C $repo describe --tags --always --dirty 2>$null | Select-Object -First 1)
    } catch {
        $Version = ""
    }
    if (-not $Version) { $Version = "dev" }
}

$out = Join-Path $builds $Target
$bin = "chronicles-server"
$dbtool = "chronicles-dbtool"
if ($goos -eq "windows") {
    $bin = "$bin.exe"
    $dbtool = "$dbtool.exe"
}

if ($SkipWebUI -and -not (Test-Path (Join-Path $webui "default"))) {
    throw "webui/default is missing; rerun without -SkipWebUI"
}

if ($Clean) {
    Write-Host "==> clean $Target"
    if (Test-Path $out) {
        Remove-Item -Recurse -Force -Path $out -ErrorAction Stop
    }
    $oldTar = Join-Path $builds "chronicles-decree-$Target.tar.gz"
    if (Test-Path $oldTar) {
        Remove-Item -Force -Path $oldTar -ErrorAction Stop
    }
    if (-not $SkipWebUI) {
        # Force a fresh UI build so deleted assets cannot linger.
        $ui = Join-Path $webui "default"
        if (Test-Path $ui) {
            Remove-Item -Recurse -Force -Path $ui -ErrorAction Stop
        }
    }
}

New-Item -ItemType Directory -Force -Path $out | Out-Null

Write-Host "==> go build ($Target, $Version)"
$ldflags = "-X main.buildVersion=$Version"
if (-not $KeepSymbols) { $ldflags = "-s -w $ldflags" }

$previous = @{
    CGO_ENABLED = $env:CGO_ENABLED
    GOOS        = $env:GOOS
    GOARCH      = $env:GOARCH
}
$env:CGO_ENABLED = "0"
$env:GOOS = $goos
$env:GOARCH = $goarch
try {
    Push-Location $server
    try {
        & $go build -trimpath -buildvcs=false -ldflags $ldflags -o (Join-Path $out $bin) ./src
        if ($LASTEXITCODE -ne 0) { throw "go build failed" }
        & $go build -trimpath -buildvcs=false -ldflags $ldflags -o (Join-Path $out $dbtool) ./cmd/dbtool
        if ($LASTEXITCODE -ne 0) { throw "dbtool build failed" }

        if (-not $SkipTests) {
            if ($Target -ne $hostTarget) {
                Write-Host "==> go test skipped (cross target $Target)"
            } else {
                Write-Host "==> go test"
                & $go test ./...
                if ($LASTEXITCODE -ne 0) { throw "go test failed" }
            }
        }
    } finally {
        Pop-Location
    }
} finally {
    $env:CGO_ENABLED = $previous.CGO_ENABLED
    $env:GOOS = $previous.GOOS
    $env:GOARCH = $previous.GOARCH
}

if (-not $SkipWebUI) {
    Write-Host "==> webui build"
    Push-Location $webui
    try {
        & $npm run build
        if ($LASTEXITCODE -ne 0) { throw "webui build failed" }
    } finally {
        Pop-Location
    }
}

Write-Host "==> package ($out)"
$companionSrc = Join-Path $repo "companion"
if (-not (Test-Path (Join-Path $companionSrc "compressor_server.py"))) {
    throw "companion/compressor_server.py is missing; the build cannot package autolaunch"
}
foreach ($path in @(
        (Join-Path $out "defaults"),
        # Renamed from templates/ (2026-11-20); stale copies must not linger.
        (Join-Path $out "templates"),
        (Join-Path $out "webui"),
        (Join-Path $out "packaging"),
        (Join-Path $out "companion"),
        # The retired flat layout must not shadow the target package.
        (Join-Path $builds "defaults"),
        (Join-Path $builds "templates"),
        (Join-Path $builds "webui")
    )) {
    if (Test-Path $path) {
        Remove-Item -Recurse -Force -Path $path -ErrorAction Stop
    }
}
Copy-Item -Recurse -Force (Join-Path $repo "defaults") (Join-Path $out "defaults")
New-Item -ItemType Directory -Force -Path (Join-Path $out "webui") | Out-Null
Copy-Item -Force (Join-Path $webui "index.html") (Join-Path $out "webui")
Copy-Item -Recurse -Force (Join-Path $webui "default") (Join-Path $out "webui\default")
New-Item -ItemType Directory -Force -Path (Join-Path $out "companion") | Out-Null
foreach ($name in @("compressor_server.py", "requirements.txt", "README.md", "setup-windows.ps1", "setup.sh")) {
    Copy-Item -Force (Join-Path $repo "companion\$name") (Join-Path $out "companion")
}
if ($goos -eq "windows") {
    # Double-clickable wrapper: the setup logic lives in the binary, so this
    # works under the default PowerShell execution policy (no bypass flag).
    $setupCmd = @'
@echo off
setlocal
rem Chronicles Decree compression companion setup.
rem Installs/repairs the companion venv via the server binary.
rem Pass flags through, e.g.: setup-companion.cmd -companion-uv
"%~dp0chronicles-server.exe" -companion-setup %*
set code=%errorlevel%
if not "%code%"=="0" (
  echo.
  echo Companion setup reported a problem; the output above explains why.
)
if "%~1"=="" pause
exit /b %code%
'@
    Set-Content -Path (Join-Path $out "setup-companion.cmd") -Value $setupCmd -Encoding Ascii
}
Set-Content -Path (Join-Path $out "VERSION") -Value $Version
if ($goos -eq "linux") {
    Copy-Item -Recurse -Force (Join-Path $repo "packaging") (Join-Path $out "packaging")
}

if ($Tar) {
    $tarPath = Join-Path $builds "chronicles-decree-$Target.tar.gz"
    & tar -C $builds -czf $tarPath $Target
    if ($LASTEXITCODE -ne 0) { throw "tar failed" }
    Write-Host "packaged $tarPath"
}

Write-Host "built $(Join-Path $out $bin) ($Version)"
