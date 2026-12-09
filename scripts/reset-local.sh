#!/bin/sh
# Wipe every trace of ttyl from this Mac, so the next start is a first run:
# onboarding, starting profiles, no sign-ins.
#
#   scripts/reset-local.sh                 # show what would go, touch nothing
#   scripts/reset-local.sh --yes           # do it
#   scripts/reset-local.sh --yes --builds  # also drop build caches (~15 GB, slow rebuild)
#   scripts/reset-local.sh --yes --claude  # also drop Claude Code's history of mates
#   scripts/reset-local.sh --yes --keep-app --then-open /Applications/ttyl.app
#                                          # Settings → About "Reset this Mac": keep the
#                                          # app and its permissions, then open it again
#   scripts/reset-local.sh --yes --files-only  # only the files under $HOME (the tests)
#
# The repo checkout is never touched. Claude Code's own sign-in is never
# touched. Paths follow crates/ttyld/src/paths.rs, crates/ttyl-setup and
# app/src-tauri; keep this list in step when a new one appears.
set -u

yes=0 builds=0 claude=0 keep_app=0 files_only=0 then_open=
while [ $# -gt 0 ]; do
  case "$1" in
    --yes|-y) yes=1 ;;
    --builds) builds=1 ;;
    --claude) claude=1 ;;
    --keep-app) keep_app=1 ;;
    --files-only) files_only=1 ;;
    --then-open) shift; then_open=${1:-} ;;
    -h|--help) sed -n '2,17p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

[ $files_only = 1 ] || [ "$(uname -s)" = Darwin ] || { echo "macOS only" >&2; exit 1; }

H=$HOME
L="$H/Library"
uid=$(id -u)
ids="ai.warpy.ttyl"
labels="ai.warpy.ttyl.ttyld"

run() {
  [ $files_only = 1 ] && return 0
  if [ $yes = 1 ]; then "$@"; else printf '  would run: %s\n' "$*"; fi
}

gone() {
  for p in "$@"; do
    [ -e "$p" ] || [ -L "$p" ] || continue
    size=$(du -sh "$p" 2>/dev/null | cut -f1)
    if [ $yes = 1 ]; then
      rm -rf "$p" && printf '  removed %6s  %s\n' "$size" "$p"
    else
      printf '  %6s  %s\n' "$size" "$p"
    fi
  done
}

[ $yes = 1 ] || echo "Dry run. Nothing is changed until you pass --yes."

echo "== Processes"
# The service goes first, so launchd can't start a fresh ttyld between the kill
# and the wipe; then every ttyld, by name, which also finds one the socket no
# longer shows (a second ttyld for this data dir, issue #487).
[ $files_only = 1 ] || for l in $labels; do
  launchctl print "gui/$uid/$l" >/dev/null 2>&1 && run launchctl bootout "gui/$uid/$l"
done
[ $files_only = 1 ] || for n in ttyl-app ttyld; do
  pgrep -x "$n" >/dev/null && { echo "  running: $n"; run pkill -x "$n"; }
done
[ $files_only = 1 ] || { pgrep -f '/ttyl.app/Contents/MacOS/' >/dev/null && run pkill -f '/ttyl.app/Contents/MacOS/'; }
[ $yes = 1 ] && [ $files_only = 0 ] && sleep 1

echo "== Launch agents"
for l in $labels; do gone "$L/LaunchAgents/$l.plist"; done

echo "== Data, profiles, mates' worktrees, logs"
gone "$L/Application Support/ttyl" "$H/ttyl" "$L/Logs/ttyl"

echo "== App caches, web view storage, preferences"
gone "$L/Caches/ttyl-app" "$L/WebKit/ttyl-app"
for id in $ids; do
  gone "$L/Caches/$id" "$L/WebKit/$id" "$L/HTTPStorages/$id" \
       "$L/Saved Application State/$id.savedState" \
       "$L/Preferences/$id.plist" "$L/Application Support/$id" "$L/Logs/$id"
done
[ $files_only = 1 ] || for id in $ids; do
  defaults read "$id" >/dev/null 2>&1 && run defaults delete "$id"
done

echo "== Keychain"
# Integration and GitHub tokens: service ai.warpy.ttyl, one item per account.
# Voice keys: "ttyl speech (<provider>)".
[ $files_only = 1 ] || for s in ai.warpy.ttyl "ttyl speech (openai)" "ttyl speech (elevenlabs)"; do
  n=0
  while security find-generic-password -s "$s" >/dev/null 2>&1; do
    acct=$(security find-generic-password -s "$s" 2>/dev/null | sed -n 's/.*"acct"<blob>="\(.*\)"/\1/p')
    if [ $yes = 1 ]; then
      security delete-generic-password -s "$s" >/dev/null 2>&1 || break
      echo "  removed: $s / $acct"
    else
      echo "  $s / $acct (and any more under that name)"
      break
    fi
    n=$((n + 1)); [ $n -gt 200 ] && break
  done
done

if [ $keep_app = 0 ]; then
  echo "== Privacy permissions (microphone, screen, input monitoring, automation)"
  for id in $ids; do run tccutil reset All "$id" 2>/dev/null; done

  echo "== Installer disk image and installed app"
  for v in /Volumes/ttyl /Volumes/ttyl\ *; do
    [ -d "$v" ] && run hdiutil detach "$v" -quiet
  done
  [ $files_only = 1 ] || gone /Applications/ttyl.app
  gone "$H/Applications/ttyl.app"
fi

if [ $claude = 1 ]; then
  echo "== Claude Code history of mates (~/.claude/projects)"
  for d in "$H/.claude/projects"/-Users-*-ttyl-profiles*; do
    gone "$d"
  done
fi

if [ $builds = 1 ]; then
  echo "== Build caches"
  gone "$L/Caches/ttyl" "$L/Caches/ttyl-target"
fi

if [ $yes = 1 ] && [ -n "$then_open" ]; then
  echo "Done. Opening $then_open for a first run."
  [ $files_only = 1 ] || open -n "$then_open"
elif [ $yes = 1 ]; then
  echo "Done. Start ttyl again (scripts/tauri.sh dev) for a first run."
  echo "A dev build gets its permissions through the app you launch it from (Terminal, your editor)."
  echo "If macOS doesn't ask again, remove that app under System Settings > Privacy & Security."
fi
