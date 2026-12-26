#!/usr/bin/env bash
# Checks out upstream release $1 with fork commit $2 merged onto it. Exits 1 if they do not merge.
# For a local resolution, use --into-fork <upstream-ref> on the fork branch.
set -euo pipefail

# The upstream checkout has no fork scripts. Keep the driver outside the checkout for this merge.
driver_dir="$(mktemp -d "$(git rev-parse --absolute-git-dir)/catalogs.XXXXXXXX")"
trap 'rm -f "$driver_dir/attributes" "$driver_dir/merge.cjs"; rmdir "$driver_dir"' EXIT
cp .github/scripts/merge-catalogs.cjs "$driver_dir/merge.cjs"
echo 'apps/*/src/i18n/translations/*.json merge=nightly-catalog' > "$driver_dir/attributes"

git_with_catalogs() {
  CATALOG_DRIVER="$driver_dir/merge.cjs" git -c core.attributesFile="$driver_dir/attributes" \
    -c 'merge.nightly-catalog.driver=node "$CATALOG_DRIVER" %O %A %B %P' "$@"
}

# The checkout removes this file, so bash must read all of it first.
main() {
  if [ "$1" = --into-fork ]; then
    git_with_catalogs merge --no-ff --no-commit "$2"
    return
  fi
  local base="$1" source="$2"
  git fetch --quiet --no-tags https://github.com/pingdotgg/t3code.git \
    "+refs/heads/main:refs/upstream/main" "+refs/tags/$base:refs/upstream/release"
  if ! git merge-base --is-ancestor "$(git merge-base refs/upstream/main "$source")" refs/upstream/release; then
    echo "The fork includes upstream changes newer than $base." >&2
    exit 1
  fi
  git checkout --quiet --detach refs/upstream/release
  git_with_catalogs -c user.name="github-actions[bot]" \
    -c user.email="41898282+github-actions[bot]@users.noreply.github.com" merge --no-edit "$source"
}
main "$@"
exit
