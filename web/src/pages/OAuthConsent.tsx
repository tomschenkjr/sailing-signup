import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { useHashQuery } from '../lib/router';
import { authorizationId } from '../lib/oauth';
import { Button } from '../ui/controls';
import '../styles/other.css';

type Details = { client: { name?: string }; redirect_uri: string };

/** Consent screen for apps (such as claude.ai) connecting to the captain MCP server. */
export default function OAuthConsent() {
  const { isCaptain } = useSession();
  const id = authorizationId(useHashQuery(), window.location.search);
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    supabase.auth.oauth.getAuthorizationDetails(id).then(({ data, error }) => {
      if (cancelled) return;
      if (error || !data) setError(error?.message ?? 'This sign-in request has expired. Start again from the app you are connecting.');
      else if ('redirect_url' in data) window.location.assign(data.redirect_url);
      else setDetails(data as unknown as Details);
    });
    return () => { cancelled = true; };
  }, [id]);

  const decide = async (approve: boolean) => {
    if (!id) return;
    setBusy(true); setError(null);
    const { data, error } = approve
      ? await supabase.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true })
      : await supabase.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
    if (error || !data) { setBusy(false); setError(error?.message ?? 'Could not complete the request.'); return; }
    window.location.assign(data.redirect_url);
  };

  const name = details?.client.name || 'An app';
  return (
    <main className="center">
      <div className="card login auth-card">
        <h1>Connect {details ? name : 'an app'}</h1>
        {!id && <p role="alert" className="error-text">This page needs a sign-in request. Start from the app you are connecting.</p>}
        {id && !isCaptain && <p role="alert" className="error-text">Only captains can connect the captain tools. Your account is not a captain.</p>}
        {id && isCaptain && details && (
          <>
            <p><strong>{name}</strong> wants to manage sails on your behalf: post and change sails, move
              passengers, send messages and approve accounts. It acts as you, and you can disconnect it later.</p>
            <p className="muted small">After you approve, you return to {new URL(details.redirect_uri).host}.</p>
          </>
        )}
        {id && isCaptain && !details && !error && <p className="muted">Loading…</p>}
        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="auth-actions">
          {details && isCaptain && <Button busy={busy} onClick={() => decide(true)}>Approve</Button>}
          {details && <Button variant="secondary" busy={busy} onClick={() => decide(false)}>Deny</Button>}
          <Button variant="ghost" onClick={() => supabase.auth.signOut()}>Sign out</Button>
        </div>
      </div>
    </main>
  );
}
