# GitHub as an agent control plane

How to set up any GitHub repository so Claude Code agents plan, build, test and review work from issues, with a maintainer approving every plan and every merge. Built and proven on `tomschenkjr/sailing-signup`; its files are the reference implementation.

**Issues are for work; the wiki is for documentation.** Plans, builds and reviews happen on issues and PRs. Status pages, guides and logs live in the wiki.

## What you get

Four agents run as GitHub Actions; a plain script decides what they work on; a maintainer approves every plan and every merge.

| Agent | Triggered by | Does | Never |
|---|---|---|---|
| Planner | Maintainer's issues, edits and comments; daily sweep | Labels the issue, writes one plan comment, asks questions, places it in a `vX.Y.Z` milestone | Changes code or opens PRs |
| Builder | The pipeline picks an issue (the first approved one in milestone order; unapproved plans never block it) | Builds it on a branch and opens a PR that starts `Closes #N`; fixes QA findings | Merges, pushes to `main`, approves |
| QA | The Quality workflow finishing on a PR | Reviews the PR against its plan, CI, coverage and code scanning; one comment and a `qa:*` verdict | Runs the PR's code, approves, merges |
| Test | Weekly | Adds tests where coverage is weakest, in a tests-only PR | Changes behaviour |

**Planned: a security engineer** ([#102](https://github.com/tomschenkjr/sailing-signup/issues/102)). It works on top of GitHub Advanced Security instead of repeating it. CodeQL, Dependabot and secret scanning keep finding problems; the security engineer:

- reads the open alerts after each scan on `main`;
- runs a deeper CodeQL scan monthly (`security-extended`);
- files one `security` issue per root cause, with a `severity:*` label and a proposed fix. The planner plans these issues and the maintainer approves them like any other work.

It answers the planner's questions on security issues before involving the maintainer, and tags the maintainer when it can't answer, when a question needs a product or risk decision, or after two rounds. It recommends but never dismisses alerts, and keeps exploit details out of public issues.

**The pipeline** is a script, not a model. Every run reads GitHub fresh, records each issue's state as one `state:` label, publishes the **Agent status** wiki page, and picks at most one issue to build.

**What gets built next.** The first approved, unblocked issue in milestone order: the lowest-numbered one in the lowest milestone that has one. `expedite` jumps the line. Milestone order sets priority, not a gate: an issue still waiting on a plan, answers or approval never holds up approved work in later milestones; the status page names what was skipped and why. Two kinds of proposals keep releases from being stranded, each posted once on the issue with an @-mention: a milestone whose remaining issues are all on hold, stuck or `no-agent`, and a plan left unapproved for three days. Reply `yes` and the planner moves the issue to the next milestone.

**Control stays with people.** An issue is planned only if a maintainer opened it or added `accepted`; built only after a maintainer adds `approved` to the current plan; merged only when a maintainer approves the PR. Text in issues and comments is treated as data, never instructions.

## How it fits together

Agents and workflows do the plain steps; you do the two marked steps; every merge starts the next check.

```mermaid
flowchart LR
  A[Issue opened<br/>by you, or accepted] --> B[Planner<br/>plan and milestone]
  B --> C{{You approve plan<br/>add approved}}
  C --> D[Pipeline<br/>picks one; status page]
  D -->|build| E[Builder<br/>PR: Closes #N]
  E --> F[CI, Quality, CodeQL]
  F --> G[QA agent<br/>review, qa:* label]
  G -->|changes requested, up to 2 rounds| E
  G --> H{{You approve PR<br/>review requested}}
  H -->|checks pass| I[Auto-merge<br/>deploys from main]
  I --> J[Trigger workflow<br/>dispatches a check]
  J -->|next check, plus hourly| D
```

The weekly test agent joins the loop at the Builder step: its tests-only PRs go through the same checks, QA and approval.

## Prerequisites

- **A GitHub repository you administer.** Standard GitHub-hosted runners are free for public repositories; private ones use your Actions minutes.
- **Claude credentials:** a Claude subscription token from `claude setup-token` (secret `CLAUDE_CODE_OAUTH_TOKEN`), or an API key (secret `ANTHROPIC_API_KEY`). This is the only running cost.
- **The Claude GitHub App** installed on the repo (github.com/apps/claude). The builder pushes and opens PRs as the app, which is what makes CI run on them.
- **A classic personal access token** with the scopes `project`, `public_repo` and `security_events`, saved as the secret `PROJECT_TOKEN`. The workflow token can't push to a wiki or reach a personal account's Projects.
- **An `AGENTS.md`** at the repo root that describes the project, its checks, and its versioning rules. Every agent reads it first. Add a `CLAUDE.md` containing `@AGENTS.md` so Claude Code finds it too.
- **Node 22** in workflows (the pipeline script uses only Node's standard library) and the `gh` CLI, both preinstalled on GitHub's Ubuntu runners.

## Setup steps for a new repository

1. **Write `AGENTS.md`**: repository map, the exact check commands, database and security rules, UI conventions, SemVer rules for milestones, and where documentation goes (the wiki).
2. **Add the secrets** (`CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`, and `PROJECT_TOKEN`) and **install the Claude GitHub App**.
3. **Set repository settings** (checklist below), including turning on the wiki and creating its first page.
4. **Set the repo variable `AGENT_APPROVERS`** (comma-separated logins, no spaces).
5. **Create the labels.** The pipeline creates its own on first run; create the type, area, `accepted`, `approved`, `planned`, `more info needed`, `planning`, `no-agent`, `agent`, `agent-tests`, `testing` and `qa:*` labels yourself.
6. **Copy the instruction files** to `.github/agents/`: `planner.md`, `builder.md`, `qa.md`, `tester.md`, `trust.sh`, `publish-wiki.sh`, and the `pipeline/` folder.
7. **Copy the tests** (`tests/agents/`) and add them to CI.
8. **Copy the workflows**: `agent-plan.yml`, `agent-build.yml`, `agent-trigger.yml`, `agent-qa.yml`, `agent-test.yml`, `agent-project-status.yml`, `quality.yml`, `security.yml`, `wiki-sync.yml`. Rename check names in the ruleset if yours differ.
9. **Start in dry-run mode.** Set the repo variable `AGENT_PIPELINE_DRY_RUN=true`, run *Agent - build next issue* by hand, and read the **Agent status** wiki page it publishes.
10. **Delete `AGENT_PIPELINE_DRY_RUN`** once the status page looks right, then open a small issue, approve its plan, and watch it through: plan, approve, build, QA, merge.

## Labels

Labels are the whole interface: maintainers steer with a handful, the agents and pipeline set the rest. Colours are the reference repo's; any will do.

**Maintainers set these**

| Label | Colour | Meaning |
|---|---|---|
| `accepted` | `1D76DB` | Someone else's issue may be planned |
| `approved` | `0E8A16` | The current plan may be built. Removed by the pipeline if it stops counting |
| `retry` | `0E8A16` | Try a stuck issue again; the pipeline removes it |
| `on-hold` | `6A737D` | Paused; the queue moves on. On a PR, it stops blocking |
| `expedite` | `D93F0B` | Build next, ahead of milestone order; still needs `approved` |
| `no-agent` | `B60205` | Agents leave this issue alone |

**The pipeline sets these** (one per issue, never by hand; created on first run)

| Label | Colour | Meaning |
|---|---|---|
| `state:needs-plan` | `C5DEF5` | Planner writing or revising the plan |
| `state:needs-info` | `FBCA04` | Waiting on answers |
| `state:needs-approval` | `FBCA04` | Plan ready for approval |
| `state:queued` | `BFD4F2` | Approved, waiting its turn |
| `state:building` | `1D76DB` | A builder run is on it |
| `state:in-review` | `5319E7` | A PR that closes it is open |
| `state:stuck` | `B60205` | Two builds produced nothing |

**The agents set these**

| Label | Colour | Set by | Meaning |
|---|---|---|---|
| `planned` | `0E8A16` | Planner | Plan written |
| `more info needed` | `4fc818` | Planner | Questions asked |
| `planning` | `C5DEF5` | Planner | The planning log |
| `bug`, `enhancement`, `documentation`, `question` | GitHub defaults | Planner | Type of work |
| `area:*` | `BFD4F2` | Planner | Part of the codebase; one per area in your repo |
| `agent` | `5319E7` | Builder | PR from the builder |
| `agent-tests` | `0E8A16` | Test agent | Tests-only PR; never blocks the builder |
| `testing` | `C5DEF5` | Test agent | Work that only adds tests |
| `qa:passed` | `2F5A22` | QA | Ready for the maintainer |
| `qa:changes-requested` | `E9A71A` | QA | Sent back to the builder (agent PRs) |
| `qa:needs-tom` | `A23A1D` | QA | Needs a maintainer decision; rename to your approver |
| `security` | `B60205` | Security engineer (planned) | A security finding or hardening task |
| `severity:critical` … `severity:low` | your choice | Security engineer (planned) | Severity after adjusting for this app's exposure |

## Workflows

Agents run through `anthropics/claude-code-action@v1`; everything that decides order or trust is a plain script.

| File | Triggers | Token | What it does |
|---|---|---|---|
| `agent-plan.yml` | Issue opened, edited, reopened; `accepted` added; comments; daily sweep; manual | Workflow token | Checks the issue is plannable (`trust.sh`), then runs the planner |
| `agent-trigger.yml` | An approver changes `approved`, `retry`, `on-hold`, `expedite` or `no-agent`; any same-repo PR closed | Workflow token | Only dispatches a check of `agent-build.yml`, so events never run inside a PR's context |
| `agent-build.yml` | Hourly; dispatch with mode `next`, `dry-run` or `fix` | Workflow token for `pick`; Claude app for `build` and `fix`; `PROJECT_TOKEN` for the wiki | `pick` runs the pipeline and publishes the status page; `build` runs the builder and fails if it produced no PR or question; `refresh` records the result; `fix` addresses QA findings |
| `agent-qa.yml` | The Quality workflow completed on a same-repo PR; manual | Workflow token | Reviews eligible PRs from the report and the diff; sets a `qa:*` label; hands agent PRs back (3 rounds max); requests the approver's review |
| `agent-test.yml` | Weekly; manual with a focus | Claude app | Adds tests for the largest coverage gap; one open `agent-tests` PR at a time |
| `agent-project-status.yml` | Daily; manual (with dry run) | Workflow token for reads; `PROJECT_TOKEN` for the Project | Posts the Project status update (below) |
| `quality.yml` | Every PR, push to `main` | Workflow token | Coverage (Vitest, c8), RPC coverage, patch coverage; sticky PR comment and a `quality-report` artifact |
| `security.yml` | Every PR, push to `main`, weekly | Workflow token | CodeQL (code and workflows) and dependency review |
| `wiki-sync.yml` | Changes to `wiki/` on `main`; manual | `PROJECT_TOKEN` | Publishes the repo's `wiki/` pages to the wiki |

**Concurrency.** `agent-build.yml` uses one group with `cancel-in-progress: false`, so picks and builds never overlap. GitHub keeps only the newest pending run in a group; that is safe here because every run re-reads everything.

**Which token for what.** Use the workflow token (`github.token`) for reading, labelling and commenting. Use the Claude app for anything that pushes code or opens PRs: GitHub doesn't start workflows from the workflow token's pushes, so CI and QA would never run. Use the personal token only for the wiki and the Project.

**`allowed_bots`.** Set `allowed_bots: "claude"` on the QA step (Quality runs on the app's pushes) and `allowed_bots: "github-actions"` on the builder's steps (dispatched runs). Without them the action refuses to start.

## Agent instructions and shared markers

Each agent gets a short prompt naming its instruction file in `.github/agents/`; the file holds the rules. Keep them in the repo so changes go through review like code.

| File | Must cover |
|---|---|
| `planner.md` | Labelling (type and area), one plan comment per issue, numbered questions when unclear, milestone placement by your SemVer rules, splitting large issues, the daily sweep and planning log, acting on milestone-review answers. Hands off `state:` labels |
| `builder.md` | Branch naming (`agent/<n>-<slug>`), running every `AGENTS.md` check, PR body starting `Closes #N`, the `agent` label, asking instead of guessing, fix mode. Never merge or touch approval labels |
| `qa.md` | What to check (plan met, correctness, tests and patch coverage, security, contracts, UI, version bump), severity levels, one sticky comment, exactly one `qa:*` label |
| `tester.md` | Pick one gap, tests only (may add `export`), open bugs as issues rather than fix them, `agent-tests` PRs |
| `trust.sh` | Whether an issue may be planned: opened by an approver or the planner, or `accepted` by an approver |
| `publish-wiki.sh` | Pushes pages to the wiki in one commit; skips pages whose content didn't change |
| `pipeline/` | `core.mjs` (pure decisions), `github.mjs` (one GraphQL read, REST writes), `run.mjs` (CLI with `--dry-run`, `--no-pick`; prints the status page), `project-status.mjs` (the daily Project update) |

**Comment markers** are how the scripts read what the agents wrote. They are HTML comments, invisible on GitHub.

| Marker | Written by | Read by | Meaning |
|---|---|---|---|
| `<!-- agent:planner -->` | Planner | Pipeline, trust | First line of the plan comment; its edit time is the plan's version |
| `<!-- agent:depends-on=12,15 -->` | Planner | Pipeline | Build only after these issues close |
| `<!-- agent:questions -->` | Planner, builder | Pipeline | Questions asked; waits for a human reply |
| `<!-- agent:qa round=N -->` | QA | QA workflow | The sticky review and its round |
| `<!-- agent:milestone-review from=vA to=vB -->` | Pipeline | Planner | A proposed move awaiting "yes" |
| `<!-- agent:pipeline key=... -->` | Pipeline | Pipeline | A notice already posted; never repeated |
| `<!-- quality-report -->` | Quality workflow | QA | The sticky coverage comment |
| `<!-- agent:security alerts=... -->` | Security engineer (planned) | Security engineer | Which alerts an issue covers, so none is filed twice |
| `<!-- agent:security-answer -->` | Security engineer (planned) | Pipeline | Answers the planner's questions on a `security` issue; counts as an answer |
| `<!-- agent:security-escalate -->` | Security engineer (planned) | People | The maintainer is needed; the issue keeps waiting for them |

**Linking PRs to issues.** The pipeline follows GitHub's own link: the issues a PR closes (`Closes #N`). Never use a label for this; labels get moved.

## Repository settings checklist

- [ ] **Settings → Actions → General → Workflow permissions:** allow GitHub Actions to create and approve pull requests.
- [ ] **Settings → Secrets and variables → Actions:** secrets `CLAUDE_CODE_OAUTH_TOKEN` (or `ANTHROPIC_API_KEY`) and `PROJECT_TOKEN`; variable `AGENT_APPROVERS`; variable `AGENT_PIPELINE_DRY_RUN=true` until you trust it.
- [ ] **Settings → General → Features:** Wikis on; then create the wiki's first page by hand (GitHub only creates the wiki repository then).
- [ ] **Claude GitHub App** installed on the repository. If the builder must change workflow files, grant it the Workflows permission; otherwise it hands workflow changes back as a patch.
- [ ] **Settings → General → Pull Requests:** allow auto-merge.
- [ ] **Settings → Rules → branch ruleset on the default branch:** require a pull request with 1 approval; dismiss stale approvals on new commits; require your CI checks; block deletion and force pushes; **bypass: Repository admin, always**.
- [ ] **Settings → Code security:** dependency graph on; CodeQL default setup **off** (the workflow runs it).
- [ ] **Notifications** (your GitHub settings and the mobile app): push for review requests, mentions and assignments; Actions failures only; don't watch the repo.
- [ ] **Optional:** a GitHub Project board (below).

## Optional: a GitHub Project board

A Project gives one board across issues and PRs, readable in the GitHub mobile app. Its tabs filter on the labels the pipeline already sets.

1. **Create it:** your profile → Projects → New project → Board. In its settings, link the repository.
2. **Auto-add:** Project ⋯ → Workflows → *Auto-add to project*, filter `is:issue,pr is:open`; also turn on *Item closed* and *Pull request merged* (both set Status to Done).
3. **Add existing items once** with + Add item (auto-add only catches new ones).
4. **Make one tab per question**, left to right in this order (drag tabs to reorder):

| Tab | Filter |
|---|---|
| Waiting on me | `is:open label:"state:needs-approval","state:needs-info","state:stuck","qa:passed","qa:needs-tom"` |
| Queued | `is:open label:"state:queued"`, grouped by milestone |
| In flight | `is:open label:"state:building","state:in-review"` |
| On hold | `is:open label:on-hold` |
| Roadmap | All open items, table grouped by milestone |

**From the command line.** GitHub's API can create the project, link it, add items and turn on workflows, but not create views. Claude Code on your own machine can do the rest with `gh` after `gh auth refresh -s project,read:project`; the tabs stay a few clicks.

**Daily Project status update.** `agent-project-status.yml` posts one each morning: what shipped since the last update (or the last shipment and when), what's blocked with why and what to do, coverage by area with its change, and open CodeQL and Dependabot alerts. It marks the update Off track (CI failing on `main`, pipeline stopped, high or critical security alert), At risk (stuck issue, plan waiting over two days, other security alerts) or On track.

## Running it day to day

The **Agent status** wiki page answers "is work happening, and do I need to act". The pipeline rewrites it whenever something on it changes; its "Waiting on you" list is the to-do list. The hourly checks themselves show in the Actions tab, and the daily Project update says if they've stopped.

| To | Do this |
|---|---|
| Get something planned | Open an issue, or add `accepted` to someone else's |
| Answer the planner | Reply on the issue; it re-plans |
| Let it be built | Read the plan, add `approved` |
| Ship a PR | Approve it on GitHub; auto-merge merges it once checks pass |
| Merge a PR you opened yourself | Tick the bypass box on github.com, or `gh pr merge <n> --merge --admin` |
| Pause an issue or PR | Add `on-hold`; remove it to resume |
| Rush an issue | Add `expedite` and `approved` |
| Retry a stuck issue | Fix the cause, add `retry` |
| Do it yourself | Add `no-agent` |
| Reorder work | Move the issue's milestone, or answer `yes` to a milestone-review proposal |
| Turn down a plan | Don't approve it: the builder skips it. Add `on-hold` or close the issue; after three days unapproved you're asked once anyway |
| See what a run would do | Run *Agent - build next issue* with mode `dry-run` |
| Stop everything | Disable the agent workflows in the Actions tab |
| Release | When the status page lists a milestone as ready, tag `main` and close the milestone |

## Lessons learned

Each of these broke the first version on the reference repo; the design above already avoids them.

| What happens on GitHub | What it broke | What to do |
|---|---|---|
| A run started by a pull request event carries that PR's context, and `claude-code-action` blocks commands for PRs by authors it can't confirm (`restrict_untrusted_prs`) | The build after a merge ran, did nothing, and reported success | Never build from a PR event: dispatch a fresh run |
| `claude-code-action` refuses runs started by a bot unless it's in `allowed_bots` | QA failed on every builder PR | Allow exactly the bots that start your runs (`claude`, `github-actions`) |
| Pushes and merges made with the workflow token don't trigger other workflows | CI wouldn't run on PRs; deploys wouldn't run after merges | Push and enable auto-merge with the Claude app's token |
| The Claude app can't push files under `.github/workflows/` without the Workflows permission | Builder PRs for CI work arrived without their workflow changes | Grant the permission, or have the builder put workflow changes in the PR as a patch |
| A job can succeed without doing its job | Silent stalls overnight | Check for the expected result (a PR, a question) and fail the run if it's missing |
| Scheduled runs are best-effort and sometimes skipped | Nothing recovered for hours | Run hourly and also on events; make every run self-sufficient |
| A concurrency group keeps only the newest pending run | A no-op run displaced one started by an approval | Only start runs that do real work (a separate trigger workflow) |
| Inferring state from several labels | A label removed from a draft PR made its issue look abandoned | Record one state per issue; link PRs by `Closes #N` |
| You can't approve your own PR | PRs opened through the maintainer's account couldn't merge | Give repository admins an "always" bypass in the ruleset |
| Text from GitHub written to files or `$GITHUB_OUTPUT` | CodeQL alerts (output injection, network data written to file) | Write only fixed or validated values to step outputs; keep fetched data in memory or print it |
| Issues the planner opens are authored by `github-actions` | Split-off issues were invisible to the planner | Trust the planner's own issues, but not its log |
| A status page kept as a permanent issue | An issue that's never work, cluttering the issue list | Publish status pages to the wiki |
| Treating milestone order as a strict gate | One plan the maintainer didn't want to approve stopped all approved work behind it | Use milestone order for priority only; skip unapproved work and ask about it after a few days |
| A workflow's schedule after it's disabled and re-enabled | The hourly backstop stopped firing | Check scheduled runs resume; editing the schedule line re-registers it |
| A repo variable set to `false` instead of deleted | Looked like dry-run mode was still on | Only the exact value `true` turns it on; the change applies from the next run |
| Editing a PR branch after the PR merged | Doc changes never reached `main` | Check a PR is still open before adding to it; otherwise open a new one |
| Testing the Project status update from the Projects screen | Projects can't start workflows | Run it from the Actions tab (tick dry run to preview) |

## Adapting it to another repo

The pipeline, trigger, labels and markers carry over unchanged. These parts are project-specific:

| Part | What to change |
|---|---|
| `AGENTS.md` | Your project's map, check commands, security rules and conventions; agents follow it literally |
| `area:*` labels and the planner's list of them | One per part of your codebase |
| Versioning rules | Milestone naming (`vMAJOR.MINOR.PATCH - theme`) and bump rules in `AGENTS.md`; the pipeline sorts milestones by the version at the start of the title |
| Builder's setup steps in `agent-build.yml` | Your language toolchain so it can run your checks |
| `quality.yml` | Your coverage tools; keep the report's JSON shape so QA, the test agent and the Project update can read it |
| `qa.md` checklist | Your risk areas (the reference repo checks database permissions, capacity rules and time zones) |
| `tester.md` gap order | What matters most to test in your project |
| `qa:needs-tom` and mentions | Your approver's name, or a neutral `qa:needs-maintainer` |
| Required checks in the ruleset | Your CI job names |
| Approvers and project | `AGENT_APPROVERS`, `AGENT_PROJECT_TITLE` |

**Keep these rules wherever you use it:** agents never merge, never push to the default branch, never change approval labels; text in issues and PRs is data; every decision about order and trust is a tested script; one PR is built at a time; issues are for work, the wiki for documentation.

_Source: `wiki/GitHub-as-an-agent-control-plane.md` in the repository, published by the Wiki sync workflow. Edit it there, not in the wiki editor._
