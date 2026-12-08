# Agents

GitHub is the control plane. Four agents run as GitHub Actions using Claude Code. Free tools in
the [Quality and Security workflows](#quality-tools) give them facts to work from.

| | Planning agent | Builder agent | QA agent | Test agent |
|---|---|---|---|---|
| Workflow | `agent-plan.yml` | `agent-build.yml` | `agent-qa.yml` | `agent-test.yml` |
| Instructions | `.github/agents/planner.md` | `.github/agents/builder.md` | `.github/agents/qa.md` | `.github/agents/tester.md` |
| Runs | on new or edited issues and new comments; daily sweep at 5:17 AM; manually | hourly; when an approver changes `approved`, `retry`, `on-hold`, `expedite` or `no-agent`; when a PR merges or closes; after QA; manually | after the Quality workflow finishes on a PR; manually | Wednesdays; manually (optionally with a focus) |
| Does | labels issues, writes a plan, asks questions, places issues in `vX.Y.Z` milestones (and creates them) | builds the next planned issue and opens a PR; fixes QA findings on its own PRs | reviews a PR against its plan, `AGENTS.md`, CI, coverage and code scanning; posts one QA comment and a `qa:*` label | adds tests for the biggest coverage gap and opens one tests-only PR; files bugs it finds as issues |
| Never | changes code, opens PRs, closes issues | merges, pushes to `main`, closes issues, changes milestones | changes code, approves, merges, runs the PR's code | changes app behaviour, merges, edits workflows or migrations |

## Your approval gates

The repo is public, so anyone can open an issue or comment. Nothing gets planned or built
without you:

1. **Planning starts only for you.** The planner runs on your own issues, edits and comments.
   For anyone else's issue, nothing happens until you add **`accepted`**. Comments from other
   people never start a run, and the planner treats them as information, not instructions.
2. **Building needs `approved`.** After reading the plan comment, add **`approved`**. The
   pipeline script checks every time before the builder starts:
   - you, an approver, added the label (not a bot or anyone else);
   - you added it **after** the latest version of the plan, so if the planner changes the plan,
     you must approve again;
   - nobody has edited the issue body since the plan; an edit sends it back to the planner, and
     the new plan needs approving.
3. **Your approval merges every PR.** The builder never merges or pushes to `main`; it only enables auto-merge, and GitHub merges once you approve and checks pass.

Approvers are the GitHub logins in the repo variable **`AGENT_APPROVERS`** (comma-separated,
no spaces). It defaults to `tomschenkjr`. Add Jenn, Doug or Jeanne there if they should be able
to approve too. Labels can only be added by people with write or triage access to the repo, so
outsiders can't add `accepted` or `approved` themselves, and the script ignores them if they're
added by anyone else.

## The flow

1. **You open an issue, or add `accepted` to someone else's.** The planner reads it with the code and `AGENTS.md`, then:
   - adds a type label (`bug`, `enhancement`, `documentation`, `question`) and area labels (`area:web`, `area:database`, …);
   - writes one **plan comment**: what changes, order, size, assumptions;
   - if it can build: adds `planned` and puts the issue in a milestone, following the SemVer rules in `AGENTS.md` (fixes → next patch, features → next minor, dependencies first, small milestones);
   - if it can't tell what's wanted: adds `more info needed`, asks numbered questions that `@` the author (and Tom for product decisions), and leaves the issue out of any milestone.
2. **You answer in a comment.** That re-runs the planner on the issue, which updates its plan comment.
3. **You read the plan and add `approved`.** That starts the builder if nothing else is running.
4. **The builder works in order.**
   - It builds the lowest-numbered approved issue (whose `depends-on` issues are closed) in the lowest milestone that has one. Milestone order sets priority, not a gate: issues still waiting on a plan, answers or your approval don't hold up approved work in later milestones, and the status page lists what was skipped and why.
   - A plan left unapproved for three days gets one comment asking you to approve it, put it on hold, close it, or move it to the next milestone (reply `yes`), so its release isn't stranded.
   - It labels the issue `state:building` and opens a PR labelled `agent` whose body starts with `Closes #N`. That line is how the pipeline links a PR to its issue.
5. **QA reviews the PR** (automatically for `agent` and `agent-tests` PRs, and for PRs you open). It posts one QA comment, updated each round, and sets:
   - `qa:passed`: nothing must change; ready for you.
   - `qa:changes-requested`: on an `agent` PR, the builder is sent back to fix it, and QA reviews again. That happens at most twice.
   - `qa:needs-tom`: a decision only you can make, or round 3.

   When QA is done with a PR (`qa:passed`, `qa:needs-tom`, or QA itself failed), it **requests your review**. That's your "your turn" signal: a push notification on GitHub mobile, and the PR shows up at github.com/pulls/review-requested. PRs sent back to the builder don't request you until QA finishes with them.

   QA is advice for you, not a gate: you still decide and approve.

6. **You review and approve.** Agent PRs have auto-merge enabled, so approving one merges it automatically once the required checks (`test`, `build`) pass. Only approve after reading it. A push after approval dismisses the approval, so approve again. Merging starts a fresh `workflow_dispatch` run (no PR context, so commands aren't blocked) that picks the next issue. Until you merge or close the PR, the builder waits.

## The pipeline and its status page

What to build next is decided by a plain script, not the model: `.github/agents/pipeline/`
(`core.mjs` decides, `github.mjs` reads and writes GitHub, `run.mjs` runs it). Every run:

Runs come from the hourly schedule, from you (*Run workflow*), and from events: when an approver
changes `approved`, `retry`, `on-hold`, `expedite` or `no-agent`, or a PR merges or closes, the
small *Agent - pipeline trigger* workflow starts a check. QA verdicts and fix runs start one too.

1. **Reads GitHub fresh:** open issues with their comments and label history, PRs and the issues
   they close, milestones. It never relies on the event that started it, so a missed event costs
   at most an hour.
2. **Records each issue's state** as exactly one label:

   | State | Means | Who moves it on |
   |---|---|---|
   | `state:needs-plan` | The planner is writing or revising the plan | Planner |
   | `state:needs-info` | The planner or builder asked questions (`<!-- agent:questions -->`) | You answer |
   | `state:needs-approval` | Plan ready | You add `approved` |
   | `state:queued` | Approved, waiting its turn | Pipeline |
   | `state:building` | A builder run is on it | Builder |
   | `state:in-review` | A PR that closes it is open (drafts and held PRs included) | You approve and merge |
   | `state:stuck` | Two builds produced neither a PR nor a question | You add `retry`, `on-hold` or `no-agent` |

   These labels are the pipeline's: if you set one by hand, the next run puts it right and says
   why. Steer with `approved`, `retry`, `on-hold`, `expedite` and `no-agent` instead.
3. **Posts notices once,** @-mentioning approvers: an issue got stuck, a PR closed without merging
   (the issue needs approval again), or a milestone move is proposed (below).
4. **Picks at most one issue** to build (one ready PR at a time; drafts and `on-hold` PRs don't count).
5. **Publishes the [Agent status](https://github.com/tomschenkjr/sailing-signup/wiki/Agent-status) wiki page:** what's waiting on you, building,
   in review, queued in order, on hold, and milestones ready to release. The page is only rewritten
   when something on it changes, so its history stays readable; the hourly checks themselves are in
   the Actions tab, and the daily Project update says if they've stopped.

The scenarios it must handle are tests: `node --test tests/agents/pipeline.test.mjs`.

**Milestone review.** When every open issue left in a milestone is on hold, stuck or `no-agent`,
the pipeline comments on each one proposing a move to the next milestone, so the release can ship.
Move it in the sidebar, or reply `yes` and the planner moves it. It asks once per milestone. In its
daily sweep the planner also flags work that's bigger than its milestone's bump; it never renumbers
milestones.

## Project status update

Every morning (7:17 AM Chicago) *Agent - project status update* posts a status update to the
GitHub Project **Sailing Signup agents** (set `AGENT_PROJECT_TITLE` to use another), marked
On track, At risk or Off track. It covers:

1. **Shipped** since the last update: merged PRs and releases. If nothing, the last shipment and when.
2. **Blocked or stuck**, each with why and what to do: plans awaiting approval, unanswered questions,
   PRs awaiting review, stuck issues, workflows failing on `main`, a pipeline that stopped running.
3. **Code coverage** by area, with the change since the last update (from the Quality reports).
4. **Code quality and security:** open CodeQL security and quality alerts, and Dependabot alerts.

**Off track:** a workflow failing on `main`, the pipeline not run for two hours, or a high or critical
security alert. **At risk:** a stuck issue, a plan waiting more than two days, or any other open
security alert. Otherwise on track.

**Setup:** GitHub's workflow token can't reach a personal account's Projects or push to a wiki, so
create a classic personal access token with the scopes `project`, `public_repo` (the wiki) and
`security_events` (Dependabot alerts), and save it as the repo secret **`PROJECT_TOKEN`**. Without
it, the status page and the Project update are skipped with a notice. Run the update with *dry run*
ticked to see it in the run log without posting it.

## The wiki

Issues are for work; documentation, status pages and reports go in the
[wiki]({W}). Pages are written two ways, both with `PROJECT_TOKEN`:

- **Agent status** is written by the pipeline (`.github/agents/publish-wiki.sh`).
- **Everything else** is kept in the repository's `wiki/` folder, so it's reviewed like code, and
  the *Wiki sync* workflow publishes it when it changes on `main`. Edit those pages in `wiki/`, not
  in the wiki's web editor: the next sync overwrites web edits.

The wiki must be turned on (Settings → General → Features) and have a first page created by hand
before anything can push to it.

## Labels

| Label | Set by | Meaning |
|---|---|---|
| `accepted` | you | Someone else's issue: OK for the planner to plan |
| `planned` | planner | Plan written |
| `approved` | you | You've read the plan: OK to build. Removed (or ignored) if the plan changes |
| `more info needed` | planner | Waiting on answers; not in a milestone |
| `state:*` | pipeline | Where the issue is; see the table above. Don't set these by hand |
| `retry` | you | Let the builder try a stuck issue again. The pipeline removes it |
| `agent` | builder | PR opened by the builder. While one is open and ready, the builder waits |
| `agent-tests` | test agent | Tests-only PR. Doesn't block the builder; one open at a time |
| `qa:passed` / `qa:changes-requested` / `qa:needs-tom` | QA agent | Latest QA verdict on a PR |
| `testing` | test agent | Work that only adds or changes tests |
| `no-agent` | you | Agents leave this issue alone |
| `on-hold` | you | Paused (bug, security concern, reprioritised). Agents skip it; on a PR, it no longer blocks the builder |
| `expedite` | you | Build next, ahead of milestone order. Still needs `approved` |
| `planning` | planner | The "Planning log" issue where sweeps summarise changes in order |
| `area:*` | planner | What part of the app it touches |

## Quality tools

All free on public repositories. None of them fail a PR yet; they report.

| Workflow | Tool | What it gives the agents and you |
|---|---|---|
| `quality.yml` | Vitest + V8 coverage | Web unit tests (`web/src/**/*.test.ts`) and line coverage of `web/src` |
| `quality.yml` | c8 | Coverage of edge functions and the MCP server from the Node tests |
| `quality.yml` | `tests/db/rpc-coverage.mjs` | Which database RPCs the database tests call (Postgres has no line coverage) |
| `quality.yml` | `tools/quality/report.mjs` | One report: coverage by area, **patch coverage** (the lines a PR changes that tests run), lowest-covered files. It appears in the job summary, a sticky PR comment, and the `quality-report` artifact the agents read |
| `security.yml` | CodeQL | Code scanning for JS/TS and the workflows themselves; alerts under Security → Code scanning |
| `security.yml` | Dependency review | Flags new dependencies with high-severity advisories on PRs |

Run the web tests locally with `(cd web && npm test)`, or with coverage via `npm run coverage`.
When the numbers settle, we can turn patch coverage into a required check.

## Steering it

- **Change the order:**
  - move an issue to another milestone yourself, and comment why so the planner keeps it; or
  - comment "move this to v0.7.0" and the planner will re-plan.
- **Pause something:** add `on-hold` to an issue or PR. The queue moves on without it. Remove the label to put it back in line.
- **Rush something:** add `expedite` (and `approved`) to an issue. The builder takes it next, after any ready agent PR already open. An unapproved expedite issue shows on the status page.
- **Keep the agents off an issue:** add `no-agent`.
- **A build that produced nothing** fails its run and comments on the issue. The next check retries it once; a second miss marks it `state:stuck` and @-mentions you. Fix the cause, then add `retry`.
- **Dry run:** run *Agent - build next issue* with mode `dry-run`, or set the repo variable `AGENT_PIPELINE_DRY_RUN=true` to make every run a dry run. Nothing changes except the status page, which lists what a real run would have done.
- **Ask QA to review any PR:** run *Agent - QA review* with the PR number.
- **Send a PR back to the builder yourself:** run *Agent - build next issue* with mode `fix` and the PR number.
- **Point the test agent at something:** run *Agent - add tests* with a focus, e.g. `update_guest` or `web/src/pages/SailCalendar.tsx`.
- **Pause everything:** disable any agent workflow in the Actions tab.
- **Release:** when a milestone is empty, tag `main` and close the milestone as `AGENTS.md` describes. The planner never closes milestones.

## One-time setup

1. **Claude credentials.** Run `claude setup-token` in a terminal with Claude Code and add the result as the repo secret **`CLAUDE_CODE_OAUTH_TOKEN`**. This uses your Claude subscription's usage. To pay per token instead, add **`ANTHROPIC_API_KEY`**.
2. **Install the Claude GitHub App** on this repo (github.com/apps/claude). The builder pushes and opens PRs as the app, which is what makes CI run on them. PRs made with the default workflow token don't trigger other workflows.
3. **Settings → Actions → General → Workflow permissions:** allow GitHub Actions to create pull requests.
4. **Optional:** set the repo variable `AGENT_APPROVERS` if anyone besides `tomschenkjr` should approve.
5. **Dependency graph:** turn it on in Settings → Code security (free for public repos). Dependency review fails until it's on.
6. **Code scanning:** CodeQL needs no setup on a public repo; if Settings → Code security shows "default setup" on, turn it off so the workflow's results aren't duplicated.
7. **Auto-merge.** Settings → General → "Allow auto-merge" on. Add a branch ruleset on `main`: require a PR with 1 approval, dismiss stale approvals when new commits are pushed, require status checks `test` and `build`, and let repository admins bypass (so PRs opened from your own account can still be merged by hand). The agents enable auto-merge with the app token, so the merge triggers the Pages deploy and the next builder run.
8. **Labels** above are created by the pipeline on its first real run if they're missing.

Cost: standard GitHub-hosted runners are free for public repositories, so the only cost is Claude usage.
