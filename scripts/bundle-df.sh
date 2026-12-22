#!/usr/bin/env bash
# Bundle Daily Fret's CURRENT chord detector (read-only use of its source) for the bench baseline.
# usage: scripts/bundle-df.sh /path/to/daily-fret [out.mjs]   (needs esbuild: npm i esbuild in a scratch dir, or npx)
set -euo pipefail
DF=${1:?usage: scripts/bundle-df.sh /path/to/daily-fret [out.mjs]}; OUT=${2:-$HOME/.cache/ear-engine-data/df-bundle.mjs}
T=$(mktemp -d); cat > "$T/entry.ts" <<EOF
export { ChordDetector } from '$DF/src/audio/detector';
export { CalibrationCollector, fitTemplates } from '$DF/src/audio/calibration';
EOF
npx --yes esbuild "$T/entry.ts" --bundle --format=esm --platform=node --outfile="$OUT"
echo "DF_BUNDLE=$OUT  (daily-fret @ $(git -C "$DF" rev-parse --short HEAD))"
