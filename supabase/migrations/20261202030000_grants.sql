-- Newer Supabase projects don't auto-grant the Data API roles access to new tables,
-- so grant exactly what each role needs. RLS policies and the security-definer
-- functions still decide what each user can actually see and do.

grant usage on schema public to anon, authenticated, service_role;

-- Signed-in users: read-only (row-level security filters rows; writes go through functions).
grant select on
  public.profiles, public.sails, public.sail_sailors, public.signups,
  public.bring_items, public.announcements, public.forecasts,
  public.sail_summary, public.member_directory
  to authenticated;

-- Service role (edge functions, MCP server): full access.
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;
