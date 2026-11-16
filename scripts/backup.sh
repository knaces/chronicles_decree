#!/usr/bin/env bash
# Backs up the system DB, every profile space, and the shared folder.
#
# Usage:
#   scripts/backup.sh [data-dir] [out-dir]
#
# Prefers a packaged chronicles-dbtool (CHRONICLES_DBTOOL, PATH, or builds/)
# and falls back to `go run` for a source checkout.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
data="${1:-data}"
out="${2:-$repo/backups/$(date +%Y%m%d-%H%M%S)}"
case "$data" in /*|[A-Za-z]:/*) ;; *) data="$repo/$data" ;; esac
case "$out" in /*|[A-Za-z]:/*) ;; *) out="$repo/$out" ;; esac

dbtool="${CHRONICLES_DBTOOL:-}"
if [ -z "$dbtool" ]; then
  for candidate in \
    "$repo/builds/chronicles-dbtool" \
    "$repo/builds/linux-amd64/chronicles-dbtool" \
    "$repo/builds/linux-arm64/chronicles-dbtool"; do
    if [ -x "$candidate" ]; then
      dbtool="$candidate"
      break
    fi
  done
fi
if [ -z "$dbtool" ] && command -v chronicles-dbtool >/dev/null 2>&1; then
  dbtool="$(command -v chronicles-dbtool)"
fi

if [ -n "$dbtool" ] && [ -x "$dbtool" ]; then
  "$dbtool" -data "$data" -out "$out"
else
  (cd "$repo/server" && go run ./cmd/dbtool -data "$data" -out "$out")
fi
