#!/usr/bin/env bash
# Root docs generation: run the server docsgen against the repo root.
# Generate by default; pass -check/--check to fail on drift.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER_DIR="$ROOT/server"
CHECK=0

for arg in "$@"; do
  case "$arg" in
    -check|--check|check)
      CHECK=1
      ;;
    -h|--help)
      echo "usage: docs.sh [-check|--check]"
      exit 0
      ;;
    *)
      echo "unknown argument: $arg" >&2
      exit 2
      ;;
  esac
done

if ! compgen -G "$SERVER_DIR/cmd/docsgen/*.go" >/dev/null; then
  echo "docsgen not found: $SERVER_DIR/cmd/docsgen has no Go files" >&2
  exit 1
fi

args=(run ./cmd/docsgen -root ..)
if [ "$CHECK" -eq 1 ]; then
  args+=(-check)
  echo "==> docsgen (check)"
else
  echo "==> docsgen"
fi

cd "$SERVER_DIR"
go "${args[@]}"
