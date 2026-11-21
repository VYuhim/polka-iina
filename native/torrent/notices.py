"""Include license texts and the exact source versions used in the distributed helper."""

import sys
from pathlib import Path

modules, sdk, output = map(Path, sys.argv[1:])
with output.open("w", encoding="utf-8") as out:
    print("Go — https://go.dev/\n", (sdk / "LICENSE").read_text(), file=out)
    for entry in sorted(set(modules.read_text().splitlines()) - {""}):
        name, version, directory = entry.split(" ", 2)
        print(f"\n{name} {version}\nSource: https://pkg.go.dev/{name}@{version}\n", file=out)
        for text in sorted(Path(directory).iterdir()):
            if text.is_file() and text.name.lower().startswith(("license", "licence", "copying", "notice")):
                print(text.read_text(encoding="utf-8", errors="replace"), file=out)
