#!/usr/bin/env bash
# Runs the local quality gate: formatting, vet, tests, lint, docs, webui.
#
# Usage:
#   scripts/check.sh
#   scripts/check.sh --skip-webui --skip-lint
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
skip_webui=0
skip_lint=0
for arg in "$@"; do
  case "$arg" in
    --skip-webui) skip_webui=1 ;;
    --skip-lint) skip_lint=1 ;;
    -h|--help)
      echo "usage: scripts/check.sh [--skip-webui] [--skip-lint]"
      exit 0
      ;;
    *)
      echo "unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

cd "$repo/server"

echo "==> gofmt"
unformatted="$(gofmt -l src cmd)"
if [ -n "$unformatted" ]; then
  echo "$unformatted"
  echo "gofmt found unformatted files" >&2
  exit 1
fi

echo "==> go vet"
go vet ./...

echo "==> go test"
go test ./...

if [ "$skip_lint" -eq 0 ]; then
  if command -v golangci-lint >/dev/null 2>&1; then
    echo "==> golangci-lint"
    golangci-lint run ./...
  else
    echo "==> golangci-lint (not installed, skipped)"
  fi
fi

echo "==> docs check"
go run ./cmd/docsgen -root .. -check

if [ "$skip_webui" -eq 0 ]; then
  cd "$repo/webui"
  echo "==> webui tests"
  npm test
  echo "==> webui build"
  npm run build
fi

echo "all checks passed"
