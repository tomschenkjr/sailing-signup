# Sailing Signup

A small web app for friends to sign up for sails. Captains post dates and manage the roster; passengers grab a seat or join the waitlist, claim what to bring, share preferences (vegetarian, motion sensitive…) and favourite music, and get email updates. Sails within a day show the forecast and a simple verdict.

**Stack:** static React site on GitHub Pages + [Supabase](https://supabase.com) (auth, Postgres, edge functions, cron) + DreamHost SMTP for Auth email and Resend for notifications. An MCP server lets Claude or another agent manage everything from chat.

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

**Profile setup.** A newly approved member who signs in is taken through a short, step-by-step setup at `#/setup`: name (the only required answer), mobile (captains), whether they have sailed before, food and drink needs, seasickness, music (including connecting Tidal), and email alerts, then a welcome. Each step saves on Continue, every step except the name can be skipped, and a banner on Sails and Profile reminds them until they finish. The flow comes back on the next sign-in; members and captains approved before it shipped never see it. Captains see first-time sailors, seasickness and allergy notes on each sail's heads-up list. All of these answers can be changed later on the Profile and are visible to the person and to captains only.

On their Profile, people pick genres and add favourite artists and songs (up to 25 each), and can say which service they listen on (Tidal, Spotify, Apple Music) with an optional link. Each sail page shows **Music aboard**: what the members with a seat and the captains aboard like, most popular first. Guests aren't counted because they have no profile. Only captains and people on that sail see it, and people only see their own music on their profile. The playlist agent reads the same thing through the MCP tool `get_sail_music` (see #29).

### Connecting Spotify or Tidal

People can also **connect** Spotify or Tidal from their Profile. We import their top artists, top tracks and genres (Spotify) or the artists and tracks in their My Collection (Tidal), re-import weekly, and only ever read. Disconnecting removes what was imported.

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

- Members choose which emails they get on their Profile: new sails, their seat (waitlist, invites, cancellations, time changes), boat chat, and announcements. The new-sail email goes to each person when their signup window opens (or at once if a captain opens the sail to all), and only once; it says when signup opened for them, never why.
- **Reminders:** about 24 hours before a sail, everyone confirmed on the boat and its captains get one email with a link straight to the sail. Waitlisted people get none. It is a "My seat" email, so that alert setting turns it off. The job runs hourly, so timing can be off by up to an hour. Replying to the email reaches the sail's captains (it is not automated); passengers drop out in the app.
- Captains can select **Edit FAQ** to replace the seeded placeholders, add questions, and attach photos. Approved members can read the answers and photos. The site resizes JPG, PNG, and WebP files before uploading them. Describe each photo in its alt text.
- On a sail’s **Getting there** card, the meeting spot comes from the sail form or the FAQ. Enter the optional coordinates to show the exact pin in a map preview. Burnham Harbor uses a local map styled in the app’s canvas, sand, and harbor colors. Other pinned locations use the OpenStreetMap preview. The preview opens Google Maps. Sails using the default Burnham Harbor directions show a harbor reference pin. [Chicago Harbors’ coordinates](https://www.chicagoharbors.info/harbors/burnham/)
- **What to wear** pulls its guidance from the FAQ. Captains can set a longer description and a header photo for each special event in the **Captains** menu.

## Weather

Lake forecasts change too much to call days ahead, so:

- **More than 24 hours out:** the sail says "check back the day before."
- **Within 24 hours:** an hourly job (`refresh-weather`) matches the forecast periods to the sail's time and labels it:

| Condition (nearshore forecast during the sail) | Label |
|---|---|
| Wind range averages under 8 kt | **likely motoring** |
| Wind over 15 kt, or waves over 3 ft | **might be bumpy** |
| Otherwise | **good sailing** |

## Contributing and operating

- [Contributing](CONTRIBUTING.md) covers development and pull requests.
- [Agent workflow](docs/agents.md) covers how the planning, builder, QA, and test agents work and how to steer them.
- [Deployment and integrations](docs/deployment.md) covers GitHub Pages, Supabase, and provider setup.
- [Captain MCP server](docs/mcp.md) covers installation and available tools.
