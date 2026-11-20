#!/usr/bin/env bash
# Builds the server binary and packages a runtime folder.
#
# Usage:
#   scripts/build.sh                          # host target
#   scripts/build.sh --target linux-amd64     # native or cross Linux package
#   scripts/build.sh --target linux-amd64 --tar
#   scripts/build.sh --target linux-amd64 --clean
#   scripts/build.sh --version 1.2.3 --debug
#
# Every target packages into builds/<target>/ (including the Windows host).
# --clean removes the target package (and the built webui/default) first so
# deleted files cannot linger.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
builds="$repo/builds"
target=""
version=""
make_tar=0
debug=0
skip_tests=0
skip_webui=0
clean=0

usage() {
  cat <<'EOF'
usage: scripts/build.sh [options]

  --target <os-arch>   linux-amd64 | linux-arm64 | windows-amd64 | darwin-arm64
                       (default: host)
  --version <string>   build version (default: git describe --tags --always --dirty)
  --tar                write builds/chronicles-decree-<target>.tar.gz
  --clean              remove the target package and built webui/default first
  --debug              keep symbols (skip -s -w)
  --skip-tests         skip go test
  --skip-webui         reuse the existing webui/default build
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --target)
      target="${2:-}"
      shift 2
      ;;
    --version)
      version="${2:-}"
      shift 2
      ;;
    --tar) make_tar=1; shift ;;
    --clean) clean=1; shift ;;
    --debug) debug=1; shift ;;
    --skip-tests) skip_tests=1; shift ;;
    --skip-webui) skip_webui=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *)
      echo "unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

host_os=linux
case "$(uname -s)" in
  Linux) host_os=linux ;;
  Darwin) host_os=darwin ;;
  MINGW*|MSYS*|CYGWIN*) host_os=windows ;;
esac
host_arch=amd64
case "$(uname -m)" in
  x86_64|amd64) host_arch=amd64 ;;
  aarch64|arm64) host_arch=arm64 ;;
  armv7l) host_arch=arm ;;
esac
host="$host_os-$host_arch"
[ -n "$target" ] || target="$host"

goos="${target%%-*}"
goarch="${target#*-}"
case "$goos" in
  linux|windows|darwin) ;;
  *)
    echo "unsupported target os: $goos" >&2
    exit 2
    ;;
esac
case "$goarch" in
  amd64|arm64|arm) ;;
  *)
    echo "unsupported target arch: $goarch" >&2
    exit 2
    ;;
esac

out="$builds/$target"
bin="chronicles-server"
dbtool="chronicles-dbtool"
if [ "$goos" = "windows" ]; then
  bin="$bin.exe"
  dbtool="$dbtool.exe"
fi

if [ -z "$version" ]; then
  version="$(git -C "$repo" describe --tags --always --dirty 2>/dev/null || echo dev)"
fi

if [ "$skip_webui" -eq 1 ] && [ ! -d "$repo/webui/default" ]; then
  echo "webui/default is missing; rerun without --skip-webui" >&2
  exit 1
fi

if [ "$clean" -eq 1 ]; then
  echo "==> clean $out"
  rm -rf "$out"
  rm -f "$builds/chronicles-decree-$target.tar.gz"
  if [ "$skip_webui" -eq 0 ]; then
    # Force a fresh UI build so deleted assets cannot linger.
    rm -rf "$repo/webui/default"
  fi
fi

mkdir -p "$out"

echo "==> go build ($target, $version)"
ldflags="-X main.buildVersion=$version"
if [ "$debug" -eq 0 ]; then
  ldflags="-s -w $ldflags"
fi
(
  cd "$repo/server"
  env CGO_ENABLED=0 GOOS="$goos" GOARCH="$goarch" \
    go build -trimpath -buildvcs=false -ldflags "$ldflags" -o "$out/$bin" ./src
  env CGO_ENABLED=0 GOOS="$goos" GOARCH="$goarch" \
    go build -trimpath -buildvcs=false -ldflags "$ldflags" -o "$out/$dbtool" ./cmd/dbtool
)

if [ "$skip_tests" -eq 0 ]; then
  if [ "$target" != "$host" ]; then
    echo "==> go test skipped (cross target $target)"
  else
    echo "==> go test"
    (cd "$repo/server" && go test ./...)
  fi
fi

if [ "$skip_webui" -eq 0 ]; then
  echo "==> webui build"
  (cd "$repo/webui" && npm run build)
fi

echo "==> package ($out)"
if [ ! -f "$repo/companion/compressor_server.py" ]; then
  echo "companion/compressor_server.py is missing; cannot package autolaunch" >&2
  exit 1
fi
rm -rf "$out/defaults" "$out/templates" "$out/webui" "$out/packaging" "$out/companion"
# The retired flat layout must not shadow the target package.
if [ "$out" != "$builds" ]; then
  rm -rf "$builds/defaults" "$builds/templates" "$builds/webui"
fi
cp -R "$repo/defaults" "$out/defaults"
mkdir -p "$out/webui"
cp "$repo/webui/index.html" "$out/webui/index.html"
cp -R "$repo/webui/default" "$out/webui/default"
mkdir -p "$out/companion"
cp "$repo/companion/compressor_server.py" "$repo/companion/requirements.txt" \
  "$repo/companion/README.md" "$repo/companion/setup-windows.ps1" "$repo/companion/setup.sh" "$out/companion/"
chmod +x "$out/companion/setup.sh"
printf '%s\n' "$version" > "$out/VERSION"
if [ "$goos" = "linux" ]; then
  cp -R "$repo/packaging" "$out/packaging"
  chmod +x "$out/packaging/install.sh" "$out/packaging/uninstall.sh"
fi

if [ "$make_tar" -eq 1 ]; then
  tar -C "$builds" -czf "$builds/chronicles-decree-$target.tar.gz" "$target"
  echo "packaged $builds/chronicles-decree-$target.tar.gz"
fi

echo "built $out/$bin ($version)"
