-- v0.2.0
--  #3  signed-in users couldn't load the sail list (missing EXECUTE on seat-count helpers)
--  #1  user-facing text says "captain" instead of "sailor" (internal role value stays 'sailor')
--  #2  posting a sail can skip the email alert
--  #4  edit / delete announcements and sail messages
--  #5  captain-editable special-event list
--  #6  passenger preferences (captain-editable options)
--  #7  "what to bring" as typed chips (bring items created with the sail)

-- ---------------------------------------------------------------------------
-- #3 Views call these helpers as the signed-in user, so they need EXECUTE.
-- ---------------------------------------------------------------------------
grant execute on function
  public._sailor_count(uuid), public._confirmed_count(uuid), public._capacity(uuid)
  to authenticated;

-- ---------------------------------------------------------------------------
-- #1 Captains: same functions, user-facing wording updated.
-- ---------------------------------------------------------------------------
create or replace function public._require_sailor()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not is_sailor() then
    raise exception 'Only captains can do that';
  end if;
end $$;

create or replace function public.join_sail(p_sail uuid)
returns text language plpgsql security definer set search_path = public as $$
declare
  s sails;
  v_me uuid := _actor();
  v_status text;
begin
  if v_me is null or not exists (select 1 from profiles where id = v_me and status = 'approved') then
    raise exception 'Your account has not been approved yet';
  end if;
  s := _lock_sail(p_sail);
  if s.status <> 'scheduled' then raise exception 'This sail was cancelled'; end if;
  if s.starts_at < now() then raise exception 'This sail has already started'; end if;
  if exists (select 1 from sail_sailors where sail_id = p_sail and sailor_id = v_me) then
    raise exception 'You are already aboard as a captain';
  end if;
  if exists (select 1 from signups where sail_id = p_sail and user_id = v_me) then
    raise exception 'You are already signed up for this sail';
  end if;

  if _confirmed_count(p_sail) < _capacity(p_sail)
     and not exists (select 1 from signups where sail_id = p_sail and status = 'waitlist') then
    v_status := 'confirmed';
  else
    v_status := 'waitlist';
  end if;

  insert into signups (sail_id, user_id, status, position)
  values (p_sail, v_me, v_status, _next_position(p_sail));
  return v_status;
end $$;

create or replace function public.set_sailor_aboard(p_sail uuid, p_sailor uuid, p_aboard boolean)
returns void language plpgsql security definer set search_path = public as $$
declare s sails;
begin
  -- A sailor may always remove themselves; everything else needs sailor rights.
  if not (is_sailor() or (p_sailor = _actor() and not p_aboard)) then
    raise exception 'Only captains can do that';
  end if;
  s := _lock_sail(p_sail);
  if p_aboard then
    if not exists (select 1 from profiles where id = p_sailor and role = 'sailor') then
      raise exception 'That person is not a captain';
    end if;
    if exists (select 1 from sail_sailors where sail_id = p_sail and sailor_id = p_sailor) then
      return;
    end if;
    if _sailor_count(p_sail) + 1 + s.held_seats + _confirmed_count(p_sail) > 12 then
      raise exception 'The boat is full (12 max). Demote a passenger or release a hold first';
    end if;
    delete from signups where sail_id = p_sail and user_id = p_sailor;
    insert into sail_sailors (sail_id, sailor_id) values (p_sail, p_sailor);
  else
    delete from sail_sailors where sail_id = p_sail and sailor_id = p_sailor;
    perform _rebalance(p_sail);
  end if;
end $$;

