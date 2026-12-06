-- #16 automated reminders: confirmed passengers and the captains of a sail get one email
-- about 24 hours before it starts. Replies go to the sail's captains (Reply-To).

-- The outbox can now link to a sail and carry a Reply-To list.
alter table public.notifications
  add column sail_id  uuid references public.sails (id) on delete cascade,
  add column reply_to text[] not null default '{}';

-- One reminder per person per sail, even if the job runs again.
create table public.sail_reminders_sent (
  sail_id uuid not null references public.sails (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  sent_at timestamptz not null default now(),
  primary key (sail_id, user_id)
);
alter table public.sail_reminders_sent enable row level security;   -- no client policies

create or replace function public.queue_sail_reminders()
returns int language plpgsql security definer set search_path = public as $$
declare
  s sails;
  v_reply text[];
  v_count int := 0;
  v_n int;
begin
  for s in
    select * from sails
     where status = 'scheduled' and starts_at > now() and starts_at <= now() + interval '24 hours'
  loop
    select coalesce(array_agg(p.email order by p.full_name), '{}') into v_reply
      from sail_captains c join profiles p on p.id = c.captain_id
     where c.sail_id = s.id and p.email is not null;

    with recipients as (
      select user_id as u from signups
       where sail_id = s.id and status = 'confirmed' and user_id is not null
      union
      select captain_id from sail_captains where sail_id = s.id
    ), fresh as (
      insert into sail_reminders_sent (sail_id, user_id)
      select s.id, r.u from recipients r
        join profiles p on p.id = r.u and p.status = 'approved'
      on conflict do nothing
      returning user_id
    )
    insert into notifications (user_id, kind, subject, body, sail_id, reply_to)
    select p.id, 'my_seat',
           'Reminder: ' || s.title || ' — ' || _when(s.starts_at),
           'Your sail is coming up: ' || s.title || ' on ' || _when(s.starts_at) || '.'
             || E'\n\nReply to this email to reach your captain, or drop out in the app.',
           s.id, v_reply
      from fresh f join profiles p on p.id = f.user_id
     where p.notify_my_seat;   -- the "My seat" alert setting turns reminders off
    get diagnostics v_n = row_count;
    v_count := v_count + v_n;
  end loop;
  return v_count;
end $$;

revoke execute on function public.queue_sail_reminders() from public, anon, authenticated;
grant execute on function public.queue_sail_reminders() to service_role;
grant all on public.sail_reminders_sent to service_role;

-- Hourly job (skipped where pg_cron isn't available, e.g. the test database).
do $outer$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.schedule('queue-sail-reminders', '17 * * * *', $job$ select public.queue_sail_reminders() $job$);
  end if;
end
$outer$;
