#!/bin/sh
# Container entrypoint: verify binary VERSION, check the effective data
# directory, then exec the server. Passed flags override CHRONICLES_* env.
set -eu

bin="${CHRONICLES_BIN:-/opt/chronicles/chronicles-decree}"
version_file="${CHRONICLES_VERSION_FILE:-/opt/chronicles/VERSION}"
data_dir="${CHRONICLES_DATA:-/var/lib/chronicles}"

if [ ! -x "$bin" ]; then
  echo "chronicles-entrypoint: missing executable $bin" >&2
  exit 1
fi
if [ ! -f "$version_file" ]; then
  echo "chronicles-entrypoint: missing VERSION file $version_file" >&2
  exit 1
fi

want="$(tr -d '\r\n' < "$version_file")"
have="$("$bin" -version)"
if [ -z "$want" ] || [ "$have" != "$want" ]; then
  echo "chronicles-entrypoint: binary -version '$have' does not match VERSION '$want'" >&2
  exit 1
fi

# A -data flag overrides CHRONICLES_DATA; check the effective path.
prev=""
version_only=0
for arg in "$@"; do
  if [ "$prev" = "-data" ] || [ "$prev" = "--data" ]; then
    data_dir="$arg"
  fi
  case "$arg" in
    -data=*|--data=*) data_dir="${arg#*=}" ;;
    -version|--version|-h|-help|--help) version_only=1 ;;
  esac
  prev="$arg"
done

if [ "$version_only" -eq 1 ]; then
  exec "$bin" "$@"
fi

if ! mkdir -p "$data_dir" 2>/dev/null; then
  echo "chronicles-entrypoint: cannot create data directory $data_dir" >&2
  exit 1
fi
if [ ! -w "$data_dir" ]; then
  echo "chronicles-entrypoint: data directory $data_dir is not writable by uid $(id -u); mount a volume writable by that uid (see packaging/README.md)" >&2
  exit 1
fi

exec "$bin" "$@"
