#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"
if [ ! -d node_modules ]; then
  echo "Dependencies are missing. Install the project's Node.js dependencies locally before starting."
  exit 1
fi
npm start
