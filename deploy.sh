#!/usr/bin/env bash
# Push src/ to Apps Script.
#   ./deploy.sh --dev          update the head deployment (/dev) only
#   ./deploy.sh [description]  publish a version and update the /exec deployment
set -euo pipefail

cd "$(dirname "$0")"

say_fix() {
  echo >&2
  echo "How to fix:" >&2
  cat >&2
}

die() {
  echo "$1" >&2
  if [[ $# -gt 1 ]]; then
    echo >&2
    echo "How to fix:" >&2
    printf '%s\n' "$2" >&2
  fi
  exit 1
}

# clasp prints a one-line error and exits. Attach the step that produces the missing file or id.
explain_clasp_failure() {
  local text="$1"
  if [[ "$text" == *"No credentials found"* || "$text" == *"invalid_grant"* || "$text" == *"Invalid Credentials"* || "$text" == *"No credential store"* ]]; then
    say_fix <<'EOF'
clasp has no usable login. It reads the OAuth token from ~/.clasprc.json in your home directory.
That file is not part of this repo. Do not put the token in .clasp.json.

  npx clasp login

That opens a browser and writes ~/.clasprc.json. Then run ./deploy.sh again.
If ~/.clasprc.json is already there, delete it and run `npx clasp login` again.
EOF
  elif [[ "$text" == *"Apps Script API"* || "$text" == *"script.googleapis.com"* || "$text" == *"accessNotConfigured"* ]]; then
    say_fix <<'EOF'
The Apps Script API is turned off for the Google account you logged in with.

Open https://script.google.com/home/usersettings and turn the Google Apps Script API on.
Then run ./deploy.sh again.
EOF
  elif [[ "$text" == *"Script ID is not set"* || "$text" == *"Project settings not found"* ]]; then
    say_fix <<'EOF'
.clasp.json in the repo root has no scriptId.

Copy .clasp.json.example to .clasp.json if needed.
Set "scriptId" to the Script ID from the Apps Script editor (Project settings), also the id in:
  https://script.google.com/home/projects/<scriptId>/edit
Leave "rootDir" as "src".
EOF
  elif [[ "$text" == *"Requested entity was not found"* ]]; then
    say_fix <<'EOF'
The scriptId in .clasp.json does not match a project this login can see.

In the Apps Script editor, open Project settings and copy the Script ID into "scriptId" in .clasp.json (repo root).
If the project belongs to another Google account, run `npx clasp login` with that account. That rewrites ~/.clasprc.json.
EOF
  elif [[ "$text" == *"does not have permission"* || "$text" == *"insufficient"* || "$text" == *"PERMISSION_DENIED"* ]]; then
    say_fix <<'EOF'
This Google account cannot edit the script in .clasp.json.

Run `npx clasp login` as an account that can edit the project (this rewrites ~/.clasprc.json),
or set "scriptId" in .clasp.json to a project that account owns.
EOF
  else
    say_fix <<'EOF'
clasp failed before a deployment was updated.
Login tokens belong in ~/.clasprc.json, which `npx clasp login` creates. Do not paste them into .clasp.json.
.clasp.json in the repo root needs "scriptId" and "rootDir": "src". See .clasp.json.example for the other fields.
EOF
  fi
}

run_clasp() {
  local stdout_file stderr_file status
  stdout_file="$(mktemp)"
  stderr_file="$(mktemp)"
  set +e
  node_modules/.bin/clasp "$@" >"$stdout_file" 2>"$stderr_file"
  status=$?
  set -e
  if [[ "$status" -ne 0 ]]; then
    cat "$stderr_file" >&2
    cat "$stdout_file" >&2
    explain_clasp_failure "$(cat "$stderr_file" "$stdout_file")"
    rm -f "$stdout_file" "$stderr_file"
    exit "$status"
  fi
  cat "$stdout_file"
  cat "$stderr_file" >&2
  rm -f "$stdout_file" "$stderr_file"
}

if [[ ! -x node_modules/.bin/clasp ]]; then
  die "node_modules/.bin/clasp is missing." "From the repo root, run npm install. That installs @google/clasp."
fi

if [[ ! -f .clasp.json ]]; then
  die "Missing .clasp.json in the repo root." "$(cat <<'EOF'
cp .clasp.json.example .clasp.json

Then set "scriptId" in that file. The comments there say where each id comes from.
"rootDir" stays "src". "deploymentId" and "devDeploymentId" can stay empty the first time.
Do not put OAuth tokens in this file. `npx clasp login` writes those to ~/.clasprc.json.
EOF
)"
fi

read_config() {
  node --input-type=module -e '
    import fs from "node:fs";
    const raw = fs.readFileSync(".clasp.json", "utf8").replace(/^\s*\/\/.*$/gm, "");
    let config;
    try {
      config = JSON.parse(raw);
    } catch (err) {
      console.error(`.clasp.json is not valid JSON (${err.message}).`);
      console.error("");
      console.error("How to fix:");
      console.error("Replace .clasp.json with a copy of .clasp.json.example and set scriptId.");
      console.error("Line comments starting with // are fine. A trailing comma is not.");
      process.exit(1);
    }
    const rootDir = config.rootDir || "";
    const scriptId = config.scriptId || "";
    const deploymentId = config.deploymentId || "";
    const devDeploymentId = config.devDeploymentId || "";
    process.stdout.write(`${scriptId}\n${rootDir}\n${deploymentId}\n${devDeploymentId}\n`);
  '
}

config_output="$(read_config)"
mapfile -t clasp_ids <<< "$config_output"
script_id="${clasp_ids[0]:-}"
root_dir="${clasp_ids[1]:-}"
deployment_id="${clasp_ids[2]:-}"
dev_deployment_id="${clasp_ids[3]:-}"

if [[ -z "$script_id" ]]; then
  die ".clasp.json has no scriptId." "$(cat <<'EOF'
Set "scriptId" in .clasp.json (repo root) to the Script ID from the Apps Script editor:
Project settings (gear), or the id in https://script.google.com/home/projects/<scriptId>/edit
Leave "rootDir" as "src". See .clasp.json.example.
EOF
)"
fi