create or replace function public.fill_hold(p_sail uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s sails;
begin
  perform _require_sailor();
  s := _lock_sail(p_sail);
  if s.held_seats <= 0 then raise exception 'No held seats to fill'; end if;
  if not exists (select 1 from profiles where id = p_user and status = 'approved') then
    raise exception 'That person''s account is not approved';
  end if;
  if exists (select 1 from sail_sailors where sail_id = p_sail and sailor_id = p_user) then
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

create or replace function public._trg_signup()
returns trigger language plpgsql security definer set search_path = public as $$
declare s sails;
begin
  select * into s from sails where id = new.sail_id;
  if tg_op = 'UPDATE' and old.status = 'waitlist' and new.status = 'confirmed'
     and new.added_by is distinct from old.added_by and new.added_by is not null then
    perform _notify(array[new.user_id], 'You''ve been invited: ' || _when(s.starts_at),
      'A captain gave you a seat on ' || s.title || ' on ' || _when(s.starts_at) || '.');
  elsif tg_op = 'UPDATE' and old.status = 'waitlist' and new.status = 'confirmed' then
    perform _notify(array[new.user_id], 'You''re on the boat: ' || _when(s.starts_at),
      'A seat opened up and you''re now confirmed for ' || s.title || ' on ' || _when(s.starts_at) || '.');
  elsif tg_op = 'INSERT' and new.status = 'confirmed' and new.added_by is not null
        and new.added_by <> new.user_id then
    perform _notify(array[new.user_id], 'You''ve been invited: ' || _when(s.starts_at),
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
      'Announcement from ' || coalesce(v_author, 'the captains'), new.body);
  else
    select * into s from sails where id = new.sail_id;
    perform _notify(
      array(select unnest(_roster_ids(new.sail_id)) except select new.author_id),
      s.title || ' (' || _when(s.starts_at) || '): message from ' || coalesce(v_author, 'a captain'),
      new.body);
  end if;
  return new;
end $$;


-- ---------------------------------------------------------------------------
-- #2 + #7 create_sail: optional email alert, and bring-list chips
-- ---------------------------------------------------------------------------
drop trigger if exists sails_notify_insert on public.sails;
drop function if exists public._trg_sail_insert();

create or replace function public._notify_new_sail(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s sails; v_items text;
begin
  select * into s from sails where id = p_sail;
  select string_agg(label, ', ' order by created_at) into v_items from bring_items where sail_id = p_sail;
  perform _notify(
    (select coalesce(array_agg(id), '{}') from profiles where status = 'approved' and id is distinct from s.created_by),
    'New sail: ' || coalesce(s.event_tag || ' — ', '') || _when(s.starts_at),
    s.title || ' on ' || _when(s.starts_at) || ' is open for signup.'
      || coalesce(E'\n\n' || s.details, '')
      || coalesce(E'\n\nWhat to bring: ' || v_items, ''));
end $$;

drop function if exists public.create_sail(text, timestamptz, timestamptz, text, text, text, int, uuid[]);

create or replace function public.create_sail(
  p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_event_tag text default null, p_details text default null, p_bring_note text default null,
  p_held_seats int default 1, p_sailor_ids uuid[] default null,
  p_notify boolean default true, p_bring_items text[] default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_sailors uuid[];
begin
  perform _require_sailor();
  if p_sailor_ids is null then
    select array_agg(id) into v_sailors from profiles where role = 'sailor' and status = 'approved';
  else
    v_sailors := p_sailor_ids;
  end if;
  if coalesce(array_length(v_sailors, 1), 0) + coalesce(p_held_seats, 1) > 12 then
    raise exception 'Captains plus held seats exceed 12';
  end if;

  insert into sails (title, starts_at, ends_at, event_tag, details, bring_note, held_seats, created_by)
  values (coalesce(nullif(trim(p_title), ''), 'Sail'), p_starts_at, p_ends_at,
          nullif(trim(coalesce(p_event_tag, '')), ''), p_details, p_bring_note,
          coalesce(p_held_seats, 1), _actor())
  returning id into v_id;

  insert into sail_sailors (sail_id, sailor_id)
  select v_id, p.id from profiles p
   where p.id = any (coalesce(v_sailors, '{}')) and p.role = 'sailor'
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

-- ---------------------------------------------------------------------------
-- #4 Edit / delete announcements and messages
-- ---------------------------------------------------------------------------
alter table public.announcements add column if not exists edited_at timestamptz;

-- Authors edit their own words; no new email goes out for an edit.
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

-- Authors delete their own; captains can delete any.
create or replace function public.delete_message(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare a announcements;
begin
  select * into a from announcements where id = p_id;
  if not found then return; end if;
  if not (is_sailor() or a.author_id = _actor()) then
    raise exception 'You can only delete your own messages';
  end if;
  delete from announcements where id = p_id;
end $$;

-- ---------------------------------------------------------------------------
-- #5 Special-event list
-- ---------------------------------------------------------------------------
create table if not exists public.event_types (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique check (length(trim(name)) between 1 and 60),
  created_at timestamptz not null default now()
);
insert into public.event_types (name)
select n from (
  values ('Boatmakase'), ('Fireworks'), ('Air & Water Show'), ('Sunset')
  union select distinct event_tag from public.sails where event_tag is not null
) v(n)
on conflict (name) do nothing;

alter table public.event_types enable row level security;
create policy event_types_read on public.event_types for select using (public.is_approved());

create or replace function public.add_event_type(p_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform _require_sailor();
  insert into event_types (name) values (trim(p_name)) returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'That event is already on the list';
end $$;

-- Renaming also relabels existing sails that used the old name.
create or replace function public.rename_event_type(p_id uuid, p_name text)
returns void language plpgsql security definer set search_path = public as $$
declare v_old text;
begin
  perform _require_sailor();
  select name into v_old from event_types where id = p_id;
  if v_old is null then raise exception 'Event not found'; end if;
  update event_types set name = trim(p_name) where id = p_id;
  update sails set event_tag = trim(p_name) where event_tag = v_old;
exception when unique_violation then
  raise exception 'That event is already on the list';
end $$;

-- Removing an event from the list leaves past sails' labels alone.
create or replace function public.delete_event_type(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_sailor();
  delete from event_types where id = p_id;
end $$;

-- ---------------------------------------------------------------------------
-- #6 Passenger preferences
-- ---------------------------------------------------------------------------
create table if not exists public.preference_options (
  id         uuid primary key default gen_random_uuid(),
  label      text not null unique check (length(trim(label)) between 1 and 60),
  created_at timestamptz not null default now()
);
insert into public.preference_options (label)
values ('Motion sensitive'), ('Vegetarian'), ('Non-alcoholic'), ('Gluten-free'),
       ('Pescatarian'), ('Halal'), ('Pork-free')
on conflict (label) do nothing;

create table if not exists public.profile_preferences (
  user_id   uuid not null references public.profiles (id) on delete cascade,
  option_id uuid not null references public.preference_options (id) on delete cascade,
  primary key (user_id, option_id)
);

alter table public.preference_options  enable row level security;
alter table public.profile_preferences enable row level security;
create policy preference_options_read on public.preference_options for select using (public.is_approved());
-- People see their own choices; captains see everyone's.
create policy profile_preferences_read on public.profile_preferences for select
  using (user_id = auth.uid() or public.is_sailor());

create or replace function public.set_my_preferences(p_option_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
declare v_me uuid := _actor();
begin
  if v_me is null then raise exception 'Not signed in'; end if;
  delete from profile_preferences where user_id = v_me;
  insert into profile_preferences (user_id, option_id)
  select v_me, o.id from preference_options o where o.id = any (coalesce(p_option_ids, '{}'));
end $$;

create or replace function public.add_preference_option(p_label text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform _require_sailor();
  insert into preference_options (label) values (trim(p_label)) returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'That option is already on the list';
end $$;

create or replace function public.rename_preference_option(p_id uuid, p_label text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_sailor();
  update preference_options set label = trim(p_label) where id = p_id;
exception when unique_violation then
  raise exception 'That option is already on the list';
end $$;

-- Deleting an option also clears it from everyone who picked it.
create or replace function public.delete_preference_option(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_sailor();
  delete from preference_options where id = p_id;
end $$;

-- ---------------------------------------------------------------------------
-- Privileges for everything above
-- ---------------------------------------------------------------------------
revoke execute on function
  public._notify_new_sail(uuid),
  public.create_sail(text, timestamptz, timestamptz, text, text, text, int, uuid[], boolean, text[]),
  public.edit_message(uuid, text), public.delete_message(uuid),
  public.add_event_type(text), public.rename_event_type(uuid, text), public.delete_event_type(uuid),
  public.set_my_preferences(uuid[]),
  public.add_preference_option(text), public.rename_preference_option(uuid, text),
  public.delete_preference_option(uuid)
  from public, anon;
grant execute on function
  public.create_sail(text, timestamptz, timestamptz, text, text, text, int, uuid[], boolean, text[]),
  public.edit_message(uuid, text), public.delete_message(uuid),
  public.add_event_type(text), public.rename_event_type(uuid, text), public.delete_event_type(uuid),
  public.set_my_preferences(uuid[]),
  public.add_preference_option(text), public.rename_preference_option(uuid, text),
  public.delete_preference_option(uuid)
  to authenticated;

grant select on public.event_types, public.preference_options, public.profile_preferences to authenticated;
grant all on public.event_types, public.preference_options, public.profile_preferences to service_role;
grant execute on all functions in schema public to service_role;
