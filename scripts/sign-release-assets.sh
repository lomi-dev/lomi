#!/usr/bin/env bash
# Signs the updater artifacts of a draft release and uploads `<asset>.pqsig` next to them.
# Usage: LOMI_PQ_SIGN=<tool> LOMI_RELEASE_PQ_DESKTOP_KEY=<key> scripts/sign-release-assets.sh vX.Y.Z
set -euo pipefail
tag="$1"
public=$(python3 "$(dirname "$0")/updater-public-key.py")
assets=$(mktemp -d)
trap 'rm -rf "$assets"' EXIT

gh release download "$tag" --dir "$assets" --pattern '*.sig' --pattern latest.json
for sig in "$assets"/*.sig; do
  artifact="${sig%.sig}"
  gh release download "$tag" --dir "$assets" --pattern "$(basename "$artifact")"
  "$LOMI_PQ_SIGN" sign --kind desktop-artifact --key-env LOMI_RELEASE_PQ_DESKTOP_KEY "$artifact"
  "$LOMI_PQ_SIGN" verify --kind desktop-artifact --public-key "$public" "$artifact"
done

# An update without its signature is refused by the app, so check every advertised URL.
jq -r '.platforms[].url' "$assets/latest.json" | sort -u | while read -r url; do
  test -f "$assets/$(basename "$url").pqsig" || { echo "No post-quantum signature for $url." >&2; exit 1; }
done
gh release upload "$tag" "$assets"/*.pqsig --clobber
