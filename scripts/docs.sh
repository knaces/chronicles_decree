#!/usr/bin/env bash
# Regenerates docs/generated or verifies it is current.
#
# Usage:
#   scripts/docs.sh
#   scripts/docs.sh --check
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
check=0
for arg in "$@"; do
  case "$arg" in
    --check) check=1 ;;
    -h|--help)
      echo "usage: scripts/docs.sh [--check]"
      exit 0
      ;;
    *)
      echo "unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

args=(run ./cmd/docsgen -root ..)
if [ "$check" -eq 1 ]; then
  args+=(-check)
fi

cd "$repo/server"
go "${args[@]}"
