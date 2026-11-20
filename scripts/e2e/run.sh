#!/usr/bin/env bash
# Runs the optional browser smoke harness (landing/universe + optional reply).
#
# Requires a packaged server (scripts/build.sh) and Edge/Chrome. Set
# CHRONICLES_BROWSER to the browser executable if auto-detection fails.
#
# Usage:
#   scripts/e2e/run.sh
#   scripts/e2e/run.sh --require-browser --keep
#   scripts/e2e/run.sh --reply
set -euo pipefail

server_port="${SERVER_PORT:-18090}"
mock_port="${MOCK_PORT:-19000}"
debug_port="${DEBUG_PORT:-9226}"
require_browser=0
keep=0
reply=0
for arg in "$@"; do
  case "$arg" in
    --require-browser) require_browser=1 ;;
    --keep) keep=1 ;;
    --reply) reply=1 ;;
    -h|--help)
      echo "usage: scripts/e2e/run.sh [--require-browser] [--keep] [--reply]"
      exit 0
      ;;
    *)
      echo "unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
exe=""
for candidate in \
  "$repo/builds/$(go env GOOS 2>/dev/null || echo linux)-$(go env GOARCH 2>/dev/null || echo amd64)/chronicles-server" \
  "$repo/builds/linux-amd64/chronicles-server" \
  "$repo/builds/windows-amd64/chronicles-server.exe" \
  "$repo/builds/chronicles-server" \
  "$repo/builds/chronicles-server.exe"; do
  if [ -f "$candidate" ]; then
    exe="$candidate"
    break
  fi
done
if [ -z "$exe" ]; then
  echo "no packaged server found under builds/; run scripts/build.sh first" >&2
  exit 1
fi

node_bin="$(command -v node || true)"
if [ -z "$node_bin" ]; then
  echo "node not found" >&2
  exit 1
fi

browser="${CHRONICLES_BROWSER:-}"
if [ -z "$browser" ]; then
  for candidate in \
    microsoft-edge microsoft-edge-stable google-chrome google-chrome-stable chromium chromium-browser \
    "/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe" \
    "/c/Program Files/Microsoft/Edge/Application/msedge.exe" \
    "/c/Program Files/Google/Chrome/Application/chrome.exe"; do
    if command -v "$candidate" >/dev/null 2>&1; then
      browser="$(command -v "$candidate")"
      break
    fi
    if [ -x "$candidate" ]; then
      browser="$candidate"
      break
    fi
  done
fi
if [ -z "$browser" ]; then
  if [ "$require_browser" -eq 1 ]; then
    echo "no Edge/Chrome found; set CHRONICLES_BROWSER" >&2
    exit 1
  fi
  echo "e2e: no browser found, skipping"
  exit 0
fi

root="$(mktemp -d)"
data="$root/data"
templates="$root/templates"
profile="$root/browser"
mkdir -p "$data"
cp -R "$repo/templates" "$templates"

mock_pid=""
srv_pid=""
browser_pid=""
cleanup() {
  for pid in "$browser_pid" "$srv_pid" "$mock_pid"; do
    if [ -n "$pid" ]; then kill "$pid" >/dev/null 2>&1 || true; fi
  done
  if [ "$keep" -eq 1 ]; then
    echo "e2e: kept temp dir $root"
  else
    rm -rf "$root"
  fi
}
trap cleanup EXIT

MOCK_PORT="$mock_port" "$node_bin" "$repo/scripts/e2e/mock-provider.mjs" &
mock_pid=$!

"$exe" \
  -listen "127.0.0.1:$server_port" \
  -data "$data" \
  -universe-root "$templates/universe" \
  -character-root "$templates/character" \
  -defaults "$templates/defaults.json" &
srv_pid=$!

healthy=0
for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:$server_port/healthz" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 0.2
done
if [ "$healthy" -eq 0 ]; then
  echo "server did not become healthy" >&2
  exit 1
fi

"$browser" \
  --headless=new \
  --disable-gpu \
  --no-first-run \
  --remote-debugging-port="$debug_port" \
  --user-data-dir="$profile" \
  "http://127.0.0.1:$server_port/default/" &
browser_pid=$!
sleep 2

APP_PORT="$server_port" CDP_PORT="$debug_port" MOCK_PORT="$mock_port" \
  "$node_bin" "$repo/scripts/e2e/ui-smoke.mjs"
if [ "$reply" -eq 1 ]; then
  # The reply smoke predates the tail-in-scroller layout; it is opt-in until
  # it is rewritten (see docs/deferred.md D-085).
  APP_PORT="$server_port" CDP_PORT="$debug_port" MOCK_PORT="$mock_port" \
    "$node_bin" "$repo/scripts/e2e/ui-reply-smoke.mjs"
else
  echo "e2e: reply smoke skipped (pass --reply to run it)"
fi

echo "e2e: all smoke checks passed"
