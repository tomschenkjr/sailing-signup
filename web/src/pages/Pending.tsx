import { useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';

export default function Pending() {
  const { profile, session, reloadProfile } = useSession();
  const [name, setName] = useState(profile?.full_name ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await rpc('update_my_profile', { p_full_name: name, p_phone: phone, p_notify_email: true });
      await reloadProfile();
      setSaved(true);
    } catch (err) { setError((err as Error).message); }
  };

  const rejected = profile?.status === 'rejected';
  return (
    <main className="center">
      <div className="card login">
        <h2>{rejected ? 'Account not approved' : 'Waiting for approval'}</h2>
        {rejected ? (
          <p>A captain declined this account. Reach out to them if you think that's a mistake.</p>
        ) : (
          <>
            <p>Thanks for signing up, {session?.user.email}. A captain will approve your account,
              and you'll get an email when you can start signing up for sails.</p>
            <form onSubmit={save} className="stack">
              <p className="muted small">Tell the captains who you are:</p>
              <label>Your name<input required value={name} onChange={(e) => setName(e.target.value)} /></label>
              <label>Mobile (optional)<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
              <button className="primary">{saved ? 'Saved ✓' : 'Save'}</button>
            </form>
            <button className="link" onClick={reloadProfile}>Check again</button>
          </>
        )}
        {error && <p className="error-text">{error}</p>}
        <button className="link" onClick={() => supabase.auth.signOut()}>Sign out</button>
      </div>
    </main>
  );
}
