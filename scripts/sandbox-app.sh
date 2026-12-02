#!/bin/sh
# A dev build of the Mac app that can't touch the installed one, so you (or
# an agent) can try Mac changes in the real app while your own ttyl runs.
#
#   cd app && bun run tauri:sandbox
#
# It makes a temp folder, starts a ttyld built from this checkout on its own
# socket, data and profiles folders there, and runs `tauri dev` as
# ai.warpy.ttyl.sandbox with the dev server on
# TTYL_VITE_PORT (default 1421, never 1420). The app keeps its own files in
# TTYL_APP_DATA_DIR and, because TTYL_SOCKET is set, uses only that ttyld: it
# never kickstarts the launch agent, starts or replaces a ttyld, installs the
# agent, or registers the global hotkeys. Quitting stops the ttyld; the
# folder stays for its logs (printed at the end).
#
# Its WebKit storage (localStorage) is the dev binary's, shared with a plain
# `bun tauri dev`, not the installed app's `ai.warpy.ttyl`.
#
# TTYLD_BIN: a ttyld to run instead of building one.
# TTYLD_ARGS: more ttyld arguments, e.g. `--engine manual` to start no agents.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/.." && pwd)

port=${TTYL_VITE_PORT:-1421}
if [ "$port" = 1420 ]; then
  echo "ttyl sandbox: 1420 is your own dev server's port; pick another TTYL_VITE_PORT" >&2
  exit 1
fi

if [ -z "${TTYLD_BIN:-}" ]; then
  echo "ttyl sandbox: building ttyld"
  TTYLD_BIN=$(cd "$root" && cargo build -p ttyld --bin ttyld --message-format=json-render-diagnostics |
    sed -n 's/.*"executable":"\([^"]*\)".*/\1/p' | tail -n 1)
fi
[ -x "$TTYLD_BIN" ] || { echo "ttyl sandbox: no ttyld at '$TTYLD_BIN'" >&2; exit 1; }
# A mate's preview tool runs this beside ttyld.
[ -x "$(dirname "$TTYLD_BIN")/ttyl-preview" ] ||
  sh "$here/build-preview.sh" "$(rustc -vV | awk '/^host:/ {print $2}')" "$(dirname "$TTYLD_BIN")/ttyl-preview" ||
  echo "ttyl sandbox: couldn't build ttyl-preview; mates' preview will say it's unavailable" >&2

# The default temp folder keeps the socket path under macOS's 104 bytes.
dir=$(mktemp -d "${TMPDIR:-/tmp}/ttyl-sandbox.XXXXXX")
dir=$(cd "$dir" && pwd -P)
mkdir -p "$dir/ttyld" "$dir/profiles" "$dir/memory" "$dir/app"
socket="$dir/ttyld.sock"
# Past any onboarding version, so the window opens on the app, not Setup.
printf '{"version":1000000}' >"$dir/app/onboarding.json"

# Its secrets in files, not your Keychain: every new build would ask for the
# login password again. Agents aren't asked for their models: each would
# register this temp folder in its own home (~/.gemini, ~/.cursor). The
# import's scan never starts OpenCode, which deletes its older logs whenever
# it starts; set TTYL_SCAN_SKIP= to list it.
# shellcheck disable=SC2086 # TTYLD_ARGS is a word list
TTYL_SECRETS=file TTYL_AGENT_MODELS=off TTYL_SCAN_SKIP="${TTYL_SCAN_SKIP-opencode}" "$TTYLD_BIN" --data-dir "$dir/ttyld" --profiles-dir "$dir/profiles" \
  --memory-dir "$dir/memory" --socket "$socket" \
  ${TTYLD_ARGS:-} >"$dir/ttyld.log" 2>&1 &
ttyld_pid=$!
echo "$ttyld_pid" >"$dir/ttyld.pid"

stop() {
  # SIGTERM: ttyld can hang on SIGINT.
  kill -TERM "$ttyld_pid" 2>/dev/null || true
  wait "$ttyld_pid" 2>/dev/null || true
  echo "ttyl sandbox: stopped ttyld $ttyld_pid; logs in $dir"
}
trap stop EXIT
trap 'exit 130' INT TERM HUP

i=0
until curl -sf --unix-socket "$socket" http://ttyl/v1/health >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt 100 ] || ! kill -0 "$ttyld_pid" 2>/dev/null; then
    echo "ttyl sandbox: ttyld didn't start; see $dir/ttyld.log" >&2
    exit 1
  fi
  sleep 0.1
done
echo "ttyl sandbox: ttyld $ttyld_pid on $socket"

export TTYLD_BIN TTYL_VITE_PORT="$port" TTYL_SOCKET="$socket" TTYL_APP_DATA_DIR="$dir/app"
config="{\"identifier\":\"ai.warpy.ttyl.sandbox\",\"productName\":\"ttyl-sandbox\",\"build\":{\"devUrl\":\"http://localhost:$port\"}}"
sh "$here/tauri.sh" dev --config "$config" "$@"
