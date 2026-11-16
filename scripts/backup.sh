#!/usr/bin/env bash
# Backs up the system DB, every profile space, and the shared folder.
#
# Usage:
#   scripts/backup.sh [data-dir] [out-dir]
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
data="${1:-data}"
out="${2:-$repo/backups/$(date +%Y%m%d-%H%M%S)}"
case "$data" in /*|[A-Za-z]:/*) ;; *) data="$repo/$data" ;; esac
case "$out" in /*|[A-Za-z]:/*) ;; *) out="$repo/$out" ;; esac

cd "$repo/server"
go run ./cmd/dbtool -data "$data" -out "$out"
