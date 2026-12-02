-- Schedule the edge functions with pg_cron + pg_net.
-- The project URL and cron secret live in Supabase Vault (set from config.jsonc during `db push`),
-- so nothing secret is in this file. Skipped where pg_cron isn't available (e.g. the test database).

do $outer$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    raise notice 'pg_cron not available; skipping job schedule';
    return;
  end if;

  create extension if not exists pg_cron with schema pg_catalog;
  create extension if not exists pg_net with schema extensions;

  -- Weather: hourly (only does work when a sail starts within 24 hours).
  perform cron.schedule('refresh-weather', '7 * * * *', $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
             || '/functions/v1/refresh-weather',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
      body := '{}'::jsonb)
  $job$);

  -- Email outbox: every 5 minutes.
  perform cron.schedule('send-notifications', '*/5 * * * *', $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url')
             || '/functions/v1/send-notifications',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
      body := '{}'::jsonb)
  $job$);
end
$outer$;
