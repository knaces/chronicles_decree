#!/usr/bin/env bash
# Builds the server binary and packages the runtime folder in builds/.
#
# Usage:
#   scripts/build.sh                # build + tests + webui + package
#   scripts/build.sh --skip-tests   # skip go test
#   scripts/build.sh --skip-webui   # reuse the existing webui/default build
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
builds="$repo/builds"
skip_tests=0
skip_webui=0

for arg in "$@"; do
  case "$arg" in
    --skip-tests) skip_tests=1 ;;
    --skip-webui) skip_webui=1 ;;
    -h|--help)
      echo "usage: scripts/build.sh [--skip-tests] [--skip-webui]"
      exit 0
      ;;
    *)
      echo "unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

bin="chronicles-server"
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) bin="chronicles-server.exe" ;;
esac

mkdir -p "$builds"

echo "==> go build"
(cd "$repo/server" && go build -trimpath -o "$builds/$bin" ./src)

if [ "$skip_tests" -eq 0 ]; then
  echo "==> go test"
  (cd "$repo/server" && go test ./...)
fi

if [ "$skip_webui" -eq 0 ]; then
  echo "==> webui build"
  (cd "$repo/webui" && npm run build)
fi

echo "==> package"
rm -f "$builds"/*.exe~ "$builds"/*~
rm -rf "$builds/templates" "$builds/webui"
cp -R "$repo/templates" "$builds/templates"
mkdir -p "$builds/webui"
cp "$repo/webui/index.html" "$builds/webui/index.html"
cp -R "$repo/webui/default" "$builds/webui/default"

echo "built $builds/$bin"
