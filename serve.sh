#!/bin/sh
# Builds app/, serves Chord Feature on http://localhost and opens it. YouTube refuses to embed in pages opened from disk,
# and installing it as an app needs it served once. Keep the port: settings are stored per address.
cd "$(dirname "$0")" || exit 1
if command -v node >/dev/null 2>&1; then
  node build.js || exit 1
elif [ ! -f app/index.html ]; then
  echo "app/ hasn't been built yet: install Node.js and run this again" >&2; exit 1
fi
PORT="${1:-8000}"
URL="http://localhost:$PORT/app/"
( sleep 1; xdg-open "$URL" >/dev/null 2>&1 || open "$URL" >/dev/null 2>&1 || echo "Open $URL" ) &
exec python3 -m http.server "$PORT" --bind 127.0.0.1
