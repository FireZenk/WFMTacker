#!/usr/bin/env bash
# Usage: ./bump.sh [patch|minor|major]
# Default: patch

set -e

TYPE=${1:-patch}

if ! command -v jq &>/dev/null; then
  echo "Error: jq is required (brew install jq)" >&2
  exit 1
fi

CURRENT=$(jq -r '.version' manifest.json)
IFS='.' read -r MAJOR MINOR PATCH <<< "$CURRENT"

case $TYPE in
  major) MAJOR=$((MAJOR+1)); MINOR=0; PATCH=0 ;;
  minor) MINOR=$((MINOR+1)); PATCH=0 ;;
  patch) PATCH=$((PATCH+1)) ;;
  *)
    echo "Usage: $0 [patch|minor|major]" >&2
    exit 1
    ;;
esac

NEW="$MAJOR.$MINOR.$PATCH"

jq ".version = \"$NEW\"" manifest.json > manifest.tmp.json && mv manifest.tmp.json manifest.json
if [ -f package.json ]; then
  jq ".version = \"$NEW\"" package.json > package.tmp.json && mv package.tmp.json package.json
fi
echo "Bumped $CURRENT → $NEW"

git add manifest.json package.json

# Refresh the item list bundled for the panel search autocomplete
if ./update-items.sh; then
  git add items-data.json
else
  echo "Could not refresh items-data.json — keeping the current list"
fi

# Update CHANGELOG.md. What is written by hand under [Unreleased] becomes the
# section of this version; with nothing there, git-cliff writes it from the
# commits. Sections of earlier versions are never rewritten.
HEADING="## [$NEW] - $(date +%F)"
COMMITS=""
if command -v git-cliff &>/dev/null; then
  COMMITS=$(git-cliff --unreleased --tag "v$NEW" --strip header)
fi

if awk '/^## /{on = /^## \[Unreleased\]/; next} on && NF && !/^###/{found = 1} END{exit !found}' CHANGELOG.md; then
  awk -v heading="$HEADING" '/^## \[Unreleased\]/ && !done {print heading; done = 1; next} {print}' \
    CHANGELOG.md > CHANGELOG.tmp.md && mv CHANGELOG.tmp.md CHANGELOG.md
  git add CHANGELOG.md
  echo "CHANGELOG.md: [Unreleased] is now $NEW"
  if [ -n "$COMMITS" ]; then
    echo "Commits in this version, in case one is missing from it:"
    echo "$COMMITS" | grep '^- ' | sed 's/^/  /' || true
  fi
elif [ -n "$COMMITS" ]; then
  {
    echo "# Changelog"
    echo "$COMMITS"
    echo ""
    awk '/^## /{on = !/^## \[Unreleased\]/} on' CHANGELOG.md
  } > CHANGELOG.tmp.md && mv CHANGELOG.tmp.md CHANGELOG.md
  git add CHANGELOG.md
  echo "CHANGELOG.md: $NEW written from the commits"
else
  echo "Nothing under [Unreleased] and no git-cliff — skipping CHANGELOG.md (brew install git-cliff)"
fi

git commit -m "chore(release): v$NEW"
git tag "v$NEW"

echo ""
echo "Done. To release:"
echo "  git push && git push --tags"
