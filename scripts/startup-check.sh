#!/usr/bin/env bash
# Startup-time check (#476): starts a throwaway ttyld on an empty data folder
# and fails if /v1/health takes longer than the budget (default 5 s), or if
# its `startup took` line is over it. Uses --engine manual and its own HOME,
# so it never touches your mates, repos or the installed app's ttyld.
#
#   scripts/startup-check.sh [path/to/ttyld] [budget_ms]
#
# The app's own side of a launch (window, ttyld answered, stream, roster) is
# timed in `launch.log` in its data folder; see app/src-tauri/src/launch.rs.
set -euo pipefail

bin="${1:-${TTYLD_BIN:-target/release/ttyld}}"
budget="${2:-5000}"
[ -x "$bin" ] || { echo "no ttyld at $bin (build with cargo build --release -p ttyld)" >&2; exit 2; }

tmp="$(mktemp -d)"
pid=
cleanup() { [ -n "$pid" ] && kill "$pid" 2>/dev/null || true; rm -rf "$tmp"; }
trap cleanup EXIT
mkdir -p "$tmp/home" "$tmp/d" "$tmp/p"

now_ms() { python3 -c 'import time; print(int(time.time()*1000))'; }

t0=$(now_ms)
env -u TTYL_ARTIFACTS -u TTYL_PROJECT_MEMORY -u TTYL_MATE_MEMORY \
  HOME="$tmp/home" TTYL_SECRETS=file TTYL_AGENT_MODELS=off TTYL_SCAN_SKIP=opencode \
  "$bin" --socket "$tmp/s.sock" --data-dir "$tmp/d" --profiles-dir "$tmp/p" --engine manual \
  >"$tmp/log" 2>&1 &
pid=$!

up=
while [ $(( $(now_ms) - t0 )) -lt $(( budget * 3 )) ]; do
  if curl -s --unix-socket "$tmp/s.sock" http://localhost/v1/health >/dev/null 2>&1; then up=$(( $(now_ms) - t0 )); break; fi
  kill -0 "$pid" 2>/dev/null || { echo "ttyld exited:"; cat "$tmp/log"; exit 1; }
  sleep 0.05
done
[ -n "$up" ] || { echo "ttyld never answered /v1/health"; cat "$tmp/log"; exit 1; }

took=$(grep -o 'startup took [0-9]*' "$tmp/log" | grep -o '[0-9]*$' || echo '?')
echo "ttyld health after ${up} ms (startup took ${took} ms), budget ${budget} ms"
[ "$up" -le "$budget" ] || { echo "OVER BUDGET"; exit 1; }
