"""Prepare a clean guest, then check what its real WebView and reader observed."""
import hashlib
import json
import plistlib
import shlex
import shutil
import subprocess
import sys
import time
from pathlib import Path

from audio_media import make_episode


HERE = Path(__file__).resolve().parent
PLUGIN = "local.iina.video-shelf"


def string(data):
    return str(len(data)).encode() + b":" + data


def offline_torrent(stage, data, engine, first, second):
    # A private v1 torrent, without trackers. Only file 2 is in the download
    # catalog. The import and all subsequent disk lookups use the real engine.
    raw = first.read_bytes() + second.read_bytes()
    pieces = b"".join(hashlib.sha1(raw[i:i + 16384]).digest() for i in range(0, len(raw), 16384))
    files = b"".join(b"d6:lengthi%de4:pathl" % path.stat().st_size + string(name) + b"ee"
                     for path, name in [(first, b"1.mkv"), (second, b"2.mkv")])
    source = stage / "offline.torrent"
    source.write_bytes(b"d4:infod5:filesl" + files + b"e4:name" + string("Тихий океан".encode()) +
                       b"12:piece lengthi16384e6:pieces" + string(pieces) + b"7:privatei1eee")
    response = subprocess.check_output([engine, "import", data / "torrents", "mkv", source], text=True)
    info_hash = json.loads(response)["hash"]
    downloads = data / "downloads"
    dest = downloads / info_hash / "1/video/2.mkv"
    dest.parent.mkdir(parents=True)
    shutil.copyfile(second, dest)
    size = dest.stat().st_size
    job = dict(hash=info_hash, index=1, name="2.mkv", state="complete", have=size, size=size)
    (downloads / "library.json").write_text(json.dumps({"jobs": {f"polka-torrent://{info_hash}/1": job}}))
    return info_hash, dest


def append(path, code):
    with path.open("a") as f:
        f.write("\n" + code + "\n")


def prepare(stage, plugins, mode):
    folder, silent = stage / "Северный маршрут", stage / "Немое кино"
    folder.mkdir()
    silent.mkdir()
    first, second = folder / "2.mkv", folder / "10.mkv"
    make_episode(first, [("LostFilm", "rus"), ("Кубик в Кубе", "rus"), ("Оригинал", "eng")])
    make_episode(second, [("Другая студия", "rus")])
    make_episode(silent / "1.mkv", [])
    original = stage / "original.mkv"
    make_episode(original, [("Оригинал", "eng")])

    plugin = stage / "Polka.iinaplugin"
    bin_dir = plugin / "ShelfWindow.app/Contents/MacOS"
    data = plugins / ".data" / PLUGIN
    data.mkdir(parents=True)
    info_hash, downloaded = offline_torrent(stage, data, bin_dir / "TorrentStream", first, original)
    prefs = dict(libraryVersion=2, selectedFolder=str(folder), folders=[str(folder), str(silent)], torrents=[info_hash])
    with (plugins / ".preferences" / (PLUGIN + ".plist")).open("xb") as f:
        plistlib.dump({k: json.dumps(v) for k, v in prefs.items()}, f)

    append(plugin / "ui/window.js", (HERE / "audio-window-ui.js").read_text())
    append(plugin / "shelf-window.js", (HERE / "observe-audio-window.js").read_text())
    append(plugin / "player.js", '''
if (iina.global.getLabel() === "video-shelf") iina.file.write("@data/unexpected-player", "создан плеер Полки");
iina.event.on("iina.file-loaded", () => iina.file.write("@data/unexpected-player", "открыт файл"));
''')
    reader = bin_dir / "AudioTracks"
    reader.rename(bin_dir / "AudioTracks.real")
    reader.write_text("#!/bin/sh\nprintf '%s\\n' \"$1\" >> " + shlex.quote(str(data / "audio-reads")) +
                      '\nexec "$0.real" "$@"\n')
    reader.chmod(0o755)
    if mode == "audio-fallback":
        (bin_dir / "ShelfWindow").chmod(0o644)
    (stage / "expected-reads.json").write_text(json.dumps([str(first), str(downloaded), str(silent / "1.mkv")]))


def check(stage, plugins, mode):
    data = plugins / ".data" / PLUGIN
    result = data / "audio-window.json"
    deadline = time.monotonic() + 60
    sample = {}
    while time.monotonic() < deadline:
        if result.exists():
            sample = json.loads(result.read_text())
            if sample.get("phase") in ("done", "error"):
                break
        time.sleep(.1)
    assert sample.get("phase") == "done", f"Сценарий меню озвучки не завершился. Последнее наблюдение: {sample}"
    assert sample["native"] == (mode == "audio-native"), f"Открылся другой вариант окна: {sample}"
    wanted = [["По умолчанию", "LostFilm", "Кубик в Кубе", "Оригинал"], ["По умолчанию", "Оригинал"], ["По умолчанию"]]
    assert [s["rows"] for s in sample["seen"]] == wanted, sample
    for s, rows, choice in zip(sample["seen"], wanted, ["LostFilm", "Оригинал", None]):
        assert s["searching"] and s["checked"] == ["По умолчанию"] and s["before"] == s["after"], s
        assert s["button"] == "Озвучка: по умолчанию", s
        if choice:
            assert s["chosen"] == dict(button=f"Озвучка: {choice}", rows=rows, checked=[choice]), s
            assert s["reset"] == dict(button="Озвучка: по умолчанию", rows=rows, checked=["По умолчанию"]), s
    assert not (data / "audio-read-before-click").exists(), "Читатель запустился до первого открытия меню"
    assert not (data / "unexpected-player").exists(), "Просмотр запустился при поиске озвучек"
    reads = (data / "audio-reads").read_text().splitlines()
    expected = json.loads((stage / "expected-reads.json").read_text())
    assert len(reads) == len(expected) and all(Path(a).samefile(b) for a, b in zip(reads, expected)), reads
    jobs = json.loads((data / "downloads/library.json").read_text())["jobs"]
    assert len(jobs) == 1 and all(j["state"] == "complete" and not j.get("order") for j in jobs.values()), jobs
    print(f"{mode}: три меню, выбор и сброс без новых чтений; прогресс и очередь не изменились")


if __name__ == "__main__":
    action, stage, plugins, mode = sys.argv[1:]
    {"prepare": prepare, "check": check}[action](Path(stage), Path(plugins), mode)
