#!/bin/sh
# The clean demo for recordings and screenshots (docs/DEMO.md): the browser
# demo daemon, so no real workspace, name, path or sign-in can show.
#
#   scripts/demo.sh            # serve on :5199 and print the URL to record
#   PORT=5198 scripts/demo.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
port=${PORT:-5199}
url="http://localhost:$port/?crew&team&story"
echo "ttyl demo: $url"
echo "  window 1440x900, then in the page console run:"
echo "  for (const k of ['ttyl.demo.appearance','ttyl.appearance']) localStorage.setItem(k, JSON.stringify({scheme:'dark'})); location.reload()"
cd "$here/../app"
# --bypass-lock: another ttyl dev server may hold the Vite lock.
exec node_modules/.bin/vite --port "$port" --strictPort --bypass-lock
