#!/usr/bin/env bash
# Which parts of the repository a change touches, for job-level `if:` filters.
#   changed-paths.sh name='<ERE>' [name='<ERE>' ...]   writes name=true|false to $GITHUB_OUTPUT
# - pull_request: the run is checked out as a merge commit, so HEAD^1..HEAD is exactly the PR's change against its base.
# - push (to main, after a merge): PUSH_BEFORE..HEAD, PUSH_BEFORE being github.event.before, the commit the branch pointed to before
#   the push. A merge is one commit on main, so with the checkout's depth of 2 that commit is there and the diff is the merge's change.
#   A push whose earlier commit is not in the checkout (several commits at once, a new branch) cannot be read and answers true.
# Anything else (a dispatch) or a diff that cannot be read answers true: the filter only ever removes work that provably does not
# concern the job, it never hides a check.
set -euo pipefail
all=true files="" base=""
case "${GITHUB_EVENT_NAME:-}" in
  pull_request)
    if git rev-parse -q --verify 'HEAD^2' >/dev/null; then base='HEAD^1'; fi ;;
  push)
    before="${PUSH_BEFORE:-}"
    if [[ "$before" =~ ^[0-9a-f]{40}$ ]] && [[ "$before" != 0000000000000000000000000000000000000000 ]] \
      && git cat-file -e "${before}^{commit}" 2>/dev/null; then base="$before"; fi ;;
esac
if [ -n "$base" ] && files="$(git diff --name-only "$base" HEAD)"; then all=false; fi
for spec in "$@"; do
  name="${spec%%=*}" re="${spec#*=}"
  if $all || printf '%s\n' "$files" | grep -Eq "$re"; then v=true; else v=false; fi
  echo "$name=$v" >> "${GITHUB_OUTPUT:-/dev/stdout}"
  echo "$name=$v" >&2
done
