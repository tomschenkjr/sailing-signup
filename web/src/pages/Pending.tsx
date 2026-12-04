import { useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { Button, FormField } from '../ui/controls';
import '../styles/other.css';

export default function Pending() {
  const { profile, session, reloadProfile } = useSession();
  const [name, setName] = useState(profile?.full_name ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await rpc('update_my_profile', { p_full_name: name, p_phone: phone });
      await reloadProfile();
      setSaved(true);
    } catch (err) { setError((err as Error).message); }
  };

  const rejected = profile?.status === 'rejected';
  return (
    <main className="center">
      <div className="card login auth-card">
        <h1>{rejected ? 'Account not approved' : 'Waiting for approval'}</h1>
        {rejected ? (
          <p>A captain declined this account. Reach out to them if you think that's a mistake.</p>
        ) : (
          <>
            <p>Thanks for signing up, {session?.user.email}. A captain will approve your account,
              and you'll get an email when you can start signing up for sails.</p>
            <form onSubmit={save} className="stack">
              <p className="muted small">Tell the captains who you are:</p>
              <FormField label="Your name">
                {(props) => <input {...props} required autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />}
              </FormField>
              <FormField label="Mobile (optional)">
                {(props) => <input {...props} type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}
              </FormField>
              <Button type="submit">{saved ? 'Saved ✓' : 'Save'}</Button>
            </form>
          </>
        )}
        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="auth-actions">
          {!rejected && <Button variant="ghost" onClick={reloadProfile}>Check again</Button>}
          <Button variant="ghost" onClick={() => supabase.auth.signOut()}>Sign out</Button>
        </div>
      </div>
    </main>
  );
}
