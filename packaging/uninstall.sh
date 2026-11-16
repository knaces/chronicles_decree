#!/usr/bin/env bash
# Removes the Chronicles Decree systemd service and install root.
#
#   sudo bash packaging/uninstall.sh            # keep the data directory
#   sudo bash packaging/uninstall.sh --purge    # also delete data + service user
set -euo pipefail

prefix=/opt/chronicles-decree
data=/var/lib/chronicles-decree
user=chronicles
purge=0

while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) prefix="${2:-}"; shift 2 ;;
    --data) data="${2:-}"; shift 2 ;;
    --user) user="${2:-}"; shift 2 ;;
    --purge) purge=1; shift ;;
    -h|--help)
      sed -n '2,10p' "${BASH_SOURCE[0]}"
      exit 0
      ;;
    *)
      echo "unknown option: $1" >&2
      exit 2
      ;;
  esac
done

[ "$(id -u)" -eq 0 ] || { echo "uninstall: run as root" >&2; exit 1; }

if command -v systemctl >/dev/null 2>&1; then
  systemctl disable --now chronicles-decree >/dev/null 2>&1 || true
  rm -f /etc/systemd/system/chronicles-decree.service
  systemctl daemon-reload
fi

rm -rf "$prefix"
echo "removed $prefix"

if [ "$purge" -eq 1 ]; then
  rm -rf "$data"
  rm -f /etc/chronicles-decree.env
  if id -u "$user" >/dev/null 2>&1; then
    userdel "$user" 2>/dev/null || true
  fi
  echo "removed $data, /etc/chronicles-decree.env, and user $user"
else
  echo "kept data at $data (rerun with --purge to delete it)"
fi
