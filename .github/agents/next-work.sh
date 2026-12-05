#!/usr/bin/env bash
# Picks the next issue for the builder agent, deterministically, so no model time is spent deciding.
#
#   1. Wait if an agent PR is open, or an issue is already `in progress`.
#   2. Take the lowest open version milestone (vMAJOR.MINOR.PATCH…) that still has open issues.
#   3. Wait if any of its issues aren't planned yet or need more info (it builds milestones in order).
#   4. Pick the lowest-numbered planned issue whose `agent:depends-on` issues are all closed and that
#      an approver has approved (see trust.sh buildable). Otherwise wait for approval.
#
# Writes action=build|wait|idle, issue, milestone and reason to $GITHUB_OUTPUT (or stdout).
# Needs: gh (authenticated), jq. Env: REPO (owner/name). DRY_RUN=1 skips labelling.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="${REPO:?set REPO=owner/name}"
OUT="${GITHUB_OUTPUT:-/dev/stdout}"
emit() { { echo "action=$1"; echo "issue=${2:-}"; echo "milestone=${3:-}"; echo "reason=$4"; } >> "$OUT"; echo "→ $1: $4" >&2; exit 0; }

open_pr=$(gh api "repos/$REPO/pulls?state=open&per_page=100" \
  --jq '[.[] | select(any(.labels[]; .name == "agent"))][0].number // empty')
[ -n "$open_pr" ] && emit wait "" "" "Agent PR #$open_pr is waiting for review."

busy=$(gh api "repos/$REPO/issues?state=open&labels=in%20progress&per_page=100" \
  --jq '[.[] | select(.pull_request | not)][0].number // empty')
[ -n "$busy" ] && emit wait "$busy" "" "Issue #$busy is in progress with no open agent PR. A person should check it and remove the label to retry."

# Open version milestones with open issues, lowest version first.
milestones=$(gh api "repos/$REPO/milestones?state=open&per_page=100" --jq '
  [ .[] | select(.open_issues > 0)
        | (.title | capture("^v(?<a>[0-9]+)\\.(?<b>[0-9]+)\\.(?<c>[0-9]+)")) as $v
        | {number, title, key: [($v.a|tonumber), ($v.b|tonumber), ($v.c|tonumber)]} ]
  | sort_by(.key) | .[] | "\(.number)\t\(.title)"' 2>/dev/null || true)
[ -z "$milestones" ] && emit idle "" "" "No open version milestones with open issues."

while IFS=$'\t' read -r num title; do
  issues=$(gh api "repos/$REPO/issues?state=open&milestone=$num&per_page=100" --jq '
    [ .[] | select(.pull_request | not)
          | {number, labels: [.labels[].name]}
          | select(.labels | index("no-agent") | not) ]')
  [ "$(jq length <<<"$issues")" = 0 ] && continue   # only human-owned work left: move on

  unready=$(jq -r '[ .[] | select((.labels | index("planned") | not) or (.labels | index("more info needed"))) | "#\(.number)" ] | join(", ")' <<<"$issues")
  [ -n "$unready" ] && emit wait "" "$title" "$title is waiting on planning or answers for $unready."

  awaiting=""
  for n in $(jq -r 'sort_by(.number) | .[].number' <<<"$issues"); do
    deps=$(gh api "repos/$REPO/issues/$n/comments?per_page=100" --jq '
      [ .[] | select(.user.login == "github-actions[bot]" and (.body | startswith("<!-- agent:planner -->"))) ][-1].body // ""' \
      | grep -oE 'agent:depends-on=[0-9,]+' | cut -d= -f2 | tr ',' ' ' || true)
    blocked=""
    for d in $deps; do
      state=$(gh api "repos/$REPO/issues/$d" --jq .state 2>/dev/null || echo open)
      [ "$state" = open ] && blocked="$blocked #$d"
    done
    [ -n "$blocked" ] && continue
    if ! "$HERE/trust.sh" buildable "$n"; then awaiting="$awaiting #$n"; continue; fi
    [ "${DRY_RUN:-0}" = 1 ] || gh api -X POST "repos/$REPO/issues/$n/labels" -f 'labels[]=in progress' >/dev/null
    emit build "$n" "$title" "Building #$n from $title."
  done
  [ -n "$awaiting" ] && emit wait "" "$title" "$title is waiting for your approval (add the approved label after reading the plan) on:$awaiting."
  emit wait "" "$title" "Every remaining issue in $title depends on something still open."
done <<<"$milestones"

emit idle "" "" "Nothing to build."
