#!/bin/sh
# Re-renders every image in ../shots. Needs Node, `npm install` here, and cwebp.
# Set CHROME to a Chromium binary if Playwright has none of its own.
# shoot.js runs first; shoot-onboarding.js then overwrites its onboarding shots with the current import timings.
set -e
cd "$(dirname "$0")"; P=..
node shoot.js $P && node shoot-onboarding.js $P && node col.js $P && node stream.js $P && node ios.js $P
for f in $P/shots/*.png; do cwebp -quiet -q 72 -m 6 "$f" -o "${f%.png}.webp" && rm "$f"; done
