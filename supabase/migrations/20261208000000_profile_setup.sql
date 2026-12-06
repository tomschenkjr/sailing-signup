-- #63 Profile setup. New profile fields (visible to the owner and captains only, through the
-- existing profiles_read policy; member_directory does not expose them), a "setup done" marker,
-- categories for preference options, and the Tidal return target for the setup flow.

alter table public.profiles
  add column sailing_experience text check (sailing_experience in ('never', 'a_few', 'regular', 'crew')),
  add column sailing_note text check (length(sailing_note) <= 280),
  add column seasickness text check (seasickness in ('never', 'sometimes', 'often', 'unsure')),
  add column warn_bumpy boolean not null default true,
  add column dietary_note text check (length(dietary_note) <= 280),
  add column setup_completed_at timestamptz;

-- Everyone already approved (members and captains) skips the flow.
update public.profiles set setup_completed_at = now() where status = 'approved';

alter table public.preference_options
  add column category text not null default 'other' check (category in ('food', 'comfort', 'other'));
update public.preference_options set category = 'food'
 where label in ('Vegetarian', 'Pescatarian', 'Gluten-free', 'Halal', 'Pork-free', 'Non-alcoholic');
update public.preference_options set category = 'comfort' where label = 'Motion sensitive';
insert into public.preference_options (label, category) values ('Vegan', 'food')
on conflict (label) do update set category = 'food';

-- Where music-connect sends people back to after the OAuth round trip.
alter table public.music_oauth_states
  add column return_to text not null default 'profile' check (return_to in ('profile', 'setup'));

-- Keep the "Motion sensitive" preference in step with the seasickness answer, so the captains'
-- heads-up list keeps working.
create or replace function public._sync_motion_pref(p_user uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_opt uuid; v_sick text;
begin
  select id into v_opt from preference_options where label = 'Motion sensitive';
  if v_opt is null then return; end if;
  select seasickness into v_sick from profiles where id = p_user;
  if v_sick in ('sometimes', 'often') then
    insert into profile_preferences (user_id, option_id) values (p_user, v_opt) on conflict do nothing;
  elsif v_sick in ('never', 'unsure') then
    delete from profile_preferences where user_id = p_user and option_id = v_opt;
  end if;
end $$;

-- Existing parameters keep their meaning (name and phone as before; the alert switches and every
-- new parameter leave the value alone when null). A blank note clears it.
drop function public.update_my_profile(text, text, boolean, boolean, boolean, boolean);
create function public.update_my_profile(
  p_full_name text, p_phone text,
  p_notify_new_sails boolean default null, p_notify_my_seat boolean default null,
  p_notify_chat boolean default null, p_notify_announcements boolean default null,
  p_sailing_experience text default null, p_sailing_note text default null,
  p_seasickness text default null, p_warn_bumpy boolean default null,
  p_dietary_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_me uuid := _actor();
begin
  if v_me is null then raise exception 'Not signed in'; end if;
  if p_sailing_experience is not null and p_sailing_experience not in ('never', 'a_few', 'regular', 'crew') then
    raise exception 'Pick one of the sailing experience choices';
  end if;
  if p_seasickness is not null and p_seasickness not in ('never', 'sometimes', 'often', 'unsure') then
    raise exception 'Pick one of the seasickness choices';
  end if;
  if length(trim(coalesce(p_sailing_note, ''))) > 280 or length(trim(coalesce(p_dietary_note, ''))) > 280 then
    raise exception 'Notes are limited to 280 characters';
  end if;
  update profiles
     set full_name = coalesce(nullif(trim(p_full_name), ''), full_name),
         phone = nullif(trim(coalesce(p_phone, '')), ''),
         notify_new_sails = coalesce(p_notify_new_sails, notify_new_sails),
         notify_my_seat = coalesce(p_notify_my_seat, notify_my_seat),
         notify_chat = coalesce(p_notify_chat, notify_chat),
         notify_announcements = coalesce(p_notify_announcements, notify_announcements),
         sailing_experience = coalesce(p_sailing_experience, sailing_experience),
         sailing_note = case when p_sailing_note is null then sailing_note else nullif(trim(p_sailing_note), '') end,
         seasickness = coalesce(p_seasickness, seasickness),
         warn_bumpy = coalesce(p_warn_bumpy, warn_bumpy),
         dietary_note = case when p_dietary_note is null then dietary_note else nullif(trim(p_dietary_note), '') end
   where id = v_me;
  if p_seasickness is not null then perform _sync_motion_pref(v_me); end if;
end $$;

-- Food picks replace the old set, but Motion sensitive stays while the seasickness answer says so.
create or replace function public.set_my_preferences(p_option_ids uuid[])
returns void language plpgsql security definer set search_path = public as $$
declare v_me uuid := _actor();
begin
  if v_me is null then raise exception 'Not signed in'; end if;
  delete from profile_preferences where user_id = v_me;
  insert into profile_preferences (user_id, option_id)
  select v_me, o.id from preference_options o where o.id = any (coalesce(p_option_ids, '{}'));
  perform _sync_motion_pref(v_me);
end $$;

drop function public.add_preference_option(text);
create function public.add_preference_option(p_label text, p_category text default 'other')
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform _require_captain();
  if p_category is null or p_category not in ('food', 'comfort', 'other') then
    raise exception 'Pick food, comfort or other';
  end if;
  insert into preference_options (label, category) values (trim(p_label), p_category) returning id into v_id;
  return v_id;
exception when unique_violation then
  raise exception 'That option is already on the list';
end $$;

create or replace function public.complete_profile_setup()
returns void language plpgsql security definer set search_path = public as $$
declare v_me uuid := _actor();
begin
  if v_me is null then raise exception 'Not signed in'; end if;
  update profiles set setup_completed_at = coalesce(setup_completed_at, now()) where id = v_me;
end $$;

revoke execute on function public._sync_motion_pref(uuid), public.complete_profile_setup(),
  public.update_my_profile(text, text, boolean, boolean, boolean, boolean, text, text, text, boolean, text),
  public.add_preference_option(text, text) from public, anon;
grant execute on function public.complete_profile_setup(),
  public.update_my_profile(text, text, boolean, boolean, boolean, boolean, text, text, text, boolean, text),
  public.add_preference_option(text, text) to authenticated, service_role;
grant execute on function public._sync_motion_pref(uuid) to service_role;
