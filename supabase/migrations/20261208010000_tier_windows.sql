-- #73 Early access to new sails by tier (part of #70). Tier 1 can sign up as soon as a sail is
-- posted, tier 2 after 14 days and tier 3 after 21 days (captains change these defaults and can
-- override them per sail). A sail that starts within the last window opens to everyone at once.
-- Captains always bypass the windows. Guests follow their host. Nobody can join the waitlist early.
-- Tiers stay hidden from passengers: windows live in a captain-only table and passengers can only
-- ask for their own opening time.

alter table public.settings
  add column default_tier2_days int not null default 14 check (default_tier2_days between 0 and 365),
  add column default_tier3_days int not null default 21 check (default_tier3_days between 0 and 365),
  add constraint settings_tier_days_order check (default_tier3_days >= default_tier2_days);

-- No row (every sail before this migration) means the sail is open to all.
create table public.sail_windows (
  sail_id  uuid primary key references public.sails(id) on delete cascade,
  tier2_at timestamptz not null,
  tier3_at timestamptz not null
);
alter table public.sail_windows enable row level security;
create policy sail_windows_read on public.sail_windows for select using (public.is_captain());
grant select on public.sail_windows to authenticated;
grant all on public.sail_windows to service_role;

-- When signup opens for p_user. Captains and tier 1 are never held back; no tier counts as 3.
create or replace function public._signup_opens_at(s public.sails, p_user uuid)
returns timestamptz language sql stable security definer set search_path = public as $$
  select coalesce(
    case when exists (select 1 from profiles where id = p_user and role = 'captain') then s.created_at
         else case coalesce((select tier from member_tiers where user_id = p_user), 3)
                when 1 then s.created_at
                when 2 then (select tier2_at from sail_windows where sail_id = s.id)
                else (select tier3_at from sail_windows where sail_id = s.id) end
    end, s.created_at)
$$;

-- Returns only a time, never the caller's tier.
create or replace function public.my_signup_opens_at(p_sail uuid)
returns timestamptz language plpgsql stable security definer set search_path = public as $$
declare s sails;
begin
  if not is_approved() then raise exception 'Your account has not been approved yet'; end if;
  select * into s from sails where id = p_sail;
  if not found then raise exception 'Sail not found'; end if;
  return _signup_opens_at(s, _actor());
end $$;

