# ⛵ Sailing Signup

A small web app for friends to sign up for sails. Sailors post dates and manage the roster; passengers grab a seat or join the waitlist, claim what to bring, and get email updates. Each sail shows the forecast and a simple verdict.

**Stack:** static React site on GitHub Pages + [Supabase](https://supabase.com) (auth, Postgres, edge functions, cron) + Resend for email. An MCP server lets Claude or another agent manage everything from chat.

```
web/        React + Vite site (mobile-first)
supabase/   migrations (schema, rules, seat logic) and edge functions (weather, email)
mcp/        MCP server for managing sails from Claude
tests/db/   seat/waitlist/permission tests against an in-memory Postgres
```

## How seats work

- **Hard cap: 12 aboard** (Coast Guard).
- Passenger seats = **12 − sailors attending − held seats**. Typical sail: 4 sailors, 1 hold → **7 passenger seats**.
- First come, first served. When a seat opens (someone leaves, a sailor drops off, a hold is released) the **first person on the waitlist moves up automatically** and gets an email.
- **Holds** are seats sailors keep back for guests. A sailor can add a hold (if a seat is open), **give a hold to a specific person**, or **release it to the waitlist**.
- **Demote** moves a passenger to the front of the waitlist and turns their seat into a hold, so a sailor can give it to someone specific (or release it back).
- Sailors can remove themselves or another sailor from a sail; the freed seat goes to the waitlist.
- New accounts wait for a sailor to approve them. Any approved member can be made a sailor.

## Weather

Weather comes only from Tom's own MCP servers, so the app adds no new data routes:

- **marine-mcp** (`get_nearshore_forecast`, `get_marine_alerts`) for zone LMZ741: wind and waves by forecast period, plus Small Craft Advisories and other alerts.
- **weather-mcp** (`get_hourly_forecast`) for Monroe Harbor: air temperature, sky and chance of rain.

Both are open `/sse` endpoints (no token needed). Override with `MARINE_MCP_URL` / `WEATHER_MCP_URL` secrets if they move.

Lake forecasts change too much to call days ahead, so:

- **More than 24 hours out:** the sail says "check back the day before."
- **Within 24 hours:** an hourly job (`refresh-weather`) matches the forecast periods to the sail's time and labels it:

| Condition (nearshore forecast during the sail) | Label |
|---|---|
| Wind range averages under 8 kt | **likely motoring** |
| Wind over 15 kt, or waves over 3 ft | **might be bumpy** |
| Otherwise | **good sailing** |

Thresholds and the forecast-text parser are in `supabase/functions/refresh-weather/verdict.ts`.

## Setup

### 1. Supabase project

1. Create a free project at supabase.com.
2. Install the [Supabase CLI](https://supabase.com/docs/guides/cli), then from the repo root:
   ```sh
   supabase init        # adds supabase/config.toml; keeps the existing migrations
   supabase link --project-ref YOUR-PROJECT-REF
   supabase db push                      # creates tables, rules and seat logic
   ```
3. **Auth → URL Configuration**
   - Site URL: `https://tomschenkjr.github.io/sailing-signup/`
   - Redirect URLs: add the same URL and `http://localhost:5173/`
4. **Auth → Email Templates → Magic Link**: add the one-time code so people can sign in on a different device than the one that got the email:
   ```html
   <p>Your sign-in code is <strong>{{ .Token }}</strong></p>
   <p><a href="{{ .ConfirmationURL }}">Or tap here to sign in</a></p>
   ```
5. **Auth → Providers → Google**: enable and paste a Google OAuth client ID/secret ([guide](https://supabase.com/docs/guides/auth/social-login/auth-google)).
6. Recommended: **Auth → SMTP Settings** → use Resend's SMTP so sign-in emails aren't rate-limited by Supabase's built-in sender.

### 2. Make yourself the first sailor

Sign in to the app once (you'll land on "Waiting for approval"), then in the Supabase SQL editor:

```sql
update profiles set role = 'sailor', status = 'approved' where email = 'you@example.com';
```

After that, approve the other sailors in the app's **Admin** tab and click **Make sailor**.

### 3. Email + weather jobs

1. Create a [Resend](https://resend.com) account and verify a sending domain (the sandbox sender only delivers to your own address).
2. Deploy the functions and set secrets:
   ```sh
   supabase functions deploy refresh-weather --no-verify-jwt
   supabase functions deploy send-notifications --no-verify-jwt
   supabase secrets set CRON_SECRET=$(openssl rand -hex 24) \
     RESEND_API_KEY=re_xxx \
     EMAIL_FROM='Sailing <sail@yourdomain.com>' \
     APP_URL='https://tomschenkjr.github.io/sailing-signup/'
   ```
3. Enable the `pg_cron` and `pg_net` extensions, then run a filled-in copy of `supabase/schedule.sql.example` in the SQL editor (weather hourly, email every 5 minutes).

### 4. GitHub Pages

1. Repo **Settings → Pages → Source: GitHub Actions**. (The anon key in the built site is meant to be public — the database rules protect the data.)
2. Repo **Settings → Secrets and variables → Actions → Variables**: add `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` (Supabase → Project Settings → API).
3. Push to `main`. The workflow runs the tests, builds, and publishes.

### Local development

```sh
cd web && cp .env.example .env.local   # fill in URL + anon key
npm install && npm run dev
```

## MCP server (manage from Claude)

The MCP server runs on your computer and acts as one sailor using the service-role key, so keep it local and never commit the key.

```sh
cd mcp && npm install && npm run build
```

Add to Claude Desktop's `claude_desktop_config.json` (or `claude mcp add` in Claude Code):

```json
{
  "mcpServers": {
    "sailing-signup": {
      "command": "node",
      "args": ["/Users/YOU/git/sailing-signup/mcp/dist/index.js"],
      "env": {
        "SUPABASE_URL": "https://YOUR-PROJECT-REF.supabase.co",
        "SUPABASE_SERVICE_ROLE_KEY": "service-role-key",
        "SAILOR_EMAIL": "you@example.com"
      }
    }
  }
}
```

Tools: `list_sails`, `get_sail`, `create_sail`, `update_sail`, `cancel_sail`, `set_sailor_aboard`, `add_hold`, `release_hold`, `fill_hold`, `promote`, `demote`, `remove_passenger`, `post_announcement`, `add_bring_item`, `list_accounts`, `set_account_status`, `set_role`. People can be named by email or name ("give the held seat on Saturday's sail to Priya").

## Tests

```sh
cd tests/db && npm install && npm test     # seat math, waitlist, holds, 12-person cap, permissions, notifications
node tests/weather/verdict.test.mjs        # forecast parsing + weather labels
```
