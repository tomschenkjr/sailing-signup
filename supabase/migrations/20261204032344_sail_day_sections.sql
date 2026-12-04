alter table public.sails
  add column location text check (char_length(location) between 1 and 300),
  add column meeting_latitude double precision,
  add column meeting_longitude double precision,
  add constraint sail_meeting_pin check (
    (meeting_latitude is null and meeting_longitude is null)
    or (location is not null and meeting_latitude is not null and meeting_longitude is not null
      and meeting_latitude between -85 and 85 and meeting_longitude between -180 and 180)
  );

-- Append the new fields after the existing view columns to preserve callers.
create or replace view public.sail_summary as
select s.id, s.title, s.starts_at, s.ends_at, s.event_tag, s.details, s.bring_note,
       s.held_seats, s.status, s.created_by, s.created_at, s.guest_limit,
       public._captain_count(s.id) as captain_count,
       public._confirmed_count(s.id) as confirmed_count,
       (select count(*)::int from public.signups g where g.sail_id = s.id and g.status = 'waitlist') as waitlist_count,
       greatest(0, public._capacity(s.id)) as passenger_capacity,
       s.location, s.meeting_latitude, s.meeting_longitude
  from public.sails s
 where public.is_approved();

-- The original sail RPCs are used by MCP and older clients. The web form
-- saves the meeting spot in the same transaction as existing sail changes.
create function public.create_sail_with_meeting_spot(
  p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_event_tag text, p_details text, p_bring_note text, p_held_seats int, p_captain_ids uuid[],
  p_notify boolean, p_bring_items text[], p_guest_limit int,
  p_location text, p_latitude double precision, p_longitude double precision
)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  new_sail uuid;
begin
  perform public._require_captain();
  new_sail := public.create_sail(p_title, p_starts_at, p_ends_at, p_event_tag, p_details,
    p_bring_note, p_held_seats, p_captain_ids, p_notify, p_bring_items, p_guest_limit);
  update public.sails set location = nullif(btrim(p_location), ''),
    meeting_latitude = p_latitude, meeting_longitude = p_longitude where id = new_sail;
  return new_sail;
end;
$$;

create function public.update_sail_with_meeting_spot(
  p_sail uuid, p_title text, p_starts_at timestamptz, p_ends_at timestamptz,
  p_event_tag text, p_details text, p_bring_note text, p_guest_limit int,
  p_location text, p_latitude double precision, p_longitude double precision
)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform public._require_captain();
  perform public.update_sail(p_sail, p_title, p_starts_at, p_ends_at, p_event_tag,
    p_details, p_bring_note, p_guest_limit);
  update public.sails set location = nullif(btrim(p_location), ''),
    meeting_latitude = p_latitude, meeting_longitude = p_longitude where id = p_sail;
end;
$$;

alter table public.event_types
  add column details text check (char_length(details) <= 2500),
  add column image_path text,
  add column image_alt_text text,
  add constraint event_type_image_alt check (
    (image_path is null and image_alt_text is null)
    or (image_path is not null and image_alt_text is not null and char_length(btrim(image_alt_text)) between 1 and 250)
  );

create function public.update_event_type_details(p_id uuid, p_name text, p_description text, p_details text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform public._require_captain();
  perform public.update_event_type(p_id, p_name, p_description);
  update public.event_types set details = nullif(btrim(p_details), '') where id = p_id;
end;
$$;

create function public.set_event_type_image(p_event uuid, p_image uuid, p_alt text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  object_path text := 'events/' || p_event::text || '/' || p_image::text;
begin
  perform public._require_captain();
  perform 1 from public.event_types where id = p_event for update;
  if not found then raise exception 'Special event not found'; end if;
  if p_image is not null and (
    exists (select 1 from public.faq_image_cleanup where path = object_path)
    or not exists (
      select 1 from storage.objects where bucket_id = 'faq-images' and name = object_path
    )
  ) then raise exception 'Upload the image before saving it'; end if;

  update public.event_types set image_path = object_path,
    image_alt_text = case when p_image is not null then btrim(p_alt) end
    where id = p_event;
end;
$$;

create function public._queue_event_image_removal()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if old.image_path is not null then
    if tg_op = 'DELETE' then
      insert into public.faq_image_cleanup(path) values (old.image_path) on conflict do nothing;
    elsif old.image_path is distinct from new.image_path then
      insert into public.faq_image_cleanup(path) values (old.image_path) on conflict do nothing;
    end if;
  end if;
  return null;
end;
$$;
revoke all on function public._queue_event_image_removal() from public, anon, authenticated;
create trigger queue_event_image_removal after update of image_path or delete on public.event_types
  for each row execute function public._queue_event_image_removal();

revoke all on function public.create_sail_with_meeting_spot(text, timestamptz, timestamptz, text, text, text, int, uuid[],
  boolean, text[], int, text, double precision, double precision),
  public.update_sail_with_meeting_spot(uuid, text, timestamptz, timestamptz, text, text, text, int, text, double precision, double precision),
  public.update_event_type_details(uuid, text, text, text), public.set_event_type_image(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.create_sail_with_meeting_spot(text, timestamptz, timestamptz, text, text, text, int, uuid[],
  boolean, text[], int, text, double precision, double precision),
  public.update_sail_with_meeting_spot(uuid, text, timestamptz, timestamptz, text, text, text, int, text, double precision, double precision),
  public.update_event_type_details(uuid, text, text, text), public.set_event_type_image(uuid, uuid, text)
  to authenticated, service_role;
