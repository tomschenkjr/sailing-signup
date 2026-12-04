# ⛵ Sailing Signup

A small web app for friends to sign up for sails. Captains post dates and manage the roster; passengers grab a seat or join the waitlist, claim what to bring, share preferences (vegetarian, motion sensitive…) and favourite music, and get email updates. Sails within a day show the forecast and a simple verdict.

**Stack:** static React site on GitHub Pages + [Supabase](https://supabase.com) (auth, Postgres, edge functions, cron) + Resend for email. An MCP server lets Claude or another agent manage everything from chat.

```
web/        React + Vite site (mobile-first)
supabase/   migrations (schema, rules, seat logic) and edge functions (weather, email)
mcp/        MCP server for managing sails from Claude
tests/db/   seat/waitlist/permission tests against an in-memory Postgres
```

## How seats work

- **Hard cap: 12 aboard** (Coast Guard).
- Passenger seats = **12 − captains attending − held seats**. Typical sail: 4 captains, 1 hold → **7 passenger seats**.
- First come, first served. When a seat opens (someone leaves, a captain drops off, a hold is released) the **first person on the waitlist moves up automatically** and gets an email.
- **Holds** are seats captains keep back for guests. A captain can add a hold (if a seat is open), **give a hold to a specific person**, or **release it to the waitlist**.
- **Move to waitlist** moves a passenger to the front of the waitlist and turns their seat into a hold, so a captain can give it to someone specific (or release it back).
- Captains can remove themselves or another captain from a sail; the freed seat goes to the waitlist.
- New accounts wait for a captain to approve them. Any approved member can be made a captain.

## Guests

- Passengers can bring guests when they sign up, or add them later under **Your guests**. Captains set the default number per passenger (2 to start) in the Captains tab, and can change it on each sail.
- Guests take passenger seats. If a group doesn't fit, whoever fits gets a seat and the rest go on the waitlist; they move up the same way as everyone else, and the host gets the email.
- Leaving a sail takes your guests with you. Guest notes (e.g. dietary) are seen only by the host and captains.

## Music

On their Profile, people pick genres and add favourite artists and songs (up to 25 each), and can say which service they listen on (Tidal, Spotify, Apple Music) with an optional link. Each sail page shows **Music aboard**: what the members with a seat and the captains aboard like, most popular first. Guests aren't counted because they have no profile. Only captains and people on that sail see it, and people only see their own music on their profile. The playlist agent reads the same thing through the MCP tool `get_sail_music` (see #29).

### Connecting Spotify or Tidal

People can also **connect** Spotify or Tidal from their Profile. We import their top artists, top tracks and genres (Spotify) or the artists and tracks in their My Collection (Tidal), re-import weekly, and only ever read. Disconnecting removes what was imported.

How it works: the `music-connect` edge function runs the OAuth login (authorization code + PKCE), encrypts the tokens with `MUSIC_TOKEN_KEY` before storing them (`music_connections`, readable only by the service role), and writes the favourites to `music_imports`.

Setup (details in the comment on #14):
1. Create a developer app with **Spotify** (developer.spotify.com, needs Spotify Premium on your account) and/or **Tidal** (developer.tidal.com). Register this redirect URI in each:
   `https://<project-ref>.supabase.co/functions/v1/music-connect/callback`
   Scopes: Spotify `user-top-read user-library-read`; Tidal `user.read collection.read`.
2. Add repo secrets `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `TIDAL_CLIENT_ID` and `MUSIC_TOKEN_KEY` (a long random string; changing it later means everyone reconnects), then run **Deploy Supabase**.
3. **Spotify allows at most 5 people** on a Development Mode app. Add each by name and Spotify email under the app's **User Management**. Anyone else gets a "not allowed" message and can keep typing their favourites.

The Connect button only shows for a service whose keys are set.

## Captains tab

- Approve or decline new accounts; make someone a captain or passenger.
- Set the default number of guests per passenger.
- Edit the **special events** list (Boatmakase, Fireworks, …) used to tag sails, each with a short description shown on the sail and in the new-sail email. Renaming relabels existing sails.
- Edit the **passenger preference** options. Passengers pick theirs on Profile; only captains see them, next to names on each sail with a "heads up" summary.
- When posting a sail, choose whether to email members, and type **what to bring** as chips; passengers tap a chip to claim it.
- Authors can edit their announcements and messages; captains can delete any.
- Move people between the boat and the waitlist (**Move to boat** / **Move to waitlist**). Held seats are shown only to captains.

## Emails and FAQ

- Members choose which emails they get on their Profile: new sails, their seat (waitlist, invites, cancellations, time changes), boat chat, and announcements.
- Captains can select **Edit FAQ** to replace the seeded placeholders, add questions, and attach photos. Approved members can read the answers and photos. The site resizes JPG, PNG, and WebP files before uploading them. Describe each photo in its alt text.
- On a sail’s **Getting there** card, the meeting spot comes from the sail form or the FAQ. Enter the optional coordinates to show the exact pin in a map preview. Burnham Harbor uses a local map styled in the app’s canvas, sand, and harbor colors. Other pinned locations use the OpenStreetMap preview. The preview opens Google Maps. Sails using the default Burnham Harbor directions show a harbor reference pin. [Chicago Harbors’ coordinates](https://www.chicagoharbors.info/harbors/burnham/)
- **What to wear** pulls its guidance from the FAQ. Captains can set a longer description and a header photo for each special event in the **Captains** menu.
- **Deploy Supabase** creates the private photo bucket and schedules file cleanup. Removing a question, a photo, or an event header queues the corresponding files for deletion through the Storage API.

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

## Setup (all from a browser)

GitHub Actions does the deploying, so no CLI is needed.

### 1. Supabase dashboard

1. **Auth → URL Configuration**: Site URL `https://tomschenkjr.github.io/sailing-signup/`; add the same URL and `http://localhost:5173/` to Redirect URLs.
2. **Auth → Providers → Google**: enable it with a Google OAuth client ([guide](https://supabase.com/docs/guides/auth/social-login/auth-google)).
3. **Auth → SMTP Settings**: Enable custom SMTP to send sign-in and signup emails from the app’s domain. Use a sender address on a domain verified in Resend, with **Sailing Signup** as the sender name. For Resend SMTP, enter host `smtp.resend.com`, port `465`, username `resend`, and a Resend API key as the password. Set this in the Supabase dashboard. The notification Edge Function reads the GitHub `EMAIL_FROM` variable separately. After saving, request a sign-in code and verify the From address in the received email. [Supabase SMTP guide](https://supabase.com/docs/guides/auth/auth-smtp) · [Resend SMTP setup](https://resend.com/docs/send-with-smtp)
4. **Auth → Email Templates**: before deploying the code-first sign-in screen, open each template below, enter its subject, paste the contents of its HTML file into the body, and save. **Confirm sign up** covers new accounts and **Magic Link or OTP** covers returning users. Both templates must render the six-digit code with `{{ .Token }}`. In the hosted app, request a code and enter it on the device that requested it, using a separate device to read the email. These files also load in the local Supabase stack through `supabase/config.jsonc`. Apply hosted Auth templates in the dashboard.

   | Template | Subject | HTML |
   |---|---|---|
   | Confirm sign up | Confirm your Sailing signup account | [confirm-signup.html](supabase/templates/confirm-signup.html) |
   | Magic Link or OTP | Your Sailing signup sign-in code | [magic-link.html](supabase/templates/magic-link.html) |

### 2. GitHub repo settings → Secrets and variables → Actions

| Name | Kind | Where to get it |
|---|---|---|
| `SUPABASE_PROJECT_REF` | Variable | The id in your project URL (`supabase.com/dashboard/project/<ref>`) |
| `VITE_SUPABASE_ANON_KEY` | Variable | Project Settings → API keys → publishable/anon key (public by design) |
| `EMAIL_FROM` | Variable | e.g. `Sailing <sail@yourdomain.com>` (a Resend-verified domain) |
| `SUPABASE_ACCESS_TOKEN` | Secret | supabase.com → Account → Access Tokens |
| `SUPABASE_DB_URL` | Secret | Project → **Connect** → *Session pooler* string, with your DB password filled in |
| `CRON_SECRET` | Secret | Any long random string (password generator) |
| `RESEND_API_KEY` | Secret | resend.com → API Keys (can be added later) |

Then **Settings → Pages → Source: GitHub Actions**.

### 3. Run the workflows

- **Actions → Deploy Supabase → Run workflow.** Applies the database setup, stores the schedule settings in Vault, sets function secrets, deploys the weather and email jobs, schedules them (weather hourly, email every 5 minutes) and runs a weather smoke test.
- **Actions → Test and deploy → Run workflow.** Runs the tests and publishes the site.

Both re-run on their own when you push changes.

### 4. Make yourself the first captain

Open the site and sign in once (you'll see "Waiting for approval"). Then in Supabase **SQL Editor**:

```sql
update profiles set role = 'captain', status = 'approved' where email = 'you@example.com';
```

Approve the other captains in the app's **Captains** tab and tap **Make captain**.

### Local development

```sh
cd web && cp .env.example .env.local   # fill in URL + anon key
npm install && npm run dev
```

## MCP server (manage from Claude)

The MCP server runs on your computer and acts as one captain (`CAPTAIN_EMAIL`) using the service-role key, so keep it local and never commit the key.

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
        "CAPTAIN_EMAIL": "you@example.com"
      }
    }
  }
}
```

Tools: `list_sails`, `get_sail`, `get_sail_music`, `create_sail`, `update_sail`, `cancel_sail`, `set_captain_aboard`, `add_hold`, `release_hold`, `fill_hold`, `move_to_boat`, `move_to_waitlist`, `remove_passenger`, `post_announcement`, `list_announcements`, `edit_announcement`, `delete_announcement`, `add_bring_item`, `list_accounts`, `set_account_status`, `set_role`. People can be named by email or name ("give the held seat on Saturday's sail to Priya").

## Tests

```sh
cd tests/db && npm install && npm test     # seat math, waitlist, holds, 12-person cap, permissions, notifications
node tests/weather/verdict.test.mjs        # forecast parsing, weather labels, wave ranges
```
