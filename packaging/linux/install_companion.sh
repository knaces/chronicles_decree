#!/bin/sh
# Installs the optional compression companion. Needs Node.js 20 or newer.
# Arguments are passed on, for example: -data /path/to/data
exec "$(dirname -- "$0")/chronicles-decree" -companion-setup "$@"
