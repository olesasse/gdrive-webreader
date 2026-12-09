#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [[ ! -x node_modules/.bin/prettier || ! -x node_modules/.bin/eslint ]]; then
  echo "Dependencies are missing. Run npm install." >&2
  exit 1
fi

assemble_page() {
  mkdir -p .lint
  python3 - <<'PY'
import re
from pathlib import Path

root = Path(".")
src = root / "src"
include = re.compile(r"<\?!=\s*include\('([^']+)'\);\s*\?>")
page = (src / "index.html").read_text(encoding="utf-8")

def replace(match):
    name = match.group(1)
    path = src / f"{name}.html"
    if not path.is_file():
        raise SystemExit(f"src/index.html includes missing file {path.name}")
    return path.read_text(encoding="utf-8")

rendered = include.sub(replace, page)
if "<?" in rendered:
    raise SystemExit("index.html has an Apps Script tag format-lint did not expand")
(root / ".lint" / "index.html").write_text(rendered, encoding="utf-8")
PY
}

run_scans() {
  node scripts/scan-tokens.mjs
  node scripts/scan-audit.mjs
}

if [[ "${1:-}" == "--fix" ]]; then
  node_modules/.bin/prettier --write .
  assemble_page
  node_modules/.bin/eslint --fix .
  run_scans
elif [[ $# -eq 0 ]]; then
  node_modules/.bin/prettier --check .
  assemble_page
  node_modules/.bin/eslint .
  run_scans
else
  echo "Usage: ./format-lint.sh [--fix]" >&2
  exit 1
fi
