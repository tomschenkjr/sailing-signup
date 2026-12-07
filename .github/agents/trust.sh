#!/usr/bin/env bash
# Approval checks shared by the agents' workflows. Approvers come from the repo variable
# AGENT_APPROVERS (comma-separated GitHub logins), default "tomschenkjr".
#
#   trust.sh plannable <issue>   exit 0 if the planner may plan it: opened by an approver, or labelled
#                                `accepted` by an approver
#   trust.sh plannable-list      print every open issue number the planner may plan
#   trust.sh buildable <issue>   exit 0 if the builder may build it: `approved` added by an approver
#                                after the planner's last plan update, with no body edit since by
#                                anyone else
#
# Needs gh (authenticated) and jq. Env: REPO=owner/name.
set -euo pipefail
REPO="${REPO:?set REPO=owner/name}"
APPROVERS=",${AGENT_APPROVERS:-tomschenkjr},"
APPROVERS="${APPROVERS// /}"
is_approver() { [[ "$APPROVERS" == *",$1,"* ]]; }

# Latest time an approver added the given label (empty if never).
label_added_by_approver() {
  local issue=$1 label=$2 who at latest=""
  while IFS=$'\t' read -r who at; do
    [ -n "$who" ] && is_approver "$who" && latest="$at"
  done < <(gh api "repos/$REPO/issues/$issue/events?per_page=100" --paginate --jq \
    ".[] | select(.event == \"labeled\" and .label.name == \"$label\") | \"\(.actor.login)\t\(.created_at)\"")
  echo "$latest"
}

has_label() { gh api "repos/$REPO/issues/$1" --jq "[.labels[].name] | index(\"$2\") != null" | grep -q true; }

plannable() {
  local issue=$1 author
  author=$(gh api "repos/$REPO/issues/$issue" --jq .user.login)
  is_approver "$author" && return 0
  # The planner (workflow token) opens issues only to split work it already planned. Not the
  # pipeline's own bookkeeping issues: the planning log and the status issue.
  if [ "$author" = "github-actions[bot]" ]; then
    has_label "$issue" planning || has_label "$issue" agent-status || return 0
  fi
  has_label "$issue" accepted && [ -n "$(label_added_by_approver "$issue" accepted)" ]
}

buildable() {
  local issue=$1 approved_at plan_at edit
  has_label "$issue" approved || { echo "#$issue has no approved label" >&2; return 1; }
  approved_at=$(label_added_by_approver "$issue" approved)
  [ -n "$approved_at" ] || { echo "#$issue: approved was not added by an approver" >&2; return 1; }
  # The plan must come from the planner (workflow token = github-actions[bot]), not a look-alike comment.
  plan_at=$(gh api "repos/$REPO/issues/$issue/comments?per_page=100" --paginate --jq \
    '.[] | select(.user.login == "github-actions[bot]" and (.body | startswith("<!-- agent:planner -->"))) | .updated_at' | tail -1)
  [ -n "$plan_at" ] || { echo "#$issue has no plan from the planner" >&2; return 1; }
  [[ "$approved_at" > "$plan_at" ]] || { echo "#$issue: the plan changed after it was approved" >&2; return 1; }
  # Anyone but an approver editing the issue after approval voids it.
  edit=$(gh api graphql -f query='query($o:String!,$n:String!,$i:Int!){repository(owner:$o,name:$n){issue(number:$i){lastEditedAt editor{login}}}}' \
    -f o="${REPO%/*}" -f n="${REPO#*/}" -F i="$issue" --jq '.data.repository.issue | "\(.lastEditedAt // "")\t\(.editor.login // "")"')
  local edited_at=${edit%%$'\t'*} editor=${edit#*$'\t'}
  if [ -n "$edited_at" ] && [[ "$edited_at" > "$approved_at" ]] && ! is_approver "$editor"; then
    echo "#$issue was edited by @$editor after approval" >&2; return 1
  fi
}

case "${1:-}" in
  plannable) plannable "$2" ;;
  buildable) buildable "$2" ;;
  plannable-list)
    for n in $(gh api "repos/$REPO/issues?state=open&per_page=100" --paginate --jq '.[] | select(.pull_request | not) | .number'); do
      plannable "$n" && echo "$n" || true
    done ;;
  *) echo "usage: trust.sh plannable|buildable <issue> | plannable-list" >&2; exit 2 ;;
esac
