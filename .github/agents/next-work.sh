#!/usr/bin/env bash
# Picks the next issue for the builder agent, deterministically, so no model time is spent deciding.
#
#   1. Wait if a non-draft, non-`on-hold` agent PR is open. An issue still `in progress` with no open PR means the last
#      builder run ended without one (runs are serialised, so none is active now): retry it once
#      (`<!-- agent:builder retry=1 -->`), then label it `builder-stuck`, tell Tom and move on.
#      `on-hold` issues are skipped everywhere below (like `no-agent` and `builder-stuck`).
#   2. `expedite` issues go first, in any milestone or none: planned, approved (trust.sh buildable),
#      dependencies closed, not held. The lowest number wins. An unapproved one is only noted.
#   3. Take the lowest open version milestone (vMAJOR.MINOR.PATCH…) that still has open issues.
#   4. Wait if any of its issues aren't planned yet or need more info (it builds milestones in order).
#      A milestone whose remaining issues are all on hold is skipped.
#   5. Pick the lowest-numbered planned issue whose `agent:depends-on` issues are all closed and that
#      an approver has approved (see trust.sh buildable). Otherwise wait for approval.
#
# Writes action=build|wait|idle, issue, milestone and reason to $GITHUB_OUTPUT (or stdout). The
# reason also names the open `on-hold` items skipped and any expedite issue waiting for approval.
# Needs: gh (authenticated), jq. Env: REPO (owner/name). DRY_RUN=1 skips labels and comments.
# APPROVERS (default tomschenkjr, from AGENT_APPROVERS) are @-mentioned when an issue gets stuck.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="${REPO:?set REPO=owner/name}"
OUT="${GITHUB_OUTPUT:-/dev/stdout}"
NOTE=""   # appended to every decision: held items skipped, expedite issues waiting for approval
emit() { local r="$4$NOTE"; { echo "action=$1"; echo "issue=${2:-}"; echo "milestone=${3:-}"; echo "reason=$r"; } >> "$OUT"; echo "→ $1: $r" >&2; exit 0; }

# Open issues and PRs a maintainer has put on hold: named in the summary, skipped below.
held=$(gh api "repos/$REPO/issues?state=open&labels=on-hold&per_page=100" \
  --jq '[.[] | "#\(.number)"] | join(", ")' 2>/dev/null || true)
[ -n "$held" ] && NOTE="$NOTE Skipped on-hold: $held."
if [ "${DRY_RUN:-0}" != 1 ]; then
  gh label create on-hold --repo "$REPO" --color 6A737D \
    --description "Paused by a maintainer (bug, security concern, reprioritised). Agents skip it" >/dev/null 2>&1 || true
  gh label create expedite --repo "$REPO" --color D93F0B \
    --description "Build next, ahead of milestone order. Still needs approved" >/dev/null 2>&1 || true
fi

open_pr=$(gh api "repos/$REPO/pulls?state=open&per_page=100" \
  --jq '[.[] | select(any(.labels[]; .name == "agent") and (any(.labels[]; .name == "on-hold") | not) and (.draft | not))][0].number // empty')
[ -n "$open_pr" ] && emit wait "" "" "Agent PR #$open_pr is waiting for review."

RUN_URL="${GITHUB_SERVER_URL:-https://github.com}/$REPO/actions/runs/${GITHUB_RUN_ID:-0}"
MENTION=$(tr ',' '\n' <<<"${AGENT_APPROVERS:-tomschenkjr}" | sed '/^$/d; s/^/@/' | paste -sd' ' -)

busy_list=$(gh api "repos/$REPO/issues?state=open&labels=in%20progress&per_page=100" \
  --jq '[.[] | select((.pull_request | not) and (any(.labels[]; .name == "on-hold") | not))] | sort_by(.number) | .[] | "\(.number)\t\(.milestone.title // "")"')
