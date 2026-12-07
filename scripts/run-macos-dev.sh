#!/bin/sh
set -eu

executable=$(node "$(dirname "$0")/prepare-macos-dev.mjs" "$1")
shift
# E3-LOCAL: stable signature so keychain ACLs survive rebuilds (not to be committed).
codesign -f -s 8E350928D3C20BD0B2BFAD6E58C5120872F7E5CB "$(dirname "$executable")/../.." >&2 || true
export LOMI_DEV_BUNDLE=1
exec "$executable" "$@"
