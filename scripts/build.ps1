# Builds the server binary and packages the runtime folder in builds/.
#
# Usage:
#   scripts/build.ps1                 # build + tests + webui + package
#   scripts/build.ps1 -SkipTests      # skip go test
#   scripts/build.ps1 -SkipWebUI      # reuse the existing webui/default build
[CmdletBinding()]
param(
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

New-Item -ItemType Directory -Force -Path $builds | Out-Null

Write-Host "==> go build"
Push-Location $server
try {
    & $go build -trimpath -o (Join-Path $builds "chronicles-server.exe") ./src
    if ($LASTEXITCODE -ne 0) { throw "go build failed" }
    if (-not $SkipTests) {
        Write-Host "==> go test"
        & $go test ./...
        if ($LASTEXITCODE -ne 0) { throw "go test failed" }
    }
}
finally {
    Pop-Location
}

if (-not $SkipWebUI) {
    Write-Host "==> webui build"
    Push-Location $webui
    try {
        & $npm run build
        if ($LASTEXITCODE -ne 0) { throw "webui build failed" }
    }
    finally {
        Pop-Location
    }
}

Write-Host "==> package"
$templatesOut = Join-Path $builds "templates"
$webuiOut = Join-Path $builds "webui"
Get-ChildItem $builds -Filter "*.exe~" -File -ErrorAction SilentlyContinue | Remove-Item -Force
Remove-Item -Recurse -Force $templatesOut -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force $webuiOut -ErrorAction SilentlyContinue
Copy-Item -Recurse -Force (Join-Path $repo "templates") $templatesOut
New-Item -ItemType Directory -Force -Path $webuiOut | Out-Null
Copy-Item -Force (Join-Path $webui "index.html") $webuiOut
Copy-Item -Recurse -Force (Join-Path $webui "default") (Join-Path $webuiOut "default")

Write-Host "built $(Join-Path $builds 'chronicles-server.exe')"
