# MCP server (manage from Claude)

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
