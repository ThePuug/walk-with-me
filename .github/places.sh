#!/usr/bin/env bash
# Fetches the places into places/: the repo that lists them, at $REF, and its submodules. Each is private and has a read-only deploy key.
# Others may write to those repos, but not to this one, and the logs here are public. So:
# - git prints nothing, not even the title of a commit, unless something fails.
# - Nothing from there is run here. It is data: the names of the submodules stand here, and browser tests they bring are taken away.
set -euo pipefail
keys=$(mktemp -d); trap 'rm -rf "$keys"' EXIT
echo "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl" > "$keys/known"      # GitHub's host key, https://api.github.com/meta
as() {      # as KEY git-arguments
  (umask 077; printf '%s\n' "$1" > "$keys/key")
  GIT_SSH_COMMAND="ssh -i $keys/key -o IdentitiesOnly=yes -o UserKnownHostsFile=$keys/known" git "${@:2}"
}
git init -q places; cd places
as "$PLACES_KEY" fetch -q --depth 1 "git@github.com:$REPO.git" "$REF"
git checkout -q --detach FETCH_HEAD
submodule() {      # name, key. A job that only publishes gets no keys of the models
  [ -n "$2" ] || return 0
  git config "submodule.$1.url" "git@github.com:${REPO%-places}-$1.git"
  as "$2" submodule --quiet update --init --depth 1 "$1"
}
submodule villa "${VILLA_KEY:-}"
submodule apartment "${APARTMENT_KEY:-}"
submodule mansion "${MANSION_KEY:-}"
rm -rf e2e
echo "commit=$(git rev-parse HEAD)" >> "$GITHUB_OUTPUT"
