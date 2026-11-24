#!/bin/sh
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd -P)
image=polka-playback-tests:local
docker --context colima build -t "$image" - < "$root/tests/colima/Dockerfile"
# Read-only checkout; Linux npm dependencies and media live only in this run.
docker --context colima run --rm --init --shm-size=1g \
  --mount "type=bind,source=$root,target=/checkout,readonly" \
  "$image" sh -ec '
    tar -C /checkout --exclude=ShelfWindow.app -cf - Polka.iinaplugin native tests package.json package-lock.json | tar -xf -
    npm ci --no-audit --no-fund && npm test && npm run test:mpv
  '
