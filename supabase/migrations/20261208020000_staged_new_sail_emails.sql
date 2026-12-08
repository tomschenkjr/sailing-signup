-- #74 Staged new-sail emails (part of #70). The new-sail email goes to each person when their
-- signup window opens: tier 1 and captains at once, tiers 2 and 3 later, everyone at once if a
-- captain opens the sail to all. Nobody gets it twice, and "New sails" opt-outs still apply.
-- The email says when signup opens for the recipient, never a tier.

-- One new-sail email per person per sail, even if the job runs again.
create table public.sail_emails_sent (
  sail_id uuid not null references public.sails (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (sail_id, user_id)
);
alter table public.sail_emails_sent enable row level security;   -- no client policies
grant all on public.sail_emails_sent to service_role;

-- email_new_sail: the captain asked for the new-sail email when posting (create_sail p_notify).
-- email_done: every window has opened and its recipients were emailed. Sails from before this
-- migration keep both false, so they never send again.
alter table public.sail_windows
  add column email_new_sail boolean not null default false,
  add column email_done boolean not null default false;

-- Sends the email to everyone whose window is open and who hasn't had it yet.
create or replace function public._send_new_sail_emails(p_sail uuid)
returns int language plpgsql security definer set search_path = public as $$
declare s sails; w sail_windows; v_items text; v_desc text; v_n int;
begin
  select * into s from sails where id = p_sail;
  select * into w from sail_windows where sail_id = p_sail;
  if s.id is null or w.sail_id is null or not w.email_new_sail or w.email_done then return 0; end if;
  if s.status <> 'scheduled' or s.starts_at <= now() then return 0; end if;
  select string_agg(label, ', ' order by created_at) into v_items from bring_items where sail_id = p_sail;
  select description into v_desc from event_types where name = s.event_tag;

  with fresh as (
    insert into sail_emails_sent (sail_id, user_id)
    select p_sail, p.id from profiles p
     where p.status = 'approved' and p.id is distinct from s.created_by
       and _signup_opens_at(s, p.id) <= now()
    on conflict do nothing
    returning user_id
  )
  insert into notifications (user_id, kind, subject, body, sail_id)
  select p.id, 'new_sail',
         'New sail: ' || coalesce(s.event_tag || ' — ', '') || _when(s.starts_at),
         s.title || ' on ' || _when(s.starts_at) || ' is open for signup.'
           || case when _signup_opens_at(s, p.id) > s.created_at
                   then E'\n\nSignup opened for you on ' || _when(_signup_opens_at(s, p.id)) || '.'
                   else E'\n\nSignup is open for you now.' end
           || coalesce(E'\n\nMeeting spot: ' || s.location, '')
           || coalesce(E'\n\n' || s.event_tag || ': ' || v_desc, '')
           || coalesce(E'\n\n' || s.details, '')
           || coalesce(E'\n\nWhat to bring: ' || v_items, '')
           || case when s.guest_limit > 0 then E'\n\nYou can bring up to ' || s.guest_limit || ' guest(s).' else '' end,
         p_sail
    from fresh f join profiles p on p.id = f.user_id
   where p.notify_new_sails;   -- the "New sails" alert setting turns this email off
  get diagnostics v_n = row_count;

  if now() >= w.tier3_at and now() >= w.tier2_at then
    update sail_windows set email_done = true where sail_id = p_sail;
  end if;
  return v_n;
end $$;

-- Called by create_sail when the captain wants the email: sends to whoever can sign up now.
create or replace function public._notify_new_sail(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update sail_windows set email_new_sail = true where sail_id = p_sail;
  perform _send_new_sail_emails(p_sail);
end $$;

-- Cron job: send to the tiers whose window has opened since the last run.
create or replace function public.queue_new_sail_emails()
returns int language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_count int := 0;
begin
  for v_id in
    select w.sail_id from sail_windows w join sails s on s.id = w.sail_id
     where w.email_new_sail and not w.email_done and s.status = 'scheduled' and s.starts_at > now()
       and (w.tier2_at <= now() or w.tier3_at <= now())
  loop
    v_count := v_count + _send_new_sail_emails(v_id);
  end loop;
  return v_count;
end $$;

-- A sail opened to all early sends to the remaining tiers right away.
create or replace function public.open_sail_to_all(p_sail uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  perform _lock_sail(p_sail);
  insert into sail_windows (sail_id, tier2_at, tier3_at) values (p_sail, now(), now())
  on conflict (sail_id) do update
    set tier2_at = least(sail_windows.tier2_at, now()), tier3_at = least(sail_windows.tier3_at, now());
  perform _send_new_sail_emails(p_sail);
end $$;

revoke all on function public._send_new_sail_emails(uuid), public.queue_new_sail_emails(),
  public._notify_new_sail(uuid), public.open_sail_to_all(uuid) from public, anon, authenticated;
grant execute on function public._send_new_sail_emails(uuid), public._notify_new_sail(uuid) to service_role;
grant execute on function public.queue_new_sail_emails() to service_role;
grant execute on function public.open_sail_to_all(uuid) to authenticated, service_role;

-- Every 5 minutes (skipped where pg_cron isn't available, e.g. the test database).
do $outer$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('queue-new-sail-emails', '*/5 * * * *', $job$ select public.queue_new_sail_emails() $job$);
  end if;
end
$outer$;
