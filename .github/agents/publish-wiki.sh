#!/usr/bin/env bash
# Publishes Markdown files to this repository's GitHub wiki, in one commit.
#
#   publish-wiki.sh SRC:PAGE.md [SRC:PAGE.md ...]
#
# Env: WIKI_TOKEN (a personal access token that can push to the wiki: classic `public_repo`; the
# workflow token can't), REPO (owner/name), MESSAGE (commit message), IGNORE_PREFIX (optional: lines
# starting with this are ignored when deciding whether a page changed, e.g. a timestamp line).
# Pages are only added or replaced, never deleted. Unchanged pages make no commit.
set -euo pipefail
: "${WIKI_TOKEN:?WIKI_TOKEN is not set}" "${REPO:?REPO is not set}"
dir=$(mktemp -d)
if ! git clone -q --depth 1 "https://x-access-token:${WIKI_TOKEN}@github.com/${REPO}.wiki.git" "$dir" 2>/dev/null; then
  echo "::warning::Couldn't reach the wiki. Turn on Wikis, create its first page, and check the token has public_repo."
  exit 0
fi
body() { awk -v p="${IGNORE_PREFIX:-}" 'p == "" || index($0, p) != 1' "$1"; }
for pair in "$@"; do
  src=${pair%%:*}
  page=${pair#*:}
  case "$page" in */*|.*|"") echo "::error::Bad page name: $page"; exit 1 ;; esac
  if [ -f "$dir/$page" ] && cmp -s <(body "$dir/$page") <(body "$src"); then
    echo "$page: unchanged"
    continue
  fi
  cp "$src" "$dir/$page"
  echo "$page: updated"
done
cd "$dir"
if [ -z "$(git status --porcelain)" ]; then exit 0; fi
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git add -A
git commit -q -m "${MESSAGE:-Update from the repository}"
git push -q origin HEAD
