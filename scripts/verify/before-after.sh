#!/bin/sh
# Run one verification script against the baseline and against your tree, in
# one command, and print both results.
#
#   scripts/verify/before-after.sh node scripts/verify/select.mjs
#   BASE=0e54cdae^ scripts/verify/before-after.sh node scripts/verify/select.mjs
#
# The baseline is a throwaway git worktree under $OUT, served on its own port,
# so nothing in your tree is checked out over: a `git checkout <ref> -- <files>`
# in place loses uncommitted work and races any other mate in the same repo.
# `node_modules` is symlinked from your app/, so there is no second install.
#
# Env: BASE (origin/main), PORT (5199, your tree), BASE_PORT (5198),
# OUT (/tmp/ttyl-verify). The command is run with PORT set to each server.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
base=${BASE:-origin/main}
port=${PORT:-5199}
base_port=${BASE_PORT:-5198}
out=${OUT:-/tmp/ttyl-verify}
tree="$out/baseline"
[ "$#" -gt 0 ] || { echo "usage: $0 <command...>" >&2; exit 2; }

mkdir -p "$out"
cleanup() {
  [ -n "${pid_head:-}" ] && kill "$pid_head" 2>/dev/null || true
  [ -n "${pid_base:-}" ] && kill "$pid_base" 2>/dev/null || true
  git -C "$root" worktree remove --force "$tree" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "baseline: $base -> $tree"
git -C "$root" worktree remove --force "$tree" 2>/dev/null || true
git -C "$root" worktree add --detach "$tree" "$base" >/dev/null
# One install, two trees. Vite resolves through the symlink.
ln -sfn "$root/app/node_modules" "$tree/app/node_modules"

sh "$root/scripts/clean-appledouble.sh" >/dev/null 2>&1 || true
(cd "$tree/app" && exec node_modules/.bin/vite --port "$base_port" --strictPort --bypass-lock) >"$out/vite-base.log" 2>&1 &
pid_base=$!
(cd "$root/app" && exec node_modules/.bin/vite --port "$port" --strictPort --bypass-lock) >"$out/vite-head.log" 2>&1 &
pid_head=$!

wait_up() {
  i=0
  while [ "$i" -lt 60 ]; do
    curl -sf "http://localhost:$1/" >/dev/null 2>&1 && return 0
    i=$((i + 1))
    sleep 0.5
  done
  echo "vite on :$1 never came up; see $out/vite-base.log and $out/vite-head.log" >&2
  return 1
}
wait_up "$base_port"
wait_up "$port"

status=0
echo "=== BEFORE ($base, :$base_port) ==="
PORT="$base_port" TAG=before "$@" > "$out/before.json" 2>"$out/before.err" || echo "(exit $? — expected, if the change is the fix)"
tail -40 "$out/before.json" 2>/dev/null || true
[ -s "$out/before.err" ] && tail -5 "$out/before.err"

echo "=== AFTER (your tree, :$port) ==="
PORT="$port" TAG=after "$@" > "$out/after.json" 2>"$out/after.err" || status=$?
tail -40 "$out/after.json" 2>/dev/null || true
[ -s "$out/after.err" ] && tail -5 "$out/after.err"

echo "=== results in $out/before.json and $out/after.json ==="
exit "$status"
