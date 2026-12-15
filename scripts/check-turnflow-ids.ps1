<#
.SYNOPSIS
Verifies every flow id in the 6.4 table has a Go case and a TS case (S4-E).

.DESCRIPTION
Required ids are the contiguous range 1..max of the model doc. Model ids come
from the 6.4 first-cell rows, F<id> prose tokens, and the numbered flow prose
sections (F17 is prose-only). Go ids come from func TestF<id> names in every
*_test.go under -GoRoot. TS ids come from the React flow suites listed in
-TsPath (the union across every path that exists; a missing path only warns).
The `ts=` count line reports how many flow ids have landed; the arm only
enforces the remaining gap under -RequireTs, which is the cutover gate (P6)
until those cases land. With no TS ids found at all it reports pending.

.EXAMPLE
scripts/check-turnflow-ids.ps1
scripts/check-turnflow-ids.ps1 -RequireTs
#>
[CmdletBinding()]
param(
    [string]$Model = "docs/plans/chat-turn-flow-position.md",
    [string]$GoRoot = "server/src",
    [string[]]$TsPath = @(
        "webui/app-react/src/chat/host/stream-flows.test.tsx",
        "webui/app-react/src/chat/host/lifecycle-flows.test.tsx",
        "webui/app-react/src/chat/stream/stream-scenarios.test.tsx",
        "webui/app-react/src/chat/stream/project-stream.test.ts"
    ),
    [switch]$RequireTs
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot

function Resolve-RepoPath {
    param([string]$Path)
    if ([System.IO.Path]::IsPathRooted($Path)) { return $Path }
    return (Join-Path $repo $Path)
}

function Read-Text {
    param([string]$Path)
    $text = Get-Content -LiteralPath $Path -Raw
    if ($null -eq $text) { return "" }
    return $text
}

function Format-IdList {
    param([int[]]$Ids)
    return (($Ids | ForEach-Object { "F$_" }) -join ", ")
}

function Get-MissingIds {
    param([int]$MaxId, $Ids)
    $missing = @()
    for ($id = 1; $id -le $MaxId; $id++) {
        if (-not $Ids.Contains($id)) { $missing += $id }
    }
    return $missing
}

$modelPath = Resolve-RepoPath $Model
$goRootPath = Resolve-RepoPath $GoRoot
$tsFilePaths = @($TsPath | ForEach-Object { Resolve-RepoPath $_ })

if (-not (Test-Path -LiteralPath $modelPath -PathType Leaf)) {
    throw "model doc not found: $modelPath"
}
if (-not (Test-Path -LiteralPath $goRootPath -PathType Container)) {
    throw "Go root not found: $goRootPath"
}

$modelText = Read-Text $modelPath

# 6.4 table rows carry the flow id in the first cell; the numbered flow prose
# sections anchor ids that have no table row (F17).
$flowMatch = [regex]::Match($modelText, '(?ms)^### 6\.4\b.*?(?=^### )')
$flowText = if ($flowMatch.Success) { $flowMatch.Value } else { $modelText }
$tableIds = [System.Collections.Generic.HashSet[int]]::new()
foreach ($m in [regex]::Matches($flowText, '(?m)^\|\s*F(\d{1,2})\s*\|')) {
    [void]$tableIds.Add([int]$m.Groups[1].Value)
}
if ($tableIds.Count -eq 0) {
    throw "model doc has no 6.4 flow rows: $modelPath"
}

# Prose anchors: F<id> tokens over the whole doc plus the 6.4 flow sections.
$proseIds = [System.Collections.Generic.HashSet[int]]::new()
foreach ($m in [regex]::Matches($modelText, '\bF(\d{1,2})\b')) {
    [void]$proseIds.Add([int]$m.Groups[1].Value)
}
foreach ($m in [regex]::Matches($flowText, '(?m)^\*\*(\d{1,2})(?:/\d{1,2})?\.')) {
    [void]$proseIds.Add([int]$m.Groups[1].Value)
}

$modelIds = [System.Collections.Generic.HashSet[int]]::new()
foreach ($id in $tableIds) { [void]$modelIds.Add($id) }
foreach ($id in $proseIds) { [void]$modelIds.Add($id) }
$maxId = ($modelIds | Measure-Object -Maximum).Maximum

# The model doc must own every id it requires; a hole here is a doc defect,
# not a missing test.
$modelGaps = @(Get-MissingIds -MaxId $maxId -Ids $modelIds)
if ($modelGaps.Count -gt 0) {
    throw ("model doc flow ids are not contiguous 1..{0}; missing {1}" -f $maxId, (Format-IdList $modelGaps))
}

# Go cases: TestF<id> with a non-digit lookahead (TestF5 != TestF50).
$goIds = [System.Collections.Generic.HashSet[int]]::new()
foreach ($file in Get-ChildItem -LiteralPath $goRootPath -Recurse -File -Filter "*_test.go") {
    $text = Read-Text $file.FullName
    if ($text.Length -eq 0) { continue }
    foreach ($m in [regex]::Matches($text, 'func\s+TestF(\d{1,2})(?!\d)')) {
        [void]$goIds.Add([int]$m.Groups[1].Value)
    }
}
$goMissing = @(Get-MissingIds -MaxId $maxId -Ids $goIds)

# TS cases: the React flow suites. Non-digit lookahead so F2_x / F10-x match
# and F20 is not read as F2. Pending until the remaining cases land (P6).
$tsIds = [System.Collections.Generic.HashSet[int]]::new()
foreach ($tsFilePath in $tsFilePaths) {
    if (-not (Test-Path -LiteralPath $tsFilePath -PathType Leaf)) {
        Write-Warning ("turnflow ids: TS path not found, skipping: {0}" -f $tsFilePath)
        continue
    }
    foreach ($m in [regex]::Matches((Read-Text $tsFilePath), '\bF(\d{1,2})(?!\d)')) {
        [void]$tsIds.Add([int]$m.Groups[1].Value)
    }
}
$tsPending = $tsIds.Count -eq 0
$tsMissing = @(Get-MissingIds -MaxId $maxId -Ids $tsIds)
# The count line reports the landed total; only the `-RequireTs` cutover gate
# (P6) fails on the remaining gap.
$tsEnforced = [bool]$RequireTs

$tsLabel = if ($tsPending) { "pending" } else { [string]($maxId - $tsMissing.Count) }
Write-Host ("turnflow ids: model={0} go={1} ts={2}" -f $maxId, ($maxId - $goMissing.Count), $tsLabel)

$failures = @()
if ($goMissing.Count -gt 0) {
    Write-Host ("turnflow ids missing (go): {0}" -f (Format-IdList $goMissing))
    $failures += ("go: " + (Format-IdList $goMissing))
}
if ($tsPending) {
    Write-Host ("turnflow ids pending (ts): no F ids in {0}" -f ($TsPath -join ", "))
}
if ($tsEnforced -and $tsMissing.Count -gt 0) {
    if (-not $tsPending) {
        Write-Host ("turnflow ids missing (ts): {0}" -f (Format-IdList $tsMissing))
    }
    $failures += ("ts: " + (Format-IdList $tsMissing))
}

if ($failures.Count -gt 0) {
    throw ("turnflow ids missing - " + ($failures -join "; "))
}
