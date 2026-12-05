-- v0.6.0
--  #27 captains bring their own guests (a held seat first, then an open seat, then the waitlist)
--  #30 people change their email address without losing their account
--  #53 captains can remove someone from the app; past sails keep a "former member" row

-- ---------------------------------------------------------------------------
-- #27 Captains' guests
-- ---------------------------------------------------------------------------

-- A captain's guest who took a held seat. If the guest leaves the boat, the hold comes back.
alter table public.signups add column from_hold boolean not null default false;

-- Keep from_hold true only while the guest is on the boat: a guest moved to the waitlist
-- already gives their seat back as a hold (move_to_waitlist), so the flag would double count.
create or replace function public._trg_confirmed_at()
returns trigger language plpgsql as $$
begin
  if new.status = 'confirmed' and (tg_op = 'INSERT' or old.status is distinct from 'confirmed') then
    new.confirmed_at := now();
  elsif new.status = 'waitlist' then
    new.confirmed_at := null;
    new.from_hold := false;
  end if;
  return new;
end $$;

-- Delete a host's guests on one sail, giving back the holds their guests had taken.
-- The caller locks the sail and rebalances.
create or replace function public._drop_guests(p_sail uuid, p_host uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_holds int;
begin
  select count(*) into v_holds from signups
   where sail_id = p_sail and host_user_id = p_host and from_hold and status = 'confirmed';
  delete from signups where sail_id = p_sail and host_user_id = p_host;
  if v_holds > 0 then
    update sails set held_seats = held_seats + v_holds where id = p_sail;
  end if;
end $$;

-- Passengers add guests after signing up; captains aboard add them too.
-- A captain's guest takes a held seat if one is left, then an open seat, then the waitlist.
create or replace function public.add_guest(p_sail uuid, p_name text, p_notes text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare s sails; v_me uuid := _actor(); v_id uuid; v_captain boolean;
begin
  s := _lock_sail(p_sail);
  if s.status <> 'scheduled' or s.starts_at < now() then raise exception 'This sail is closed'; end if;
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

-- Host or captain removes a guest. A guest in a held seat gives the hold back;
-- any other seat goes to the waitlist.
create or replace function public.remove_guest(p_signup uuid)
returns void language plpgsql security definer set search_path = public as $$
declare g signups;
begin
  select * into g from signups where id = p_signup and guest_name is not null;
  if not found then return; end if;
  if not (is_captain() or (g.host_user_id is not null and g.host_user_id = _actor())) then
    raise exception 'Only the host or a captain can remove a guest';
  end if;
  perform _lock_sail(g.sail_id);
  delete from signups where id = p_signup;
  if g.from_hold and g.status = 'confirmed' then
    update sails set held_seats = held_seats + 1 where id = g.sail_id;
  end if;
  perform _rebalance(g.sail_id);
end $$;

-- A captain who comes aboard keeps any guests they brought as a passenger.
-- A captain who leaves (or is taken off) takes their guests with them.
create or replace function public.set_captain_aboard(p_sail uuid, p_captain uuid, p_aboard boolean)
returns void language plpgsql security definer set search_path = public as $$
declare s sails;
begin
  -- A captain may always remove themselves; everything else needs captain rights.
  if not (is_captain() or (p_captain = _actor() and not p_aboard)) then
    raise exception 'Only captains can do that';
  end if;
  s := _lock_sail(p_sail);
  if p_aboard then
    if not exists (select 1 from profiles where id = p_captain and role = 'captain') then
      raise exception 'That person is not a captain';
    end if;
    if exists (select 1 from sail_captains where sail_id = p_sail and captain_id = p_captain) then
      return;
    end if;
    -- Their passenger seat (if any) becomes their captain seat.
    delete from signups where sail_id = p_sail and user_id = p_captain;
    if _captain_count(p_sail) + 1 + s.held_seats + _confirmed_count(p_sail) > 12 then
      raise exception 'The boat is full (12 max). Move a passenger to the waitlist or release a hold first';
    end if;
    insert into sail_captains (sail_id, captain_id) values (p_sail, p_captain);
    perform _rebalance(p_sail);
  else
    if not exists (select 1 from sail_captains where sail_id = p_sail and captain_id = p_captain) then
      return;
    end if;
    perform _drop_guests(p_sail, p_captain);
    delete from sail_captains where sail_id = p_sail and captain_id = p_captain;
    perform _rebalance(p_sail);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- #30 Email changes
-- ---------------------------------------------------------------------------

-- Earlier addresses, so captains know who someone is after a change.
alter table public.profiles add column previous_emails text[] not null default '{}';

-- Supabase changes auth.users.email only once the change is confirmed. Copy it to the profile.
create or replace function public._sync_profile_email()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.email is not null and new.email is distinct from old.email then
    update profiles
       set email = new.email,
           previous_emails = case
             when old.email is null or lower(old.email) = lower(new.email)
               or lower(old.email) in (select lower(x) from unnest(previous_emails) x)
               then previous_emails
             else previous_emails || old.email end
     where id = new.id;
  end if;
  return new;
end $$;

create trigger on_auth_user_email_changed
  after update of email on auth.users
  for each row execute function public._sync_profile_email();

-- Catch up any profile whose copy had already gone stale.
update public.profiles p
   set email = u.email
  from auth.users u
 where u.id = p.id and u.email is not null and u.email is distinct from p.email;

-- ---------------------------------------------------------------------------
-- #53 Remove someone from the app
-- ---------------------------------------------------------------------------

-- Past sails keep the rows of people who left the app: a member's seat with no member is a
-- "former member", and a guest whose host left keeps their name.
alter table public.signups drop constraint signups_member_or_guest;
alter table public.signups add constraint signups_member_or_guest check (
  (user_id is not null and host_user_id is null and guest_name is null) or   -- member
  (user_id is null and guest_name is not null) or                            -- guest (host may have left)
  (user_id is null and host_user_id is null and guest_name is null));        -- former member

alter table public.signups drop constraint signups_user_id_fkey;
alter table public.signups add constraint signups_user_id_fkey
  foreign key (user_id) references public.profiles (id) on delete set null;
alter table public.signups drop constraint signups_host_user_id_fkey;
alter table public.signups add constraint signups_host_user_id_fkey
  foreign key (host_user_id) references public.profiles (id) on delete set null;

-- Whenever a profile is deleted (from the app or the Supabase dashboard), free the person's
-- seats, guests and captain spots on sails that haven't started, as if they had left each one.
create or replace function public._trg_profile_delete()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_sail uuid;
begin
  for v_sail in
    select sail_id from signups where (user_id = old.id or host_user_id = old.id)
    union select sail_id from sail_captains where captain_id = old.id
  loop
    if (select starts_at from sails where id = v_sail) >= now() then
      perform _lock_sail(v_sail);
      perform _drop_guests(v_sail, old.id);
      delete from signups where sail_id = v_sail and user_id = old.id;
      delete from sail_captains where sail_id = v_sail and captain_id = old.id;
      perform _rebalance(v_sail);
    end if;
  end loop;
  return old;
end $$;

create trigger profiles_before_delete before delete on public.profiles
  for each row execute function public._trg_profile_delete();

-- "Remove from App": delete the sign-in account; the profile and everything private to it
-- (preferences, music, notifications) go with it. They can sign up again later as a new member.
create or replace function public.remove_from_app(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_role text;
begin
  perform _require_captain();
  if p_user = _actor() then raise exception 'You can''t remove yourself from the app'; end if;
  select role into v_role from profiles where id = p_user;
  if not found then raise exception 'Account not found'; end if;
  if v_role = 'captain' then
    raise exception 'Make them a passenger first, then remove them from the app';
  end if;
  delete from auth.users where id = p_user;
end $$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

revoke execute on function public._drop_guests(uuid, uuid), public._sync_profile_email(),
  public._trg_profile_delete(), public.remove_from_app(uuid) from public, anon;
grant execute on function public.remove_from_app(uuid) to authenticated, service_role;
grant execute on function public._drop_guests(uuid, uuid) to service_role;
