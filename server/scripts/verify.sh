#!/usr/bin/env bash
# Server verification: gofmt check, vet, build, test, docsgen check.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$SERVER_DIR"

if ! command -v go >/dev/null 2>&1 && [ -d /usr/local/go/bin ]; then
  export PATH="$PATH:/usr/local/go/bin"
fi

echo "==> gofmt check"
# Tracked Go files plus untracked non-ignored ones so fresh work is checked.
listed="$(git ls-files --cached --others --exclude-standard -- '*.go')"
go_files=()
while IFS= read -r f; do
  if [ -n "$f" ] && [ -f "$f" ]; then go_files+=("$f"); fi
done <<< "$listed"
if [ "${#go_files[@]}" -gt 0 ]; then
  unformatted="$(gofmt -l "${go_files[@]}")"
  if [ -n "$unformatted" ]; then
    echo "gofmt required for:" >&2
    printf '%s\n' "$unformatted" | sed 's/^/  /' >&2
    exit 1
  fi
fi

run_step() {
  local label="$1"
  shift
  echo "==> $label"
  "$@"
}

run_step "go vet ./..." go vet ./...
run_step "go build ./..." go build ./...
run_step "go test ./..." go test ./...

if compgen -G "cmd/docsgen/*.go" >/dev/null; then
  run_step "docsgen check" go run ./cmd/docsgen -root .. -check
else
  echo "==> docsgen check skipped (cmd/docsgen has no Go files)"
fi

echo "server verify: ok"
