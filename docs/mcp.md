# MCP server (manage from Claude)

The MCP server runs on your computer and acts as one captain using the service-role key, so keep it local and never commit the key.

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

Tools: `list_sails`, `get_sail`, `get_sail_music`, `create_sail`, `update_sail`, `cancel_sail`, `set_captain_aboard`, `add_guest`, `add_hold`, `release_hold`, `fill_hold`, `move_to_boat`, `move_to_waitlist`, `remove_passenger`, `post_announcement`, `list_announcements`, `edit_announcement`, `delete_announcement`, `add_bring_item`, `list_accounts`, `set_account_status`, `set_role`, `set_tier`. People can be named by their current email or name ("give the held seat on Saturday's sail to Priya"). `add_guest` brings a guest as the acting captain, and `remove_passenger` with the guest's name removes one.
