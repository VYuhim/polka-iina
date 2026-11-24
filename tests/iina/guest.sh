#!/bin/sh
# Internal entry point, run inside one disposable macOS GUI guest per invocation.
set -eu
scenario=${1:-resume}
case "$scenario" in resume|audio-native|audio-fallback) ;; *) echo "Неизвестный сценарий: $scenario" >&2; exit 2 ;; esac
case "${RUNNER_ENVIRONMENT:-}:${POLKA_TART_GUEST:-}" in
  github-hosted:*|*:1) ;;
  *) echo "Для локального запуска используйте npm run test:iina" >&2; exit 2 ;;
esac
root=$(pwd)
stage=$(mktemp -d "${TMPDIR:-/tmp}/polka-iina.XXXXXXXX")
stage=$(cd "$stage" && pwd -P)
plugins="$HOME/Library/Application Support/com.colliderli.iina/plugins"
id=local.iina.video-shelf
result="$plugins/.data/$id/resume-result.json"
test ! -e "$result" && test ! -e "$plugins/Polka.iinaplugin" || { echo "Нужен чистый образ VM" >&2; exit 2; }
app=/Applications/IINA.app
test "$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist")" = 1.5.1
mkdir -p "$stage/media" "$plugins/.preferences"
# Build and instrument a staging copy, never the checkout shared by agents.
tar --exclude=ShelfWindow.app --exclude=torrentstream -cf "$stage/source.tar" Polka.iinaplugin native
(cd "$stage" && tar -xf source.tar && sh native/build.sh)
plugin="$stage/Polka.iinaplugin"
if [ "$scenario" = resume ]; then
  cat "$root/tests/iina/resume-ui.js" >> "$plugin/ui/window.js"
  cat "$root/tests/iina/observe-player.js" >> "$plugin/player.js"
  sh "$root/tests/fixtures/audio-episode.sh" "$stage/media/2.mkv"
  cp "$stage/media/2.mkv" "$stage/media/1.mkv"
  python3 - "$plugins/.preferences/$id.plist" "$stage/media" <<'PY'
import json, plistlib, sys
prefs, folder = sys.argv[1:]
progress = {folder + "/2.mkv": dict(position=30, duration=90, watched=False, openedAt=1)}
with open(prefs, "xb") as f:
    plistlib.dump({k: json.dumps(v) for k, v in dict(
        libraryVersion=2, folders=[folder], selectedFolder=folder, progress=progress).items()}, f)
PY
  set -- python3 "$root/tests/iina/check_resume.py" "$result" "$stage/media/2.mkv"
else
  if [ "$scenario" = audio-native ]; then
    POLKA_AUDIO_READER="$plugin/ShelfWindow.app/Contents/MacOS/AudioTracks" python3 -B "$root/tests/iina/audio_reader.py"
  fi
  python3 -B "$root/tests/iina/audio_window.py" prepare "$stage" "$plugins" "$scenario"
  set -- python3 -B "$root/tests/iina/audio_window.py" check "$stage" "$plugins" "$scenario"
fi
mv "$plugin" "$plugins/Polka.iinaplugin"
defaults write com.colliderli.iina iinaEnablePluginSystem -bool true
defaults write com.colliderli.iina "PluginEnabled.$id" -bool true
defaults write com.colliderli.iina actionAfterLaunch -int 2
defaults write com.colliderli.iina pauseWhenOpen -bool true
defaults write com.colliderli.iina enableAdvancedSettings -bool true
defaults write com.colliderli.iina enableLogging -bool true
# As in a prepared Tart image, finish first-run setup before testing.
# Installing bundled plugins creates a player before Полка's global entry loads.
touch "${plugins%/plugins}/.firstLaunchAfter1.5.1" "${plugins%/plugins}/.installedDefaultPlugins"
defaults write com.colliderli.iina SUEnableAutomaticChecks -bool false
echo "Открываю IINA: $scenario"
open -a "$app"
if ! "$@"; then
  ps -axo pid,comm | grep -E '/(IINA|ShelfWindow|TorrentStream)$' >&2 || :
  python3 - <<'PY' >&2
from pathlib import Path
logs = (Path.home() / "Library/Logs/com.colliderli.iina").glob("*/iina.log")
latest = max(logs, key=lambda p: p.stat().st_mtime, default=None)
if latest:
    print("\n".join(latest.read_text(errors="replace").splitlines()[-60:]))
PY
  exit 1
fi
if [ "$scenario" = resume ]; then
  python3 "$root/tests/iina/check_audio.py" "$result" "$stage/media/2.mkv" Оригинал
fi
