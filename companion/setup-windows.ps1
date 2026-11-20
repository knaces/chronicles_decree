# Creates or repairs the Chronicles Decree compression companion on Windows.
#
# Why this exists: the companion needs Python 3.10-3.12 with llmlingua/torch.
# Windows machines often have several Pythons (or only the Store alias), and
# llmlingua/torch wheels lag new releases, so "the companion is unhealthy" is
# almost always a wrong interpreter or a global-package conflict. This script
# picks a compatible interpreter, builds an isolated venv next to the companion,
# installs the requirements, and verifies the import.
#
# Usage:
#   companion\setup-windows.ps1                 # create/repair .venv next to the script
#   companion\setup-windows.ps1 -Check          # diagnose only (exit 1 when not ready)
#   companion\setup-windows.ps1 -Force          # recreate the venv from scratch
#   companion\setup-windows.ps1 -Cuda           # install CUDA torch wheels instead of CPU
#   companion\setup-windows.ps1 -Uv             # let uv download/manage Python 3.12
#   companion\setup-windows.ps1 -VenvDir D:\chronicles\companion-venv
#
# After it succeeds, leave Settings -> Compression -> Server-side compression ->
# python empty (the server prefers companion\.venv automatically) or set the
# interpreter path explicitly in defaults.json app.companion.python, then
# restart the server.
[CmdletBinding()]
param(
    [switch]$Check,
    [switch]$Force,
    [switch]$Cuda,
    [switch]$Uv,
    [string]$VenvDir = "",
    [switch]$SkipVerify
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
# Never let the Windows py launcher offer a Store/winget install mid-probe.
# (The variable must be ABSENT: its presence enables the install prompt,
# even when set to "0".)
Remove-Item Env:PYLAUNCHER_ALLOW_INSTALL -ErrorAction SilentlyContinue

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$requirements = Join-Path $scriptDir "requirements.txt"
$companionScript = Join-Path $scriptDir "compressor_server.py"
if (-not (Test-Path $companionScript)) {
    throw "compressor_server.py not found next to this script ($scriptDir)"
}
if (-not $VenvDir) { $VenvDir = Join-Path $scriptDir ".venv" }
$venvPython = Join-Path $VenvDir "Scripts\python.exe"

$MinVersion = [version]"3.10"
$MaxVersion = [version]"3.13"   # exclusive; 3.13+ may have no wheels

function Write-Step([string]$Text) { Write-Host "==> $Text" }

# Native tools (pip, py, python) write progress and warnings to stderr. Under
# $ErrorActionPreference = "Stop" PowerShell 5.1 turns those into terminating
# errors, so probes and installs run with "Continue" and check $LASTEXITCODE.
function Invoke-Native {
    param([string]$Path, [string[]]$Arguments)
    $previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $output = & $Path @Arguments 2>&1
        $code = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previous
    }
    return [pscustomobject]@{ Output = $output; Code = $code }
}

# One interpreter probe: version, 64-bit flag, and whether llmlingua imports.
function Get-PythonInfo {
    param([string]$Path, [string[]]$Prefix = @())
    $probe = "import sys;print(sys.version_info[0],sys.version_info[1],1 if sys.maxsize>2**32 else 0);import llmlingua"
    $result = Invoke-Native -Path $Path -Arguments (@($Prefix) + @("-c", $probe))
    $text = ($result.Output | Out-String)
    $parts = @()
    if ($text -match '(?m)^\s*(\d+)\s+(\d+)\s+([01])\s*$') {
        # Parentheses are required: the comma operator binds tighter than -eq.
        $parts = @([int]$Matches[1], [int]$Matches[2], ($Matches[3] -eq "1"))
    }
    $version = if ($parts.Count -ge 2) { [version]"$($parts[0]).$($parts[1])" } else { $null }
    return [pscustomobject]@{
        Path      = $Path
        Prefix    = $Prefix
        Version   = $version
        Is64Bit   = ($parts.Count -ge 3 -and $parts[2])
        Ready     = ($result.Code -eq 0)
        Detail    = $text.Trim()
    }
}

# Candidate interpreters in preference order. Version flags on `py` are probed,
# not trusted: a misregistered launcher can answer -3.10 with a newer build.
function Get-Candidates {
    $candidates = @()
    if (Get-Command "py" -ErrorAction SilentlyContinue) {
        $py = (Get-Command "py").Source
        foreach ($flag in @("-3.12", "-3.11", "-3.10")) {
            $candidates += , @($py, @($flag))
        }
    }
    foreach ($name in @("python3", "python")) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        if ($cmd) { $candidates += , @($cmd.Source, @()) }
    }
    return $candidates
}