while IFS=$'\t' read -r busy busy_ms; do
  [ -z "$busy" ] && continue
  # Retry marker posted by a bot since the last time this issue was marked stuck.
  retried=$(gh api "repos/$REPO/issues/$busy/comments?per_page=100" --jq '
    [ .[] | select(.user.login == "github-actions[bot]" or .user.login == "claude[bot]") ] as $c
    | ([ $c | to_entries[] | select(.value.body | contains("<!-- agent:builder stuck -->")) | .key ] | last // -1) as $s
    | [ $c | to_entries[] | select(.key > $s and (.value.body | contains("<!-- agent:builder retry=1 -->"))) ] | length')
  if [ "${retried:-0}" = 0 ]; then
    [ "${DRY_RUN:-0}" = 1 ] || gh issue comment "$busy" --repo "$REPO" --body \
      "<!-- agent:builder retry=1 -->
The previous builder run ended without opening a PR or asking a question. This run ($RUN_URL) retries the issue once."
    emit build "$busy" "$busy_ms" "Retrying #$busy: it was in progress with no open agent PR."
  fi
  echo "→ #$busy is still stuck after a retry: marking builder-stuck." >&2
  if [ "${DRY_RUN:-0}" != 1 ]; then
    gh api -X DELETE "repos/$REPO/issues/$busy/labels/in%20progress" >/dev/null || true
    gh label create builder-stuck --repo "$REPO" --color B60205 \
      --description "Builder retried and produced no PR; a person must look" >/dev/null 2>&1 || true
    gh api -X POST "repos/$REPO/issues/$busy/labels" -f 'labels[]=builder-stuck' >/dev/null
    gh issue comment "$busy" --repo "$REPO" --body \
      "<!-- agent:builder stuck -->
$MENTION: the builder retried this issue and still ended without a PR. I removed \`in progress\` and added \`builder-stuck\`, so the queue moves on without it. Check the run logs (latest: $RUN_URL), fix the cause, then remove \`builder-stuck\` to let the builder try again."
  fi
done <<<"$busy_list"

# Open issues among an issue's planner `agent:depends-on` list (space-separated), if any.
open_deps() {
  local deps d state blocked=""
  deps=$(gh api "repos/$REPO/issues/$1/comments?per_page=100" --jq '
    [ .[] | select(.user.login == "github-actions[bot]" and (.body | startswith("<!-- agent:planner -->"))) ][-1].body // ""' \
    | grep -oE 'agent:depends-on=[0-9,]+' | cut -d= -f2 | tr ',' ' ' || true)
  for d in $deps; do
    state=$(gh api "repos/$REPO/issues/$d" --jq .state 2>/dev/null || echo open)
    [ "$state" = open ] && blocked="$blocked #$d"
  done
  echo "$blocked"
}

# Expedite: planned issues in any milestone (or none), lowest number first. An unapproved one
# doesn't stop the normal order; it is only mentioned in the summary.
expedite=$(gh api "repos/$REPO/issues?state=open&labels=expedite&per_page=100" --jq '
  [ .[] | select(.pull_request | not) | {number, milestone: (.milestone.title // ""), labels: [.labels[].name]}
        | select((.labels | index("planned"))
                 and (.labels | index("on-hold") | not) and (.labels | index("no-agent") | not)
                 and (.labels | index("builder-stuck") | not)) ]
  | sort_by(.number) | .[] | "\(.number)\t\(.milestone)"' 2>/dev/null || true)
while IFS=$'\t' read -r n ms; do
  [ -z "$n" ] && continue
  [ -n "$(open_deps "$n")" ] && continue
  if ! "$HERE/trust.sh" buildable "$n"; then
    NOTE="$NOTE Expedite #$n is waiting for your approval."
    continue
  fi
  [ "${DRY_RUN:-0}" = 1 ] || gh api -X POST "repos/$REPO/issues/$n/labels" -f 'labels[]=in progress' >/dev/null
  emit build "$n" "$ms" "Building expedited #$n ahead of milestone order."
done <<<"$expedite"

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
          | select((.labels | index("no-agent") | not) and (.labels | index("builder-stuck") | not) and (.labels | index("on-hold") | not)) ]')
  [ "$(jq length <<<"$issues")" = 0 ] && continue   # only human-owned work left: move on

  unready=$(jq -r '[ .[] | select((.labels | index("planned") | not) or (.labels | index("more info needed"))) | "#\(.number)" ] | join(", ")' <<<"$issues")
  [ -n "$unready" ] && emit wait "" "$title" "$title is waiting on planning or answers for $unready."

  awaiting=""
  for n in $(jq -r 'sort_by(.number) | .[].number' <<<"$issues"); do
    [ -n "$(open_deps "$n")" ] && continue
    if ! "$HERE/trust.sh" buildable "$n"; then awaiting="$awaiting #$n"; continue; fi
    [ "${DRY_RUN:-0}" = 1 ] || gh api -X POST "repos/$REPO/issues/$n/labels" -f 'labels[]=in progress' >/dev/null
    emit build "$n" "$title" "Building #$n from $title."
  done
  [ -n "$awaiting" ] && emit wait "" "$title" "$title is waiting for your approval (add the approved label after reading the plan) on:$awaiting."
  emit wait "" "$title" "Every remaining issue in $title depends on something still open."
done <<<"$milestones"

emit idle "" "" "Nothing to build."
