#!/usr/bin/env bash
# Root build: primary UI (ui/nuxtui) build + server cross-build per target, dist/<os>-<arch>/ assembly.
# Intermediates are project-local: ui/nuxtui/dist/ (UI build) and server/build/<os>-<arch>/ (Go cross-build).
# Completed release bundles live in dist/ (all generated output is gitignored). No network access.
# Only the files of a bundle are replaced there; data beside them stays (bundle.mjs).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER_DIR="$ROOT/server"
UI_DIR="$ROOT/ui/nuxtui"
COMPANION_DIR="$ROOT/companion"
PACKAGING_DIR="$ROOT/packaging"
SERVER_BUILD_ROOT="$SERVER_DIR/build"
DIST_ROOT="$ROOT/dist"
TARGET=""
VERSION=""

usage() {
  echo "usage: build.sh [--target <os>-<arch>] [--version <v>]"
}

copy_contents() {
  local src="$1" dst="$2"
  mkdir -p "$dst"
  cp -R "$src/." "$dst/"
}

fail_missing() {
  echo "missing required input: $1" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --target)
      if [ $# -lt 2 ]; then echo "--target requires a value" >&2; exit 2; fi
      TARGET="$2"
      shift 2
      ;;
    --target=*)
      TARGET="${1#*=}"
      shift
      ;;
    --version)
      if [ $# -lt 2 ]; then echo "--version requires a value" >&2; exit 2; fi
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#*=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ -n "$TARGET" ] && ! [[ "$TARGET" =~ ^[a-z0-9]+-[a-z0-9]+$ ]]; then
  echo "invalid --target '$TARGET' (expected <os>-<arch>, e.g. linux-amd64)" >&2
  exit 2
fi
if [ -n "$TARGET" ]; then
  TARGETS=("$TARGET")
else
  TARGETS=("linux-amd64" "windows-amd64")
fi

# The root VERSION file is the only source of the version. A build of the commit
# tagged v<version> carries it as it is; every other build adds +<commit>.
if [ -z "$VERSION" ]; then
  [ -f "$ROOT/VERSION" ] || fail_missing "$ROOT/VERSION"
  VERSION="$(head -n 1 "$ROOT/VERSION" | tr -d '\r')"
  if ! [[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-(alpha|beta)\.[0-9]+)?$ ]]; then
    echo "invalid VERSION file '$VERSION' (expected e.g. 1.0.0-beta.1)" >&2
    exit 2
  fi
  if commit="$(git -C "$ROOT" rev-parse --short=8 HEAD 2>/dev/null)"; then
    if [ -n "$(git -C "$ROOT" status --porcelain --untracked-files=no 2>/dev/null)" ]; then
      VERSION="$VERSION+$commit.dirty"
    elif ! git -C "$ROOT" tag --points-at HEAD 2>/dev/null | grep -qxF -- "v$VERSION"; then
      VERSION="$VERSION+$commit"
    fi
  fi
fi
if [ -z "$VERSION" ] || [[ "$VERSION" =~ [[:space:][:cntrl:]] ]]; then
  echo "invalid version '$VERSION' (expected non-empty single token without whitespace or control characters)" >&2
  exit 2
fi

# Early required-input validation before any UI or server build.
[ -d "$ROOT/server/defaults" ] || fail_missing "$ROOT/server/defaults"
for req in \
  "$ROOT/server/go.mod" \
  "$ROOT/ui/nuxtui/package.json" \
  "$COMPANION_DIR/package.json" \
  "$COMPANION_DIR/package-lock.json" \
  "$COMPANION_DIR/build.mjs"; do
  [ -f "$req" ] || fail_missing "$req"
done

if ! command -v go >/dev/null 2>&1; then
  echo "go not found on PATH" >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "npm not found on PATH" >&2
  exit 1
fi

for CURRENT_TARGET in "${TARGETS[@]}"; do
  node "$ROOT/scripts/bundle.mjs" check "$DIST_ROOT/$CURRENT_TARGET"
done

# UI build is target-independent: one npm run build with an explicit root base.
build_ui() {
  local old_set=0 old="" old_excl_set=0 old_excl=""
  if [ "${UI_BASE+x}" = "x" ]; then old_set=1; old="$UI_BASE"; fi
  if [ "${MSYS2_ENV_CONV_EXCL+x}" = "x" ]; then old_excl_set=1; old_excl="$MSYS2_ENV_CONV_EXCL"; fi
  export UI_BASE="/"
  # Git Bash (MSYS2) rewrites the value of UI_BASE=/ to the Git install root; keep it literal.
  if [ -n "$old_excl" ]; then export MSYS2_ENV_CONV_EXCL="$old_excl:UI_BASE"; else export MSYS2_ENV_CONV_EXCL="UI_BASE"; fi
  local status=0
  echo "==> ui (npm run build, UI_BASE=/)"
  if ( cd "$UI_DIR" && npm run build ); then
    status=0
  else
    status=$?
  fi
  if [ "$old_set" = "1" ]; then export UI_BASE="$old"; else unset UI_BASE; fi
  if [ "$old_excl_set" = "1" ]; then export MSYS2_ENV_CONV_EXCL="$old_excl"; else unset MSYS2_ENV_CONV_EXCL; fi
  if [ "$status" -ne 0 ]; then
    echo "ui build failed (exit $status)" >&2
    exit "$status"
  fi
}
build_ui

