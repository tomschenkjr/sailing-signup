-- #75 Web and MCP for tier signup windows (part of #70). The web form posts a sail with its
-- meeting spot in one transaction, so it needs the per-sail tier windows from #73 too. The
-- earlier 14-argument form stays for web builds that have not been redeployed yet.
create function public.create_sail_with_meeting_spot(
  p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_event_tag text, p_details text, p_bring_note text, p_held_seats int, p_captain_ids uuid[],
  p_notify boolean, p_bring_items text[], p_guest_limit int,
  p_location text, p_latitude double precision, p_longitude double precision,
  p_tier2_days int, p_tier3_days int
)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  new_sail uuid;
begin
  perform public._require_captain();
  new_sail := public.create_sail(p_title, p_starts_at, p_ends_at, p_event_tag, p_details,
    p_bring_note, p_held_seats, p_captain_ids, p_notify, p_bring_items, p_guest_limit, p_location,
    p_tier2_days, p_tier3_days);
  update public.sails set meeting_latitude = p_latitude, meeting_longitude = p_longitude
   where id = new_sail;
  return new_sail;
end;
$$;

revoke all on function public.create_sail_with_meeting_spot(text, timestamptz, timestamptz, text, text, text, int, uuid[],
  boolean, text[], int, text, double precision, double precision, int, int) from public, anon, authenticated;
grant execute on function public.create_sail_with_meeting_spot(text, timestamptz, timestamptz, text, text, text, int, uuid[],
  boolean, text[], int, text, double precision, double precision, int, int) to authenticated, service_role;
