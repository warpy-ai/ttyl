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
# Env: BASE (origin/main), PORT and BASE_PORT (two free ports from 5180 up),
# OUT (a /tmp directory keyed on this worktree). The command is run with PORT
# set to each server and OUT exported, so a driver writes where this run reads.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
base=${BASE:-origin/main}
# Keyed on the worktree, not a fixed path: every mate on this Mac is the same
# Unix user, so a shared default means another mate's run does
# `worktree remove --force` on your live baseline and overwrites your results.
out=${OUT:-/tmp/ttyl-verify-$(printf %s "$root" | cksum | cut -d' ' -f1)}
export OUT="$out"
tree="$out/baseline"
[ "$#" -gt 0 ] || { echo "usage: $0 <command...>" >&2; exit 2; }

busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
# Another mate's dev server may already hold the usual ports. Taking a stranger's
# port silently is worse than failing: --strictPort makes our server die, and a
# plain "is it answering?" check then runs the whole verification against their
# app. So pick ports nobody is listening on, and refuse a given one that is busy.
pick() {
  p=$1
  while busy "$p"; do p=$((p + 1)); done
  echo "$p"
}
if [ -n "${BASE_PORT:-}" ]; then
  busy "$BASE_PORT" && { echo "BASE_PORT $BASE_PORT is in use by another process" >&2; exit 2; }
  base_port=$BASE_PORT
else
  base_port=$(pick 5180)
fi
if [ -n "${PORT:-}" ]; then
  busy "$PORT" && { echo "PORT $PORT is in use by another process" >&2; exit 2; }
  port=$PORT
else
  port=$(pick $((base_port + 1)))
fi
echo "ports: baseline :$base_port, your tree :$port"
echo "results: $out"

mkdir -p "$out"
# The worktree is left in place between runs: checking out 1366 files costs
# more than the verification does. KEEP=0 removes it at the end.
cleanup() {
  [ -n "${pid_head:-}" ] && kill "$pid_head" 2>/dev/null || true
  [ -n "${pid_base:-}" ] && kill "$pid_base" 2>/dev/null || true
  [ "${KEEP:-1}" = "0" ] && git -C "$root" worktree remove --force "$tree" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

want=$(git -C "$root" rev-parse "$base")
have=$(git -C "$tree" rev-parse HEAD 2>/dev/null || echo none)
if [ "$want" = "$have" ]; then
  echo "baseline: $base ($want) reused at $tree"
else
  echo "baseline: $base ($want) -> $tree"
  git -C "$root" worktree remove --force "$tree" 2>/dev/null || true
  rm -rf "$tree"
  git -C "$root" worktree add --detach "$tree" "$base" 2>&1 | grep -v 'Updating files' || true
fi
# One install, two trees: a real node_modules of symlinks, one per package, so
# the baseline gets its own `node_modules/.vite`. Symlinking the whole directory
# instead makes both servers share one dep cache and re-optimize over each other.
mkdir -p "$tree/app/node_modules"
for e in "$root"/app/node_modules/* "$root"/app/node_modules/.bin; do
  [ -e "$e" ] && ln -sfn "$e" "$tree/app/node_modules/$(basename "$e")"
done

sh "$root/scripts/clean-appledouble.sh" >/dev/null 2>&1 || true
(cd "$tree/app" && exec node_modules/.bin/vite --port "$base_port" --strictPort --bypass-lock) >"$out/vite-base.log" 2>&1 &
pid_base=$!
(cd "$root/app" && exec node_modules/.bin/vite --port "$port" --strictPort --bypass-lock) >"$out/vite-head.log" 2>&1 &
pid_head=$!

# Wait for our own process to answer, and give up at once if it has exited.
wait_up() {
  i=0
  while [ "$i" -lt 120 ]; do
    kill -0 "$2" 2>/dev/null || { echo "vite for :$1 exited; see $out/vite-base.log and $out/vite-head.log" >&2; return 1; }
    curl -sf "http://localhost:$1/" >/dev/null 2>&1 && return 0
    i=$((i + 1))
    sleep 0.5
  done
  echo "vite on :$1 never came up; see $out/vite-base.log and $out/vite-head.log" >&2
  return 1
}
wait_up "$base_port" "$pid_base"
wait_up "$port" "$pid_head"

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
