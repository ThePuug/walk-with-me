#!/usr/bin/env bash
# Fetches the places into places/: the repo that lists them, at $REF, and its submodules. Each is private and has a read-only deploy key.
# The logs here are public: git prints nothing, not even the title of a commit, unless something fails.
set -euo pipefail
keys=$(mktemp -d); trap 'rm -rf "$keys"' EXIT
echo "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl" > "$keys/known"      # GitHub's host key, https://api.github.com/meta
as() {      # as NAME git-arguments: with the key in $NAME_KEY
  local k="${1^^}_KEY"; (umask 077; printf '%s\n' "${!k}" > "$keys/key")
  GIT_SSH_COMMAND="ssh -i $keys/key -o IdentitiesOnly=yes -o UserKnownHostsFile=$keys/known" git "${@:2}"
}
git init -q places; cd places
as places fetch -q --depth 1 "git@github.com:$REPO.git" "$REF"
git checkout -q --detach FETCH_HEAD
for m in $(git config -f .gitmodules --get-regexp '\.path$' | cut -d' ' -f2); do
  k="${m^^}_KEY"; [ -n "${!k:-}" ] || continue      # a job that only publishes gets no keys of the models
  git config "submodule.$m.url" "git@github.com:${REPO%/*}/$(basename "$(git config -f .gitmodules "submodule.$m.url")")"
  as "$m" submodule --quiet update --init --depth 1 "$m"
done
