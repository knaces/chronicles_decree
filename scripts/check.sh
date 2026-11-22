#!/usr/bin/env bash
# Runs the local quality gate: formatting, vet, tests, coverage floors, lint,
# docs, webui.
#
# Usage:
#   scripts/check.sh
#   scripts/check.sh --skip-webui --skip-lint
#   scripts/check.sh --skip-coverage
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
skip_webui=0
skip_lint=0
skip_coverage=0
for arg in "$@"; do
  case "$arg" in
    --skip-webui) skip_webui=1 ;;
    --skip-lint) skip_lint=1 ;;
    --skip-coverage) skip_coverage=1 ;;
    -h|--help)
      echo "usage: scripts/check.sh [--skip-webui] [--skip-lint] [--skip-coverage]"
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

if [ "$skip_coverage" -eq 1 ]; then
  echo "==> go test"
  go test ./...
else
  echo "==> go test"
  go test -coverprofile=coverage.out ./...
  echo "==> coverage floors"
  go run ./cmd/covercheck -profile coverage.out
fi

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
  if [ "$skip_coverage" -eq 1 ]; then
    npm test
  else
    npm run test:coverage
  fi
  echo "==> webui unused symbols"
  npm run lint:unused
  echo "==> webui build"
  npm run build
fi

echo "all checks passed"
