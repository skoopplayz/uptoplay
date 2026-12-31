#!/usr/bin/env bash
# Installs dependencies and the Chromium build used by the cloud runner.
set -euo pipefail

cd "$(dirname "$0")"

echo "==> Installing Node.js packages"
npm install --no-audit --no-fund

echo "==> Installing Chromium for playwright-core"
npx playwright-core install chromium

if [ "$(id -u)" = "0" ]; then
  echo "==> Installing Chromium system libraries"
  npx playwright-core install-deps chromium
else
  echo "NOTE: run 'sudo npx playwright-core install-deps chromium' on the host if Chromium cannot start."
fi

echo "==> Done. Start with: npm start"
