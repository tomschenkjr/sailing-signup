# Deployment and integrations

GitHub Actions deploys the web app and Supabase. Hosted Auth provider settings and email templates are configured in the Supabase dashboard. See [CONTRIBUTING.md](../CONTRIBUTING.md) for the development workflow.

## 1. Supabase dashboard

1. **Auth → URL Configuration**: Site URL `https://tomschenkjr.github.io/sailing-signup/`; add the same URL and `http://localhost:5173/` to Redirect URLs.
2. **Auth → Providers → Google**. Use a Google OAuth client of type **Web application**. Set its authorized JavaScript origin to `https://tomschenkjr.github.io` and its redirect URI to `https://<project-ref>.supabase.co/auth/v1/callback`. Enter the client ID and secret in the Supabase Google provider settings. [Supabase Google sign-in guide](https://supabase.com/docs/guides/auth/social-sign-in/auth-google)
3. **Auth → SMTP Settings**. Enable custom SMTP for sign-in and signup email. The Sailing Signup deployment uses a DreamHost mailbox. Set the host to `smtp.dreamhost.com`, port to `587` (STARTTLS), and the sender address and username to the full mailbox address. Use the mailbox password and set the sender name to `Sailing Signup`. After saving, request a sign-in code and verify the From address. The notification Edge Function uses `RESEND_API_KEY` and `EMAIL_FROM` separately. [Supabase SMTP guide](https://supabase.com/docs/guides/auth/auth-smtp) · [DreamHost mail settings](https://help.dreamhost.com/hc/en-us/articles/214918038-Email-client-configuration-overview)
4. **Auth → Email Templates**: before deploying the code-first sign-in screen, open each template below, enter its subject, paste the contents of its HTML file into the body, and save. **Confirm sign up** covers new accounts and **Magic Link or OTP** covers returning users. Every template must render the one-time code with `{{ .Token }}`. **Change Email Address** is used when someone changes their email on their Profile; keep **Auth → Providers → Email → Secure email change** on so both the current and new address get a code. In the hosted app, request a code and enter it on the device that requested it, using a separate device to read the email. These files also load in the local Supabase stack through `supabase/config.jsonc`. Apply hosted Auth templates in the dashboard.

   | Template | Subject | HTML |
   |---|---|---|
   | Confirm sign up | Confirm your Sailing signup account | [confirm-signup.html](../supabase/templates/confirm-signup.html) |
   | Magic Link or OTP | Your Sailing signup sign-in code | [magic-link.html](../supabase/templates/magic-link.html) |
   | Change Email Address | Confirm your new Sailing signup email | [email-change.html](../supabase/templates/email-change.html) |

## 2. GitHub repo settings → Secrets and variables → Actions

| Name | Kind | Where to get it |
|---|---|---|
| `SUPABASE_PROJECT_REF` | Variable | The id in your project URL (`supabase.com/dashboard/project/<ref>`) |
| `VITE_SUPABASE_ANON_KEY` | Variable | Project Settings → API keys → publishable/anon key (public by design) |
| `EMAIL_FROM` | Variable | e.g. `Sailing <sail@yourdomain.com>` (a Resend-verified domain) |
| `SUPABASE_ACCESS_TOKEN` | Secret | supabase.com → Account → Access Tokens |
| `SUPABASE_DB_URL` | Secret | Project → **Connect** → *Session pooler* string, with your DB password filled in |
| `CRON_SECRET` | Secret | Any long random string (password generator) |
| `RESEND_API_KEY` | Secret | resend.com → API Keys (can be added later). Must be a Secret: a Variable with this name is not passed to the function, so emails queue but never send |

Then **Settings → Pages → Source: GitHub Actions**.

## 3. Run the workflows

- **Actions → Deploy Supabase → Run workflow.** Applies the database setup, stores the schedule settings in Vault, sets function secrets, deploys the weather and email jobs, schedules them (weather hourly, email every 5 minutes) and runs a weather smoke test.
- **Actions → Test and deploy → Run workflow.** Runs the tests and publishes the site.

A push to `main` triggers the web workflow. The Supabase workflow runs for changes to `supabase/` or its workflow file on `main`. Both workflows can also be run manually.

## 4. Make yourself the first captain

Open the site and sign in once (you'll see "Waiting for approval"). Then in Supabase **SQL Editor**:

```sql
update profiles set role = 'captain', status = 'approved' where email = 'you@example.com';
```

Approve the other captains in the app's **Captains** tab and tap **Make captain**.

## Spotify and Tidal

The `music-connect` edge function runs the OAuth login (authorization code + PKCE), encrypts the tokens with `MUSIC_TOKEN_KEY` before storing them (`music_connections`, readable only by the service role), and writes the favourites to `music_imports`.

Provider setup ([issue #14](https://github.com/tomschenkjr/sailing-signup/issues/14)):
1. Create a developer app with **Spotify** (developer.spotify.com, needs Spotify Premium on your account) and/or **Tidal** (developer.tidal.com). Register this redirect URI in each:
   `https://<project-ref>.supabase.co/functions/v1/music-connect/callback`
   Scopes: Spotify `user-top-read user-library-read`; Tidal `user.read collection.read`.
2. Add repo secrets `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `TIDAL_CLIENT_ID` and `MUSIC_TOKEN_KEY` (a long random string; changing it later means everyone reconnects), then run **Deploy Supabase**.
3. **Spotify allows at most 5 people** on a Development Mode app. Add each by name and Spotify email under the app's **User Management**. Anyone else gets a "not allowed" message and can keep typing their favourites.

## Weather and photo maintenance

Weather comes only from Tom's own MCP servers, so the app adds no new data routes:

- **marine-mcp** (`get_nearshore_forecast`, `get_marine_alerts`) for zone LMZ741: wind and waves by forecast period, plus Small Craft Advisories and other alerts.
- **weather-mcp** (`get_hourly_forecast`) for Monroe Harbor: air temperature, sky and chance of rain.

Both are open `/sse` endpoints (no token needed). Override with `MARINE_MCP_URL` / `WEATHER_MCP_URL` secrets if they move.

The forecast thresholds and parser are in [verdict.ts](../supabase/functions/refresh-weather/verdict.ts). Deploy Supabase creates the private photo bucket and schedules cleanup. Removing a question, photo, or event header queues its files for deletion through the Storage API.

## Profile setup (#63)

No new secrets or dashboard steps. Order: apply the migration (`20261208000000_profile_setup.sql`) first, then deploy the web build and the `music-connect` function. The web build reads the new profile columns, and the migration marks everyone already approved as set up so they skip the flow. `music-connect` only sends the new `return_to` column when connecting from the setup flow, so it keeps working before the migration is applied.

## Hosted captain MCP server (#69)

The captain MCP server (`mcp/`) runs at `https://sailing-mcp.tomschenkjr.net` (Streamable HTTP at `/mcp`, health check at `/healthz`) so captains can use it from claude.ai. Local stdio use is unchanged. Supabase Auth's OAuth 2.1 server signs captains in; the MCP server checks every access token and runs each request as that captain.

**Order:**
1. Create the AWS resources and DNS (below). The deploy workflow fails until they exist.
2. Enable the Supabase OAuth server and deploy the web app (the consent page is `#/oauth/consent`).
3. Merge; `mcp-deploy.yml` builds, deploys and checks `/healthz` and that unauthenticated `/mcp` returns 401.

### Supabase dashboard (Authentication → OAuth Server, public beta)
- Turn on **Enable the Supabase OAuth Server** and **Allow dynamic OAuth apps** (claude.ai registers itself).
- **Authorization path:** `/oauth/consent`. Supabase appends `?authorization_id=…`. The web app also accepts the id from `#/oauth/consent?authorization_id=…`. If Supabase can't send the browser to the hash route, set the **Site URL** path accordingly and check this in testing.
- Under **Authentication → JWT Signing Keys**, use an asymmetric key (ES256/RS256); the server verifies tokens against `<SUPABASE_URL>/auth/v1/.well-known/jwks.json`. Legacy HS256 secrets aren't supported.
- Add the app's URL (`https://<pages-host>/<base>/`) as the consent page's site URL / redirect allow-list as for sign-in.
- If the beta proves unusable, the fallback in #69 is a small built-in OAuth flow in the MCP server.

### AWS (same pattern as `marine-mcp`, infra in `mcp-aws-infra`)
| Resource | Name / setting |
|---|---|
| Region / cluster | `us-east-1` / `mcp-cluster` |
| ECR repository | `sailing-mcp` |
| ECS service, task definition family and container | `sailing-mcp` (container port 3000, health check `/healthz`) |
| ALB | HTTPS only; host rule `sailing-mcp.tomschenkjr.net` → target group on port 3000, health check `/healthz`; ACM certificate for that host |
| GitHub OIDC role | `GitHubActionsDeployRole-sailing-mcp`, trusting `repo:tomschenkjr/sailing-signup:ref:refs/heads/main`; allowed to push to the ECR repo and to describe/register the task definition, update the service, and `iam:PassRole` the task roles |
| Secrets Manager | secret holding `SUPABASE_SERVICE_ROLE_KEY`, injected into the task definition's `secrets` (never in the image, repo or logs); the task execution role can read it |

Task environment variables:

| Variable | Value |
|---|---|
| `SUPABASE_URL` | `https://YOUR-PROJECT-REF.supabase.co` |
| `MCP_PUBLIC_URL` | `https://sailing-mcp.tomschenkjr.net` |
| `MCP_OAUTH_AUDIENCE` | optional; defaults to `authenticated`, the audience Supabase puts on user and OAuth tokens |
| `MCP_TRANSPORT` / `PORT` | `http` / `3000` (set by the Dockerfile) |

The ALB idle timeout should be at least 60 seconds. The server limits request bodies to 1 MB and requests to 30 seconds.

### DNS (DreamHost)
Add a `CNAME` record for `sailing-mcp` on `tomschenkjr.net` pointing at the ALB's DNS name (same as the other `*-mcp` hosts).

### Notes
- `/sse` isn't offered: the server is stateless Streamable HTTP, which claude.ai connectors use today.
- No GitHub secrets are needed: AWS access uses OIDC.
