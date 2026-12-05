# Contributing to Sailing Signup

Read the [README](README.md) for how the app works and [AGENTS.md](AGENTS.md) for the repo layout, local commands, development rules, and Semantic Versioning policy.

## Work on an issue

1. Open or find an issue that describes the problem or proposed change. For a bug, include the steps to reproduce it and the expected and observed behavior.
2. Start a branch from current `main` and keep the PR focused on the issue. Reference it in the description using `Closes #NN` when the PR resolves it.
3. Run the relevant [local checks](AGENTS.md#local-development-and-checks). For visible changes, include screenshots from the mobile and desktop checks.
4. In the PR description, summarize what changed and what you tested. Call out database migrations, RPC or MCP compatibility, and any hosted settings a maintainer needs to change. Include the order of any manual steps and link to the [deployment guide](docs/deployment.md).

`main` deploys the web app. Changes to Supabase deploy through a separate workflow. Before merging, check that both deploys can run independently or document the required sequence.

See [AGENTS.md](AGENTS.md#semantic-versioning) to choose the appropriate release bump. Captains setting up the chat integration can follow the [MCP guide](docs/mcp.md).
