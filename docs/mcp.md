# MCP server (manage from Claude)

The captain MCP server lets Claude manage sails for you. Use it hosted (from claude.ai on the web, phone or tablet) or locally (Claude Desktop or Claude Code on one computer).

## Hosted: connect from claude.ai

1. In claude.ai, go to **Settings → Connectors → Add custom connector**.
2. Name it "Sailing Signup" and enter the URL `https://sailing-mcp.tomschenkjr.net/mcp`.
3. Connect, then sign in with your captain email and the code we email you, and tap **Approve**.

The same connector works on the phone and tablet apps once it is added. Everything you do is recorded as you, the signed-in captain. Accounts that aren't approved captains are refused, and requests without sign-in get a 401. Each captain is limited to 60 requests a minute. The server logs only the tool name, your account id and the outcome, never tool arguments, emails or phone numbers.

Operators: see [deployment.md](deployment.md#hosted-captain-mcp-server-69) for the AWS, DNS and Supabase setup.

## Local: Claude Desktop or Claude Code

The local server runs on your computer and acts as one captain using the service-role key, so keep it local and never commit the key. This is the default (stdio) mode.

Name the captain with `CAPTAIN_USER_ID` (their account id) or `CAPTAIN_EMAIL`. The id keeps working if the captain changes their email address; with `CAPTAIN_EMAIL`, update it after a change. A captain's id is the `id` that `list_accounts` returns, or **Captains → All users** in the app shows it.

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
        "CAPTAIN_USER_ID": "your-account-id"
      }
    }
  }
}
```

## Tools

Every tool acts as the signed-in captain (hosted) or the captain set in `CAPTAIN_USER_ID` / `CAPTAIN_EMAIL` (local). You can name people by their current email or their name, e.g. "give the held seat on Saturday's sail to Priya".

### Looking things up

| Tool | What it does |
|---|---|
| `list_sails` | Upcoming sails (by default) with seat counts and the weather label. |
| `get_sail` | Everything about one sail: captains, passengers with their preferences, guests, held seats, waitlist, bring list, messages and weather, plus `signups_close_at` and `lock_hours_before`. |
| `get_sail_music` | Favourite music of everyone aboard a sail (members with a seat and the captains aboard; guests have no profile), for building its playlist. |
| `list_accounts` | Member accounts, or only those waiting for approval. |
| `list_announcements` | Recent announcements to all members, newest first, with ids for editing or deleting. |

### Managing sails

| Tool | What it does |
|---|---|
| `create_sail` | Posts a new sail. By default it emails members who get sail alerts, puts all captains aboard and holds one seat. You can set the sail's guest limit and `lock_hours_before`, the hours before the start when passengers can no longer sign up (default 3; captains can always add people). The lock is set in a second step after the sail is created, so if it fails the sail still exists. |
| `update_sail` | Changes a sail's title, time, special event, details, guest limit or `lock_hours_before`. Only the fields given change; `null` for `lock_hours_before` returns the sail to the default. |
| `cancel_sail` | Cancels a sail and emails everyone on it. |
| `add_bring_item` | Adds an item to a sail's bring list (e.g. "Rosé", "Ice"). |

### Seats and guests

| Tool | What it does |
|---|---|
| `set_captain_aboard` | Adds or removes a captain. Removing one frees a seat for the waitlist. |
| `add_guest` | Brings a guest on a sail you're captaining: a held seat if one is left, then an open seat, otherwise the waitlist. Same per-sail guest limit as passengers. |
| `add_hold` | Holds one more seat for a captain's guest (needs an open seat). |
| `release_hold` | Releases a held seat; it goes to the next person on the waitlist. |
| `fill_hold` | Gives a held seat to a specific approved member, who gets an email. |
| `move_to_boat` | Moves someone from the waitlist onto the boat (needs an open seat). |
| `move_to_waitlist` | Moves a passenger to the front of the waitlist; their seat becomes a held seat. |
| `remove_passenger` | Takes a passenger or guest off a sail (boat or waitlist). Removing a member also removes their guests; to remove one guest, give the guest's name. Freed seats go to the waitlist. |

### Messages

| Tool | What it does |
|---|---|
| `post_announcement` | Emails a message to everyone on one sail (give `sail_id`) or to all members (omit it). |
| `edit_announcement` | Changes the text of an announcement or sail message this captain wrote. No new email is sent. |
| `delete_announcement` | Deletes an announcement or sail message (captains can delete any). |

### Accounts

| Tool | What it does |
|---|---|
| `set_account_status` | Approves, declines or resets an account. |
| `set_role` | Makes someone a captain or a passenger. |

### Not available through the MCP server yet

Use the app for these:
- adding guests on someone else's behalf;
- editing the FAQ and its photos;
- special event types and their header images;
- preference options;
- the default guest limit for new sails;
- each sail's meeting spot.

When you add or change a tool in `mcp/src/tools.ts`, update this table in the same PR.
