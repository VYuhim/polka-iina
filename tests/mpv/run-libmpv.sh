#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
frameworks=/Applications/IINA.app/Contents/Frameworks
run=$(mktemp -d "${TMPDIR:-/tmp}/polka-libmpv.XXXXXXXX")
trap 'rm -f "$run/mpv"; rmdir "$run"' EXIT
xcrun clang -Wall -Wextra tests/mpv/libmpv.c -L"$frameworks" -lmpv.2 -Wl,-rpath,"$frameworks" -o "$run/mpv"
POLKA_LIBMPV_RUNNER="$run/mpv" npm run test:mpv -- "$@"
