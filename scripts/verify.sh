#!/usr/bin/env bash
# Root verification: call project verify scripts (server, then every UI project
# that exposes one) without duplicating their internal steps.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

server_verify="$ROOT/server/scripts/verify.sh"
if [ ! -f "$server_verify" ]; then
  echo "missing server verify script: $server_verify" >&2
  exit 1
fi
echo "==> server verify"
if ! bash "$server_verify"; then
  echo "server verify failed" >&2
  exit 1
fi

for dir in "$ROOT"/ui/*/; do
  [ -d "$dir" ] || continue
  name="$(basename "$dir")"
  if [ -f "$dir/scripts/verify.sh" ]; then
    echo "==> ui/$name verify"
    if ! bash "$dir/scripts/verify.sh"; then
      echo "ui/$name verify failed" >&2
      exit 1
    fi
  elif [ -f "$dir/scripts/verify.ps1" ]; then
    if command -v pwsh >/dev/null 2>&1; then
      echo "==> ui/$name verify"
      if ! pwsh -NoProfile -File "$dir/scripts/verify.ps1"; then
        echo "ui/$name verify failed" >&2
        exit 1
      fi
    elif command -v powershell >/dev/null 2>&1; then
      echo "==> ui/$name verify"
      if ! powershell -NoProfile -ExecutionPolicy Bypass -File "$dir/scripts/verify.ps1"; then
        echo "ui/$name verify failed" >&2
        exit 1
      fi
    else
      echo "==> ui/$name verify skipped (scripts/verify.ps1 present, no PowerShell on PATH)"
    fi
  fi
done

echo "==> bundle test"
node --test "$ROOT/scripts/bundle.test.mjs"

echo "verify: ok"
