-- #60 Locking sign-ups. A sail stops taking new sign-ups a set number of hours before it starts
-- (3 by default; captains change the default and can override it per sail). After that, passengers
-- can still drop out, but only captains add people.

alter table public.settings
  add column default_lock_hours int not null default 3 check (default_lock_hours between 0 and 168);
alter table public.sails
  add column lock_hours_before int check (lock_hours_before between 0 and 168);

-- When sign-ups close for a sail: its own lead time if it has one, else the captains' default.
create or replace function public._lock_at(s public.sails)
returns timestamptz language sql stable security definer set search_path = public as $$
  select s.starts_at - make_interval(hours => coalesce(s.lock_hours_before,
    (select default_lock_hours from settings limit 1), 3))
$$;

-- Append the new fields after the existing view columns to preserve callers.
create or replace view public.sail_summary as
select s.id, s.title, s.starts_at, s.ends_at, s.event_tag, s.details, s.bring_note,
       s.held_seats, s.status, s.created_by, s.created_at, s.guest_limit,
       public._captain_count(s.id) as captain_count,
       public._confirmed_count(s.id) as confirmed_count,
       (select count(*)::int from public.signups g where g.sail_id = s.id and g.status = 'waitlist') as waitlist_count,
       greatest(0, public._capacity(s.id)) as passenger_capacity,
       s.location, s.meeting_latitude, s.meeting_longitude,
       s.lock_hours_before, public._lock_at(s) as locks_at
  from public.sails s
 where public.is_approved();

create or replace function public.set_default_lock_hours(p_hours int)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  if p_hours is null or p_hours < 0 or p_hours > 168 then raise exception 'Pick 0 to 168 hours'; end if;
  update settings set default_lock_hours = p_hours;
end $$;

-- p_hours null puts the sail back on the captains' default.
create or replace function public.set_sail_lock_hours(p_sail uuid, p_hours int)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  if p_hours is not null and (p_hours < 0 or p_hours > 168) then raise exception 'Pick 0 to 168 hours'; end if;
  perform _lock_sail(p_sail);
  update sails set lock_hours_before = p_hours where id = p_sail;
end $$;

-- Signing up (waitlist included) closes at the lock time for everyone but captains.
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

-- Guests follow the host: after the lock, only captains add them.
create or replace function public.add_guest(p_sail uuid, p_name text, p_notes text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare s sails; v_me uuid := _actor(); v_id uuid; v_captain boolean;
begin
  s := _lock_sail(p_sail);
  if s.status <> 'scheduled' or s.starts_at < now() then raise exception 'This sail is closed'; end if;
  if now() >= _lock_at(s) and not is_captain() then
    raise exception 'Sign-ups are closed for this sail. Ask a captain to add your guest';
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

revoke execute on function public._lock_at(public.sails) from public, anon;
grant execute on function public._lock_at(public.sails) to authenticated, service_role;
revoke all on function public.set_default_lock_hours(int), public.set_sail_lock_hours(uuid, int)
  from public, anon, authenticated;
grant execute on function public.set_default_lock_hours(int), public.set_sail_lock_hours(uuid, int)
  to authenticated, service_role;
