#!/usr/bin/env bash
# Installs the packaged Chronicles Decree build as a systemd service.
#
# Run from the extracted package directory:
#   sudo bash packaging/install.sh
#   sudo bash packaging/install.sh --listen 127.0.0.1:8080
#
# Options:
#   --prefix DIR   install root (default /opt/chronicles-decree)
#   --data DIR     data directory (default /var/lib/chronicles-decree)
#   --user NAME    service account (default chronicles)
#   --listen ADDR  HTTP listen address (default 0.0.0.0:8080)
#   --no-start     install and enable, but do not start now
set -euo pipefail

pkg="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
prefix=/opt/chronicles-decree
data=/var/lib/chronicles-decree
user=chronicles
listen=0.0.0.0:8080
start=1

while [ $# -gt 0 ]; do
  case "$1" in
    --prefix) prefix="${2:-}"; shift 2 ;;
    --data) data="${2:-}"; shift 2 ;;
    --user) user="${2:-}"; shift 2 ;;
    --listen) listen="${2:-}"; shift 2 ;;
    --no-start) start=0; shift ;;
    -h|--help)
      sed -n '2,20p' "${BASH_SOURCE[0]}"
      exit 0
      ;;
    *)
      echo "unknown option: $1" >&2
      exit 2
      ;;
  esac
done

die() { echo "install: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root (sudo bash packaging/install.sh)"
command -v systemctl >/dev/null 2>&1 || die "systemd is required"
[ -x "$pkg/chronicles-server" ] || die "chronicles-server not found in $pkg"

if ! id -u "$user" >/dev/null 2>&1; then
  useradd --system --home-dir "$data" --shell /usr/sbin/nologin "$user"
fi

echo "==> install $prefix"
install -d -m 0755 -o root -g root "$prefix"
install -m 0755 "$pkg/chronicles-server" "$prefix/chronicles-server"
if [ -x "$pkg/chronicles-dbtool" ]; then
  install -m 0755 "$pkg/chronicles-dbtool" "$prefix/chronicles-dbtool"
fi
rm -rf "$prefix/templates" "$prefix/webui" "$prefix/packaging" "$prefix/companion"
cp -R "$pkg/templates" "$prefix/templates"
cp -R "$pkg/webui" "$prefix/webui"
cp -R "$pkg/packaging" "$prefix/packaging"
if [ -d "$pkg/companion" ]; then
  cp -R "$pkg/companion" "$prefix/companion"
fi
chown -R root:root "$prefix"

echo "==> data $data"
install -d -m 0700 -o "$user" -g "$user" "$data"

if [ ! -f /etc/chronicles-decree.env ]; then
  cat > /etc/chronicles-decree.env <<EOF
# Chronicles Decree service overrides (flags win over these values).
CHRONICLES_DATA=$data
CHRONICLES_LISTEN=$listen
EOF
  chmod 0644 /etc/chronicles-decree.env
  echo "    wrote /etc/chronicles-decree.env"
fi

echo "==> systemd unit"
install -m 0644 "$pkg/packaging/systemd/chronicles-decree.service" \
  /etc/systemd/system/chronicles-decree.service
systemctl daemon-reload
systemctl enable chronicles-decree >/dev/null

if [ "$start" -eq 1 ]; then
  systemctl restart chronicles-decree
fi

port="${listen##*:}"
if [ "$start" -eq 1 ] && command -v curl >/dev/null 2>&1; then
  echo -n "==> waiting for http://127.0.0.1:$port/healthz "
  ok=0
  for _ in $(seq 1 30); do
    if curl -fsS "http://127.0.0.1:$port/healthz" >/dev/null 2>&1; then
      ok=1
      break
    fi
    echo -n "."
    sleep 0.5
  done
  echo
  if [ "$ok" -eq 0 ]; then
    echo "install: service did not answer; check: journalctl -u chronicles-decree -n 50" >&2
    exit 1
  fi
fi

cat <<EOF

Chronicles Decree installed.
  binary: $prefix/chronicles-server
  data:   $data
  listen: $listen
  unit:   chronicles-decree.service

First-run setup is loopback-only. From another machine:
  ssh -L $port:127.0.0.1:$port <you>@<this-host>
then open http://127.0.0.1:$port

If the service binds 0.0.0.0, open port $port in your firewall for LAN access
after setup. Backups: sudo -u $user $prefix/chronicles-dbtool -data $data -out /var/backups/chronicles
EOF
