#!/usr/bin/env bash
# Wraps dist/<os>-<arch>/ release bundles into archives under dist/:
#   linux-*   -> dist/chronicles-decree-<version>-<target>.tar.gz
#   windows-* -> dist/chronicles-decree-<version>-<target>.zip
# Each archive contains one top-level folder chronicles-decree-<version>-<target>/
# with the bundle's own files; data beside them stays out (scripts/bundle.mjs).
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dist_dir="$script_dir/../dist"
targets=()

fail() {
  echo "archive.sh: $*" >&2
  exit 1
}

usage() {
  cat <<'EOF'
usage: packaging/archive.sh [--dist DIR] [--target <os>-<arch>]...
  --dist DIR            dist directory (default: <repo>/dist)
  --target <os>-<arch>  bundle to archive (repeatable; default: every
                        linux-*/windows-* directory under dist)
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dist) [ $# -ge 2 ] || fail "--dist requires a value"; dist_dir="$2"; shift 2 ;;
    --dist=*) dist_dir="${1#*=}"; shift ;;
    --target) [ $# -ge 2 ] || fail "--target requires a value"; targets+=("$2"); shift 2 ;;
    --target=*) targets+=("${1#*=}"); shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "archive.sh: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

[ -d "$dist_dir" ] || fail "missing dist directory: $dist_dir"
dist_dir="$(cd "$dist_dir" && pwd)"

if [ ${#targets[@]} -eq 0 ]; then
  shopt -s nullglob
  for entry in "$dist_dir"/*/; do
    name="${entry%/}"
    name="${name##*/}"
    case "$name" in
      linux-*|windows-*) targets+=("$name") ;;
    esac
  done
  shopt -u nullglob
fi
[ ${#targets[@]} -gt 0 ] || fail "no linux-* or windows-* bundle directories under $dist_dir"

stage_dir="$(mktemp -d "$dist_dir/.archive-stage.XXXXXX")"
trap 'rm -rf "$stage_dir"' EXIT

for target in "${targets[@]}"; do
  case "$target" in
    linux-*) exe="chronicles-decree" ;;
    windows-*) exe="chronicles-decree.exe" ;;
    *) fail "unsupported target '$target' (expected linux-<arch> or windows-<arch>)" ;;
  esac
  bundle="$dist_dir/$target"
  [ -d "$bundle" ] || fail "missing bundle directory: $bundle"
  for rel in "$exe" VERSION LICENSE THIRD_PARTY_NOTICES.txt defaults themes/nuxtui companion; do
    [ -e "$bundle/$rel" ] || fail "missing bundle input: $bundle/$rel"
  done

  version="$(head -n 1 "$bundle/VERSION" | tr -d '\r')"
  [ -n "$version" ] || fail "VERSION is empty: $bundle/VERSION"
  version_extra="$(tail -n +2 "$bundle/VERSION" | tr -d '\r\n[:space:]')"
  [ -z "$version_extra" ] || fail "VERSION must be a single line: $bundle/VERSION"
  case "$version" in *[[:space:]/\\]*) fail "VERSION contains unsupported characters: $version" ;; esac

  folder="chronicles-decree-$version-$target"
  staged="$stage_dir/$folder"
  rm -rf "$staged"
  node "$script_dir/../scripts/bundle.mjs" copy "$bundle" "$staged"
  # Normalize executable modes so archives from checkouts without git exec bits stay runnable.
  chmod 0755 "$staged/$exe"
  [ -f "$staged/install.sh" ] && chmod 0755 "$staged/install.sh"
  [ -f "$staged/install_companion.sh" ] && chmod 0755 "$staged/install_companion.sh"

  case "$target" in
    linux-*)
      out="$dist_dir/$folder.tar.gz"
      tmp="$dist_dir/.tmp-$folder.tar.gz"
      rm -f "$tmp"
      tar -czf "$tmp" -C "$stage_dir" "$folder"
      # List into a variable: grep -q on a pipe stops the lister early, which pipefail reports as a failure.
      listing="$(tar -tzf "$tmp")"
      if ! grep -qxF -- "$folder/VERSION" <<<"$listing"; then
        rm -f "$tmp"
        fail "archive verification failed: $folder/VERSION missing in $out"
      fi
      mv -f "$tmp" "$out"
      echo "created $out"
      ;;
    windows-*)
      command -v zip >/dev/null 2>&1 || fail "zip is required to package $target (install zip or use packaging/archive.ps1)"
      out="$dist_dir/$folder.zip"
      tmp="$dist_dir/.tmp-$folder.zip"
      rm -f "$tmp"
      ( cd "$stage_dir" && zip -qr "$tmp" "$folder" )
      if command -v unzip >/dev/null 2>&1; then
        listing="$(unzip -Z1 "$tmp")"
        if ! grep -qxF -- "$folder/VERSION" <<<"$listing"; then
          rm -f "$tmp"
          fail "archive verification failed: $folder/VERSION missing in $out"
        fi
      fi
      mv -f "$tmp" "$out"
      echo "created $out"
      ;;
  esac
done
