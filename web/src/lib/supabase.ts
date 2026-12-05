import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const configured = Boolean(url && key);

export const supabase = createClient(url ?? 'http://localhost', key ?? 'missing', {
  auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true },
});

/** Call a database function and throw a readable error. */
export async function rpc<T = unknown>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/** URL to come back to after sign-in (works on GitHub Pages subpaths). */
export const appUrl = () => window.location.origin + window.location.pathname;

/** The browser-visible Auth settings report which OAuth providers can start. */
export async function googleSignInAvailable(): Promise<boolean> {
  const response = await fetch(`${url}/auth/v1/settings`, {
    headers: { apikey: key ?? '' },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Could not check Google sign-in availability.');
  const settings = await response.json() as { external?: { google?: boolean } };
  return settings.external?.google === true;
}
