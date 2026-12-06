import { useEffect, useRef, useState } from 'react';
import { rpc, supabase } from '../lib/supabase';
import { navigate, useRoute } from '../lib/router';
import { useSession } from '../lib/session';
import { fmtRange } from '../lib/format';
import { faqHref } from '../lib/faq';
import { GENRES } from '../lib/genres';
import {
  clampStep, clearFood, EXPERIENCE_CHOICES, LAST_STEP, resetSetupSession, savedStep, saveStep, SEASICKNESS_CHOICES,
  SETUP_STEPS, skipSetup, toggleOption,
} from '../lib/setup';
import type { PreferenceOption, ProfileMusic, SailingExperience, Sail, Seasickness } from '../lib/types';
import { ChipInput, ErrorNote } from '../components';
import { Button, FormField, ToggleChip, ToggleSwitch } from '../ui/controls';
import { MusicConnections } from './MusicConnections';
import '../styles/setup.css';

const ALERTS = [
  ['new_sails', 'New sails', 'When captains post a date'],
  ['my_seat', 'My seat', 'Off the waitlist, invites, cancellations, time changes'],
  ['chat', 'Boat chat', 'Messages on sails I’m on'],
  ['announcements', 'Announcements', 'News from the captains to everyone'],
] as const;

/** One radio choice, styled as a card. */
function Choice({ name, value, checked, onChange, title, hint }: {
  name: string; value: string; checked: boolean; onChange: () => void; title: string; hint?: string;
}) {
  return (
    <label className={`setup-choice${checked ? ' on' : ''}`}>
      <input type="radio" name={name} value={value} checked={checked} onChange={onChange} />
      <span><strong>{title}</strong>{hint && <span className="muted small">{hint}</span>}</span>
    </label>
  );
}

