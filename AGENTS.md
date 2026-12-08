# Sailing Signup development instructions

`CLAUDE.md` imports this file. See the [README](README.md) for product behavior, [CONTRIBUTING.md](CONTRIBUTING.md) for pull requests, and the [deployment guide](docs/deployment.md) for hosted setup.

## Repository map

- `web/` is the React and Vite app on GitHub Pages. Reuse the existing Supabase client, page components, and shared controls.
- `supabase/` contains migrations, Auth templates, and Edge Functions for weather, notifications, music, and photo cleanup.
- `mcp/` is the captain-facing MCP server. Preserve tool inputs and outputs used by existing clients.
- `tests/` contains database, weather, music, and email checks.

## Local development and checks

Use Node 22 to match CI. For local web development, copy `web/.env.example` to `web/.env.local` and set the Supabase URL and public key for the environment you intend to test.

From the repository root, start the dev server with `(cd web && npm ci && npm run dev)`. Run these checks from the repository root as well.

```sh
(cd web && npm ci && npm run build && npm test)
(cd tests/db && npm ci && npm test)
node tests/weather/verdict.test.mjs
node tests/music/providers.test.mjs
node --test tests/notifications/email.test.mjs
node --test tests/agents/pipeline.test.mjs tests/agents/project-status.test.mjs
(cd mcp && npm ci && npm run build)
```

Put web unit tests next to the code as `web/src/**/<name>.test.ts` (Vitest). The [Quality workflow](.github/workflows/quality.yml) reports coverage and patch coverage on every PR; new logic should be covered by a test. See [docs/agents.md](docs/agents.md#quality-tools).

The [web workflow](.github/workflows/deploy.yml) runs the builds and checks on PRs and publishes from `main`. The [Supabase workflow](.github/workflows/supabase.yml) applies migrations and deploys functions separately. Account for both deployment orders when changing a web-to-backend contract. Record any required sequence and dashboard work in the PR.

## Issues and the wiki

Issues are for work: something to plan, build, fix or decide. Documentation, status pages, reports and logs go in the [wiki](https://github.com/tomschenkjr/sailing-signup/wiki), not in issues. Write wiki pages as Markdown in the repository's `wiki/` folder; the Wiki sync workflow publishes them when they change on `main`. Don't open an issue to hold documentation or a running status, and don't edit published pages in the wiki's web editor. Docs that change with the code (this file, `README.md`, `CONTRIBUTING.md`, `docs/`) stay in the repository. The pipeline's Agent status page is the one page written directly; see [docs/agents.md](docs/agents.md#the-wiki).

## Database, Auth, and integrations

- Add a new migration for schema or policy changes. Preserve migrations already on `main`.
- Route app writes through the existing security definer RPC patterns. Limit new write RPC execution to the appropriate `authenticated` and `service_role` roles and enforce the caller's permissions in the RPC. Add database tests for new RPCs and policies.
- Preserve the 12-person capacity, waitlist order, and captain and member approval boundaries when changing related flows.
- Keep credentials out of commits and service-role keys on trusted runtimes. Use GitHub Actions secrets and variables and the hosted settings described in the deployment guide.
- When changing Auth behavior, check new and returning users. Keep the local Auth templates and hosted setup instructions aligned.

## UI conventions

- Refer to [docs/design/](docs/design/README.md) for design references. Reuse shared controls in `web/src/components.tsx` and `web/src/ui/`, the CSS custom properties in `web/src/styles.css`, and Newsreader with a Georgia fallback. Put screen-specific styles in `web/src/styles/`.
- Preserve the GitHub Pages base path. Verify affected screens at 390 px and 1280 px and check keyboard focus, contrast, and touch targets of at least 44 px. Include screenshots for visual changes.

## Semantic Versioning

Use [SemVer 2.0.0](https://semver.org/) for the project release version. Evaluate compatibility across supported passenger and captain workflows, RPC and MCP contracts, existing data, and operator-facing configuration.

- **Patch** for backward-compatible fixes.
- **Minor** for backward-compatible features. While the project is at `0.x`, use a minor bump for intentional breaking changes and document the impact and upgrade steps.
- **Major** for incompatible changes after `1.0.0`. When declaring `1.0.0`, document the compatibility contract.

Choose the highest bump required by the release. Reset patch to zero for a minor bump and both lower numbers to zero for a major bump. Use `vMAJOR.MINOR.PATCH` for versioned milestones and new release tags. Tag a verified `main` commit, keep published tags immutable, and include migration and setup steps in the release notes. Deployments run from `main`. The private web and MCP package versions are independent of the project version.