function Test-Supported($info) {
    return ($info.Version -ne $null -and $info.Version -ge $MinVersion -and $info.Version -lt $MaxVersion -and $info.Is64Bit)
}

Write-Step "companion: $companionScript"
Write-Step "venv: $VenvDir"

$infos = @()
foreach ($candidate in (Get-Candidates)) {
    $info = Get-PythonInfo -Path $candidate[0] -Prefix $candidate[1]
    $infos += $info
}

if ($Check) {
    Write-Host ""
    Write-Host "Interpreter                                    Version  64-bit  llmlingua  usable"
    Write-Host "---------------------------------------------------------------------------------"
    foreach ($info in $infos) {
        $version = if ($info.Version) { $info.Version.ToString() } else { "?" }
        $label = $info.Path
        if ($info.Prefix.Count -gt 0) { $label += " " + ($info.Prefix -join " ") }
        $usable = if (Test-Supported $info) { "yes" } else { "no" }
        Write-Host ("{0,-46} {1,-8} {2,-7} {3,-10} {4}" -f $label, $version, $info.Is64Bit, $info.Ready, $usable)
        if ($env:CHRONICLES_SETUP_DEBUG) {
            $n = 0
            foreach ($line in ($info.Detail -split "`n")) {
                Write-Host ("  d[{0}] <{1}>" -f $n, $line)
                $n++
            }
        }
    }
    if (Test-Path $venvPython) {
        $venvInfo = Get-PythonInfo -Path $venvPython
        $version = if ($venvInfo.Version) { $venvInfo.Version.ToString() } else { "?" }
        Write-Host ""
        Write-Host ("venv python: {0} ({1}, llmlingua={2})" -f $venvPython, $version, $venvInfo.Ready)
        if (-not $venvInfo.Ready) {
            Write-Host "venv exists but cannot import llmlingua; run this script without -Check (add -Force to recreate)."
        }
    }
    else {
        Write-Host ""
        Write-Host "No venv at $VenvDir; run this script without -Check to create it."
    }
    $uvCheck = Get-Command "uv" -ErrorAction SilentlyContinue
    if ($uvCheck) {
        Write-Host "uv available: $($uvCheck.Source) (use -Uv to let it manage Python)"
    }
    else {
        Write-Host "uv not installed (optional backup: winget install --id astral-sh.uv)"
    }
    $ready = (Test-Path $venvPython) -and (Get-PythonInfo -Path $venvPython).Ready
    if (-not $ready) { exit 1 }
    exit 0
}

# Prefer a candidate that already imports llmlingua, then a supported version.
$base = $infos | Where-Object { $_.Ready } | Select-Object -First 1
if (-not $base) { $base = $infos | Where-Object { Test-Supported $_ } | Select-Object -First 1 }

# uv is the no-admin backup: it downloads a managed CPython and builds the venv
# without touching a system install.
$uvPath = ""
$uvCmd = Get-Command "uv" -ErrorAction SilentlyContinue
if ($uvCmd) { $uvPath = $uvCmd.Source }
$useUv = $false
if ($Uv) {
    if (-not $uvPath) {
        Write-Host "uv was requested but is not installed." -ForegroundColor Red
        Write-Host "  winget install --id astral-sh.uv"
        Write-Host "  (or: pip install uv, then re-run with -Uv)"
        exit 1
    }
    $useUv = $true
}
elseif (-not $base -and $uvPath) {
    Write-Step "no compatible Python found; uv is available ($uvPath)"
    $useUv = $true
}

if (-not $base -and -not $useUv) {
    Write-Host ""
    Write-Host "No compatible 64-bit Python 3.10-3.12 found, and uv is not installed." -ForegroundColor Red
    Write-Host ""
    Write-Host "Pick one:"
    Write-Host "  1. Install Python, then re-run this script:"
    Write-Host "       winget install -e --id Python.Python.3.12"
    Write-Host "       (or https://www.python.org/downloads/windows/)"
    Write-Host "     Also disable the Microsoft Store 'python' alias: Settings -> Apps ->"
    Write-Host "     Advanced app settings -> App execution aliases."
    Write-Host "  2. Let uv manage Python (no admin rights, no system change):"
    Write-Host "       winget install --id astral-sh.uv"
    Write-Host "       companion\setup-windows.ps1 -Uv"
    Write-Host "  3. Skip the sidecar: the built-in heuristic and the browser worker keep"
    Write-Host "     working (set app.companion.autolaunch=false to stop the launch attempts)."
    Write-Host ""
    Write-Host "Interpreter probes:"
    foreach ($info in $infos) {
        $version = if ($info.Version) { $info.Version.ToString() } else { "unknown" }
        Write-Host ("  {0} {1} -> {2}" -f $info.Path, ($info.Prefix -join " "), $version)
    }
    exit 1
}

