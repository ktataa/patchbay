#!/bin/bash
# Makes a release of the engine's ready-made files, for setup.sh to download: builds everything from source (--rebuild: the
# kernel and base image too), packs the files the engine runs on into dist/patchguard-engine-<tag>.tar, and writes
# release.txt: where that file will be (this repository's GitHub release <tag>) and the sums setup.sh checks.
# Publishing stays yours, in this order: commit release.txt, tag that commit <tag>, push the tag, upload the file to it.
#   patchguard/engine/release.sh <tag> [--rebuild]
set -euo pipefail
cd "$(dirname "$0")"
tag=${1:-}
[[ "$tag" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] || { echo "usage: release.sh <tag> [--rebuild]   (a tag: letters, digits, dots, dashes)" >&2; exit 2; }
repo=$(git remote get-url origin | sed -E 's#^(git@github\.com:|https://github\.com/)##; s#\.git$##')
[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "release.sh: origin isn't a GitHub repository ($repo)." >&2; exit 1; }

./setup.sh "$([ "${2:-}" = --rebuild ] && echo --rebuild || echo --build)"

FILES=(target/release/pg-vm target/initrd.cpio kernel/out/Image image/out/rootfs.squashfs image/out/bins.txt)
name="patchguard-engine-$tag.tar"
mkdir -p dist
# The files only (no folder entries, no Mac metadata): setup.sh accepts exactly this list.
COPYFILE_DISABLE=1 tar --no-mac-metadata --no-xattrs -cf "dist/$name" "${FILES[@]}"
{
  echo "# The engine's ready-made files for this version, made by release.sh: setup.sh downloads them and checks every sum."
  echo "url https://github.com/$repo/releases/download/$tag/$name"
  echo "sha256 $(shasum -a 256 "dist/$name" | cut -d' ' -f1)"
  for f in "${FILES[@]}"; do echo "file $(shasum -a 256 "$f" | cut -d' ' -f1) $f"; done
} > release.txt

cat <<EOF

Made dist/$name ($(du -h "dist/$name" | cut -f1 | tr -d ' ')) and release.txt. To publish:
  git add release.txt && git commit -m "Engine release $tag"
  git tag $tag && git push origin HEAD $tag
  gh release create $tag "$(pwd)/dist/$name" --title "Patchguard engine $tag"
EOF
