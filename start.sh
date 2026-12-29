#!/bin/sh
# Starts Crewbench on a Mac or on Linux.
cd "$(dirname "$0")" || exit 1
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"; export PATH
if ! command -v node >/dev/null 2>&1; then echo "Crewbench needs Node.js 22 or newer. Get it at https://nodejs.org"; exit 1; fi
if [ "$(node -p 'parseInt(process.versions.node)')" -lt 22 ]; then echo "Your Node.js is too old. Get version 22 or newer at https://nodejs.org"; exit 1; fi
[ -d node_modules ] || npm install --no-audit --no-fund || exit 1
exec node src/main.js
