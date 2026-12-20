#!/usr/bin/env bash
# UI project verification: delegate to package.json scripts.
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_DIR"
exec npm run verify