-- Captains open a sail to everyone now.
create or replace function public.open_sail_to_all(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  perform _lock_sail(p_sail);
  insert into sail_windows (sail_id, tier2_at, tier3_at) values (p_sail, now(), now())
  on conflict (sail_id) do update
    set tier2_at = least(sail_windows.tier2_at, now()), tier3_at = least(sail_windows.tier3_at, now());
end $$;

create or replace function public.set_default_tier_windows(p_tier2_days int, p_tier3_days int)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  if p_tier2_days is null or p_tier3_days is null or p_tier2_days not between 0 and 365
     or p_tier3_days not between p_tier2_days and 365 then
    raise exception 'Tier 2 opens 0 to 365 days after posting, and tier 3 on or after that';
  end if;
  update settings set default_tier2_days = p_tier2_days, default_tier3_days = p_tier3_days;
end $$;

drop function public.create_sail(text, timestamptz, timestamptz, text, text, text, int, uuid[], boolean, text[], int, text);

create function public.create_sail(
  p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_event_tag text default null, p_details text default null, p_bring_note text default null,
  p_held_seats int default 1, p_captain_ids uuid[] default null,
  p_notify boolean default true, p_bring_items text[] default null, p_guest_limit int default null,
  p_location text default null, p_tier2_days int default null, p_tier3_days int default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_captains uuid[]; v_d2 int; v_d3 int;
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

  select coalesce(p_tier2_days, default_tier2_days), coalesce(p_tier3_days, default_tier3_days)
    into v_d2, v_d3 from settings limit 1;
  if v_d2 not between 0 and 365 or v_d3 not between v_d2 and 365 then
    raise exception 'Tier 2 opens 0 to 365 days after posting, and tier 3 on or after that';
  end if;

  insert into sails (title, starts_at, ends_at, event_tag, details, bring_note, held_seats, guest_limit, location, created_by)
  values (coalesce(nullif(trim(p_title), ''), 'Sail'), p_starts_at, p_ends_at,
          nullif(trim(coalesce(p_event_tag, '')), ''), p_details, p_bring_note,
          coalesce(p_held_seats, 1),
          coalesce(p_guest_limit, (select default_guest_limit from settings limit 1), 2),
          nullif(btrim(p_location), ''),
          _actor())
  returning id into v_id;

  -- A sail that starts before the last window would open is open to everyone from the start.
  insert into sail_windows (sail_id, tier2_at, tier3_at)
  values (v_id,
    case when p_starts_at <= now() + make_interval(days => v_d3) then now() else now() + make_interval(days => v_d2) end,
    case when p_starts_at <= now() + make_interval(days => v_d3) then now() else now() + make_interval(days => v_d3) end);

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

create or replace function public.join_sail(p_sail uuid, p_guests jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s sails;
  v_me uuid := _actor();
  v_status text;
  v_guest jsonb;
  v_id uuid;
  v_seated int := 0;
  v_waiting int := 0;
begin
  if v_me is null or not exists (select 1 from profiles where id = v_me and status = 'approved') then
    raise exception 'Your account has not been approved yet';
  end if;
  s := _lock_sail(p_sail);
  if s.status <> 'scheduled' then raise exception 'This sail was cancelled'; end if;
  if s.starts_at < now() then raise exception 'This sail has already started'; end if;
  if now() >= _lock_at(s) and not is_captain() then
    raise exception 'Sign-ups are closed for this sail. Ask a captain to add you';
  end if;
  if not is_captain() and now() < _signup_opens_at(s, v_me) then
    raise exception 'Sign-up for this sail opens on %', _when(_signup_opens_at(s, v_me));
  end if;
  if exists (select 1 from sail_captains where sail_id = p_sail and captain_id = v_me) then
    raise exception 'You are already aboard as a captain';
  end if;
  if exists (select 1 from signups where sail_id = p_sail and user_id = v_me) then
    raise exception 'You are already signed up for this sail';
  end if;
  if jsonb_array_length(coalesce(p_guests, '[]'::jsonb)) > s.guest_limit then
    raise exception 'You can bring up to % guest(s) on this sail', s.guest_limit;
  end if;

  v_status := _next_status(p_sail);
  insert into signups (sail_id, user_id, status, position)
  values (p_sail, v_me, v_status, _next_position(p_sail));

  for v_guest in select * from jsonb_array_elements(coalesce(p_guests, '[]'::jsonb)) loop
    if length(trim(coalesce(v_guest ->> 'name', ''))) = 0 then
      raise exception 'Each guest needs a name';
    end if;
    insert into signups (sail_id, host_user_id, guest_name, status, position, added_by)
    values (p_sail, v_me, trim(v_guest ->> 'name'), _next_status(p_sail), _next_position(p_sail), v_me)
    returning id, status into v_id, v_status;
    if v_status = 'confirmed' then v_seated := v_seated + 1; else v_waiting := v_waiting + 1; end if;
    if length(trim(coalesce(v_guest ->> 'notes', ''))) > 0 then
      insert into guest_details (signup_id, notes) values (v_id, trim(v_guest ->> 'notes'));
    end if;
  end loop;

  return jsonb_build_object(
    'status', (select status from signups where sail_id = p_sail and user_id = v_me),
    'guests_seated', v_seated, 'guests_waiting', v_waiting);
end $$;

-- Guests follow the host: the same window and lock apply, and captains bypass both.
create or replace function public.add_guest(p_sail uuid, p_name text, p_notes text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare s sails; v_me uuid := _actor(); v_id uuid; v_captain boolean;
begin
  s := _lock_sail(p_sail);
  if s.status <> 'scheduled' or s.starts_at < now() then raise exception 'This sail is closed'; end if;
  if now() >= _lock_at(s) and not is_captain() then
    raise exception 'Sign-ups are closed for this sail. Ask a captain to add your guest';
  end if;
  if not is_captain() and now() < _signup_opens_at(s, v_me) then
    raise exception 'Sign-up for this sail opens on %', _when(_signup_opens_at(s, v_me));
  end if;
  v_captain := exists (select 1 from sail_captains where sail_id = p_sail and captain_id = v_me);
  if not v_captain and not exists (select 1 from signups where sail_id = p_sail and user_id = v_me) then
    raise exception 'Sign up for the sail first, then add guests';
  end if;
  if (select count(*) from signups where sail_id = p_sail and host_user_id = v_me) >= s.guest_limit then
    raise exception 'You can bring up to % guest(s) on this sail', s.guest_limit;
  end if;
  if length(trim(coalesce(p_name, ''))) = 0 then raise exception 'Your guest needs a name'; end if;

  if v_captain and s.held_seats > 0 then
    update sails set held_seats = held_seats - 1 where id = p_sail;
    insert into signups (sail_id, host_user_id, guest_name, status, position, added_by, from_hold)
    values (p_sail, v_me, trim(p_name), 'confirmed', _next_position(p_sail), v_me, true)
    returning id into v_id;
  else
    insert into signups (sail_id, host_user_id, guest_name, status, position, added_by)
    values (p_sail, v_me, trim(p_name), _next_status(p_sail), _next_position(p_sail), v_me)
    returning id into v_id;
  end if;
  if length(trim(coalesce(p_notes, ''))) > 0 then
    insert into guest_details (signup_id, notes) values (v_id, trim(p_notes));
  end if;
  return v_id;
end $$;


revoke all on function
  public.create_sail(text, timestamptz, timestamptz, text, text, text, int, uuid[], boolean, text[], int, text, int, int),
  public.open_sail_to_all(uuid), public.set_default_tier_windows(int, int), public.my_signup_opens_at(uuid),
  public._signup_opens_at(public.sails, uuid)
  from public, anon, authenticated;
grant execute on function
  public.create_sail(text, timestamptz, timestamptz, text, text, text, int, uuid[], boolean, text[], int, text, int, int),
  public.open_sail_to_all(uuid), public.set_default_tier_windows(int, int), public.my_signup_opens_at(uuid)
  to authenticated, service_role;
-- Takes any user id, so passengers must not call it directly (it would reveal another member's tier).
grant execute on function public._signup_opens_at(public.sails, uuid) to service_role;
