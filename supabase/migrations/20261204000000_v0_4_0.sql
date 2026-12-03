-- v0.4.0: favourite music on profiles, feeding each sail's playlist (#14)
--
-- Members list favourite genres, artists and songs, and say which service they
-- listen on. Captains (and anyone on the sail) can see what the people aboard
-- like, which is what the playlist agent (#29) reads.

create table if not exists public.profile_music (
  user_id     uuid primary key references public.profiles (id) on delete cascade,
  genres      text[] not null default '{}',
  artists     text[] not null default '{}',
  songs       text[] not null default '{}',
  service     text check (service in ('tidal', 'spotify', 'apple_music', 'other')),
  service_url text check (service_url is null or service_url ~* '^https://'),
  updated_at  timestamptz not null default now()
);

alter table public.profile_music enable row level security;
-- People see their own music; captains see everyone's (same rule as preferences).
create policy profile_music_read on public.profile_music for select
  using (user_id = auth.uid() or public.is_captain());

-- Trim, drop blanks, drop case-insensitive duplicates (first spelling wins),
-- cap each entry at 100 characters and the list at 25 entries.
create or replace function public._clean_list(p_items text[])
returns text[] language sql immutable set search_path = public as $$
  select coalesce(array_agg(v order by pos), '{}')
    from (
      select v, pos
        from (
          select left(trim(x), 100) as v, pos,
                 row_number() over (partition by lower(left(trim(x), 100)) order by pos) as rn
            from unnest(coalesce(p_items, '{}')) with ordinality as t(x, pos)
           where trim(coalesce(x, '')) <> ''
        ) s
       where rn = 1
       order by pos
       limit 25
    ) d
$$;

create or replace function public.set_my_music(
  p_genres text[], p_artists text[], p_songs text[],
  p_service text default null, p_service_url text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_me uuid := _actor();
  v_service text := nullif(trim(coalesce(p_service, '')), '');
  v_url text := nullif(trim(coalesce(p_service_url, '')), '');
begin
  if v_me is null then raise exception 'Not signed in'; end if;
  if v_service is not null and v_service not in ('tidal', 'spotify', 'apple_music', 'other') then
    raise exception 'Pick Tidal, Spotify, Apple Music or Other';
  end if;
  if v_url is not null and v_url !~* '^https://' then
    raise exception 'Profile links must start with https://';
  end if;
  insert into profile_music (user_id, genres, artists, songs, service, service_url, updated_at)
  values (v_me, _clean_list(p_genres), _clean_list(p_artists), _clean_list(p_songs), v_service, v_url, now())
  on conflict (user_id) do update
     set genres = excluded.genres, artists = excluded.artists, songs = excluded.songs,
         service = excluded.service, service_url = excluded.service_url, updated_at = now();
end $$;

-- What the people aboard a sail like: members with a confirmed seat plus the
-- captains aboard (guests have no profile). Each entry is counted once per
-- person, case-insensitively, most popular first.
create or replace function public.sail_music(p_sail uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_me uuid := _actor();
  v_people uuid[];
  v_result jsonb;
begin
  if v_me is null then raise exception 'Not signed in'; end if;
  if not (is_captain() or _on_roster(p_sail, v_me)) then
    raise exception 'Only captains and people on this sail can see its music';
  end if;

  select coalesce(array_agg(distinct u), '{}') into v_people from (
    select user_id as u from signups where sail_id = p_sail and status = 'confirmed' and user_id is not null
    union
    select captain_id from sail_captains where sail_id = p_sail
  ) a;

  with m as (select * from profile_music where user_id = any (v_people)),
  tally as (
    select kind, min(item) as name, count(distinct user_id) as n
      from (
        select 'genres' as kind, user_id, unnest(genres) as item from m
        union all select 'artists', user_id, unnest(artists) from m
        union all select 'songs', user_id, unnest(songs) from m
      ) x
     group by kind, lower(item)
  )
  select jsonb_build_object(
    'aboard', cardinality(v_people),
    'shared', (select count(*) from m where cardinality(genres) + cardinality(artists) + cardinality(songs) > 0),
    'genres',  coalesce((select jsonb_agg(jsonb_build_object('name', name, 'count', n) order by n desc, lower(name)) from tally where kind = 'genres'), '[]'),
    'artists', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'count', n) order by n desc, lower(name)) from tally where kind = 'artists'), '[]'),
    'songs',   coalesce((select jsonb_agg(jsonb_build_object('name', name, 'count', n) order by n desc, lower(name)) from tally where kind = 'songs'), '[]'),
    'services', coalesce((select jsonb_object_agg(service, c) from (select service, count(*) c from m where service is not null group by service) s), '{}')
  ) into v_result;
  return v_result;
end $$;

-- Privileges
revoke execute on function public._clean_list(text[]),
  public.set_my_music(text[], text[], text[], text, text),
  public.sail_music(uuid) from public, anon;
grant execute on function public._clean_list(text[]),
  public.set_my_music(text[], text[], text[], text, text),
  public.sail_music(uuid) to authenticated, service_role;
grant select on public.profile_music to authenticated;
grant all on public.profile_music to service_role;