if ($base) {
    $label = $base.Path
    if ($base.Prefix.Count -gt 0) { $label += " " + ($base.Prefix -join " ") }
    Write-Step "using $label"
}
elseif ($useUv) {
    Write-Step "using uv ($uvPath)"
}

if (Test-Path $venvPython) {
    $existing = Get-PythonInfo -Path $venvPython
    if ($existing.Ready -and -not $Force) {
        Write-Host "venv already imports llmlingua; nothing to do (use -Force to recreate)."
        $SkipVerify = $true
        $base = $null
    }
    elseif ($existing.Ready -and $Force) {
        Write-Step "recreating $VenvDir"
        Remove-Item -Recurse -Force $VenvDir
    }
    else {
        Write-Host "venv exists but cannot import llmlingua; repairing it."
        Remove-Item -Recurse -Force $VenvDir
    }
}

if ($useUv) {
    Write-Step "creating venv with uv (managed Python 3.12)"
    $created = Invoke-Native -Path $uvPath -Arguments @("venv", "--python", "3.12", $VenvDir)
    if ($created.Code -ne 0 -or -not (Test-Path $venvPython)) {
        Write-Host ($created.Output | Out-String)
        throw "uv venv failed; check the output above (offline machines need -Offline with a cached Python)."
    }

    $torchIndex = if ($Cuda) { "https://download.pytorch.org/whl/cu121" } else { "https://download.pytorch.org/whl/cpu" }
    Write-Step "installing requirements with uv (torch index: $torchIndex)"
    $installed = Invoke-Native -Path $uvPath -Arguments @(
        "pip", "install", "--python", $venvPython,
        "--extra-index-url", $torchIndex, "-r", $requirements
    )
    if ($installed.Code -ne 0) {
        Write-Host ($installed.Output | Out-String | Select-Object -Last 25)
        throw "uv pip install failed; the log above names the package."
    }
}
elseif ($base) {
    Write-Step "creating venv ($($base.Version))"
    $created = Invoke-Native -Path $base.Path -Arguments (@($base.Prefix) + @("-m", "venv", $VenvDir))
    if ($created.Code -ne 0 -or -not (Test-Path $venvPython)) {
        throw "python -m venv failed; install the full Python distribution (not the Store alias) and retry."
    }

    Write-Step "upgrading pip"
    $upgraded = Invoke-Native -Path $venvPython -Arguments @("-m", "pip", "install", "--disable-pip-version-check", "--upgrade", "pip", "setuptools", "wheel")
    if ($upgraded.Code -ne 0) { throw "pip upgrade failed" }

    $torchIndex = if ($Cuda) { "https://download.pytorch.org/whl/cu121" } else { "https://download.pytorch.org/whl/cpu" }
    Write-Step "installing requirements (torch index: $torchIndex)"
    $installed = Invoke-Native -Path $venvPython -Arguments @(
        "-m", "pip", "install", "--disable-pip-version-check",
        "--extra-index-url", $torchIndex, "-r", $requirements
    )
    if ($installed.Code -ne 0) {
        throw "pip install failed; the log above names the package. Python 3.13 is not supported by all wheels - use 3.10-3.12."
    }
}

if (-not $SkipVerify) {
    Write-Step "verifying imports"
    $verify = Invoke-Native -Path $venvPython -Arguments @(
        "-c",
        "import sys, torch, llmlingua; print('python', sys.version.split()[0]); print('torch', torch.__version__); print('llmlingua ok')"
    )
    if ($verify.Code -ne 0) {
        Write-Host ($verify.Output | Out-String)
        Write-Host "The venv was created but the import check failed." -ForegroundColor Red
        Write-Host "Check the pip output above; Python 3.10-3.12 (64-bit) is required."
        exit 1
    }
}

Write-Host ""
Write-Host "Companion environment is ready: $venvPython"
Write-Host "Next:"
Write-Host "  1. Leave app.companion.python empty (the server prefers companion\.venv),"
Write-Host "     or set it to: $venvPython"
Write-Host "  2. Restart chronicles-server. Its log should show 'companion: ready'."
Write-Host "     Compressors download their model on first use (set HF_HOME to cache it)."
exit 0