UI_DIST="$UI_DIR/dist"
[ -f "$UI_DIST/index.html" ] || fail_missing "$UI_DIST/index.html"
if ! grep -Eq '(src|href)="/assets/' "$UI_DIST/index.html"; then
  echo "UI build base mismatch: $UI_DIST/index.html must reference /assets/ (check UI_BASE and MSYS path conversion)" >&2
  exit 1
fi

# The bundle ships the built sidecar; `-companion-setup` installs its packages.
echo "==> companion (npm ci, npm run build)"
( cd "$COMPANION_DIR" && npm ci --ignore-scripts --no-audit --no-fund && npm run build )

HOST_OS="$(go env GOHOSTOS)"
HOST_ARCH="$(go env GOHOSTARCH)"

for CURRENT_TARGET in "${TARGETS[@]}"; do
  GOOS_TARGET="${CURRENT_TARGET%%-*}"
  GOARCH_TARGET="${CURRENT_TARGET#*-}"
  TARGET_BUILD="$SERVER_BUILD_ROOT/$CURRENT_TARGET"
  TARGET_DIST="$TARGET_BUILD/bundle"
  EXE="chronicles-decree"
  if [ "$GOOS_TARGET" = "windows" ]; then EXE="chronicles-decree.exe"; fi
  BIN="$TARGET_BUILD/$EXE"

  rm -rf "$TARGET_DIST"
  mkdir -p "$TARGET_BUILD" "$TARGET_DIST"

  echo "==> build chronicles-decree ($VERSION, $CURRENT_TARGET)"
  ( cd "$SERVER_DIR" && CGO_ENABLED=0 GOOS="$GOOS_TARGET" GOARCH="$GOARCH_TARGET" \
    go build -ldflags "-X main.version=$VERSION" -o "$BIN" ./cmd/chronicles )

  if [ "$GOOS_TARGET" = "$HOST_OS" ] && [ "$GOARCH_TARGET" = "$HOST_ARCH" ]; then
    STATUS=0
    if ACTUAL="$("$BIN" -version)"; then STATUS=0; else STATUS=$?; fi
    ACTUAL="$(printf '%s' "$ACTUAL" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
    if [ "$STATUS" -ne 0 ] || [ "$ACTUAL" != "$VERSION" ]; then
      echo "version mismatch for $BIN (exit $STATUS): expected '$VERSION', actual '$ACTUAL'" >&2
      exit 1
    fi
  else
    ABOUT=""
    ABOUT_STATUS=0
    if ABOUT="$(go version -m "$BIN" 2>&1)"; then ABOUT_STATUS=0; else ABOUT_STATUS=$?; fi
    EXPECTED_QUOTE="-X main.version=$VERSION\""
    EXPECTED_SPACE="-X main.version=$VERSION "
    MATCHED=0
    if [ "$ABOUT_STATUS" -eq 0 ]; then
      while IFS= read -r line; do
        [[ "$line" == *"-ldflags="* ]] || continue
        if [[ "$line" == *"$EXPECTED_QUOTE"* || "$line" == *"$EXPECTED_SPACE"* ]]; then
          MATCHED=1
          break
        fi
      done <<< "$ABOUT"
    fi
    if [ "$MATCHED" -ne 1 ]; then
      echo "version mismatch for $BIN: expected ldflags containing '-X main.version=$VERSION\"', binary about:" >&2
      echo "$ABOUT" >&2
      exit 1
    fi
  fi

  echo "==> assemble $CURRENT_TARGET"
  cp "$BIN" "$TARGET_DIST/$EXE"
  printf '%s\n' "$VERSION" > "$TARGET_DIST/VERSION"
  cp "$ROOT/LICENSE" "$TARGET_DIST/"
  node "$ROOT/scripts/notices.mjs" --target "$CURRENT_TARGET" --out "$TARGET_DIST/THIRD_PARTY_NOTICES.txt"
  copy_contents "$SERVER_DIR/defaults" "$TARGET_DIST/defaults"
  find "$TARGET_DIST/defaults" -name AGENTS.md -type f -delete
  if [ -n "$(find "$TARGET_DIST/defaults" -name AGENTS.md -type f -print -quit)" ]; then
    echo "bundle defaults must not ship AGENTS.md: $TARGET_DIST/defaults" >&2
    exit 1
  fi
  copy_contents "$UI_DIST" "$TARGET_DIST/themes/nuxtui"
  mkdir -p "$TARGET_DIST/companion/dist"
  for name in package.json package-lock.json dist/compressor_server.mjs; do
    cp "$COMPANION_DIR/$name" "$TARGET_DIST/companion/$name"
  done
  OVERLAY_DIR="$PACKAGING_DIR/$GOOS_TARGET"
  if [ -d "$OVERLAY_DIR" ]; then
    copy_contents "$OVERLAY_DIR" "$TARGET_DIST"
  fi
  if [ "$GOOS_TARGET" = "darwin" ]; then
    cp "$PACKAGING_DIR/linux/install_companion.sh" "$TARGET_DIST/"
  fi
  # Ensure bundle executables keep their exec bits regardless of checkout/builder umask.
  chmod 0755 "$TARGET_DIST/$EXE"
  [ -f "$TARGET_DIST/install.sh" ] && chmod 0755 "$TARGET_DIST/install.sh"
  [ -f "$TARGET_DIST/install_companion.sh" ] && chmod 0755 "$TARGET_DIST/install_companion.sh"
  node "$ROOT/scripts/bundle.mjs" place "$TARGET_DIST" "$DIST_ROOT/$CURRENT_TARGET"
  echo "built $DIST_ROOT/$CURRENT_TARGET"
done
