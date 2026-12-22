#!/usr/bin/env bash
# Checks out upstream release $1 with fork commit $2 merged onto it. Exits 1 if they do not merge.
set -euo pipefail

# The checkout removes this file, so bash must read all of it first.
main() {
  local base="$1" source="$2"
  git fetch --quiet --no-tags https://github.com/pingdotgg/t3code.git \
    "+refs/heads/main:refs/upstream/main" "+refs/tags/$base:refs/upstream/release"
  if ! git merge-base --is-ancestor "$(git merge-base refs/upstream/main "$source")" refs/upstream/release; then
    echo "The fork includes upstream changes newer than $base." >&2
    exit 1
  fi
  git config user.name "github-actions[bot]"
  git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
  echo 'apps/web/src/i18n/translations/*.json merge=nightly-catalog' > .git/info/attributes
  git config merge.nightly-catalog.driver 'jq -s add %B %A > %A.tmp && mv %A.tmp %A'
  git checkout --quiet --detach refs/upstream/release
  git merge --no-edit "$source"
}
main "$@"
exit
