export const MISSING_KEY_MESSAGE =
  'RESEND_API_KEY not set. Add it as a GitHub Actions secret (not a variable) and re-run Deploy Supabase. Queued notifications are left untouched and will send once it is set.';

// Response for a missing Resend key. Rows stay queued; the status stays 500 for existing callers.
export function missingKeyResponse(): Response {
  console.error(MISSING_KEY_MESSAGE);
  return new Response(MISSING_KEY_MESSAGE, { status: 500 });
}
