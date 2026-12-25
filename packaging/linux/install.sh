#!/usr/bin/env bash
# Installs a Chronicles Decree Linux release bundle (dist/linux-amd64/) as a
# systemd service: creates a service user, installs the bundle to a root-owned
# read-only directory, prepares a private data directory, renders and enables
# the systemd unit.
#
# Usage: ./install.sh [options]
#   --bundle DIR       release bundle directory (default: directory of this script)
#   --install-dir DIR  bundle install location (default: /opt/chronicles)
#   --data-dir DIR     private data directory (default: /var/lib/chronicles)
#   --user NAME        service user (default: chronicles)
#   --group NAME       service group (default: same as --user)
#   --env-file PATH    optional systemd EnvironmentFile (default: /etc/chronicles/chronicles.env)
#   --unit-dir DIR     systemd unit directory (default: /etc/systemd/system)
#   --no-start         install files and unit without enabling/restarting the service
#   --dry-run          validate the bundle and print the planned actions (no changes)
#   --check            validate the bundle and environment only (no changes)
#   -h, --help         show this help
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bundle_dir="$script_dir"
install_dir="/opt/chronicles"
data_dir="/var/lib/chronicles"
service_user="chronicles"
service_group=""
env_file="/etc/chronicles/chronicles.env"
unit_dir="/etc/systemd/system"
unit_name="chronicles.service"
start_service=1
mode="install"

fail() {
  echo "install.sh: $*" >&2
  exit 1
}

usage() {
  sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --bundle) [ $# -ge 2 ] || fail "--bundle requires a value"; bundle_dir="$2"; shift 2 ;;
    --bundle=*) bundle_dir="${1#*=}"; shift ;;
    --install-dir) [ $# -ge 2 ] || fail "--install-dir requires a value"; install_dir="$2"; shift 2 ;;
    --install-dir=*) install_dir="${1#*=}"; shift ;;
    --data-dir) [ $# -ge 2 ] || fail "--data-dir requires a value"; data_dir="$2"; shift 2 ;;
    --data-dir=*) data_dir="${1#*=}"; shift ;;
    --user) [ $# -ge 2 ] || fail "--user requires a value"; service_user="$2"; shift 2 ;;
    --user=*) service_user="${1#*=}"; shift ;;
    --group) [ $# -ge 2 ] || fail "--group requires a value"; service_group="$2"; shift 2 ;;
    --group=*) service_group="${1#*=}"; shift ;;
    --env-file) [ $# -ge 2 ] || fail "--env-file requires a value"; env_file="$2"; shift 2 ;;
    --env-file=*) env_file="${1#*=}"; shift ;;
    --unit-dir) [ $# -ge 2 ] || fail "--unit-dir requires a value"; unit_dir="$2"; shift 2 ;;
    --unit-dir=*) unit_dir="${1#*=}"; shift ;;
    --no-start) start_service=0; shift ;;
    --dry-run) mode="dry-run"; shift ;;
    --check) mode="check"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "install.sh: unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

[ -n "$service_group" ] || service_group="$service_user"

for value in "$install_dir" "$data_dir" "$env_file" "$unit_dir" "$service_user" "$service_group"; do
  case "$value" in
    *"|"*|*$'\n'*) fail "paths and names must not contain '|' or newlines: $value" ;;
  esac
