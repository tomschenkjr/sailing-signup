#!/usr/bin/env bash
# DRY_RUN checks for the stale `in progress` recovery in .github/agents/next-work.sh, using a fake gh.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
MOCK="$(mktemp -d)"; trap 'rm -rf "$MOCK"' EXIT
cat > "$MOCK/gh" <<'GH'
#!/usr/bin/env bash
case "$*" in
  *"pulls?state=open"*) ;;
  *"labels=in%20progress"*) printf '16\tv0.7.0 - x\n' ;;
  *"/issues/16/comments"*) echo "${RETRIED:-0}" ;;
  *"milestones?state=open"*) ;;
  *) echo "unexpected gh call: $*" >&2; exit 1 ;;
esac
GH
chmod +x "$MOCK/gh"
run() { PATH="$MOCK:$PATH" RETRIED="$1" DRY_RUN=1 REPO=o/r "$ROOT/.github/agents/next-work.sh" 2>&1; }
run 0 | grep -q '^→ build: Retrying #16' || { echo "FAIL: first stale run should retry"; exit 1; }
out=$(run 1)
grep -q 'builder-stuck' <<<"$out" && grep -q '→ idle' <<<"$out" || { echo "FAIL: second stale run should mark stuck and move on"; exit 1; }
echo "next-work stale in-progress: ok"
