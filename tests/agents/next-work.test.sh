#!/usr/bin/env bash
# DRY_RUN checks for .github/agents/next-work.sh, using a fake gh that applies the script's --jq
# filters to JSON fixtures, and a stub trust.sh (approved issues are listed in $APPROVED).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MOCK="$(mktemp -d)"; trap 'rm -rf "$MOCK"' EXIT
mkdir -p "$MOCK/bin" "$MOCK/agents" "$MOCK/data"
cp "$ROOT/.github/agents/next-work.sh" "$MOCK/agents/"
cat > "$MOCK/agents/trust.sh" <<'TRUST'
#!/usr/bin/env bash
[[ " ${APPROVED:-} " == *" $2 "* ]]
TRUST
chmod +x "$MOCK/agents/trust.sh"
cat > "$MOCK/bin/gh" <<'GH'
#!/usr/bin/env bash
[ "$1" = api ] || { echo "unexpected gh call: $*" >&2; exit 1; }
path="$2"; jq_expr=""
while [ $# -gt 0 ]; do [ "$1" = --jq ] && jq_expr="$2"; shift; done
case "$path" in
  *"pulls?state=open"*) f=pulls ;;
  *"labels=on-hold"*) f=held ;;
  *"labels=in%20progress"*) f=busy ;;
  *"labels=expedite"*) f=expedite ;;
  *"milestones?state=open"*) f=milestones ;;
  *"milestone="*) f="ms-$(sed 's/.*milestone=\([0-9]*\).*/\1/' <<<"$path")" ;;
  *"/comments"*) f=comments ;;
  *) echo "unexpected gh call: $path" >&2; exit 1 ;;
esac
data="$MOCK_DATA/$f.json"; [ -f "$data" ] || data="$MOCK_DATA/empty.json"
if [ "$f" = comments ]; then echo "${RETRIED:-0}"; exit 0; fi
if [ -n "$jq_expr" ]; then jq -r "$jq_expr" "$data"; else cat "$data"; fi
GH
chmod +x "$MOCK/bin/gh"
echo '[]' > "$MOCK/data/empty.json"

# Fixture helpers: issue <number> <milestone-title|-> <label>...
issue() { local n=$1 m=$2; shift 2
  jq -nc --argjson n "$n" --arg m "$m" --args '{number:$n, labels:[$ARGS.positional[]|{name:.}]}
    + (if $m == "-" then {} else {milestone:{title:$m}} end)' "$@"; }
reset() { rm -f "$MOCK"/data/*.json; echo '[]' > "$MOCK/data/empty.json"; APPROVED=""; RETRIED=0; }
put() { jq -sc . > "$MOCK/data/$1.json"; }   # put <name> < lines of JSON objects
run() { PATH="$MOCK/bin:$PATH" MOCK_DATA="$MOCK/data" APPROVED="$APPROVED" RETRIED="$RETRIED" \
        DRY_RUN=1 REPO=o/r GITHUB_OUTPUT=/dev/null "$MOCK/agents/next-work.sh" 2>&1; }
fail() { echo "FAIL: $1"; echo "$out"; exit 1; }
milestones() { jq -nc --args '$ARGS.positional | to_entries | map({number: (.key + 1), title: .value, open_issues: 1})' "$@" > "$MOCK/data/milestones.json"; }

# Stale `in progress` recovery.
reset; issue 16 "v0.7.0 - x" in\ progress | put busy
out=$(run); grep -q '^→ build: Retrying #16' <<<"$out" || fail "first stale run should retry"
RETRIED=1; out=$(run)
grep -q 'builder-stuck' <<<"$out" && grep -q '→ idle' <<<"$out" || fail "second stale run should mark stuck and move on"
echo "next-work stale in-progress: ok"

# An on-hold agent PR (and a draft) doesn't block; a plain one does.
reset; milestones "v1.0.0 - a"; issue 1 "v1.0.0 - a" planned | put ms-1; APPROVED="1"
jq -nc '{number:7, draft:false, labels:[{name:"agent"},{name:"on-hold"}]}' > "$MOCK/data/p1"
jq -nc '{number:8, draft:true, labels:[{name:"agent"}]}' > "$MOCK/data/p2"
cat "$MOCK/data/p1" "$MOCK/data/p2" | put pulls
issue 7 - on-hold | put held
out=$(run); grep -q '→ build: Building #1' <<<"$out" || fail "on-hold/draft PRs should not block"
grep -q 'Skipped on-hold: #7' <<<"$out" || fail "summary should name skipped on-hold items"
jq -nc '{number:9, draft:false, labels:[{name:"agent"}]}' | put pulls
out=$(run); grep -q '→ wait: Agent PR #9' <<<"$out" || fail "a plain agent PR should block"
echo "next-work on-hold PR: ok"

# An on-hold issue is skipped, and doesn't count as unplanned or unapproved.
reset; milestones "v1.0.0 - a"
{ issue 1 "v1.0.0 - a" on-hold; issue 2 "v1.0.0 - a" planned; } | put ms-1; APPROVED="2"
issue 1 "v1.0.0 - a" on-hold | put held
out=$(run); grep -q '→ build: Building #2' <<<"$out" || fail "on-hold issue should be skipped"
grep -q 'Skipped on-hold: #1' <<<"$out" || fail "summary should name #1"
echo "next-work on-hold issue: ok"

# A milestone with only on-hold issues is skipped in favour of the next.
reset; milestones "v1.0.0 - a" "v1.1.0 - b"
issue 1 "v1.0.0 - a" on-hold | put ms-1
issue 2 "v1.1.0 - b" planned | put ms-2; APPROVED="2"
out=$(run); grep -q '→ build: Building #2 from v1.1.0' <<<"$out" || fail "all-on-hold milestone should be skipped"
echo "next-work on-hold milestone: ok"

# Expedite goes ahead of a lower milestone; an unapproved one doesn't, and is mentioned.
reset; milestones "v1.0.0 - a" "v1.1.0 - b"
issue 1 "v1.0.0 - a" planned | put ms-1
{ issue 5 "v1.1.0 - b" planned expedite; issue 4 - planned expedite; } | put expedite; APPROVED="1 4 5"
out=$(run); grep -q '→ build: Building expedited #4' <<<"$out" || fail "lowest approved expedite should go first"
APPROVED="1 5"
out=$(run); grep -q '→ build: Building expedited #5' <<<"$out" || fail "next approved expedite should be picked"
APPROVED="1"
out=$(run); grep -q '→ build: Building #1 from v1.0.0' <<<"$out" || fail "unapproved expedite should not be picked"
grep -q 'Expedite #4 is waiting for your approval' <<<"$out" || fail "summary should mention waiting expedite"
issue 4 - planned expedite on-hold | put expedite; APPROVED="4"
out=$(run); grep -q '→ wait: v1.0.0 - a is waiting for your approval' <<<"$out" || fail "held expedite should be skipped"
echo "next-work expedite: ok"
