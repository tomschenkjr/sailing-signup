-- v0.3.0
--  #10 database nouns match the app: sailor -> captain everywhere
--  #11 promote/demote -> move_to_boat / move_to_waitlist
--  #20 passengers can bring guests (guest seats; captains set the limit, default 2)
--  #21 members choose which emails they get
--  #23 special events have a short description
--  #24 signups record when the seat was confirmed
--  #25 forecasts keep the low end of the wave range
--
-- Function bodies refer to tables by name, so this migration rebuilds the whole
-- function layer with the new names. It is the source of truth for every function.

-- ---------------------------------------------------------------------------
-- 1. Drop what depends on old names (recreated below)
-- ---------------------------------------------------------------------------
drop view if exists public.sail_summary;
drop view if exists public.member_directory;
drop policy if exists profiles_read on public.profiles;
drop policy if exists announcements_read on public.announcements;
drop policy if exists profile_preferences_read on public.profile_preferences;

drop function if exists public.is_sailor();
drop function if exists public._require_sailor();
drop function if exists public._sailor_count(uuid);
drop function if exists public.set_sailor_aboard(uuid, uuid, boolean);
drop function if exists public.promote(uuid);
drop function if exists public.demote(uuid);
drop function if exists public.join_sail(uuid);
drop function if exists public.update_my_profile(text, text, boolean);
drop function if exists public._notify(uuid[], text, text);
drop function if exists public.create_sail(text, timestamptz, timestamptz, text, text, text, int, uuid[], boolean, text[]);
drop function if exists public.update_sail(uuid, text, timestamptz, timestamptz, text, text, text);
drop function if exists public.add_event_type(text);
drop function if exists public.rename_event_type(uuid, text);

-- ---------------------------------------------------------------------------
-- 2. Schema changes
-- ---------------------------------------------------------------------------

-- #10 captains
alter table public.sail_sailors rename to sail_captains;
alter table public.sail_captains rename column sailor_id to captain_id;
alter policy sail_sailors_read on public.sail_captains rename to sail_captains_read;
alter table public.profiles drop constraint if exists profiles_role_check;
update public.profiles set role = 'captain' where role = 'sailor';
alter table public.profiles add constraint profiles_role_check check (role in ('passenger', 'captain'));

-- #21 email choices (existing opt-outs stay opted out of everything)
alter table public.profiles
  add column notify_new_sails     boolean not null default true,
  add column notify_my_seat       boolean not null default true,
  add column notify_chat          boolean not null default true,
  add column notify_announcements boolean not null default true;
update public.profiles
   set notify_new_sails = notify_email, notify_my_seat = notify_email,
       notify_chat = notify_email, notify_announcements = notify_email;
alter table public.profiles drop column notify_email;

alter table public.notifications
  add column kind text not null default 'my_seat'
  check (kind in ('new_sail', 'my_seat', 'chat', 'announcement', 'account'));

-- #20 guests: a guest is a signup row with no member, brought by a host member
alter table public.signups alter column user_id drop not null;
alter table public.signups
  add column host_user_id uuid references public.profiles (id) on delete cascade,
  add column guest_name   text check (guest_name is null or length(trim(guest_name)) between 1 and 80),
  add column confirmed_at timestamptz;   -- #24
alter table public.signups add constraint signups_member_or_guest check (
  (user_id is not null and host_user_id is null and guest_name is null) or
  (user_id is null and host_user_id is not null and guest_name is not null));
create index signups_host_idx on public.signups (sail_id, host_user_id);
update public.signups set confirmed_at = created_at where status = 'confirmed';   -- #24 backfill

-- Guest notes (e.g. dietary) are visible only to the host and captains.
create table public.guest_details (
  signup_id uuid primary key references public.signups (id) on delete cascade,
  notes     text check (length(notes) <= 300)
);

create table public.settings (
  id                  boolean primary key default true check (id),
  default_guest_limit int not null default 2 check (default_guest_limit between 0 and 10)
);
insert into public.settings (id) values (true) on conflict do nothing;