/** #63: the guided profile setup for newly approved members, at `#/setup`. */
export default function Setup() {
  const { profile, isCaptain, reloadProfile } = useSession();
  const route = useRoute();
  // Coming back from Tidal lands on the music step even if the remembered step was lost.
  const [step, setStepState] = useState(() => (route[1] === 'music' ? 5 : savedStep()));
  const [name, setName] = useState(profile?.full_name ?? '');
  const [phone, setPhone] = useState(profile?.phone ?? '');
  const [experience, setExperience] = useState<SailingExperience | null>(profile?.sailing_experience ?? null);
  const [sailingNote, setSailingNote] = useState(profile?.sailing_note ?? '');
  const [dietaryNote, setDietaryNote] = useState(profile?.dietary_note ?? '');
  const [seasick, setSeasick] = useState<Seasickness | null>(profile?.seasickness ?? null);
  const [warn, setWarn] = useState(profile?.warn_bumpy ?? true);
  const [notify, setNotify] = useState({
    new_sails: profile?.notify_new_sails ?? true, my_seat: profile?.notify_my_seat ?? true,
    chat: profile?.notify_chat ?? true, announcements: profile?.notify_announcements ?? true,
  });
  const [options, setOptions] = useState<PreferenceOption[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [noRestrictions, setNoRestrictions] = useState(false);
  const [music, setMusic] = useState<ProfileMusic | null>(null);
  const [genres, setGenres] = useState<string[]>([]);
  const [artists, setArtists] = useState<string[]>([]);
  const [nextSail, setNextSail] = useState<Sail | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const userId = profile?.id;
  useEffect(() => {
    if (!userId) return;
    let active = true;
    void (async () => {
      const [opts, sel, m] = await Promise.all([
        supabase.from('preference_options').select('id, label, category').order('label'),
        supabase.from('profile_preferences').select('option_id').eq('user_id', userId),
        supabase.from('profile_music').select('*').eq('user_id', userId).maybeSingle(),
      ]);
      if (!active) return;
      const failure = opts.error ?? sel.error ?? m.error;
      if (failure) { setError(failure.message); return; }
      setOptions((opts.data ?? []) as PreferenceOption[]);
      setPicked(new Set((sel.data ?? []).map((r) => r.option_id as string)));
      const mm = m.data as ProfileMusic | null;
      setMusic(mm);
      setGenres(mm?.genres ?? []);
      setArtists(mm?.artists ?? []);
    })();
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    if (step !== LAST_STEP) return;
    void supabase.from('sail_summary').select('*').eq('status', 'scheduled').gte('starts_at', new Date().toISOString())
      .order('starts_at').limit(1).then(({ data }) => setNextSail(((data ?? [])[0] as Sail | undefined) ?? null));
  }, [step]);

  useEffect(() => { heading.current?.focus(); }, [step]);

  const setStep = (n: number) => { const s = clampStep(n); saveStep(s); setStepState(s); setError(null); };
  const food = options.filter((o) => o.category === 'food');
  const foodIds = food.map((o) => o.id);

  // update_my_profile writes the name and phone every time, so always send the current ones.
  const profileArgs = (extra: Record<string, unknown>) => ({ p_full_name: name, p_phone: phone, ...extra });

  const saves: Record<number, () => Promise<void>> = {
    1: async () => { await rpc('update_my_profile', profileArgs({})); },
    2: async () => {
      await rpc('update_my_profile', profileArgs({ p_sailing_experience: experience, p_sailing_note: sailingNote }));
    },
    3: async () => {
      await rpc('set_my_preferences', { p_option_ids: [...picked] });
      await rpc('update_my_profile', profileArgs({ p_dietary_note: dietaryNote }));
    },
    4: async () => { await rpc('update_my_profile', profileArgs({ p_seasickness: seasick, p_warn_bumpy: warn })); },
    5: async () => {
      if (genres.length === 0 && artists.length === 0 && !music) return;
      await rpc('set_my_music', {
        p_genres: genres, p_artists: artists, p_songs: music?.songs ?? [],
        p_service: music?.service ?? null, p_service_url: music?.service_url ?? null,
      });
    },
    6: async () => {
      await rpc('update_my_profile', profileArgs({
        p_notify_new_sails: notify.new_sails, p_notify_my_seat: notify.my_seat,
        p_notify_chat: notify.chat, p_notify_announcements: notify.announcements,
      }));
      await rpc('complete_profile_setup');
    },
  };

  const cont = async () => {
    if (busy) return;
    if (step === 1 && !name.trim()) { setError('Add your name so people know who you are.'); return; }
    setBusy(true); setError(null);
    try {
      await saves[step]?.();
      if (step >= 1) await reloadProfile();
      setStep(step + 1);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const skip = () => { skipSetup(); saveStep(step); navigate('/'); };
  const leave = () => resetSetupSession();

  const fromSetup = '?from=setup';

  const questions = (() => {
    switch (step) {
      case 1: return <>
        <h1 ref={heading} tabIndex={-1}>What should we call you?</h1>
        <p className="muted">Captains and other passengers see your name on the sail list.</p>
        <FormField label="Name (required)">
          {(f) => <input {...f} autoComplete="name" required value={name} onChange={(e) => setName(e.target.value)} />}
        </FormField>
        {isCaptain && <FormField label="Mobile" hint="Only captains see it, for day-of coordination.">
          {(f) => <input {...f} type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}
        </FormField>}
        <FormField label="Email" hint="Your sign-in address.">
          {(f) => <input {...f} value={profile?.email ?? ''} readOnly />}
        </FormField>
      </>;
      case 2: return <>
        <h1 ref={heading} tabIndex={-1}>Have you sailed before?</h1>
        <p className="muted">No experience needed. This just helps captains know who might like to help, and who’d like a quick tour.</p>
        <div role="radiogroup" aria-label="Have you sailed before?" className="stack-s">
          {EXPERIENCE_CHOICES.map((c) => (
            <Choice key={c.value} name="experience" value={c.value} checked={experience === c.value}
              onChange={() => setExperience(c.value)} title={c.title} hint={c.hint} />
          ))}
        </div>
        <FormField label="Anything else? (optional)">
          {(f) => <input {...f} maxLength={280} value={sailingNote} onChange={(e) => setSailingNote(e.target.value)} />}
        </FormField>
      </>;
      case 3: return <>
        <h1 ref={heading} tabIndex={-1}>Any food or drink needs?</h1>
        <p className="muted">Captains see these on each sail’s heads-up list, so the bring list and Boatmakase work for everyone.</p>
        <div className="chips" role="group" aria-label="Pick any that apply">
          {food.map((o) => (
            <ToggleChip key={o.id} selected={picked.has(o.id)}
              onClick={() => { setPicked(toggleOption(picked, o.id)); setNoRestrictions(false); }}>{o.label}</ToggleChip>
          ))}
          <ToggleChip selected={noRestrictions} onClick={() => { setPicked(clearFood(picked, foodIds)); setNoRestrictions(true); }}>
            No restrictions
          </ToggleChip>
        </div>
        <FormField label="Allergies or anything else (optional)">
          {(f) => <input {...f} maxLength={280} value={dietaryNote} onChange={(e) => setDietaryNote(e.target.value)} />}
        </FormField>
        <p className="setup-calm">Serious allergy? Tell a captain too. We’ll flag it, but please bring what you need.</p>
      </>;
      case 4: return <>
        <h1 ref={heading} tabIndex={-1}>How do you do on the water?</h1>
        <p className="muted">Lake Michigan can get choppy. Knowing ahead lets captains seat you well and warn you on bumpy days.</p>
        <div role="radiogroup" aria-label="Seasickness" className="stack-s">
          {SEASICKNESS_CHOICES.map((c) => (
            <Choice key={c.value} name="seasickness" value={c.value} checked={seasick === c.value}
              onChange={() => setSeasick(c.value)} title={c.title} hint={c.hint} />
          ))}
        </div>
        <ToggleSwitch checked={warn} onChange={(e) => setWarn(e.target.checked)}>
          <strong>Warn me on bumpy days</strong>
          <span className="muted small">A note in your reminder when waves are over 3 ft or wind over 15 kt</span>
        </ToggleSwitch>
        <a className="setup-link" href={`${faqHref('wear', 'seasickness')}${fromSetup}`}>Tips for avoiding seasickness (FAQ) →</a>
      </>;
      case 5: return <>
        <h1 ref={heading} tabIndex={-1}>What should we play?</h1>
        <p className="muted">Every sail gets a playlist made from the favourites of the people aboard.</p>
        {userId && <MusicConnections userId={userId} returnTo="setup" />}
        <p className="muted small m0">Or pick a few</p>
        <div className="chips" role="group" aria-label="Genres">
          {GENRES.map((g) => {
            const on = genres.some((x) => x.toLowerCase() === g.toLowerCase());
            return <ToggleChip key={g} selected={on}
              onClick={() => setGenres(on ? genres.filter((x) => x.toLowerCase() !== g.toLowerCase()) : [...genres, g])}>{g}</ToggleChip>;
          })}
        </div>
        <label>A few favourite artists (optional)
          <ChipInput chips={artists} onChange={setArtists} placeholder="e.g. Steely Dan, then Enter" />
        </label>
      </>;
      case 6: return <>
        <h1 ref={heading} tabIndex={-1}>How should we keep you posted?</h1>
        <p className="muted">Email alerts go to {profile?.email}.</p>
        <div className="stack-s">
          {ALERTS.map(([key, title, hint]) => (
            <ToggleSwitch key={key} checked={notify[key]} onChange={(e) => setNotify({ ...notify, [key]: e.target.checked })}>
              <strong>{title}</strong><span className="muted small">{hint}</span>
            </ToggleSwitch>
          ))}
        </div>
        <p className="setup-calm">Cancellations always reach you, whatever you choose here.</p>
      </>;
      default: return null;
    }
  })();

  if (!profile) return null;

  if (step === 0) {
    return (
      <main className="setup setup-start">
        <div className="setup-hero">
          <h1 ref={heading} tabIndex={-1}>You’re approved{profile.full_name ? `, ${profile.full_name.split(' ')[0]}` : ''}.</h1>
          <p>Before your first sail, tell the captains a little about yourself, so they can plan food, seating and the playlist.</p>
          <ol>{SETUP_STEPS.map((t) => <li key={t}>{t}</li>)}</ol>
          <p className="small">About 2 minutes. Only your name is required.</p>
          <Button onClick={() => setStep(1)}>Let’s go</Button>
          <Button variant="ghost" onClick={skip}>Skip for now: I’ll do it later</Button>
        </div>
      </main>
    );
  }

  if (step === LAST_STEP) {
    return (
      <main className="setup setup-start">
        <div className="setup-hero">
          <h1 ref={heading} tabIndex={-1}>Welcome aboard{profile.full_name ? `, ${profile.full_name.split(' ')[0]}` : ''}.</h1>
          <p>You’re all set. Here’s what happens next.</p>
          <ol>
            <li><strong>Pick a sail.</strong> Seats are first come, first served. Full sails have a waitlist.</li>
            <li><strong>Bring a guest or two.</strong> Add them when you sign up, up to the sail’s limit.</li>
            <li><strong>Check your email the morning of.</strong> Weather, where to meet and what to bring.</li>
          </ol>
          {nextSail && (
            <a className="setup-next" href={`#/sail/${nextSail.id}`} onClick={leave}>
              <span className="small">Next open sail</span>
              <strong>{fmtRange(nextSail.starts_at, nextSail.ends_at)}</strong>
              <span className="small">{nextSail.location ? `${nextSail.location} · ` : ''}{Math.max(0, nextSail.passenger_capacity - nextSail.confirmed_count)} seats open</span>
            </a>
          )}
          <Button onClick={() => { leave(); navigate('/'); }}>See upcoming sails</Button>
          <a className="setup-link" href={faqHref('wear')} onClick={leave}>Read the FAQ: what to wear, where to park</a>
        </div>
      </main>
    );
  }

  return (
    <main className="setup">
      <header className="setup-head">
        <Button variant="ghost" onClick={() => setStep(step - 1)}>‹ Back</Button>
        <strong>Set up your profile</strong>
        <Button variant="ghost" onClick={skip}>Skip</Button>
      </header>
      <div className="setup-body">
        <aside className="setup-steps" aria-label="Steps">
          <ol>{SETUP_STEPS.map((t, i) => (
            <li key={t} aria-current={i + 1 === step ? 'step' : undefined} className={i + 1 < step ? 'done' : undefined}>{t}</li>
          ))}</ol>
        </aside>
        <form className="setup-main stack" onSubmit={(e) => { e.preventDefault(); void cont(); }}>
          <div>
            <p className="small muted m0">Step {step} of 6 · {SETUP_STEPS[step - 1]}</p>
            <div className="setup-progress" role="progressbar" aria-label="Setup progress" aria-valuemin={1} aria-valuemax={6}
              aria-valuenow={step} aria-valuetext={`Step ${step} of 6`}>
              <span style={{ width: `${(step / 6) * 100}%` }} />
            </div>
          </div>
          {questions}
          <ErrorNote error={error} onClose={() => setError(null)} />
          <Button type="submit" busy={busy}>{step === 6 ? 'Finish' : 'Continue'}</Button>
          <p className="muted small m0 setup-foot">You can change all of this later on your Profile.</p>
        </form>
      </div>
    </main>
  );
}
