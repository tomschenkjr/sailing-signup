-- v0.4.0: favourite music on profiles, feeding each sail's playlist (#14)
--
-- Members list favourite genres, artists and songs, and say which service they
-- listen on, or connect Spotify / Tidal so their top artists and tracks are
-- imported. Captains (and anyone on the sail) can see what the people aboard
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

-- ---------------------------------------------------------------------------
-- Connected accounts (Spotify, Tidal). Tokens are encrypted by the music-connect
-- edge function before they get here, and only the service role can read them.
-- ---------------------------------------------------------------------------
create table if not exists public.music_connections (
  user_id        uuid not null references public.profiles (id) on delete cascade,
  service        text not null check (service in ('spotify', 'tidal')),
  external_id    text,
  display_name   text,
  token_cipher   text not null,          -- AES-GCM, key = MUSIC_TOKEN_KEY (edge function secret)
  scopes         text,
  connected_at   timestamptz not null default now(),
  last_synced_at timestamptz,
  last_error     text,
  primary key (user_id, service)
);
alter table public.music_connections enable row level security;   -- no policies: service role only

-- Favourites pulled from a connected account; replaced on every sync and
-- deleted with the connection.
create table if not exists public.music_imports (
  user_id   uuid not null,
  service   text not null,
  genres    text[] not null default '{}',
  artists   text[] not null default '{}',
  songs     text[] not null default '{}',
  synced_at timestamptz not null default now(),
  primary key (user_id, service),
  foreign key (user_id, service) references public.music_connections (user_id, service) on delete cascade
);
alter table public.music_imports enable row level security;
create policy music_imports_read on public.music_imports for select
  using (user_id = auth.uid() or public.is_captain());

-- In-flight OAuth logins (PKCE verifier + CSRF state), kept for 15 minutes.
create table if not exists public.music_oauth_states (
  state         text primary key,
  user_id       uuid not null references public.profiles (id) on delete cascade,
  service       text not null check (service in ('spotify', 'tidal')),
  code_verifier text not null,
  created_at    timestamptz not null default now()
);
alter table public.music_oauth_states enable row level security;   -- service role only

-- What someone can see about their own connections (never the tokens).
create or replace function public.my_music_connections()
returns table (service text, display_name text, connected_at timestamptz, last_synced_at timestamptz, last_error text)
language sql stable security definer set search_path = public as $$
  select c.service, c.display_name, c.connected_at, c.last_synced_at, c.last_error
    from music_connections c where c.user_id = _actor() order by c.service
$$;

-- Disconnecting also removes what was imported from that account.
create or replace function public.disconnect_music(p_service text)
returns void language plpgsql security definer set search_path = public as $$
declare v_me uuid := _actor();
begin
  if v_me is null then raise exception 'Not signed in'; end if;
  delete from music_connections where user_id = v_me and service = p_service;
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

  with m as (
    select user_id, genres, artists, songs from profile_music where user_id = any (v_people)
    union all
    select user_id, genres, artists, songs from music_imports where user_id = any (v_people)
  ),
  tally as (
    select kind, min(item) as name, count(distinct user_id) as n
      from (
        select 'genres' as kind, user_id, unnest(genres) as item from m
        union all select 'artists', user_id, unnest(artists) from m
        union all select 'songs', user_id, unnest(songs) from m
      ) x
     group by kind, lower(item)
  ),
  svc as (
    select user_id, service from profile_music where user_id = any (v_people) and service is not null
    union
    select user_id, service from music_connections where user_id = any (v_people)
  )
  select jsonb_build_object(
    'aboard', cardinality(v_people),
    'shared', (select count(distinct user_id) from m where cardinality(genres) + cardinality(artists) + cardinality(songs) > 0),
    'genres',  coalesce((select jsonb_agg(jsonb_build_object('name', name, 'count', n) order by n desc, lower(name)) from tally where kind = 'genres'), '[]'),
    'artists', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'count', n) order by n desc, lower(name)) from tally where kind = 'artists'), '[]'),
    'songs',   coalesce((select jsonb_agg(jsonb_build_object('name', name, 'count', n) order by n desc, lower(name)) from tally where kind = 'songs'), '[]'),
    'services', coalesce((select jsonb_object_agg(service, c) from (select service, count(distinct user_id) c from svc group by service) s), '{}')
  ) into v_result;
  return v_result;
end $$;

-- Privileges
revoke execute on function public._clean_list(text[]),
  public.set_my_music(text[], text[], text[], text, text),
  public.sail_music(uuid), public.my_music_connections(), public.disconnect_music(text) from public, anon;
grant execute on function public._clean_list(text[]),
  public.set_my_music(text[], text[], text[], text, text),
  public.sail_music(uuid), public.my_music_connections(), public.disconnect_music(text) to authenticated, service_role;
grant select on public.profile_music, public.music_imports to authenticated;
grant all on public.profile_music, public.music_connections, public.music_imports, public.music_oauth_states to service_role;

-- Re-import connected accounts weekly (Sunday 4:23 AM UTC). Skipped without pg_cron.
do $outer$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise notice 'pg_cron not available; skipping music sync schedule';
    return;
  end if;
  create extension if not exists pg_cron with schema pg_catalog;
  create extension if not exists pg_net with schema extensions;
  perform cron.schedule('sync-music', '23 4 * * 0', $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
             || '/functions/v1/music-connect',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
      body := '{"action":"sync_all"}'::jsonb)
  $job$);
end
$outer$;
