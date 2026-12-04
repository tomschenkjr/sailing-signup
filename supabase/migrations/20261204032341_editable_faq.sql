create table public.faq_questions (
  id uuid primary key default gen_random_uuid(),
  section text not null check (section in ('boat', 'dock', 'wear')),
  anchor text not null check (anchor ~ '^[a-z0-9-]+$'),
  question text not null check (char_length(btrim(question)) between 1 and 200),
  answer text not null check (char_length(btrim(answer)) between 1 and 5000),
  sort bigint generated always as identity,
  unique (section, anchor)
);

alter table public.faq_questions enable row level security;
revoke all on public.faq_questions from public, anon, authenticated;
grant select on public.faq_questions to authenticated, service_role;
create policy faq_questions_read on public.faq_questions
  for select to authenticated using ((select public.is_approved()));

insert into public.faq_questions (section, anchor, question, answer) values
  ('boat', 'boat', 'What boat is it?', '[Boat name, make and length]. Up to 12 people can be aboard, captains included, by Coast Guard rules.'),
  ('boat', 'crew', 'Who runs the sail?', 'The captains handle the boat. You’re welcome to help with lines or take a turn at the wheel. Just ask.'),
  ('boat', 'restroom', 'Is there a restroom?', '[Yes/no, and anything guests should know about using it].'),
  ('dock', 'meeting-spot', 'Where do we meet?', 'Monroe Harbor, [gate and dock or slip number].'),
  ('dock', 'arrival', 'When should I arrive?', 'About 15 minutes before the start time. We cast off on time so we can make the most of the light and wind.'),
  ('dock', 'parking', 'Where do I park?', '[Parking garages, rideshare drop-off point, or transit stops near the harbor].'),
  ('dock', 'running-late', 'What if I’m running late?', 'Post in the sail’s chat so everyone sees it. [How long the captains can wait].'),
  ('wear', 'shoes', 'Shoes', 'Soft, light-soled shoes that grip when wet, such as boat shoes or sneakers. No heels or hard black soles.'),
  ('wear', 'layers', 'Layers', 'It’s usually cooler and windier on the lake than on shore, especially after sunset. Bring a jacket or sweater even on warm days.'),
  ('wear', 'sun', 'Sun', 'Sunscreen, a hat that won’t blow away, and sunglasses (a strap helps).'),
  ('wear', 'food-and-drinks', 'Food and drinks', 'Check the sail’s “What to bring” list and tap an item to claim it. [House rules, e.g. cans and plastic only, no red wine].'),
  ('wear', 'seasickness', 'Seasickness', 'If you get motion sick, plan ahead. Many people take a motion-sickness remedy before boarding. Add “Motion sensitive” to your profile so the captains know.');

create function public.save_faq_question(p_id uuid, p_section text, p_question text, p_answer text)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform public._require_captain();
  insert into public.faq_questions (id, section, anchor, question, answer)
  values (p_id, p_section, p_id::text, btrim(p_question), btrim(p_answer))
  on conflict (id) do update
    set question = excluded.question, answer = excluded.answer;
end;
$$;

create function public.delete_faq_question(p_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  perform public._require_captain();
  delete from public.faq_questions where id = p_id;
end;
$$;

revoke all on function public.save_faq_question(uuid, text, text, text),
  public.delete_faq_question(uuid) from public, anon, authenticated;
grant execute on function public.save_faq_question(uuid, text, text, text),
  public.delete_faq_question(uuid) to authenticated, service_role;
