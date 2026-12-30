# Wraps dist/<os>-<arch>/ release bundles into archives under dist/:
#   linux-*   -> dist/chronicles-decree-<version>-<target>.tar.gz
#   windows-* -> dist/chronicles-decree-<version>-<target>.zip
# Each archive contains one top-level folder chronicles-decree-<version>-<target>/
# with the bundle's own files; data beside them stays out (scripts/bundle.mjs).
[CmdletBinding()]
param(
  [string[]]$Target,
  [string]$Dist = (Join-Path $PSScriptRoot '..\dist')
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Fail([string]$Message) {
  Write-Error -Message "archive.ps1: $Message" -ErrorAction Stop
}

function Write-TarGz {
  param([string]$StageDir, [string]$Folder, [string]$OutFile, [string]$ExecutableName)
  Add-Type -AssemblyName System.Formats.Tar -ErrorAction SilentlyContinue
  $dirMode = [System.IO.UnixFileMode]'UserRead, UserWrite, UserExecute, GroupRead, GroupExecute, OtherRead, OtherExecute'
  $fileMode = [System.IO.UnixFileMode]'UserRead, UserWrite, GroupRead, OtherRead'
  $root = Join-Path $StageDir $Folder
  $fs = [System.IO.File]::Create($OutFile)
  try {
    $gz = [System.IO.Compression.GZipStream]::new($fs, [System.IO.Compression.CompressionLevel]::Optimal, $true)
    try {
      $writer = [System.Formats.Tar.TarWriter]::new($gz, $false)
      try {
        $rootEntry = [System.Formats.Tar.PaxTarEntry]::new([System.Formats.Tar.TarEntryType]::Directory, "$Folder/")
        $rootEntry.Mode = $dirMode
        $rootEntry.ModificationTime = [DateTimeOffset]::UtcNow
        $writer.WriteEntry($rootEntry)
        $items = @(Get-ChildItem -LiteralPath $root -Recurse -Force | Sort-Object FullName)
        foreach ($item in $items) {
          $rel = ($item.FullName.Substring($root.Length + 1)) -replace '\\', '/'
          $name = "$Folder/$rel"
          if ($item.PSIsContainer) {
            $entry = [System.Formats.Tar.PaxTarEntry]::new([System.Formats.Tar.TarEntryType]::Directory, "$name/")
            $entry.Mode = $dirMode
            $entry.ModificationTime = $item.LastWriteTimeUtc
            $writer.WriteEntry($entry)
          }
          else {
            $entry = [System.Formats.Tar.PaxTarEntry]::new([System.Formats.Tar.TarEntryType]::RegularFile, $name)
            $entry.Mode = if (($rel -eq $ExecutableName) -or $rel.EndsWith('.sh')) { $dirMode } else { $fileMode }
            $entry.ModificationTime = $item.LastWriteTimeUtc
            $stream = [System.IO.File]::OpenRead($item.FullName)
            try {
              $entry.DataStream = $stream
              $writer.WriteEntry($entry)
            }
            finally {
              $stream.Dispose()
            }
          }
        }
      }
      finally {
        $writer.Dispose()
      }
    }
    finally {
      $gz.Dispose()
    }
  }
  finally {
    $fs.Dispose()
  }
}

function Test-TarGzEntry {
  param([string]$ArchivePath, [string]$EntryName)
  $rfs = [System.IO.File]::OpenRead($ArchivePath)
  try {
    $rgz = [System.IO.Compression.GZipStream]::new($rfs, [System.IO.Compression.CompressionMode]::Decompress)
    try {
      $reader = [System.Formats.Tar.TarReader]::new($rgz)
      try {
        while ($null -ne ($entry = $reader.GetNextEntry())) {
          if ($entry.Name -eq $EntryName) {
            return $true
          }
        }
        return $false
      }
      finally {
        $reader.Dispose()
      }
    }
    finally {
      $rgz.Dispose()
    }
  }
  finally {
    $rfs.Dispose()
  }
}

if (-not (Test-Path -LiteralPath $Dist -PathType Container)) {
  Fail "missing dist directory: $Dist"
}
$distDir = (Resolve-Path -LiteralPath $Dist).Path

$targets = @()
if ($Target) {
  $targets = @($Target)
} else {
  $targets = @(Get-ChildItem -LiteralPath $distDir -Directory |
    Where-Object { $_.Name -match '^(linux|windows)-' } |
    ForEach-Object { $_.Name })
}
if ($targets.Count -eq 0) {
  Fail "no linux-* or windows-* bundle directories under $distDir"
}

$stageDir = Join-Path $distDir ('.archive-stage-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $stageDir | Out-Null
try {
  foreach ($t in $targets) {
    $linuxTarget = $true
    if ($t -like 'linux-*') {
      $exe = 'chronicles-decree'
    } elseif ($t -like 'windows-*') {
      $linuxTarget = $false
      $exe = 'chronicles-decree.exe'
    } else {
      Fail "unsupported target '$t' (expected linux-<arch> or windows-<arch>)"
    }

    $bundle = Join-Path $distDir $t
    if (-not (Test-Path -LiteralPath $bundle -PathType Container)) {
      Fail "missing bundle directory: $bundle"
    }

    foreach ($rel in @($exe, 'VERSION', 'LICENSE', 'THIRD_PARTY_NOTICES.txt', 'defaults', 'themes/nuxtui', 'companion')) {
      $p = Join-Path $bundle $rel
      if (-not (Test-Path -LiteralPath $p)) {
        Fail "missing bundle input: $p"
      }
    }

    $versionPath = Join-Path $bundle 'VERSION'
    $versionText = (Get-Content -LiteralPath $versionPath -Raw) -replace "`r", ''
    $version = $versionText.Trim()
    if ($version -eq '') {
      Fail "VERSION is empty: $versionPath"
    }
    if ($version -match '\s') {
      Fail "VERSION must be a single line: $versionPath"
    }
    if ($version -match '[\\/:*?"<>|]') {
      Fail "VERSION contains unsupported characters: $version"
    }

    $folder = "chronicles-decree-$version-$t"
    $staged = Join-Path $stageDir $folder
    & node (Join-Path $PSScriptRoot '../scripts/bundle.mjs') copy $bundle $staged
    if ($LASTEXITCODE -ne 0) {
      Fail "could not copy the bundle: $bundle"
    }

    if ($linuxTarget) {
      $out = Join-Path $distDir "$folder.tar.gz"
      $tmp = Join-Path $distDir ".tmp-$folder.tar.gz"
      Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
      Write-TarGz -StageDir $stageDir -Folder $folder -OutFile $tmp -ExecutableName $exe
      $entry = "$folder/VERSION"
      if (-not (Test-TarGzEntry -ArchivePath $tmp -EntryName $entry)) {
        Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
        Fail "archive verification failed: $entry missing in $out"
      }
      Move-Item -LiteralPath $tmp -Destination $out -Force
      Write-Output "created $out"
    } else {
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $out = Join-Path $distDir "$folder.zip"
      $tmp = Join-Path $stageDir "$folder.zip"
      Compress-Archive -LiteralPath $staged -DestinationPath $tmp -CompressionLevel Optimal
      $entry = "$folder/VERSION"
      $zip = [System.IO.Compression.ZipFile]::OpenRead($tmp)
      try {
        $found = $zip.Entries | Where-Object { ($_.FullName -replace '\\', '/') -eq $entry }
        if (-not $found) {
          Fail "archive verification failed: $entry missing in $out"
        }
      } finally {
        $zip.Dispose()
      }
      Move-Item -LiteralPath $tmp -Destination $out -Force
      Write-Output "created $out"
    }
  }
} finally {
  Remove-Item -LiteralPath $stageDir -Recurse -Force -ErrorAction SilentlyContinue
}