done
case "$install_dir" in /*) ;; *) fail "--install-dir must be an absolute path: $install_dir" ;; esac
case "$data_dir" in /*) ;; *) fail "--data-dir must be an absolute path: $data_dir" ;; esac
case "$env_file" in /*) ;; *) fail "--env-file must be an absolute path: $env_file" ;; esac
case "$unit_dir" in /*) ;; *) fail "--unit-dir must be an absolute path: $unit_dir" ;; esac
[ "$install_dir" != "$data_dir" ] || fail "--install-dir and --data-dir must differ"

[ -d "$bundle_dir" ] || fail "bundle directory not found: $bundle_dir"
bundle_dir="$(cd "$bundle_dir" && pwd)"
[ -f "$script_dir/$unit_name" ] || fail "missing systemd unit template: $script_dir/$unit_name"

exe="chronicles"
for rel in "$exe" VERSION defaults themes/nuxtui companion/dist/compressor_server.mjs companion/package.json companion/package-lock.json; do
  [ -e "$bundle_dir/$rel" ] || fail "missing bundle input: $bundle_dir/$rel"
done
[ -x "$bundle_dir/$exe" ] || fail "bundle binary is not executable: $bundle_dir/$exe"
[ -d "$bundle_dir/defaults" ] || fail "defaults is not a directory: $bundle_dir/defaults"
[ -d "$bundle_dir/themes/nuxtui" ] || fail "themes/nuxtui is not a directory: $bundle_dir/themes/nuxtui"
[ -d "$bundle_dir/companion" ] || fail "companion is not a directory: $bundle_dir/companion"

version="$(head -n 1 "$bundle_dir/VERSION" | tr -d '\r')"
[ -n "$version" ] || fail "VERSION is empty: $bundle_dir/VERSION"
version_extra="$(tail -n +2 "$bundle_dir/VERSION" | tr -d '\r\n[:space:]')"
[ -z "$version_extra" ] || fail "VERSION must be a single line: $bundle_dir/VERSION"
case "$version" in *[[:space:]]*) fail "VERSION must not contain whitespace: $version" ;; esac

binary_version="$("$bundle_dir/$exe" -version)" || fail "cannot run $bundle_dir/$exe -version"
if [ "$binary_version" != "$version" ]; then
  fail "binary -version '$binary_version' does not match VERSION '$version'"
fi

render_unit() {
  # Escape characters with special meaning in a sed replacement. In
  # particular, an ampersand expands to the entire match and backslash can
  # introduce replacement escapes. The delimiter and line breaks are rejected
  # during validation above.
  sed_replacement() {
    local value="$1"
    value="${value//\\/\\\\}"
    value="${value//&/\\&}"
    value="${value//|/\\|}"
    printf '%s' "$value"
  }
  local install_replacement data_replacement user_replacement group_replacement env_replacement
  install_replacement="$(sed_replacement "$install_dir")"
  data_replacement="$(sed_replacement "$data_dir")"
  user_replacement="$(sed_replacement "$service_user")"
  group_replacement="$(sed_replacement "$service_group")"
  env_replacement="$(sed_replacement "$env_file")"
  sed \
    -e "s|@INSTALL_DIR@|$install_replacement|g" \
    -e "s|@DATA_DIR@|$data_replacement|g" \
    -e "s|@USER@|$user_replacement|g" \
    -e "s|@GROUP@|$group_replacement|g" \
    -e "s|@ENV_FILE@|$env_replacement|g" \
    "$script_dir/$unit_name"
}

if [ "$mode" = "check" ]; then
  echo "install.sh: bundle OK (chronicles $version, $bundle_dir)"
  exit 0
fi

if [ "$mode" = "dry-run" ]; then
  echo "dry-run: chronicles $version (bundle $bundle_dir)"
  echo "  1. install runtime files to $install_dir (chronicles, VERSION, defaults/, themes/, companion/)"
  echo "  2. create system group '$service_group' and user '$service_user' (nologin, home $data_dir) when missing"
  echo "  3. create private data directory $data_dir (owner $service_user:$service_group, mode 0700)"
  echo "  4. install systemd unit $unit_dir/$unit_name (EnvironmentFile=-$env_file)"
  if [ "$start_service" -eq 1 ]; then
    echo "  5. systemctl daemon-reload; systemctl enable $unit_name; systemctl restart $unit_name"
  else
    echo "  5. skip systemctl (--no-start)"
  fi
  echo "--- rendered unit ---"
  render_unit
  exit 0
fi

[ "$(id -u)" -eq 0 ] || fail "must run as root (try sudo ./install.sh)"
if [ "$start_service" -eq 1 ]; then
  command -v systemctl >/dev/null 2>&1 || fail "systemctl not found; rerun with --no-start to install the unit without starting it"
fi

echo "==> installing chronicles $version into $install_dir"
install -d -m 0755 "$install_dir"
install -m 0755 "$bundle_dir/$exe" "$install_dir/chronicles.new"
mv -f "$install_dir/chronicles.new" "$install_dir/chronicles"
install -m 0644 "$bundle_dir/VERSION" "$install_dir/VERSION"
rm -rf "$install_dir/defaults" "$install_dir/themes"
cp -a "$bundle_dir/defaults" "$install_dir/defaults"
cp -a "$bundle_dir/themes" "$install_dir/themes"
install -d -m 0755 "$install_dir/companion"
cp -a "$bundle_dir/companion/." "$install_dir/companion/"
chmod -R a+rX "$install_dir/defaults" "$install_dir/themes" "$install_dir/companion"

echo "==> ensuring service group '$service_group' and user '$service_user'"
if ! getent group "$service_group" >/dev/null 2>&1; then
  groupadd --system "$service_group"
fi
if ! id -u "$service_user" >/dev/null 2>&1; then
  useradd --system --gid "$service_group" --home-dir "$data_dir" --no-create-home --shell /usr/sbin/nologin "$service_user"
fi

echo "==> preparing private data directory $data_dir"
install -d -m 0700 "$data_dir"
chown "$service_user:$service_group" "$data_dir"
chmod 0700 "$data_dir"

echo "==> installing systemd unit $unit_dir/$unit_name"
install -d -m 0755 "$unit_dir"
install -d -m 0755 "$(dirname "$env_file")"
tmp_unit="$(mktemp)"
render_unit > "$tmp_unit"
install -m 0644 "$tmp_unit" "$unit_dir/$unit_name"
rm -f "$tmp_unit"

if [ "$start_service" -eq 1 ]; then
  echo "==> enabling and restarting $unit_name"
  systemctl daemon-reload
  systemctl enable "$unit_name"
  systemctl restart "$unit_name"
fi

echo "installed chronicles $version"
echo "  service:  systemctl status $unit_name"
echo "  logs:     journalctl -u $unit_name -f"
echo "  data:     $data_dir"
echo "  env file: $env_file (optional; overrides unit Environment=, CLI flags override env)"
echo "  optional companion (needs Node.js 20+): sudo $install_dir/chronicles -companion-setup -data $data_dir && sudo chown -R $service_user:$service_group $data_dir"
