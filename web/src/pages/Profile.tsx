import { useEffect, useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import type { PreferenceOption } from '../lib/types';

export default function ProfilePage() {
  const { profile, reloadProfile } = useSession();
  const [name, setName] = useState(profile?.full_name ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [notify, setNotify] = useState({
    new_sails: profile?.notify_new_sails ?? true,
    my_seat: profile?.notify_my_seat ?? true,
    chat: profile?.notify_chat ?? true,
    announcements: profile?.notify_announcements ?? true,
  });
  const [options, setOptions] = useState<PreferenceOption[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.from('preference_options').select('id, label').order('label')
      .then(({ data }) => setOptions((data ?? []) as PreferenceOption[]));
    if (profile) {
      supabase.from('profile_preferences').select('option_id').eq('user_id', profile.id)
        .then(({ data }) => setPicked(new Set((data ?? []).map((r: { option_id: string }) => r.option_id))));
    }
  }, [profile]);

  const toggle = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id); else next.add(id);
    setPicked(next);
    setMsg(null);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await rpc('update_my_profile', {
        p_full_name: name, p_phone: phone,
        p_notify_new_sails: notify.new_sails, p_notify_my_seat: notify.my_seat,
        p_notify_chat: notify.chat, p_notify_announcements: notify.announcements,
      });
      await rpc('set_my_preferences', { p_option_ids: [...picked] });
      await reloadProfile();
      setMsg('Saved ✓');
    } catch (err) { setMsg((err as Error).message); } finally { setBusy(false); }
  };

  return (
    <div className="stack">
      <h2>Profile</h2>
      <form className="card stack" onSubmit={save}>
        <p className="muted small">{profile?.email} · {profile?.role === 'captain' ? 'Captain' : 'Passenger'}</p>
        <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required /></label>
        <label>Mobile<input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="For day-of coordination" /></label>

        <div className="stack-s">
          <span className="label">Preferences</span>
          <p className="muted small m0">Let the captains know. Only captains see these, and you can change them anytime.</p>
          <div className="chips">
            {options.map((o) => (
              <button type="button" key={o.id} className={`chip toggle ${picked.has(o.id) ? 'on' : ''}`}
                aria-pressed={picked.has(o.id)} onClick={() => toggle(o.id)}>
                {picked.has(o.id) ? '✓ ' : ''}{o.label}
              </button>
            ))}
          </div>
        </div>

        <fieldset className="stack-s plain">
          <legend className="label">Email me about</legend>
          {([
            ['new_sails', 'New sails', 'When captains post a date'],
            ['my_seat', 'My seat', 'Off the waitlist, invites, cancellations, time changes'],
            ['chat', 'Boat chat', 'Messages on sails I’m on'],
            ['announcements', 'Announcements', 'News from the captains to everyone'],
          ] as const).map(([key, title, hint]) => (
            <label key={key} className="check toggle-row">
              <input type="checkbox" checked={notify[key]} onChange={(e) => setNotify({ ...notify, [key]: e.target.checked })} />
              <span><strong>{title}</strong><span className="muted small"> · {hint}</span></span>
            </label>
          ))}
        </fieldset>
        <button className="primary" disabled={busy}>Save</button>
        {msg && <p className="small">{msg}</p>}
      </form>
      <button className="secondary" onClick={() => supabase.auth.signOut()}>Sign out</button>
    </div>
  );
}
