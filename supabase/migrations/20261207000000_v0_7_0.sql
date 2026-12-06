-- v0.7.0
--  #64 passengers get a tier (1, 2 or 3) when they're approved. Only captains see tiers.
--      For now a tier is a label; early access to new sails by tier is a later issue.

-- A separate table, not a profile column: people can read their own profile row, and
-- passengers must not see their tier.
create table public.member_tiers (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  tier       smallint not null check (tier between 1 and 3),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null
);
alter table public.member_tiers enable row level security;
create policy member_tiers_read on public.member_tiers for select using (public.is_captain());

-- Everyone already approved as a passenger starts in tier 3.
insert into public.member_tiers (user_id, tier)
select id, 3 from public.profiles where status = 'approved' and role = 'passenger'
on conflict do nothing;

create or replace function public.set_tier(p_user uuid, p_tier int)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  if p_tier is null or p_tier not between 1 and 3 then raise exception 'Pick tier 1, 2 or 3'; end if;
  if not exists (select 1 from profiles where id = p_user) then raise exception 'Account not found'; end if;
  insert into member_tiers (user_id, tier, updated_by) values (p_user, p_tier, _actor())
  on conflict (user_id) do update set tier = excluded.tier, updated_at = now(), updated_by = excluded.updated_by;
end $$;

-- Approve someone and set their tier in one step (the Captains menu uses this).
create or replace function public.approve_member(p_user uuid, p_tier int)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  perform set_tier(p_user, p_tier);
  update profiles set status = 'approved' where id = p_user;
end $$;

-- Approving a passenger any other way (older screens, MCP) still leaves them with a tier: 3.
create or replace function public.set_account_status(p_user uuid, p_status text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  if p_status not in ('pending', 'approved', 'rejected') then
    raise exception 'Unknown status';
  end if;
  update profiles set status = p_status where id = p_user;
  if p_status = 'approved' and exists (select 1 from profiles where id = p_user and role = 'passenger') then
    insert into member_tiers (user_id, tier, updated_by) values (p_user, 3, _actor()) on conflict do nothing;
  end if;
end $$;

-- A captain made a passenger gets tier 3 unless they already have one.
create or replace function public.set_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform _require_captain();
  if p_role not in ('passenger', 'captain') then raise exception 'Unknown role'; end if;
  update profiles set role = p_role where id = p_user;
  if p_role = 'passenger' and exists (select 1 from profiles where id = p_user and status = 'approved') then
    insert into member_tiers (user_id, tier, updated_by) values (p_user, 3, _actor()) on conflict do nothing;
  end if;
end $$;

revoke execute on function public.set_tier(uuid, int), public.approve_member(uuid, int) from public, anon;
grant execute on function public.set_tier(uuid, int), public.approve_member(uuid, int) to authenticated, service_role;
grant select on public.member_tiers to authenticated;
grant all on public.member_tiers to service_role;
