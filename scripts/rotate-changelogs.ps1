# Rotates docs/changelog: keeps the newest 5 files, moves the rest to
# docs/archive/changelog/. Repo-root-relative, so it works from any cwd.
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$src = Join-Path $repo "docs/changelog"
$dst = Join-Path $repo "docs/archive/changelog"

if (Test-Path $src) {
    New-Item -ItemType Directory -Force -Path $dst | Out-Null
    Get-ChildItem -Path $src -File |
        Sort-Object Name -Descending |
        Select-Object -Skip 5 |
        Move-Item -Destination $dst -Force
}
