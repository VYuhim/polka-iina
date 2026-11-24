#!/bin/sh
set -eu
cd "$(dirname "$0")"
frameworks=/Applications/IINA.app/Contents/Frameworks
output=../Polka.iinaplugin/ShelfWindow.app/Contents/MacOS/AudioTracks
mkdir -p "$(dirname "$output")"
xcrun clang -O2 -Wall -Wextra -fobjc-arc -mmacosx-version-min=12.0 -arch arm64 -arch x86_64 \
  AudioTracks.m -framework Foundation -L"$frameworks" -lmpv.2 -Wl,-rpath,"$frameworks" -o "$output"
codesign --force --sign - "$output"
