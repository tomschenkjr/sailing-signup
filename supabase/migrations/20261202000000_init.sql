-- Sailing Signup: initial schema
-- Hard rule: at most 12 people aboard (Coast Guard). Passenger capacity on a sail is
--   12 - sailors attending - held seats.
-- All writes go through the security-definer functions below; tables are read-only via RLS.


-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  email        text not null,
  full_name    text not null default '',
  phone        text,
  role         text not null default 'passenger' check (role in ('passenger', 'sailor')),
  status       text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  notify_email boolean not null default true,
  created_at   timestamptz not null default now()
);

create table public.sails (
  id          uuid primary key default gen_random_uuid(),
  title       text not null default 'Sail',
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  event_tag   text,                      -- e.g. 'Boatmakase', 'Fireworks', 'Air & Water Show'
  details     text,
  bring_note  text,                      -- free-form note from the sailors (e.g. "bring swimsuits")
  held_seats  int not null default 1 check (held_seats >= 0),
  status      text not null default 'scheduled' check (status in ('scheduled', 'cancelled')),
  created_by  uuid references public.profiles (id) on delete set null,
  created_at  timestamptz not null default now(),
  check (ends_at > starts_at)
);

create table public.sail_sailors (
  sail_id   uuid not null references public.sails (id) on delete cascade,
  sailor_id uuid not null references public.profiles (id) on delete cascade,
  primary key (sail_id, sailor_id)
);

