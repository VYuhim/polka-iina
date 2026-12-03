#!/usr/bin/env bash
set -euo pipefail
version=$1
tag="v$version"
asset="Polka-$version.iinaplgz"
release=$(bash .github/scripts/find-release.sh "$tag")
if [[ $(jq -r '.draft' <<< "$release") == false ]]; then
  echo "$tag уже опубликован."
  exit 0
fi

# An existing tag wins over --target in the Releases API. Never attach a
# package built from a different commit, including for annotated tags.
tag_sha=$(git ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}" | awk 'END {print $1}')
if [[ -n $tag_sha && $tag_sha != "$GITHUB_SHA" ]]; then
  echo "::error::Тег $tag уже указывает на другой коммит: $tag_sha."
  exit 1
fi

if [[ $release == null ]]; then
  notes="$RUNNER_TEMP/release-notes.md"
  awk -v heading="### $version" '/^### / { selected = ($0 == heading); next } selected' CHANGELOG.md > "$notes"
  printf '\n**Установка:** скачайте `%s` и откройте его в IINA.\n' "$asset" >> "$notes"
  gh release create "$tag" --draft --target "$GITHUB_SHA" --title "Полка $version" --notes-file "$notes"
elif [[ $(jq -r '.target_commitish' <<< "$release") != "$GITHUB_SHA" ]]; then
  echo "::error::У $tag есть черновик для другого коммита. Проверьте его перед публикацией."
  exit 1
fi

gh release upload "$tag" "$asset" --clobber
gh release edit "$tag" --draft=false
