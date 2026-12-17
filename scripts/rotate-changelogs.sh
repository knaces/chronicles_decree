#!/usr/bin/env bash
# Rotates docs/changelog/ by date group: keeps the newest N date groups (default 5)
# and moves older groups to docs/archive/changelog/. One date group is the daily
# index YYYY-MM-DD.md plus any same-day deep-dive files YYYY-MM-DD-<reference>.md;
# same-day files always stay together. Non-dated files (e.g. AGENTS.md) stay put.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEEP=5

usage() {
  echo "usage: rotate-changelogs.sh [--keep N] [--root DIR]"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --keep)
      if [ $# -lt 2 ]; then echo "--keep requires a value" >&2; exit 2; fi
      KEEP="$2"
      shift 2
      ;;
    --keep=*)
      KEEP="${1#*=}"
      shift
      ;;
    --root)
      if [ $# -lt 2 ]; then echo "--root requires a value" >&2; exit 2; fi
      ROOT="$2"
      shift 2
      ;;
    --root=*)
      ROOT="${1#*=}"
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

if ! [[ "$KEEP" =~ ^[0-9]+$ ]] || [ "$KEEP" -lt 1 ]; then
  echo "invalid --keep '$KEEP' (must be >= 1)" >&2
  exit 2
fi

SRC="$ROOT/docs/changelog"
DST="$ROOT/docs/archive/changelog"
if [ ! -d "$SRC" ]; then
  echo "rotate-changelogs: changelog directory not found: $SRC"
  exit 0
fi

declare -A groups=()
for path in "$SRC"/*.md; do
  [ -f "$path" ] || continue
  name="$(basename "$path")"
  if [[ "$name" =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2})(-.+)?\.md$ ]]; then
    date="${BASH_REMATCH[1]}"
    if [ -z "${groups[$date]+x}" ]; then
      groups["$date"]="$path"
    else
      groups["$date"]+=$'\n'"$path"
    fi
  fi
done

if [ "${#groups[@]}" -eq 0 ]; then
  echo "rotate-changelogs: nothing to rotate"
  exit 0
fi

mapfile -t dates < <(printf '%s\n' "${!groups[@]}" | sort -r)
if [ "${#dates[@]}" -le "$KEEP" ]; then
  echo "rotate-changelogs: ${#dates[@]} date group(s), nothing to archive (keep $KEEP)"
  exit 0
fi

mkdir -p "$DST"
moved=0
stale=0
for date in "${dates[@]:$KEEP}"; do
  stale=$((stale + 1))
  while IFS= read -r path; do
    [ -n "$path" ] || continue
    name="$(basename "$path")"
    mv -f "$path" "$DST/$name"
    echo "rotate-changelogs: moved $name -> docs/archive/changelog/"
    moved=$((moved + 1))
  done <<< "${groups[$date]}"
done
echo "rotate-changelogs: kept $KEEP date group(s), archived $stale group(s)/$moved file(s)"
