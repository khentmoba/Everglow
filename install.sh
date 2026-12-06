#!/usr/bin/env bash
# Everglow fresh-machine setup (macOS/Linux): check Node 22+, install deps for all three packages.
# Secrets/env are never created here — follow README.md "Setup" (Firebase secrets + local assets/env.txt).
set -euo pipefail

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js not found. Install Node 22 LTS from https://nodejs.org, then re-run install.sh." >&2
  exit 1
fi
node_major="$(node --version | sed -E 's/^v([0-9]+).*/\1/')"
if [ "$node_major" -lt 22 ]; then
  echo "Everglow needs Node 22+ (found v$node_major). Upgrade Node, then re-run install.sh." >&2
  exit 1
fi

for dir in react functions cloudflare; do
  echo "Installing $dir dependencies..."
  npm --prefix "$dir" ci
done

echo "Done. Next: configure secrets per README.md, then run: npm --prefix react run build"
echo "For deploys, merge to main (CI deploys) or run ./deploy.ps1 manually on Windows."
