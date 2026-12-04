import { createClient } from 'npm:@supabase/supabase-js@2';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response(null, { status: 405 });
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('x-cron-secret') !== secret) {
    return new Response('forbidden', { status: 403 });
  }

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data, error } = await db.from('faq_image_cleanup').select('path').order('queued_at').limit(50);
  if (error) return new Response(error.message, { status: 500 });
  const paths = data.map(({ path }) => path);
  if (!paths.length) return Response.json({ removed: 0 });

  const removed = await db.storage.from('faq-images').remove(paths);
  if (removed.error) return new Response(removed.error.message, { status: 500 });
  const cleared = await db.from('faq_image_cleanup').delete().in('path', paths);
  if (cleared.error) return new Response(cleared.error.message, { status: 500 });
  return Response.json({ removed: paths.length });
});
