#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
echo "release v$VERSION"
npm test
mkdir -p dist
npm pack --pack-destination dist >/dev/null
TGZ="dist/dsh-android-root-shell-${VERSION}.tgz"
[ -f "$TGZ" ] || { echo "missing $TGZ"; exit 1; }
git add -A
if ! git diff --cached --quiet; then
  git commit -m "release: v${VERSION}"
fi
if ! git rev-parse -q --verify "refs/tags/v${VERSION}" >/dev/null; then
  git tag "v${VERSION}"
fi
if git remote get-url origin >/dev/null 2>&1; then
  git push origin HEAD
  git push origin "v${VERSION}"
else
  echo "no origin remote; local commit and tag created"
fi
