"""Check the actual paused mpv position, allowing one frame of the 5 fps fixture."""
import json
import sys
import time
from pathlib import Path


def resumed(sample, expected_file):
    position = sample.get("position")
    return (
        sample.get("stable") is True
        and sample.get("paused") is True
        and sample.get("seeking") is False
        and sample.get("path")
        and Path(sample["path"]).resolve() == expected_file
        and isinstance(position, (int, float))
        and abs(position - 30) <= 1 / 5
    )


def main(result, expected_file):
    deadline = time.monotonic() + 60
    sample = {}
    while time.monotonic() < deadline:
        if result.exists():  # iina.file.write atomically replaces the snapshot.
            sample = json.loads(result.read_text())
            if resumed(sample, expected_file):
                print(f"Возобновление в IINA: {sample}")
                return
        time.sleep(.1)
    sys.exit(f"Не подтверждена перемотка на 00:30. Последний отсчёт mpv: {sample or 'нет события file-loaded'}")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]).resolve())
