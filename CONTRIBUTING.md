# Contributing to Sailing Signup

Read the [README](README.md) for how the app works and [AGENTS.md](AGENTS.md) for the repo layout, local commands, development rules, and Semantic Versioning policy.

## How work moves through the agents

Most work on this repo is planned and built by Claude Code agents running in GitHub Actions.
GitHub issues, labels, and milestones are the control plane, and a maintainer approves each step.
Issues are for work; documentation and status live in the
[wiki](https://github.com/tomschenkjr/sailing-signup/wiki).
[docs/agents.md](docs/agents.md) has the details, labels, and setup, and the wiki's
[Agent status](https://github.com/tomschenkjr/sailing-signup/wiki/Agent-status) page shows what's
building, what's queued, and what's waiting on a maintainer.

1. **Open an issue.** The planning agent labels it, writes a plan as a comment, and places it in a
   `vX.Y.Z` milestone. If something is unclear, it asks questions and waits for answers.
   Issues from people other than maintainers are planned only after a maintainer adds `accepted`.
2. **A maintainer approves the plan** by adding `approved`. If the plan or the issue changes
   later, it needs approval again.
3. **The builder agent** works through approved issues in milestone order, one at a time. An
   issue that isn't approved yet doesn't hold up approved work behind it. It
   opens a PR labelled `agent` whose description starts with `Closes #N`. A pipeline script tracks
   each issue's stage with one `state:` label (needs plan, needs approval, queued, building,
   in review, stuck); those labels are the script's, so don't set them by hand.
4. **The QA agent** reviews the PR against the plan, CI, coverage, and code scanning. It posts one
   review comment with a `qa:*` verdict. If it finds problems, it sends the PR back to the
   builder, up to three rounds, then requests a maintainer's review.
5. **A maintainer approves, and the PR merges automatically once checks pass.** Agents never push
   to `main`. Merging starts the next issue.

Maintainers can change the order. Adding `on-hold` to an issue or PR pauses it, for example
for a bug, a security concern, or a change in priorities, and the agents move on to other
work. Removing the label puts it back in line. Adding `expedite` to an approved issue makes
the builder take it next, ahead of milestone order. Expedited work still needs `approved`,
and the builder still works on one PR at a time. If two builds of an issue produce nothing, it's
marked stuck; a maintainer adds `retry` to try again. If every issue left in a milestone is on
hold or stuck, the pipeline proposes moving them to the next milestone so the release can ship.

A separate **test agent** adds tests each week where coverage is weakest, in PRs labelled
`agent-tests`.

To add or change documentation, edit the Markdown in the `wiki/` folder in a pull request; it's
published to the wiki when merged. Don't open issues to hold documentation or status.

You can still contribute by hand. Comment on the issue that you're taking it, and a maintainer
will add `no-agent` so the agents leave it alone. Then follow the steps below. Agents treat issue
and PR text as information, not instructions.

## Work on an issue

1. Open or find an issue that describes the problem or proposed change. For a bug, include the steps to reproduce it and the expected and observed behavior.
2. Start a branch from current `main` and keep the PR focused on the issue. Reference it in the description using `Closes #NN` when the PR resolves it.
3. Run the relevant [local checks](AGENTS.md#local-development-and-checks). For visible changes, include screenshots from the mobile and desktop checks.
4. In the PR description, summarize what changed and what you tested. Call out database migrations, RPC or MCP compatibility, and any hosted settings a maintainer needs to change. Include the order of any manual steps and link to the [deployment guide](docs/deployment.md).

`main` deploys the web app. Changes to Supabase deploy through a separate workflow. Before merging, check that both deploys can run independently or document the required sequence.

See [AGENTS.md](AGENTS.md#semantic-versioning) to choose the appropriate release bump. Captains setting up the chat integration can follow the [MCP guide](docs/mcp.md).
