-- Update the original seed only. Keep any directions edited by a captain.
update public.faq_questions
set answer = 'Burnham Harbor, [gate and dock or slip number].'
where section = 'dock' and anchor = 'meeting-spot'
  and answer = 'Monroe Harbor, [gate and dock or slip number].';
