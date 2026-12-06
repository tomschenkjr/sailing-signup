-- #22 A meeting spot on every sail. The column and the web form's RPCs exist already
-- (20261204032344). This adds p_location to create_sail and update_sail so MCP can set it and the
-- new-sail email can include it, and puts the location in the time-changed email.

drop function public.create_sail(text, timestamptz, timestamptz, text, text, text, int, uuid[], boolean, text[], int);
drop function public.update_sail(uuid, text, timestamptz, timestamptz, text, text, text, int);

create function public.create_sail(
  p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_event_tag text default null, p_details text default null, p_bring_note text default null,
  p_held_seats int default 1, p_captain_ids uuid[] default null,
  p_notify boolean default true, p_bring_items text[] default null, p_guest_limit int default null,
  p_location text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_captains uuid[];
begin
  perform _require_captain();
  if p_captain_ids is null then
    select array_agg(id) into v_captains from profiles where role = 'captain' and status = 'approved';
  else
    v_captains := p_captain_ids;
  end if;
  if coalesce(array_length(v_captains, 1), 0) + coalesce(p_held_seats, 1) > 12 then
    raise exception 'Captains plus held seats exceed 12';
  end if;

  insert into sails (title, starts_at, ends_at, event_tag, details, bring_note, held_seats, guest_limit, location, created_by)
  values (coalesce(nullif(trim(p_title), ''), 'Sail'), p_starts_at, p_ends_at,
          nullif(trim(coalesce(p_event_tag, '')), ''), p_details, p_bring_note,
          coalesce(p_held_seats, 1),
          coalesce(p_guest_limit, (select default_guest_limit from settings limit 1), 2),
          nullif(btrim(p_location), ''),
          _actor())
  returning id into v_id;

  insert into sail_captains (sail_id, captain_id)
  select v_id, p.id from profiles p
   where p.id = any (coalesce(v_captains, '{}')) and p.role = 'captain'
  on conflict do nothing;

  insert into bring_items (sail_id, label, created_by)
  select v_id, trim(x), _actor()
    from unnest(coalesce(p_bring_items, '{}')) with ordinality as t(x, n)
   where length(trim(x)) between 1 and 200
   order by n;

  if coalesce(p_notify, true) then
    perform _notify_new_sail(v_id);
  end if;
  return v_id;
end $$;

-- p_location null keeps the current location; an empty string clears it (and any map pin).
create function public.update_sail(
  p_sail uuid, p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_event_tag text, p_details text, p_bring_note text, p_guest_limit int default null,
  p_location text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  perform _lock_sail(p_sail);
  update sails set
    title = coalesce(nullif(trim(p_title), ''), title),
    starts_at = coalesce(p_starts_at, starts_at),
    ends_at = coalesce(p_ends_at, ends_at),
    event_tag = nullif(trim(coalesce(p_event_tag, '')), ''),
    details = p_details,
    bring_note = p_bring_note,
    guest_limit = coalesce(p_guest_limit, guest_limit),
    location = case when p_location is null then location else nullif(btrim(p_location), '') end,
    meeting_latitude = case when p_location is not null and nullif(btrim(p_location), '') is null
                            then null else meeting_latitude end,
    meeting_longitude = case when p_location is not null and nullif(btrim(p_location), '') is null
                             then null else meeting_longitude end
  where id = p_sail;
end $$;

-- The web form's RPC now passes the location to create_sail so the new-sail email has it.
create or replace function public.create_sail_with_meeting_spot(
  p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_event_tag text, p_details text, p_bring_note text, p_held_seats int, p_captain_ids uuid[],
  p_notify boolean, p_bring_items text[], p_guest_limit int,
  p_location text, p_latitude double precision, p_longitude double precision
)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  new_sail uuid;
begin
  perform public._require_captain();
  new_sail := public.create_sail(p_title, p_starts_at, p_ends_at, p_event_tag, p_details,
    p_bring_note, p_held_seats, p_captain_ids, p_notify, p_bring_items, p_guest_limit, p_location);
  update public.sails set meeting_latitude = p_latitude, meeting_longitude = p_longitude
   where id = new_sail;
  return new_sail;
end;
$$;

create or replace function public._notify_new_sail(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s sails; v_items text; v_desc text;
begin
  select * into s from sails where id = p_sail;
  select string_agg(label, ', ' order by created_at) into v_items from bring_items where sail_id = p_sail;
  select description into v_desc from event_types where name = s.event_tag;
  perform _notify(
    (select coalesce(array_agg(id), '{}') from profiles where status = 'approved' and id is distinct from s.created_by),
    'new_sail',
    'New sail: ' || coalesce(s.event_tag || ' — ', '') || _when(s.starts_at),
    s.title || ' on ' || _when(s.starts_at) || ' is open for signup.'
      || coalesce(E'\n\nMeeting spot: ' || s.location, '')
      || coalesce(E'\n\n' || s.event_tag || ': ' || v_desc, '')
      || coalesce(E'\n\n' || s.details, '')
      || coalesce(E'\n\nWhat to bring: ' || v_items, '')
      || case when s.guest_limit > 0 then E'\n\nYou can bring up to ' || s.guest_limit || ' guest(s).' else '' end);
end $$;

create or replace function public._trg_sail_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    perform _notify(_roster_ids(new.id), 'my_seat', 'Cancelled: ' || new.title || ' — ' || _when(new.starts_at),
      'The sail on ' || _when(new.starts_at) || ' has been cancelled.');
  elsif new.starts_at <> old.starts_at or new.ends_at <> old.ends_at then
    perform _notify(_roster_ids(new.id), 'my_seat', 'Time changed: ' || new.title,
      'The sail now starts ' || _when(new.starts_at) || '.'
      || coalesce(E'\n\nMeeting spot: ' || new.location, ''));
  end if;
  return new;
end $$;

revoke all on function
  public.create_sail(text, timestamptz, timestamptz, text, text, text, int, uuid[], boolean, text[], int, text),
  public.update_sail(uuid, text, timestamptz, timestamptz, text, text, text, int, text)
  from public, anon, authenticated;
grant execute on function
  public.create_sail(text, timestamptz, timestamptz, text, text, text, int, uuid[], boolean, text[], int, text),
  public.update_sail(uuid, text, timestamptz, timestamptz, text, text, text, int, text)
  to authenticated, service_role;