create table public.signups (
  id         uuid primary key default gen_random_uuid(),
  sail_id    uuid not null references public.sails (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  status     text not null check (status in ('confirmed', 'waitlist')),
  position   bigint not null,            -- waitlist order (lower = sooner)
  added_by   uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (sail_id, user_id)
);
create index signups_sail_idx on public.signups (sail_id, status, position);

create table public.bring_items (
  id         uuid primary key default gen_random_uuid(),
  sail_id    uuid not null references public.sails (id) on delete cascade,
  label      text not null check (length(label) between 1 and 200),
  claimed_by uuid references public.profiles (id) on delete set null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.announcements (
  id         uuid primary key default gen_random_uuid(),
  sail_id    uuid references public.sails (id) on delete cascade,  -- null = everyone
  author_id  uuid references public.profiles (id) on delete set null,
  body       text not null check (length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index announcements_sail_idx on public.announcements (sail_id, created_at desc);

create table public.forecasts (
  sail_id        uuid primary key references public.sails (id) on delete cascade,
  fetched_at     timestamptz not null default now(),
  temp_f         numeric,
  wind_kt        numeric,
  gust_kt        numeric,
  wave_ft        numeric,
  short_forecast text,
  verdict        text,
  flags          text[] not null default '{}'
);

-- Email outbox, drained by the send-notifications edge function.
create table public.notifications (
  id         bigserial primary key,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  subject    text not null,
  body       text not null,
  created_at timestamptz not null default now(),
  sent_at    timestamptz,
  error      text
);
create index notifications_unsent_idx on public.notifications (created_at) where sent_at is null;

-- ---------------------------------------------------------------------------
-- Identity helpers
-- ---------------------------------------------------------------------------

-- True when the request uses the service-role key (MCP server, cron jobs).
create or replace function public._is_service()
returns boolean language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::json ->> 'role', '') = 'service_role'
$$;

-- The acting user. Normally auth.uid(); for service-role calls, the
-- x-acting-user request header (set by the MCP server) names the sailor.
create or replace function public._actor()
returns uuid language plpgsql stable security definer set search_path = public as $$
declare v uuid;
begin
  v := auth.uid();
  if v is null and _is_service() then
    begin
      v := nullif(current_setting('request.headers', true)::json ->> 'x-acting-user', '')::uuid;
    exception when others then
      v := null;
    end;
  end if;
  return v;
end $$;

create or replace function public.is_approved()
returns boolean language sql stable security definer set search_path = public as $$
  select _is_service() or exists (
    select 1 from profiles where id = auth.uid() and status = 'approved')
$$;

create or replace function public.is_sailor()
returns boolean language sql stable security definer set search_path = public as $$
  select _is_service() or exists (
    select 1 from profiles where id = auth.uid() and status = 'approved' and role = 'sailor')
$$;

create or replace function public._require_sailor()
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not is_sailor() then
    raise exception 'Only sailors can do that';
  end if;
end $$;

-- New auth user -> pending profile.
create or replace function public._handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, email, full_name)
  values (new.id, new.email,
          coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''))
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public._handle_new_user();

-- ---------------------------------------------------------------------------
-- Seat math
-- ---------------------------------------------------------------------------

create or replace function public._sailor_count(p_sail uuid)
returns int language sql stable as $$
  select count(*)::int from public.sail_sailors where sail_id = p_sail
$$;

create or replace function public._confirmed_count(p_sail uuid)
returns int language sql stable as $$
  select count(*)::int from public.signups where sail_id = p_sail and status = 'confirmed'
$$;

-- Seats available to passengers = 12 - sailors - holds.
create or replace function public._capacity(p_sail uuid)
returns int language sql stable as $$
  select 12 - public._sailor_count(p_sail) - (select held_seats from public.sails where id = p_sail)
$$;

-- Fill open passenger seats from the front of the waitlist.
create or replace function public._rebalance(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  loop
    exit when _confirmed_count(p_sail) >= _capacity(p_sail);
    select id into v_id from signups
      where sail_id = p_sail and status = 'waitlist'
      order by position limit 1;
    exit when v_id is null;
    update signups set status = 'confirmed' where id = v_id;
    v_id := null;
  end loop;
end $$;

-- Lock a sail row for the rest of the transaction and return it.
create or replace function public._lock_sail(p_sail uuid)
returns public.sails language plpgsql security definer set search_path = public as $$
declare s sails;
begin
  select * into s from sails where id = p_sail for update;
  if not found then
    raise exception 'Sail not found';
  end if;
  return s;
end $$;

create or replace function public._next_position(p_sail uuid)
returns bigint language sql stable as $$
  select coalesce(max(position), 0) + 1 from public.signups where sail_id = p_sail
$$;

-- ---------------------------------------------------------------------------
-- Passenger actions
-- ---------------------------------------------------------------------------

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
    raise exception 'You are already aboard as a sailor';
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

create or replace function public.leave_sail(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _lock_sail(p_sail);
  delete from signups where sail_id = p_sail and user_id = _actor();
  perform _rebalance(p_sail);
end $$;

create or replace function public.update_my_profile(p_full_name text, p_phone text, p_notify_email boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  update profiles
     set full_name = coalesce(nullif(trim(p_full_name), ''), full_name),
         phone = nullif(trim(coalesce(p_phone, '')), ''),
         notify_email = coalesce(p_notify_email, notify_email)
   where id = _actor();
end $$;

-- Roster members (confirmed or waitlisted passengers, plus sailors aboard).
create or replace function public._on_roster(p_sail uuid, p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from signups where sail_id = p_sail and user_id = p_user)
      or exists (select 1 from sail_sailors where sail_id = p_sail and sailor_id = p_user)
$$;

create or replace function public.post_message(p_sail uuid, p_body text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_me uuid := _actor();
begin
  if p_sail is null then
    perform _require_sailor();       -- only sailors post to everyone
  elsif not (is_sailor() or _on_roster(p_sail, v_me)) then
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
  if not (is_sailor() or _on_roster(p_sail, v_me)) then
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
  if not (is_sailor() or _on_roster(b.sail_id, v_me)) then
    raise exception 'Only people on this sail can claim items';
  end if;
  if p_claim then
    if b.claimed_by is not null and b.claimed_by <> v_me then
      raise exception 'Someone already claimed that';
    end if;
    update bring_items set claimed_by = v_me where id = p_item;
  else
    if b.claimed_by is distinct from v_me and not is_sailor() then
      raise exception 'You can only unclaim your own items';
    end if;
    update bring_items set claimed_by = null where id = p_item;
  end if;
end $$;

create or replace function public.delete_bring_item(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from bring_items
   where id = p_item and (is_sailor() or created_by = _actor());
end $$;

-- ---------------------------------------------------------------------------
-- Sailor actions
-- ---------------------------------------------------------------------------

create or replace function public.create_sail(
  p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_event_tag text default null, p_details text default null, p_bring_note text default null,
  p_held_seats int default 1, p_sailor_ids uuid[] default null)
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
    raise exception 'Sailors plus held seats exceed 12';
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
  return v_id;
end $$;

create or replace function public.update_sail(
  p_sail uuid, p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_event_tag text, p_details text, p_bring_note text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_sailor();
  perform _lock_sail(p_sail);
  update sails set
    title = coalesce(nullif(trim(p_title), ''), title),
    starts_at = coalesce(p_starts_at, starts_at),
    ends_at = coalesce(p_ends_at, ends_at),
    event_tag = nullif(trim(coalesce(p_event_tag, '')), ''),
    details = p_details,
    bring_note = p_bring_note
  where id = p_sail;
end $$;

create or replace function public.cancel_sail(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_sailor();
  update sails set status = 'cancelled' where id = p_sail and status = 'scheduled';
end $$;

-- Add or remove a sailor from a sail. Removing frees a seat for the waitlist.
create or replace function public.set_sailor_aboard(p_sail uuid, p_sailor uuid, p_aboard boolean)
returns void language plpgsql security definer set search_path = public as $$
declare s sails;
begin
  -- A sailor may always remove themselves; everything else needs sailor rights.
  if not (is_sailor() or (p_sailor = _actor() and not p_aboard)) then
    raise exception 'Only sailors can do that';
  end if;
  s := _lock_sail(p_sail);
  if p_aboard then
    if not exists (select 1 from profiles where id = p_sailor and role = 'sailor') then
      raise exception 'That person is not a sailor';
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

-- Hold one more seat (only if a passenger seat is currently open).
create or replace function public.add_hold(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_sailor();
  perform _lock_sail(p_sail);
  if _confirmed_count(p_sail) >= _capacity(p_sail) then
    raise exception 'No open seat to hold. Demote someone first';
  end if;
  update sails set held_seats = held_seats + 1 where id = p_sail;
end $$;

-- Release a hold; the seat goes to the next person on the waitlist.
create or replace function public.release_hold(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
declare s sails;
begin
  perform _require_sailor();
  s := _lock_sail(p_sail);
  if s.held_seats <= 0 then raise exception 'No held seats to release'; end if;
  update sails set held_seats = held_seats - 1 where id = p_sail;
  perform _rebalance(p_sail);
end $$;

-- Give a held seat to a specific person.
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
    raise exception 'That person is already aboard as a sailor';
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

create or replace function public.promote(p_signup uuid)
returns void language plpgsql security definer set search_path = public as $$
declare g signups;
begin
  perform _require_sailor();
  select * into g from signups where id = p_signup;
  if not found then raise exception 'Signup not found'; end if;
  perform _lock_sail(g.sail_id);
  if g.status = 'confirmed' then return; end if;
  if _confirmed_count(g.sail_id) >= _capacity(g.sail_id) then
    raise exception 'No open seat. Use a held seat, or demote someone first';
  end if;
  update signups set status = 'confirmed' where id = p_signup;
end $$;

-- Demote: the person goes to the front of the waitlist, and their seat
-- becomes a hold so a sailor can give it to someone specific (or release it).
create or replace function public.demote(p_signup uuid)
returns void language plpgsql security definer set search_path = public as $$
declare g signups;
begin
  perform _require_sailor();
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
  perform _require_sailor();
  select * into g from signups where id = p_signup;
  if not found then return; end if;
  perform _lock_sail(g.sail_id);
  delete from signups where id = p_signup;
  perform _rebalance(g.sail_id);
end $$;

create or replace function public.set_account_status(p_user uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_sailor();
  if p_status not in ('pending', 'approved', 'rejected') then
    raise exception 'Unknown status';
  end if;
  update profiles set status = p_status where id = p_user;
end $$;

create or replace function public.set_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_sailor();
  if p_role not in ('passenger', 'sailor') then raise exception 'Unknown role'; end if;
  update profiles set role = p_role where id = p_user;
end $$;

-- ---------------------------------------------------------------------------
-- Notifications (email outbox)
-- ---------------------------------------------------------------------------

create or replace function public._when(p_ts timestamptz)
returns text language sql immutable as $$
  select to_char(p_ts at time zone 'America/Chicago', 'Dy Mon FMDD, FMHH12:MI AM')
$$;

create or replace function public._notify(p_users uuid[], p_subject text, p_body text)
returns void language sql security definer set search_path = public as $$
  insert into notifications (user_id, subject, body)
  select p.id, p_subject, p_body from profiles p
   where p.id = any (p_users) and p.notify_email and p.status = 'approved'
$$;

create or replace function public._roster_ids(p_sail uuid)
returns uuid[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(u), '{}') from (
    select user_id as u from signups where sail_id = p_sail
    union select sailor_id from sail_sailors where sail_id = p_sail) x
$$;

create or replace function public._trg_sail_insert()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform _notify(
    (select coalesce(array_agg(id), '{}') from profiles where status = 'approved' and id is distinct from new.created_by),
    'New sail: ' || coalesce(new.event_tag || ' — ', '') || _when(new.starts_at),
    new.title || ' on ' || _when(new.starts_at) || ' is open for signup.'
      || coalesce(E'\n\n' || new.details, ''));
  return new;
end $$;
create trigger sails_notify_insert after insert on public.sails
  for each row execute function public._trg_sail_insert();

create or replace function public._trg_sail_update()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'cancelled' and old.status <> 'cancelled' then
    perform _notify(_roster_ids(new.id), 'Cancelled: ' || new.title || ' — ' || _when(new.starts_at),
      'The sail on ' || _when(new.starts_at) || ' has been cancelled.');
  elsif new.starts_at <> old.starts_at or new.ends_at <> old.ends_at then
    perform _notify(_roster_ids(new.id), 'Time changed: ' || new.title,
      'The sail now starts ' || _when(new.starts_at) || '.');
  end if;
  return new;
end $$;
create trigger sails_notify_update after update on public.sails
  for each row execute function public._trg_sail_update();

create or replace function public._trg_signup()
returns trigger language plpgsql security definer set search_path = public as $$
declare s sails;
begin
  select * into s from sails where id = new.sail_id;
  if tg_op = 'UPDATE' and old.status = 'waitlist' and new.status = 'confirmed'
     and new.added_by is distinct from old.added_by and new.added_by is not null then
    perform _notify(array[new.user_id], 'You''ve been invited: ' || _when(s.starts_at),
      'A sailor gave you a seat on ' || s.title || ' on ' || _when(s.starts_at) || '.');
  elsif tg_op = 'UPDATE' and old.status = 'waitlist' and new.status = 'confirmed' then
    perform _notify(array[new.user_id], 'You''re on the boat: ' || _when(s.starts_at),
      'A seat opened up and you''re now confirmed for ' || s.title || ' on ' || _when(s.starts_at) || '.');
  elsif tg_op = 'INSERT' and new.status = 'confirmed' and new.added_by is not null
        and new.added_by <> new.user_id then
    perform _notify(array[new.user_id], 'You''ve been invited: ' || _when(s.starts_at),
      'A sailor added you to ' || s.title || ' on ' || _when(s.starts_at) || '.');
  end if;
  return new;
end $$;
create trigger signups_notify after insert or update on public.signups
  for each row execute function public._trg_signup();

create or replace function public._trg_announcement()
returns trigger language plpgsql security definer set search_path = public as $$
declare s sails; v_author text;
begin
  select coalesce(nullif(full_name, ''), email) into v_author from profiles where id = new.author_id;
  if new.sail_id is null then
    perform _notify(
      (select coalesce(array_agg(id), '{}') from profiles where status = 'approved' and id is distinct from new.author_id),
      'Announcement from ' || coalesce(v_author, 'the sailors'), new.body);
  else
    select * into s from sails where id = new.sail_id;
    perform _notify(
      array(select unnest(_roster_ids(new.sail_id)) except select new.author_id),
      s.title || ' (' || _when(s.starts_at) || '): message from ' || coalesce(v_author, 'a sailor'),
      new.body);
  end if;
  return new;
end $$;
create trigger announcements_notify after insert on public.announcements
  for each row execute function public._trg_announcement();

create or replace function public._trg_profile()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform _notify(
      (select coalesce(array_agg(id), '{}') from profiles where role = 'sailor' and status = 'approved'),
      'New account to approve: ' || coalesce(nullif(new.full_name, ''), new.email),
      new.email || ' asked to join. Approve them on the Admin page.');
  elsif old.status <> 'approved' and new.status = 'approved' then
    insert into notifications (user_id, subject, body)
    values (new.id, 'You''re approved', 'Welcome aboard! You can now sign up for sails.');
  end if;
  return new;
end $$;
create trigger profiles_notify after insert or update on public.profiles
  for each row execute function public._trg_profile();

-- ---------------------------------------------------------------------------
-- Read views (owner-run, filtered to approved users)
-- ---------------------------------------------------------------------------

create view public.sail_summary as
select s.*,
       public._sailor_count(s.id) as sailor_count,
       public._confirmed_count(s.id) as confirmed_count,
       (select count(*)::int from public.signups g where g.sail_id = s.id and g.status = 'waitlist') as waitlist_count,
       greatest(0, public._capacity(s.id)) as passenger_capacity
  from public.sails s
 where public.is_approved();

create view public.member_directory as
select id, full_name, role, (case when public.is_sailor() then email end) as email
  from public.profiles
 where status = 'approved' and public.is_approved();

-- ---------------------------------------------------------------------------
-- Row-level security: read-only for clients; writes go through functions
-- ---------------------------------------------------------------------------

alter table public.profiles      enable row level security;
alter table public.sails         enable row level security;
alter table public.sail_sailors  enable row level security;
alter table public.signups       enable row level security;
alter table public.bring_items   enable row level security;
alter table public.announcements enable row level security;
alter table public.forecasts     enable row level security;
alter table public.notifications enable row level security;

create policy profiles_read on public.profiles for select
  using (id = auth.uid() or public.is_sailor());
create policy sails_read on public.sails for select using (public.is_approved());
create policy sail_sailors_read on public.sail_sailors for select using (public.is_approved());
create policy signups_read on public.signups for select using (public.is_approved());
create policy bring_items_read on public.bring_items for select using (public.is_approved());
create policy forecasts_read on public.forecasts for select using (public.is_approved());
create policy announcements_read on public.announcements for select
  using (public.is_approved() and (sail_id is null or public.is_sailor()
         or public._on_roster(sail_id, auth.uid())));
-- notifications: no client policies (service role only)

-- ---------------------------------------------------------------------------
-- Function privileges
-- ---------------------------------------------------------------------------

revoke execute on all functions in schema public from public, anon;
revoke execute on function
  public._rebalance(uuid), public._lock_sail(uuid), public._notify(uuid[], text, text),
  public._handle_new_user(), public._trg_sail_insert(), public._trg_sail_update(),
  public._trg_signup(), public._trg_announcement(), public._trg_profile()
  from authenticated;
grant execute on function
  public.join_sail(uuid), public.leave_sail(uuid),
  public.update_my_profile(text, text, boolean),
  public.post_message(uuid, text),
  public.add_bring_item(uuid, text, boolean), public.claim_bring_item(uuid, boolean),
  public.delete_bring_item(uuid),
  public.create_sail(text, timestamptz, timestamptz, text, text, text, int, uuid[]),
  public.update_sail(uuid, text, timestamptz, timestamptz, text, text, text),
  public.cancel_sail(uuid), public.set_sailor_aboard(uuid, uuid, boolean),
  public.add_hold(uuid), public.release_hold(uuid), public.fill_hold(uuid, uuid),
  public.promote(uuid), public.demote(uuid), public.remove_signup(uuid),
  public.set_account_status(uuid, text), public.set_role(uuid, text),
  public.is_approved(), public.is_sailor(), public._on_roster(uuid, uuid)
  to authenticated;
