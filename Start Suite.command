#!/bin/bash
set -eu
cd "$(dirname "$0")"
if command -v node >/dev/null 2>&1; then
  runtime=node
elif test -x /Applications/ChatGPT.app/Contents/Resources/node; then
  runtime=/Applications/ChatGPT.app/Contents/Resources/node
else
  echo "Install Node.js 22.16 or later from nodejs.org, then reopen Start Suite."
  read -r -p "Press Return to close."
  exit 1
fi
exec "$runtime" bridge/server.mjs
