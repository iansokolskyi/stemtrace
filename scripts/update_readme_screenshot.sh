#!/bin/sh
# Copies the pinned Playwright visual baseline of the Overview into the README image.
# Regenerate the baselines first: cd src/stemtrace/server/ui/frontend && npm run test:visual:update
set -eu
cd "$(dirname "$0")/.."
cp src/stemtrace/server/ui/frontend/tests/visual.spec.ts-snapshots/overview-light-1280-visual-linux.png docs/images/overview.png
