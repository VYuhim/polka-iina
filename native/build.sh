#!/bin/sh
set -eu
cd "$(dirname "$0")"
contents="../Polka.iinaplugin/ShelfWindow.app/Contents"
picker="$contents/Helpers/ShelfPicker.app/Contents"
tmp=$(mktemp -d "${TMPDIR:-/tmp}/shelf-build.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$contents/MacOS" "$contents/Resources" "$picker/MacOS"
sh build-audio.sh
go=${GO:-go}
export MACOSX_DEPLOYMENT_TARGET=12.0 CGO_ENABLED=1 GOWORK=off
for arch in arm64 x86_64; do
  xcrun swiftc -O -target "$arch-apple-macos11" CollectionPicker.swift ShelfWindow.swift -o "$tmp/window-$arch"
  xcrun swiftc -O -target "$arch-apple-macos11" CollectionPicker.swift ShelfPicker.swift -o "$tmp/picker-$arch"
  case $arch in x86_64) goarch=amd64;; *) goarch=$arch;; esac
  (cd torrent && GOARCH=$goarch "$go" build -mod=readonly -buildvcs=false -trimpath -ldflags="-s -w" -o "$tmp/torrent-$arch" .)
done
xcrun lipo -create "$tmp/window-arm64" "$tmp/window-x86_64" -output "$contents/MacOS/ShelfWindow"
xcrun lipo -create "$tmp/picker-arm64" "$tmp/picker-x86_64" -output "$picker/MacOS/ShelfPicker"
cp ShelfPicker-Info.plist "$picker/Info.plist"
codesign --force --sign - "$picker/.."
xcrun lipo -create "$tmp/torrent-arm64" "$tmp/torrent-x86_64" -output "$contents/MacOS/TorrentStream"
codesign --force --sign - "$contents/MacOS/TorrentStream"
(cd torrent && "$go" list -mod=readonly -buildvcs=false -deps -f '{{with .Module}}{{if .Version}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}' .) > "$tmp/modules"
python3 torrent/notices.py "$tmp/modules" "$("$go" env GOROOT)" "$contents/Resources/ThirdParty.txt"
cp Info.plist "$contents/Info.plist"
cp "/Applications/IINA.app/Contents/Resources/iina.icns" "$contents/Resources/iina.icns"
codesign --force --sign - "$contents/.."
