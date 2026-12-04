# sailing-signup

Instructions for coding agents (Codex, Claude Code and others). `CLAUDE.md` imports this file.

Web app for friends to sign up for sails on Tom's boat. React + Vite on GitHub Pages
(`web/`), Supabase for data, auth, edge functions and cron (`supabase/`), and an MCP
server so captains can manage it from chat (`mcp/`). See `README.md` for how it works.

## Commands

```bash
cd web && npm ci && npm run build            # type-check + build the site
cd web && npm run dev                        # local dev server (needs web/.env, see README)
cd tests/db && npm ci && npm test            # database tests (pglite, runs every migration)
node tests/weather/verdict.test.mjs          # weather label tests
node tests/music/providers.test.mjs          # Spotify/Tidal parser tests (once #32 is merged)
cd mcp && npm ci && npm run build            # MCP server compiles
```

CI (`.github/workflows/deploy.yml`) runs all of these on every PR. Merging to `main` deploys
the site and (`supabase.yml`) the database and functions, so **main must always be shippable**.

## Rules

- Database changes go in a **new** migration file in `supabase/migrations/`; never edit one that is
  on `main`. All writes go through `security definer` RPCs; grant EXECUTE to `authenticated` and
  `service_role` only. Add tests in `tests/db/test.mjs` for any new RPC or policy.
- Don't commit secrets. Config comes from GitHub secrets/variables (see README).
- Keep PRs to one issue. Reference it in the PR body (`Closes #NN`).

## Redesign (#13): read this before touching the UI

The target design is in `docs/design/`. Start with `docs/design/README.md`: tokens, rules,
screen map and the list of future features you must **not** build in a redesign PR.

- Use the CSS custom properties defined in `web/src/styles.css`. **No hex values in components.**
  If you need a colour that isn't a token, add the token in the foundation, don't inline it.
- Font: Newsreader everywhere (fallback Georgia, serif). Text on mustard is navy.
- **Restyle only.** No changes to RPCs, migrations, data loading or behaviour. If the design needs
  data the app doesn't have, leave that part out and note it in the PR.
- Shared pieces (buttons, cards, chips, seat strip, toggles, form fields, avatars, tab bar, top bar)
  live in `web/src/components.tsx` / `web/src/ui/` and are owned by the **foundation** sub-issue.
  Screen PRs use them and may add screen-specific CSS in `web/src/styles/<area>.css`; they don't
  edit the shared ones. If a shared piece is missing or wrong, say so in the PR (or open a small
  follow-up PR against `redesign`), rather than changing it inside a screen PR.
- Check your work visually before opening the PR: run the site locally and take screenshots at
  **390 px** and **1280 px** wide (Playwright is fine), compare them with `docs/design/`, and attach
  them to the PR. Check text contrast and that tap targets are ≥ 44 px.

## Branching for the redesign

```
main ─────────────────────────────────────────────────────────●  (v0.5.0 release)
  └─ redesign ──●────────────●──────●──────●──────●──────────┘
                ↑            ↑      ↑      ↑      ↑
     redesign/foundation     │      │      │      │
                  redesign/passenger │      │      │
                         redesign/captain   │      │
                                redesign/other     │
                                       redesign/emails
```

- `redesign` is the integration branch, cut from `main`. Nothing lands on `main` until the whole
  redesign is done, because `main` deploys.
- One branch per sub-issue, named `redesign/<area>`, cut from the **latest** `redesign`, with PRs
  **into `redesign`** (not `main`). Run each agent in its own git worktree.
- **Order:** `redesign/foundation` first, alone. Merge it. Then passenger, captain, other and emails
  can run **in parallel**, each branched from `redesign` after the foundation merge.
- Keep branches current with `git fetch && git rebase origin/redesign` before pushing, and again
  before the PR is merged. Resolve conflicts in favour of what's on `redesign` for shared files.
- If `main` gets a fix or feature while the redesign is in progress, a human merges `main` into
  `redesign` (merge commit, not rebase) and the open branches rebase onto it.
- Merge sub-PRs with **squash**. When all sub-issues are closed, open `redesign → main` as the
  v0.5.0 release PR and merge it with a **merge commit**.