if [[ "$root_dir" != "src" ]]; then
  die ".clasp.json rootDir is \"${root_dir:-empty}\", so clasp would not push src/." "$(cat <<'EOF'
Set "rootDir" to "src" in .clasp.json. That is the Apps Script project in this repo.
EOF
)"
fi

mode="prod"
if [[ "${1:-}" == "--dev" || "${1:-}" == "dev" ]]; then
  mode="dev"
  shift
fi

description="${1:-Local source $(date -u +%Y-%m-%dT%H:%MZ)}"

# OSC 8 hyperlink so the terminal can open it. The URL is also the visible text.
print_open_url() {
  local url="$1"
  local label="$2"
  echo
  echo "$label"
  printf '\e]8;;%s\e\\%s\e]8;;\e\\\n' "$url" "$url"
}

deployment_id_from_json() {
  node --input-type=module -e '
    const raw = process.argv[1] || "";
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end < start) process.exit(0);
    try {
      const data = JSON.parse(raw.slice(start, end + 1));
      process.stdout.write(data.deploymentId || "");
    } catch {
      process.exit(0);
    }
  ' "$1"
}

run_clasp push --force

if [[ "$mode" == "dev" ]]; then
  if [[ -z "$dev_deployment_id" ]]; then
    dev_deployment_id="$(
      run_clasp list-deployments --json | node --input-type=module -e '
        let raw = "";
        process.stdin.on("data", (chunk) => { raw += chunk; });
        process.stdin.on("end", () => {
          let list;
          try {
            list = JSON.parse(raw);
          } catch {
            return;
          }
          if (!Array.isArray(list)) return;
          const head = list.find((item) => item.versionNumber == null);
          process.stdout.write((head && head.deploymentId) || "");
        });
      '
    )"
  fi
  if [[ -z "$dev_deployment_id" ]]; then
    die "No @HEAD deployment found." "$(cat <<'EOF'
In the Apps Script editor open Deploy → Test deployments and copy the Deployment ID.
Paste it as "devDeploymentId" in .clasp.json. The URL that uses it ends in /dev.
Or run `npx clasp list-deployments` and copy the id marked @HEAD.
EOF
)"
  fi
  if [[ -z "${clasp_ids[3]:-}" ]]; then
    echo "Save that id as devDeploymentId in .clasp.json to skip the lookup next time." >&2
  fi
  print_open_url "https://script.google.com/macros/s/${dev_deployment_id}/dev" "Open dev deployment:"
  exit 0
fi

if [[ -n "$deployment_id" ]]; then
  run_clasp deploy --description "$description" --deploymentId "$deployment_id" --json >/dev/null
else
  echo "No deploymentId in .clasp.json, so this creates a new web app URL." >&2
  deploy_json="$(run_clasp deploy --description "$description" --json)"
  deployment_id="$(deployment_id_from_json "$deploy_json")"
  echo "Copy this deployment id into \"deploymentId\" in .clasp.json (repo root) so the next run keeps this URL: ${deployment_id}" >&2
fi

if [[ -z "$deployment_id" ]]; then
  die "Deploy finished, but no deployment id was returned." "$(cat <<'EOF'
Run `npx clasp list-deployments` and copy the id that is not marked @HEAD.
Paste it as "deploymentId" in .clasp.json (repo root). That is the /exec web app URL.
EOF
)"
fi
print_open_url "https://script.google.com/macros/s/${deployment_id}/exec" "Open deployment:"
