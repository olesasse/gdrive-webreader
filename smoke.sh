#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
node --test tests/*.test.mjs
exec python3 tests/smoke_open.py
