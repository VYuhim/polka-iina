#!/bin/sh
set -eu
run=$(mktemp -d "${TMPDIR:-/tmp}/polka-ui.XXXXXXXX")
export POLKA_UI_OUTPUT="$run/results"
export TMPDIR="$run/tmp"
mkdir "$TMPDIR"
trap 'rm -rf "$TMPDIR"' EXIT
echo "Playwright: $run"
if node_modules/.bin/playwright test --config tests/ui/playwright.config.cjs "$@"; then
  rm -rf "$run"
else
  status=$?
  echo "Результаты сохранены: $POLKA_UI_OUTPUT" >&2
  exit "$status"
fi
