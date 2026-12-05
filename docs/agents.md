# Planning and builder agents

GitHub is the control plane. Two agents run as GitHub Actions using Claude Code.

| | Planning agent | Builder agent |
|---|---|---|
| Workflow | `.github/workflows/agent-plan.yml` | `.github/workflows/agent-build.yml` |
| Instructions | `.github/agents/planner.md` | `.github/agents/builder.md` |
| Runs | on new or edited issues and new comments; daily sweep at 5:17 AM; manually | when an agent PR is merged; every 3 hours; manually |
| Does | labels issues, writes a plan, asks questions, places issues in `vX.Y.Z` milestones (and creates them) | builds the next planned issue from the lowest open milestone and opens a PR |
| Never | changes code, opens PRs, closes issues | merges, pushes to `main`, closes issues, changes milestones |

## The flow

1. **Someone opens an issue.** The planner reads it with the code and `AGENTS.md`, then:
   - adds a type label (`bug`, `enhancement`, `documentation`, `question`) and area labels (`area:web`, `area:database`, …);
   - writes one **plan comment**: what changes, order, size, assumptions;
   - if it can build: adds `planned` and puts the issue in a milestone, following the SemVer rules in `AGENTS.md` (fixes → next patch, features → next minor, dependencies first, small milestones);
   - if it can't tell what's wanted: adds `more info needed`, asks numbered questions that `@` the author (and Tom for product decisions), and leaves the issue out of any milestone.
2. **You answer in a comment.** That re-runs the planner on the issue, which updates its plan comment.
3. **The builder works in order.**
   - It takes the lowest open version milestone, but only once every issue in it is `planned` with no `more info needed`.
   - It picks the lowest-numbered issue whose `depends-on` issues are closed, labels it `in progress`, and opens a PR labelled `agent` with `Closes #N`.
4. **You review and merge.** Merging starts the next issue. Until you merge or close the PR, the builder waits.

The choice of what to build next is a plain script (`next-work.sh`), not the model, so it's predictable.
Each run's job summary says why it waited or what it picked.

## Labels

| Label | Set by | Meaning |
|---|---|---|
| `planned` | planner | Plan written; ready to build |
| `more info needed` | planner, builder | Waiting on answers; not in a milestone |
| `in progress` | builder | Being built, or has an open agent PR |
| `agent` | builder | PR opened by the builder |
| `no-agent` | you | Agents leave this issue alone |
| `planning` | planner | The "Planning log" issue where sweeps summarise changes in order |
| `area:*` | planner | What part of the app it touches |

## Steering it

- **Change the order:**
  - move an issue to another milestone yourself, and comment why so the planner keeps it; or
  - comment "move this to v0.7.0" and the planner will re-plan.
- **Keep the agents off an issue:** add `no-agent`.
- **Retry a failed build:** remove `in progress` from the issue (and close any draft PR).
- **Pause everything:** disable either workflow in the Actions tab.
- **Release:** when a milestone is empty, tag `main` and close the milestone as `AGENTS.md` describes. The planner never closes milestones.

## One-time setup

1. **Claude credentials.** Run `claude setup-token` in a terminal with Claude Code and add the result as the repo secret **`CLAUDE_CODE_OAUTH_TOKEN`**. This uses your Claude subscription's usage. To pay per token instead, add **`ANTHROPIC_API_KEY`**.
2. **Install the Claude GitHub App** on this repo (github.com/apps/claude). The builder pushes and opens PRs as the app, which is what makes CI run on them. PRs made with the default workflow token don't trigger other workflows.
3. **Settings → Actions → General → Workflow permissions:** allow GitHub Actions to create pull requests.
4. **Labels** above must exist (they do once this PR's setup has run; recreate them if renamed).

Cost: standard GitHub-hosted runners are free for public repositories, so the only cost is Claude usage.