alter table public.sails add column guest_limit int not null default 2 check (guest_limit between 0 and 10);

-- #23
alter table public.event_types add column description text check (description is null or length(description) <= 200);

-- #25
alter table public.forecasts add column wave_min_ft numeric;

-- ---------------------------------------------------------------------------
-- 3. Identity helpers
-- ---------------------------------------------------------------------------

create or replace function public.is_captain()
returns boolean language sql stable security definer set search_path = public as $$
  select _is_service() or exists (
    select 1 from profiles where id = auth.uid() and status = 'approved' and role = 'captain')
$$;

create or replace function public._require_captain()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not is_captain() then
    raise exception 'Only captains can do that';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Seat math
-- ---------------------------------------------------------------------------

create or replace function public._captain_count(p_sail uuid)
returns int language sql stable as $$
  select count(*)::int from public.sail_captains where sail_id = p_sail
$$;

create or replace function public._capacity(p_sail uuid)
returns int language sql stable as $$
  select 12 - public._captain_count(p_sail) - (select held_seats from public.sails where id = p_sail)
$$;

-- The status a newly added person gets: a seat if one is open and nobody is waiting.
create or replace function public._next_status(p_sail uuid)
returns text language sql stable as $$
  select case
    when public._confirmed_count(p_sail) < public._capacity(p_sail)
     and not exists (select 1 from public.signups where sail_id = p_sail and status = 'waitlist')
    then 'confirmed' else 'waitlist' end
$$;

-- #24: stamp the moment a seat is confirmed, clear it on the waitlist.
create or replace function public._trg_confirmed_at()
returns trigger language plpgsql as $$
begin
  if new.status = 'confirmed' and (tg_op = 'INSERT' or old.status is distinct from 'confirmed') then
    new.confirmed_at := now();
  elsif new.status = 'waitlist' then
    new.confirmed_at := null;
  end if;
  return new;
end $$;
create trigger signups_confirmed_at before insert or update of status on public.signups
  for each row execute function public._trg_confirmed_at();

-- ---------------------------------------------------------------------------
-- 5. Passenger actions
-- ---------------------------------------------------------------------------

-- #20: sign up, optionally with guests [{"name": "...", "notes": "..."}].
-- Fill what fits: the host first, then each guest, in order; the rest wait.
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

