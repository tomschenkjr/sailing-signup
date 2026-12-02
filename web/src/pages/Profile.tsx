import { useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';

export default function ProfilePage() {
  const { profile, reloadProfile } = useSession();
  const [name, setName] = useState(profile?.full_name ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [notify, setNotify] = useState(profile?.notify_email ?? true);
  const [msg, setMsg] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await rpc('update_my_profile', { p_full_name: name, p_phone: phone, p_notify_email: notify });
      await reloadProfile();
      setMsg('Saved ✓');
    } catch (err) { setMsg((err as Error).message); }
  };

  return (
    <div className="stack">
      <h2>Profile</h2>
      <form className="card stack" onSubmit={save}>
        <p className="muted small">{profile?.email} · {profile?.role === 'sailor' ? 'Sailor' : 'Passenger'}</p>
        <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
        <label>Mobile<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="For day-of coordination" /></label>
        <label className="check"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
          Email me about new sails, seat changes and messages</label>
        <button className="primary">Save</button>
        {msg && <p className="small">{msg}</p>}
      </form>
      <button className="secondary" onClick={() => supabase.auth.signOut()}>Sign out</button>
    </div>
  );
}
