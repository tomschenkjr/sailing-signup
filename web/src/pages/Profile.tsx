import { useEffect, useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import type { MusicService, PreferenceOption, ProfileMusic, SailingExperience, Seasickness } from '../lib/types';
import { ChipInput, ErrorNote, SetupBanner } from '../components';
import { Button, FormField, ToggleChip, ToggleSwitch } from '../ui/controls';
import { Avatar } from '../ui/seating';
import '../styles/passenger.css';
import { MusicConnections } from './MusicConnections';
import { ChangeEmail } from './ChangeEmail';
import { GENRES } from '../lib/genres';
import { EXPERIENCE_CHOICES, SEASICKNESS_CHOICES } from '../lib/setup';

const SERVICES: [MusicService, string][] = [['tidal', 'Tidal'], ['spotify', 'Spotify'], ['apple_music', 'Apple Music'], ['other', 'Other']];

interface About { experience: SailingExperience | ''; sailingNote: string; seasickness: Seasickness | ''; warnBumpy: boolean; dietaryNote: string }

function profileSnapshot(name: string, phone: string, notify: Record<string, boolean>, picked: Set<string>,
  genres: string[], artists: string[], songs: string[], service: string, serviceUrl: string, about: About) {
  return JSON.stringify([name.trim(), phone.trim(), notify, [...picked].sort(), genres, artists, songs, service, serviceUrl.trim(),
    about.experience, about.sailingNote.trim(), about.seasickness, about.warnBumpy, about.dietaryNote.trim()]);
}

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
  const [experience, setExperience] = useState<SailingExperience | ''>(profile?.sailing_experience ?? '');
  const [sailingNote, setSailingNote] = useState(profile?.sailing_note ?? '');
  const [seasickness, setSeasickness] = useState<Seasickness | ''>(profile?.seasickness ?? '');
  const [warnBumpy, setWarnBumpy] = useState(profile?.warn_bumpy ?? true);
  const [dietaryNote, setDietaryNote] = useState(profile?.dietary_note ?? '');
  const about: About = { experience, sailingNote, seasickness, warnBumpy, dietaryNote };
  const [options, setOptions] = useState<PreferenceOption[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [genres, setGenres] = useState<string[]>([]);
  const [artists, setArtists] = useState<string[]>([]);
  const [songs, setSongs] = useState<string[]>([]);
  const [service, setService] = useState<MusicService | ''>('');
  const [serviceUrl, setServiceUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null);
  const [didSave, setDidSave] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  const profileId = profile?.id;

  useEffect(() => {
    if (!profileId) return;
    let active = true;
    async function load() {
      const [preferences, selection, music] = await Promise.all([
        supabase.from('preference_options').select('id, label').order('label'),
        supabase.from('profile_preferences').select('option_id').eq('user_id', profileId),
        supabase.from('profile_music').select('*').eq('user_id', profileId).maybeSingle(),
      ]);
      if (!active) return;
      const failure = preferences.error ?? selection.error ?? music.error;
      if (failure) {
        setError(failure.message);
        return;
      }

      const chosen = new Set((selection.data ?? []).map((row) => row.option_id as string));
      const m = music.data as ProfileMusic | null;
      setOptions((preferences.data ?? []) as PreferenceOption[]);
      setPicked(chosen);
      setGenres(m?.genres ?? []);
      setArtists(m?.artists ?? []);
      setSongs(m?.songs ?? []);
      setService(m?.service ?? '');
      setServiceUrl(m?.service_url ?? '');
      setSavedSnapshot(profileSnapshot(name, phone, notify, chosen, m?.genres ?? [], m?.artists ?? [],
        m?.songs ?? [], m?.service ?? '', m?.service_url ?? '', about));
    }
    void load();
    return () => { active = false; };
  }, [profileId, loadAttempt]);

  const currentSnapshot = profileSnapshot(name, phone, notify, picked, genres, artists, songs, service, serviceUrl, about);
  const changed = savedSnapshot !== null && savedSnapshot !== currentSnapshot;
  const saved = didSave && !changed && !busy && !error;

  const toggle = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id); else next.add(id);
    setPicked(next);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!changed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await rpc('update_my_profile', {
        p_full_name: name, p_phone: phone,
        p_notify_new_sails: notify.new_sails, p_notify_my_seat: notify.my_seat,
        p_notify_chat: notify.chat, p_notify_announcements: notify.announcements,
        p_sailing_experience: experience || null, p_sailing_note: sailingNote,
        p_seasickness: seasickness || null, p_warn_bumpy: warnBumpy, p_dietary_note: dietaryNote,
      });
      await rpc('set_my_preferences', { p_option_ids: [...picked] });
      await rpc('set_my_music', {
        p_genres: genres, p_artists: artists, p_songs: songs,
        p_service: service || null, p_service_url: serviceUrl.trim() || null,
      });
      await reloadProfile();
      setSavedSnapshot(currentSnapshot);
      setDidSave(true);
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };

  if (savedSnapshot === null) {
    return <div className="sailing-profile stack">
      <h1>Profile</h1>
      {error
        ? <><p className="error-text" role="alert">{error}</p><Button onClick={() => {
          setError(null);
          setLoadAttempt(loadAttempt + 1);
        }}>Retry loading profile</Button></>
        : <p role="status">Loading profile…</p>}
    </div>;
  }

  return (
    <div className="sailing-profile stack">
      <SetupBanner />
      <header className="sailing-profile-header">
        <Avatar name={profile?.full_name || profile?.email || ''} variant="captain" size="large" />
        <div>
          <h1 className="m0">{profile?.full_name || 'Profile'}</h1>
          <p className="muted small m0">{profile?.email} · {profile?.role === 'captain' ? 'Captain' : 'Passenger'}</p>
        </div>
      </header>
      <ChangeEmail />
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
          <h2>Sailing</h2>
          <p className="muted small m0">Only captains see these.</p>
          <FormField label="Have you sailed before?">
            {(field) => <select {...field} value={experience} onChange={(e) => setExperience(e.target.value as SailingExperience | '')}>
              <option value="">Not saying</option>
              {EXPERIENCE_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.title}</option>)}
            </select>}
          </FormField>
          <FormField label="Anything else about your sailing?">
            {(field) => <input {...field} maxLength={280} value={sailingNote} onChange={(e) => setSailingNote(e.target.value)} />}
          </FormField>
          <FormField label="Seasickness" hint="Choosing sometimes or often adds Motion sensitive below.">
            {(field) => <select {...field} value={seasickness} onChange={(e) => setSeasickness(e.target.value as Seasickness | '')}>
              <option value="">Not saying</option>
              {SEASICKNESS_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.title}</option>)}
            </select>}
          </FormField>
          <ToggleSwitch checked={warnBumpy} onChange={(e) => setWarnBumpy(e.target.checked)}>
            <strong>Warn me on bumpy days</strong>
            <span className="muted small">A note in your reminder when waves are over 3 ft or wind over 15 kt</span>
          </ToggleSwitch>
        </section>

        <section className="card stack-s">
          <h2>Preferences</h2>
          <p className="muted small m0">Only captains see these. Change them anytime.</p>
          <div className="chips" role="group" aria-label="Preferences">
            {options.map((o) => (
              <ToggleChip key={o.id} selected={picked.has(o.id)} onClick={() => toggle(o.id)}>{o.label}</ToggleChip>
            ))}
          </div>
          <FormField label="Allergies or anything else" hint="Serious allergy? Tell a captain too.">
            {(field) => <input {...field} maxLength={280} value={dietaryNote} onChange={(e) => setDietaryNote(e.target.value)} />}
          </FormField>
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
                  onClick={() => { setGenres(on ? genres.filter((x) => x.toLowerCase() !== g.toLowerCase()) : [...genres, g]); }}>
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
        <Button type="submit" busy={busy} disabled={!changed} className={saved ? 'sailing-profile-saved' : undefined}>
          {busy ? 'Saving…' : saved ? 'Saved ✓' : 'Save changes'}
        </Button>
        {saved && <p className="small" role="status">Profile saved.</p>}
        {error && <ErrorNote error={error} onClose={() => setError(null)} />}
      </form>
      <Button variant="secondary" onClick={() => supabase.auth.signOut()}>Sign out</Button>
    </div>
  );
}
