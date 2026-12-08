/**
 * Supabase sends the browser to the app's authorization path with `?authorization_id=…`.
 * With hash routing that query can land inside the hash (`#/oauth/consent?authorization_id=…`)
 * or before it (`/?authorization_id=…#/oauth/consent`), so accept both.
 */
export function authorizationId(hashQuery: URLSearchParams, search: string): string | null {
  const id = hashQuery.get('authorization_id') ?? new URLSearchParams(search).get('authorization_id');
  return id?.trim() || null;
}
