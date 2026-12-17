#!/usr/bin/env pwsh
# Server verification: gofmt check, vet, build, test, docsgen check.
# Runs from any directory; changes into the server module root itself.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$ServerDir = Split-Path -Parent $PSScriptRoot

if (Test-Path 'C:\Program Files\Go\bin') {
    $env:PATH = "C:\Program Files\Go\bin;$env:PATH"
}

function Assert-LastExit {
    param([string]$Name)
    if ($LASTEXITCODE -ne 0) {
        Write-Host "$Name failed (exit $LASTEXITCODE)" -ForegroundColor Red
        exit $LASTEXITCODE
    }
}

Push-Location $ServerDir
try {
    # Tracked Go files plus untracked non-ignored ones so fresh work is checked.
    $goFiles = @(git ls-files --cached --others --exclude-standard -- '*.go' 2>$null)
    Assert-LastExit 'git ls-files'
    $existing = @($goFiles | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) })

    Write-Host "==> gofmt check ($($existing.Count) files)"
    if ($existing.Count -gt 0) {
        $unformatted = @(& gofmt -l @existing)
        Assert-LastExit 'gofmt'
        $unformatted = @($unformatted | Where-Object { $_ })
        if ($unformatted.Count -gt 0) {
            Write-Host 'gofmt required for:' -ForegroundColor Red
            foreach ($file in $unformatted) {
                Write-Host "  $file"
            }
            exit 1
        }
    }

    Write-Host '==> go vet ./...'
    & go vet ./...
    Assert-LastExit 'go vet'

    Write-Host '==> go build ./...'
    & go build ./...
    Assert-LastExit 'go build'

    Write-Host '==> go test ./...'
    & go test ./...
    Assert-LastExit 'go test'

    $docsgenGo = @(Get-ChildItem -LiteralPath (Join-Path $ServerDir 'cmd\docsgen') -Filter '*.go' -File -ErrorAction SilentlyContinue)
    if ($docsgenGo.Count -gt 0) {
        Write-Host '==> docsgen check'
        & go run ./cmd/docsgen -root .. -check
        Assert-LastExit 'docsgen check'
    }
    else {
        Write-Host '==> docsgen check skipped (cmd/docsgen has no Go files)'
    }
}
finally {
    Pop-Location
}

Write-Host 'server verify: ok'
