#!/bin/sh
set -eu
cd "$RUNNER_TEMP"
curl --fail --location --silent --show-error --retry 3 -o IINA.dmg \
  https://github.com/iina/iina/releases/download/v1.5.1/IINA.v1.5.1.dmg
echo 'f414507ec60bcfeda3a9f539f74470253e31b619d031e7a9e9a71519da1598cd  IINA.dmg' | shasum -a 256 -c -
hdiutil attach -nobrowse -readonly -mountpoint "$RUNNER_TEMP/image" IINA.dmg
trap 'hdiutil detach "$RUNNER_TEMP/image"' EXIT
ditto "$RUNNER_TEMP/image/IINA.app" /Applications/IINA.app
