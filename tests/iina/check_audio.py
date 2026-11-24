"""Assert the audible track in the specified episode, as reported by mpv."""
import json
import sys
import time
from pathlib import Path


def check_track(result, episode, title):
    deadline = time.monotonic() + 15
    sample = {}
    while time.monotonic() < deadline:
        if result.exists():
            sample = json.loads(result.read_text())
            if sample.get("path") == episode and sample.get("audio") == title:
                print(f"Озвучка {episode}: {title}")
                return
        time.sleep(.1)
    sys.exit(f"Ожидалась озвучка «{title}» в {episode}; последний отсчёт mpv: {sample}")


if __name__ == "__main__":
    check_track(Path(sys.argv[1]), *sys.argv[2:])
