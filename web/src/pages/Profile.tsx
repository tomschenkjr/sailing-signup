import { useEffect, useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import type { MusicService, PreferenceOption, ProfileMusic } from '../lib/types';
import { ChipInput } from '../components';
import { Button, FormField, ToggleChip, ToggleSwitch } from '../ui/controls';
import { Avatar } from '../ui/seating';
import '../styles/passenger.css';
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
    <div className="sailing-profile stack">
      <header className="sailing-profile-header">
        <Avatar name={profile?.full_name || profile?.email || ''} variant="captain" size="large" />
        <div>
          <h1 className="m0">{profile?.full_name || 'Profile'}</h1>
          <p className="muted small m0">{profile?.email} · {profile?.role === 'captain' ? 'Captain' : 'Passenger'}</p>
        </div>
      </header>
      <form className="stack" onSubmit={save}>
        <section className="card stack-s">
          <h2>Contact</h2>
          <FormField label="Name">
            {(field) => <input {...field} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} required />}
          </FormField>
          <FormField label="Mobile" hint="For day-of coordination">
            {(field) => <input {...field} type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}
          </FormField>
        </section>

        <section className="card stack-s">
          <h2>Preferences</h2>
          <p className="muted small m0">Only captains see these. Change them anytime.</p>
          <div className="chips" role="group" aria-label="Preferences">
            {options.map((o) => (
              <ToggleChip key={o.id} selected={picked.has(o.id)} onClick={() => toggle(o.id)}>{o.label}</ToggleChip>
            ))}
          </div>
        </section>

        <section className="card stack-s">
          <h2>Music for the boat</h2>
          <p className="muted small m0">Your favourites go into the playlist for each sail you’re on. Captains and the people on your sails can see them.</p>
          <span className="small">Genres</span>
          <div className="chips" role="group" aria-label="Genres">
            {GENRES.map((g) => {
              const on = genres.some((x) => x.toLowerCase() === g.toLowerCase());
              return (
                <ToggleChip key={g} selected={on}
                  onClick={() => { setGenres(on ? genres.filter((x) => x.toLowerCase() !== g.toLowerCase()) : [...genres, g]); setMsg(null); }}>
                  {g}
                </ToggleChip>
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
          <FormField label="I listen on">
            {(field) => <select {...field} value={service} onChange={(e) => setService(e.target.value as MusicService | '')}>
              <option value="">Not saying</option>
              {SERVICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>}
          </FormField>
          {service && (
            <FormField label="Link to your profile or a playlist (optional)">
              {(field) => <input {...field} type="url" inputMode="url" value={serviceUrl} onChange={(e) => setServiceUrl(e.target.value)} placeholder="https://…" />}
            </FormField>
          )}
          <p className="muted small m0">Up to 25 of each.</p>
          {profile && <MusicConnections userId={profile.id} />}
        </section>

        <section className="card sailing-alerts">
          <h2>Email alerts</h2>
          {([
            ['new_sails', 'New sails', 'When captains post a date'],
            ['my_seat', 'My seat', 'Off the waitlist, invites, cancellations, time changes'],
            ['chat', 'Boat chat', 'Messages on sails I’m on'],
            ['announcements', 'Announcements', 'News from the captains to everyone'],
          ] as const).map(([key, title, hint]) => (
            <ToggleSwitch key={key} checked={notify[key]} aria-label={title} aria-describedby={`alert-hint-${key}`}
              onChange={(e) => setNotify({ ...notify, [key]: e.target.checked })}>
              <strong>{title}</strong>
              <span className="muted small" id={`alert-hint-${key}`}>{hint}</span>
            </ToggleSwitch>
          ))}
        </section>
        <Button type="submit" busy={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        {msg && <p className="small" role="status">{msg}</p>}
      </form>
      <Button variant="secondary" onClick={() => supabase.auth.signOut()}>Sign out</Button>
    </div>
  );
}
