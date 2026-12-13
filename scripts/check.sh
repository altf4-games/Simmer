#!/usr/bin/env bash
# Everything CI runs, locally. Exits non-zero on the first failure.
set -euo pipefail
cd "$(dirname "$0")/.."
pnpm -s lint
pnpm -s typecheck
pnpm -s test
pnpm -s check:pins
pnpm -s scan:keys
