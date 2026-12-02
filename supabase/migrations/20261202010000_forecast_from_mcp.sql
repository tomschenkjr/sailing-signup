-- Weather comes from Tom's MCP servers (marine-mcp nearshore forecast + alerts,
-- weather-mcp hourly forecast). The app only shows it for sails starting within ~24 hours.
alter table public.forecasts
  add column if not exists wind_text  text,   -- e.g. "10–15 kt"
  add column if not exists waves_text text,   -- e.g. "up to 3 ft"
  add column if not exists alerts     text,   -- active marine alerts, if any
  add column if not exists risk_level text;   -- reserved
