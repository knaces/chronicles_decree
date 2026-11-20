#!/usr/bin/env bash
# Creates or repairs the compression companion's Python environment (Linux/macOS).
#
# The companion needs Python 3.10-3.12 with llmlingua/torch. This script picks
# a compatible interpreter, builds an isolated venv next to the companion,
# installs requirements, and verifies the import.
#
# Usage:
#   companion/setup.sh              # create/repair .venv next to the script
#   companion/setup.sh --check      # diagnose only (exit 1 when not ready)
#   companion/setup.sh --force      # recreate the venv
#   companion/setup.sh --cuda       # CUDA torch wheels
#   companion/setup.sh --venv DIR   # custom venv location
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
requirements="$script_dir/requirements.txt"
venv="${VENV_DIR:-$script_dir/.venv}"
check=0
force=0
cuda=0

while [ $# -gt 0 ]; do
  case "$1" in
    --check) check=1 ;;
    --force) force=1 ;;
    --cuda) cuda=1 ;;
    --venv)
      venv="${2:-}"
      [ -n "$venv" ] || { echo "--venv needs a directory" >&2; exit 2; }
      shift
      ;;
    -h|--help)
      sed -n '2,14p' "${BASH_SOURCE[0]}"
      exit 0
      ;;
    *)
      echo "unknown option: $1" >&2
      exit 2
      ;;
  esac
  shift
done

venv_python="$venv/bin/python"

version_of() {
  "$1" -c 'import sys;print("%d.%d" % sys.version_info[:2])' 2>/dev/null || true
}

supported() {
  case "$1" in
    3.10|3.11|3.12) return 0 ;;
    *) return 1 ;;
  esac
}

# Candidate interpreters, best first.
candidates=()
for name in python3.12 python3.11 python3.10 python3; do
  if command -v "$name" >/dev/null 2>&1; then
    candidates+=("$(command -v "$name")")
  fi
done

if [ ${#candidates[@]} -eq 0 ]; then
  echo "no python3 found; install Python 3.10-3.12" >&2
  exit 1
fi

chosen=""
for candidate in "${candidates[@]}"; do
  version="$(version_of "$candidate")"
  ready=0
  "$candidate" -c 'import llmlingua' >/dev/null 2>&1 && ready=1
  if [ "$check" -eq 1 ]; then
    printf '%-40s %-6s llmlingua=%s\n' "$candidate" "${version:-?}" "$ready"
  fi
  if [ "$ready" -eq 1 ] && [ -z "$chosen" ]; then
    chosen="$candidate"
  fi
  if [ -z "$chosen" ] && supported "${version:-}" ; then
    chosen="$candidate"
  fi
done

if [ "$check" -eq 1 ]; then
  if [ -x "$venv_python" ]; then
    echo "venv: $venv_python ($(version_of "$venv_python"))"
    if "$venv_python" -c 'import llmlingua' >/dev/null 2>&1; then
      echo "companion environment is ready"
      exit 0
    fi
    echo "venv cannot import llmlingua; run companion/setup.sh (add --force to recreate)" >&2
  else
    echo "no venv at $venv; run companion/setup.sh" >&2
  fi
  exit 1
fi

if [ -x "$venv_python" ] && "$venv_python" -c 'import llmlingua' >/dev/null 2>&1 && [ "$force" -eq 0 ]; then
  echo "venv already imports llmlingua; nothing to do (use --force to recreate)"
  exit 0
fi

if [ -z "$chosen" ] || ! supported "$(version_of "$chosen")"; then
  if "$chosen" -c 'import llmlingua' >/dev/null 2>&1; then
    : # a newer Python that already has working wheels is fine
  else
    echo "no compatible Python 3.10-3.12 found (got: ${chosen:-none})" >&2
    echo "install one, e.g. sudo apt install python3.12 python3.12-venv" >&2
    exit 1
  fi
fi

echo "==> using $chosen ($(version_of "$chosen"))"
rm -rf "$venv"
"$chosen" -m venv "$venv"
"$venv_python" -m pip install --disable-pip-version-check --upgrade pip setuptools wheel

torch_index="https://download.pytorch.org/whl/cpu"
if [ "$cuda" -eq 1 ]; then
  torch_index="https://download.pytorch.org/whl/cu121"
fi
echo "==> installing requirements (torch index: $torch_index)"
"$venv_python" -m pip install --disable-pip-version-check --extra-index-url "$torch_index" -r "$requirements"

echo "==> verifying imports"
"$venv_python" - <<'PY'
import sys
import torch
import llmlingua  # noqa: F401
print("python", sys.version.split()[0])
print("torch", torch.__version__)
print("llmlingua ok")
PY

echo
echo "Companion environment is ready: $venv_python"
echo "Leave app.companion.python empty (the server prefers companion/.venv), or set it"
echo "to that path, then restart chronicles-server. Its log should show 'companion: ready'."