-- Leaving takes your guests with you.
create or replace function public.leave_sail(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _lock_sail(p_sail);
  delete from signups where sail_id = p_sail and (user_id = _actor() or host_user_id = _actor());
  perform _rebalance(p_sail);
end $$;

-- #20: add a guest after signing up.
create or replace function public.add_guest(p_sail uuid, p_name text, p_notes text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare s sails; v_me uuid := _actor(); v_id uuid;
begin
  s := _lock_sail(p_sail);
  if s.status <> 'scheduled' or s.starts_at < now() then raise exception 'This sail is closed'; end if;
  if not exists (select 1 from signups where sail_id = p_sail and user_id = v_me) then
    raise exception 'Sign up for the sail first, then add guests';
  end if;
  if (select count(*) from signups where sail_id = p_sail and host_user_id = v_me) >= s.guest_limit then
    raise exception 'You can bring up to % guest(s) on this sail', s.guest_limit;
  end if;
  if length(trim(coalesce(p_name, ''))) = 0 then raise exception 'Your guest needs a name'; end if;
  insert into signups (sail_id, host_user_id, guest_name, status, position, added_by)
  values (p_sail, v_me, trim(p_name), _next_status(p_sail), _next_position(p_sail), v_me)
  returning id into v_id;
  if length(trim(coalesce(p_notes, ''))) > 0 then
    insert into guest_details (signup_id, notes) values (v_id, trim(p_notes));
  end if;
  return v_id;
end $$;

-- Host or captain edits a guest's name or notes.
create or replace function public.update_guest(p_signup uuid, p_name text, p_notes text)
returns void language plpgsql security definer set search_path = public as $$
declare g signups;
begin
  select * into g from signups where id = p_signup and guest_name is not null;
  if not found then raise exception 'Guest not found'; end if;
  if not (is_captain() or g.host_user_id = _actor()) then
    raise exception 'Only the host or a captain can change a guest';
  end if;
  if length(trim(coalesce(p_name, ''))) = 0 then raise exception 'Your guest needs a name'; end if;
  update signups set guest_name = trim(p_name) where id = p_signup;
  if length(trim(coalesce(p_notes, ''))) > 0 then
    insert into guest_details (signup_id, notes) values (p_signup, trim(p_notes))
    on conflict (signup_id) do update set notes = excluded.notes;
  else
    delete from guest_details where signup_id = p_signup;
  end if;
end $$;

-- Host or captain removes a guest; their seat goes to the waitlist.
create or replace function public.remove_guest(p_signup uuid)
returns void language plpgsql security definer set search_path = public as $$
declare g signups;
begin
  select * into g from signups where id = p_signup and guest_name is not null;
  if not found then return; end if;
  if not (is_captain() or g.host_user_id = _actor()) then
    raise exception 'Only the host or a captain can remove a guest';
  end if;
  perform _lock_sail(g.sail_id);
  delete from signups where id = p_signup;
  perform _rebalance(g.sail_id);
end $$;

-- #21
create or replace function public.update_my_profile(
  p_full_name text, p_phone text,
  p_notify_new_sails boolean default null, p_notify_my_seat boolean default null,
  p_notify_chat boolean default null, p_notify_announcements boolean default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  update profiles
     set full_name = coalesce(nullif(trim(p_full_name), ''), full_name),
         phone = nullif(trim(coalesce(p_phone, '')), ''),
         notify_new_sails = coalesce(p_notify_new_sails, notify_new_sails),
         notify_my_seat = coalesce(p_notify_my_seat, notify_my_seat),
         notify_chat = coalesce(p_notify_chat, notify_chat),
         notify_announcements = coalesce(p_notify_announcements, notify_announcements)
   where id = _actor();
end $$;

create or replace function public._on_roster(p_sail uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from signups where sail_id = p_sail and user_id = p_user)
      or exists (select 1 from sail_captains where sail_id = p_sail and captain_id = p_user)
$$;

create or replace function public.post_message(p_sail uuid, p_body text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_me uuid := _actor();
begin
  if p_sail is null then
    perform _require_captain();       -- only captains post to everyone
  elsif not (is_captain() or _on_roster(p_sail, v_me)) then
    raise exception 'Only people on this sail can message it';
  end if;
  insert into announcements (sail_id, author_id, body)
  values (p_sail, v_me, trim(p_body)) returning id into v_id;
  return v_id;
end $$;

create or replace function public.add_bring_item(p_sail uuid, p_label text, p_claim boolean default false)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_me uuid := _actor();
begin
  if not (is_captain() or _on_roster(p_sail, v_me)) then
    raise exception 'Only people on this sail can add to the bring list';
  end if;
  insert into bring_items (sail_id, label, created_by, claimed_by)
  values (p_sail, trim(p_label), v_me, case when p_claim then v_me end)
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.claim_bring_item(p_item uuid, p_claim boolean)
returns void language plpgsql security definer set search_path = public as $$
declare b bring_items; v_me uuid := _actor();
begin
  select * into b from bring_items where id = p_item for update;
  if not found then raise exception 'Item not found'; end if;
  if not (is_captain() or _on_roster(b.sail_id, v_me)) then
    raise exception 'Only people on this sail can claim items';
  end if;
  if p_claim then
    if b.claimed_by is not null and b.claimed_by <> v_me then
      raise exception 'Someone already claimed that';
    end if;
    update bring_items set claimed_by = v_me where id = p_item;
  else
    if b.claimed_by is distinct from v_me and not is_captain() then
      raise exception 'You can only unclaim your own items';
    end if;
    update bring_items set claimed_by = null where id = p_item;
  end if;
end $$;

create or replace function public.delete_bring_item(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from bring_items
   where id = p_item and (is_captain() or created_by = _actor());
end $$;

create or replace function public.edit_message(p_id uuid, p_body text)
returns void language plpgsql security definer set search_path = public as $$
declare a announcements;
begin
  select * into a from announcements where id = p_id for update;
  if not found then raise exception 'Message not found'; end if;
  if a.author_id is distinct from _actor() then
    raise exception 'You can only edit your own messages';
  end if;
  if length(trim(coalesce(p_body, ''))) = 0 then raise exception 'Message can''t be empty'; end if;
  update announcements set body = trim(p_body), edited_at = now() where id = p_id;
end $$;

create or replace function public.delete_message(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare a announcements;
begin
  select * into a from announcements where id = p_id;
  if not found then return; end if;
  if not (is_captain() or a.author_id = _actor()) then
    raise exception 'You can only delete your own messages';
  end if;
  delete from announcements where id = p_id;
end $$;

create or replace function public.set_my_preferences(p_option_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
declare v_me uuid := _actor();
begin
  if v_me is null then raise exception 'Not signed in'; end if;
  delete from profile_preferences where user_id = v_me;
  insert into profile_preferences (user_id, option_id)
  select v_me, o.id from preference_options o where o.id = any (coalesce(p_option_ids, '{}'));
end $$;

-- ---------------------------------------------------------------------------
-- 6. Captain actions
-- ---------------------------------------------------------------------------

create or replace function public.create_sail(
  p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_event_tag text default null, p_details text default null, p_bring_note text default null,
  p_held_seats int default 1, p_captain_ids uuid[] default null,
  p_notify boolean default true, p_bring_items text[] default null, p_guest_limit int default null)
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

  insert into sails (title, starts_at, ends_at, event_tag, details, bring_note, held_seats, guest_limit, created_by)
  values (coalesce(nullif(trim(p_title), ''), 'Sail'), p_starts_at, p_ends_at,
          nullif(trim(coalesce(p_event_tag, '')), ''), p_details, p_bring_note,
          coalesce(p_held_seats, 1),
          coalesce(p_guest_limit, (select default_guest_limit from settings limit 1), 2),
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

create or replace function public.update_sail(
  p_sail uuid, p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_event_tag text, p_details text, p_bring_note text, p_guest_limit int default null)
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
    guest_limit = coalesce(p_guest_limit, guest_limit)
  where id = p_sail;
end $$;

create or replace function public.cancel_sail(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  update sails set status = 'cancelled' where id = p_sail and status = 'scheduled';
end $$;

-- Add or remove a captain from a sail. Removing frees a seat for the waitlist.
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
    if _captain_count(p_sail) + 1 + s.held_seats + _confirmed_count(p_sail) > 12 then
      raise exception 'The boat is full (12 max). Move a passenger to the waitlist or release a hold first';
    end if;
    delete from signups where sail_id = p_sail and (user_id = p_captain or host_user_id = p_captain);
    insert into sail_captains (sail_id, captain_id) values (p_sail, p_captain);
  else
    delete from sail_captains where sail_id = p_sail and captain_id = p_captain;
    perform _rebalance(p_sail);
  end if;
end $$;

create or replace function public.add_hold(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  perform _lock_sail(p_sail);
  if _confirmed_count(p_sail) >= _capacity(p_sail) then
    raise exception 'No open seat to hold. Move someone to the waitlist first';
  end if;
  update sails set held_seats = held_seats + 1 where id = p_sail;
end $$;

create or replace function public.release_hold(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s sails;
begin
  perform _require_captain();
  s := _lock_sail(p_sail);
  if s.held_seats <= 0 then raise exception 'No held seats to release'; end if;
  update sails set held_seats = held_seats - 1 where id = p_sail;
  perform _rebalance(p_sail);
end $$;

create or replace function public.fill_hold(p_sail uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s sails;
begin
  perform _require_captain();
  s := _lock_sail(p_sail);
  if s.held_seats <= 0 then raise exception 'No held seats to fill'; end if;
  if not exists (select 1 from profiles where id = p_user and status = 'approved') then
    raise exception 'That person''s account is not approved';
  end if;
  if exists (select 1 from sail_captains where sail_id = p_sail and captain_id = p_user) then
    raise exception 'That person is already aboard as a captain';
  end if;
  if exists (select 1 from signups where sail_id = p_sail and user_id = p_user and status = 'confirmed') then
    raise exception 'That person is already on the boat';
  end if;

  update sails set held_seats = held_seats - 1 where id = p_sail;
  if exists (select 1 from signups where sail_id = p_sail and user_id = p_user) then
    update signups set status = 'confirmed', added_by = _actor()
     where sail_id = p_sail and user_id = p_user;
  else
    insert into signups (sail_id, user_id, status, position, added_by)
    values (p_sail, p_user, 'confirmed', _next_position(p_sail), _actor());
  end if;
end $$;

-- #11: was promote()
create or replace function public.move_to_boat(p_signup uuid)
returns void language plpgsql security definer set search_path = public as $$
declare g signups;
begin
  perform _require_captain();
  select * into g from signups where id = p_signup;
  if not found then raise exception 'Signup not found'; end if;
  perform _lock_sail(g.sail_id);
  if g.status = 'confirmed' then return; end if;
  if _confirmed_count(g.sail_id) >= _capacity(g.sail_id) then
    raise exception 'No open seat. Use a held seat, or move someone to the waitlist first';
  end if;
  update signups set status = 'confirmed' where id = p_signup;
end $$;

-- #11: was demote(). The person goes to the front of the waitlist, and their
-- seat becomes a hold so a captain can give it to someone specific (or release it).
create or replace function public.move_to_waitlist(p_signup uuid)
returns void language plpgsql security definer set search_path = public as $$
declare g signups;
begin
  perform _require_captain();
  select * into g from signups where id = p_signup;
  if not found then raise exception 'Signup not found'; end if;
  perform _lock_sail(g.sail_id);
  if g.status = 'waitlist' then return; end if;
  update signups
     set status = 'waitlist',
         position = (select coalesce(min(position), 1) - 1 from signups where sail_id = g.sail_id)
   where id = p_signup;
  update sails set held_seats = held_seats + 1 where id = g.sail_id;
end $$;

create or replace function public.remove_signup(p_signup uuid)
returns void language plpgsql security definer set search_path = public as $$
declare g signups;
begin
  perform _require_captain();
  select * into g from signups where id = p_signup;
  if not found then return; end if;
  perform _lock_sail(g.sail_id);
  -- Removing a member also removes the guests they brought.
  delete from signups where id = p_signup
     or (g.user_id is not null and sail_id = g.sail_id and host_user_id = g.user_id);
  perform _rebalance(g.sail_id);
end $$;

create or replace function public.set_account_status(p_user uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  if p_status not in ('pending', 'approved', 'rejected') then
    raise exception 'Unknown status';
  end if;
  update profiles set status = p_status where id = p_user;
end $$;

create or replace function public.set_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  if p_role not in ('passenger', 'captain') then raise exception 'Unknown role'; end if;
  update profiles set role = p_role where id = p_user;
end $$;

-- #20: the guest limit new sails start with.
create or replace function public.set_default_guest_limit(p_limit int)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  if p_limit is null or p_limit < 0 or p_limit > 10 then raise exception 'Pick 0 to 10 guests'; end if;
  update settings set default_guest_limit = p_limit;
end $$;

-- #23: special events with an optional short description.
create or replace function public.add_event_type(p_name text, p_description text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform _require_captain();
  insert into event_types (name, description)
  values (trim(p_name), nullif(trim(coalesce(p_description, '')), ''))
  returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'That event is already on the list';
end $$;

-- Renaming also relabels existing sails that used the old name; the description stays with the event.
create or replace function public.update_event_type(p_id uuid, p_name text, p_description text)
returns void language plpgsql security definer set search_path = public as $$
declare v_old text;
begin
  perform _require_captain();
  select name into v_old from event_types where id = p_id;
  if v_old is null then raise exception 'Event not found'; end if;
  update event_types
     set name = coalesce(nullif(trim(p_name), ''), name),
         description = nullif(trim(coalesce(p_description, '')), '')
   where id = p_id;
  if nullif(trim(p_name), '') is not null and trim(p_name) <> v_old then
    update sails set event_tag = trim(p_name) where event_tag = v_old;
  end if;
exception when unique_violation then
  raise exception 'That event is already on the list';
end $$;

create or replace function public.delete_event_type(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  delete from event_types where id = p_id;
end $$;

create or replace function public.add_preference_option(p_label text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform _require_captain();
  insert into preference_options (label) values (trim(p_label)) returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'That option is already on the list';
end $$;

create or replace function public.rename_preference_option(p_id uuid, p_label text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  update preference_options set label = trim(p_label) where id = p_id;
exception when unique_violation then
  raise exception 'That option is already on the list';
end $$;

create or replace function public.delete_preference_option(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  delete from preference_options where id = p_id;
end $$;

-- ---------------------------------------------------------------------------
-- 7. Notifications (#21: every email has a kind; people choose kinds)
-- ---------------------------------------------------------------------------

create or replace function public._notify(p_users uuid[], p_kind text, p_subject text, p_body text)
returns void language sql security definer set search_path = public as $$
  insert into notifications (user_id, kind, subject, body)
  select p.id, p_kind, p_subject, p_body from profiles p
   where p.id = any (p_users) and p.status = 'approved'
     and case p_kind
           when 'new_sail' then p.notify_new_sails
           when 'my_seat' then p.notify_my_seat
           when 'chat' then p.notify_chat
           when 'announcement' then p.notify_announcements
           else true
         end
$$;

create or replace function public._roster_ids(p_sail uuid)
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(u), '{}') from (
    select user_id as u from signups where sail_id = p_sail and user_id is not null
    union select captain_id from sail_captains where sail_id = p_sail) x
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
      'The sail now starts ' || _when(new.starts_at) || '.');
  end if;
  return new;
end $$;

-- Seat changes email the member, or for a guest, the member who brought them.
create or replace function public._trg_signup()
returns trigger language plpgsql security definer set search_path = public as $$
declare s sails; v_to uuid; v_who text;
begin
  select * into s from sails where id = new.sail_id;
  v_to := coalesce(new.user_id, new.host_user_id);
  v_who := case when new.guest_name is null then 'You''re' else 'Your guest ' || new.guest_name || ' is' end;
  if tg_op = 'UPDATE' and old.status = 'waitlist' and new.status = 'confirmed'
     and new.user_id is not null and new.added_by is distinct from old.added_by and new.added_by is not null then
    perform _notify(array[v_to], 'my_seat', 'You''ve been invited: ' || _when(s.starts_at),
      'A captain gave you a seat on ' || s.title || ' on ' || _when(s.starts_at) || '.');
  elsif tg_op = 'UPDATE' and old.status = 'waitlist' and new.status = 'confirmed' then
    perform _notify(array[v_to], 'my_seat', v_who || ' on the boat: ' || _when(s.starts_at),
      'A seat opened up. ' || v_who || ' now confirmed for ' || s.title || ' on ' || _when(s.starts_at) || '.');
  elsif tg_op = 'INSERT' and new.status = 'confirmed' and new.user_id is not null
        and new.added_by is not null and new.added_by <> new.user_id then
    perform _notify(array[v_to], 'my_seat', 'You''ve been invited: ' || _when(s.starts_at),
      'A captain added you to ' || s.title || ' on ' || _when(s.starts_at) || '.');
  end if;
  return new;
end $$;

create or replace function public._trg_announcement()
returns trigger language plpgsql security definer set search_path = public as $$
declare s sails; v_author text;
begin
  select coalesce(nullif(full_name, ''), email) into v_author from profiles where id = new.author_id;
  if new.sail_id is null then
    perform _notify(
      (select coalesce(array_agg(id), '{}') from profiles where status = 'approved' and id is distinct from new.author_id),
      'announcement', 'Announcement from ' || coalesce(v_author, 'the captains'), new.body);
  else
    select * into s from sails where id = new.sail_id;
    perform _notify(
      array(select unnest(_roster_ids(new.sail_id)) except select new.author_id),
      'chat', s.title || ' (' || _when(s.starts_at) || '): message from ' || coalesce(v_author, 'a captain'),
      new.body);
  end if;
  return new;
end $$;

create or replace function public._trg_profile()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform _notify(
      (select coalesce(array_agg(id), '{}') from profiles where role = 'captain' and status = 'approved'),
      'account', 'New account to approve: ' || coalesce(nullif(new.full_name, ''), new.email),
      new.email || ' asked to join. Approve them in the Captains menu.');
  elsif old.status <> 'approved' and new.status = 'approved' then
    insert into notifications (user_id, kind, subject, body)
    values (new.id, 'account', 'You''re approved', 'Welcome aboard! You can now sign up for sails.');
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 8. Views and row-level security
-- ---------------------------------------------------------------------------

create view public.sail_summary as
select s.*,
       public._captain_count(s.id) as captain_count,
       public._confirmed_count(s.id) as confirmed_count,
       (select count(*)::int from public.signups g where g.sail_id = s.id and g.status = 'waitlist') as waitlist_count,
       greatest(0, public._capacity(s.id)) as passenger_capacity
  from public.sails s
 where public.is_approved();

create view public.member_directory as
select id, full_name, role, (case when public.is_captain() then email end) as email
  from public.profiles
 where status = 'approved' and public.is_approved();

create policy profiles_read on public.profiles for select
  using (id = auth.uid() or public.is_captain());
create policy announcements_read on public.announcements for select
  using (public.is_approved() and (sail_id is null or public.is_captain()
         or public._on_roster(sail_id, auth.uid())));
create policy profile_preferences_read on public.profile_preferences for select
  using (user_id = auth.uid() or public.is_captain());

alter table public.guest_details enable row level security;
alter table public.settings enable row level security;
create policy guest_details_read on public.guest_details for select
  using (public.is_captain() or exists (
    select 1 from public.signups g where g.id = signup_id and g.host_user_id = auth.uid()));
create policy settings_read on public.settings for select using (public.is_approved());

-- ---------------------------------------------------------------------------
-- 9. Privileges
-- ---------------------------------------------------------------------------

revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to service_role;

-- What signed-in users may call directly.
grant execute on function
  public.is_approved(), public.is_captain(), public._on_roster(uuid, uuid),
  public._captain_count(uuid), public._confirmed_count(uuid), public._capacity(uuid),
  public.join_sail(uuid, jsonb), public.leave_sail(uuid),
  public.add_guest(uuid, text, text), public.update_guest(uuid, text, text), public.remove_guest(uuid),
  public.update_my_profile(text, text, boolean, boolean, boolean, boolean),
  public.post_message(uuid, text), public.edit_message(uuid, text), public.delete_message(uuid),
  public.add_bring_item(uuid, text, boolean), public.claim_bring_item(uuid, boolean), public.delete_bring_item(uuid),
  public.set_my_preferences(uuid[]),
  public.create_sail(text, timestamptz, timestamptz, text, text, text, int, uuid[], boolean, text[], int),
  public.update_sail(uuid, text, timestamptz, timestamptz, text, text, text, int),
  public.cancel_sail(uuid), public.set_captain_aboard(uuid, uuid, boolean),
  public.add_hold(uuid), public.release_hold(uuid), public.fill_hold(uuid, uuid),
  public.move_to_boat(uuid), public.move_to_waitlist(uuid), public.remove_signup(uuid),
  public.set_account_status(uuid, text), public.set_role(uuid, text), public.set_default_guest_limit(int),
  public.add_event_type(text, text), public.update_event_type(uuid, text, text), public.delete_event_type(uuid),
  public.add_preference_option(text), public.rename_preference_option(uuid, text), public.delete_preference_option(uuid)
  to authenticated;

grant select on public.guest_details, public.settings, public.sail_summary, public.member_directory to authenticated;
grant all on public.guest_details, public.settings to service_role;
grant select on public.sail_summary, public.member_directory to service_role;
