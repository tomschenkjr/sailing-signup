-- Weather now comes from the Chicago Marine Knowledge MCP (get_sailing_conditions),
-- which reports current conditions + the current NOAA nearshore period. The app only
-- shows it for sails starting within ~24 hours.
alter table public.forecasts
  add column if not exists wind_text  text,   -- e.g. "winds 10 to 15 kt"
  add column if not exists waves_text text,   -- e.g. "Waves 1 to 3 ft"
  add column if not exists alerts     text,   -- active marine alerts, if any
  add column if not exists risk_level text;   -- service's risk level (low/moderate/high)
