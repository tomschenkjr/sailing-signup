import { useEffect, useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import type { MusicService, PreferenceOption, ProfileMusic } from '../lib/types';
import { ChipInput } from '../components';
import { MusicConnections } from './MusicConnections';

const GENRES = ['Yacht rock', 'Classic rock', 'Soul', 'Neo-soul', 'Jazz', 'Hip-hop', 'R&B', 'Indie', 'House', 'Disco', 'Country', 'Reggae', 'City pop', 'Latin', 'Pop'];
const SERVICES: [MusicService, string][] = [['tidal', 'Tidal'], ['spotify', 'Spotify'], ['apple_music', 'Apple Music'], ['other', 'Other']];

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
  const [genres, setGenres] = useState<string[]>([]);
  const [artists, setArtists] = useState<string[]>([]);
  const [songs, setSongs] = useState<string[]>([]);
  const [service, setService] = useState<MusicService | ''>('');
  const [serviceUrl, setServiceUrl] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.from('preference_options').select('id, label').order('label')
      .then(({ data }) => setOptions((data ?? []) as PreferenceOption[]));
    if (profile) {
      supabase.from('profile_preferences').select('option_id').eq('user_id', profile.id)
        .then(({ data }) => setPicked(new Set((data ?? []).map((r: { option_id: string }) => r.option_id))));
      supabase.from('profile_music').select('*').eq('user_id', profile.id).maybeSingle()
        .then(({ data }) => {
          const m = data as ProfileMusic | null;
          if (!m) return;
          setGenres(m.genres); setArtists(m.artists); setSongs(m.songs);
          setService(m.service ?? ''); setServiceUrl(m.service_url ?? '');
        });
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
      await rpc('set_my_music', {
        p_genres: genres, p_artists: artists, p_songs: songs,
        p_service: service || null, p_service_url: serviceUrl.trim() || null,
      });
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
          <legend className="label">Music for the boat</legend>
          <p className="muted small m0">Your favourites go into the playlist for each sail you’re on. Captains and the people on your sails can see them.</p>
          <span className="small">Genres</span>
          <div className="chips">
            {GENRES.map((g) => {
              const on = genres.some((x) => x.toLowerCase() === g.toLowerCase());
              return (
                <button type="button" key={g} className={`chip toggle ${on ? 'on' : ''}`} aria-pressed={on}
                  onClick={() => { setGenres(on ? genres.filter((x) => x.toLowerCase() !== g.toLowerCase()) : [...genres, g]); setMsg(null); }}>
                  {on ? '✓ ' : ''}{g}
                </button>
              );
            })}
          </div>
          <label>Other genres
            <ChipInput chips={genres.filter((g) => !GENRES.some((x) => x.toLowerCase() === g.toLowerCase()))}
              onChange={(extra) => setGenres([...genres.filter((g) => GENRES.some((x) => x.toLowerCase() === g.toLowerCase())), ...extra])}
              placeholder="Type a genre, then Enter" />
          </label>
          <label>Favourite artists<ChipInput chips={artists} onChange={setArtists} placeholder="e.g. Steely Dan, then Enter" /></label>
          <label>Songs you’d love to hear<ChipInput chips={songs} onChange={setSongs} placeholder="Song — Artist, then Enter" /></label>
          <label>I listen on
            <select value={service} onChange={(e) => setService(e.target.value as MusicService | '')}>
              <option value="">Not saying</option>
              {SERVICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          {service && (
            <label>Link to your profile or a playlist (optional)
              <input type="url" inputMode="url" value={serviceUrl} onChange={(e) => setServiceUrl(e.target.value)} placeholder="https://…" />
            </label>
          )}
          <p className="muted small m0">Up to 25 of each.</p>
          {profile && <MusicConnections userId={profile.id} />}
        </fieldset>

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
