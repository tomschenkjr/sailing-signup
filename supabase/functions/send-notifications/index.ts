// Drains the notifications outbox and sends each message by email via Resend.
// Run on a schedule (see README). Env: RESEND_API_KEY, EMAIL_FROM, APP_URL, CRON_SECRET.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { missingKeyResponse } from './config.ts';
import { renderNotificationEmail } from './email.ts';

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (secret && req.headers.get('x-cron-secret') !== secret) {
    return new Response('forbidden', { status: 403 });
  }
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const apiKey = Deno.env.get('RESEND_API_KEY');
  const from = Deno.env.get('EMAIL_FROM') ?? 'Sailing <onboarding@resend.dev>';
  const appUrl = Deno.env.get('APP_URL') ?? '';
  if (!apiKey) return missingKeyResponse();

  const { data: batch, error } = await db.from('notifications')
    .select('id, kind, subject, body, sail_id, reply_to, profiles!inner(email)')
    .is('sent_at', null)
    .is('error', null)
    .order('created_at')
    .limit(50);
  if (error) return new Response(error.message, { status: 500 });

  let sent = 0;
  for (const n of batch ?? []) {
    // deno-lint-ignore no-explicit-any
    const to = (n as any).profiles.email as string;
    const { text, html } = renderNotificationEmail(n, appUrl);
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from, to, subject: n.subject, text, html,
        ...(n.reply_to?.length ? { reply_to: n.reply_to } : {}),
      }),
    });
    if (r.ok) {
      await db.from('notifications').update({ sent_at: new Date().toISOString() }).eq('id', n.id);
      sent++;
    } else {
      await db.from('notifications').update({ error: `${r.status}: ${await r.text()}`.slice(0, 500) }).eq('id', n.id);
    }
  }
  return Response.json({ sent, attempted: batch?.length ?? 0 });
});
