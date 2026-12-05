import { useState } from 'react';
import { appUrl, supabase } from '../lib/supabase';
import { useSession } from '../lib/session';
import { Button, FormField } from '../ui/controls';

const codePattern = '[0-9]{6}|[0-9]{8}';
const validCode = new RegExp(`^(?:${codePattern})$`);

/**
 * #30: change the sign-in email without losing the account. Supabase sends a code to the new
 * address (and, with secure email change on, one to the current address too). The change takes
 * effect only when every code is confirmed; a database trigger then updates the profile.
 */
export function ChangeEmail() {
  const { profile, reloadProfile } = useSession();
  const current = profile?.email ?? '';
  const [open, setOpen] = useState(false);
  const [next, setNext] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [newCode, setNewCode] = useState('');
  const [oldCode, setOldCode] = useState('');
  const [newDone, setNewDone] = useState(false);
  const [oldDone, setOldDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const reset = () => {
    setOpen(false); setNext(''); setSentTo(null); setNewCode(''); setOldCode('');
    setNewDone(false); setOldDone(false); setError(null);
  };

  const send = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const email = (sentTo ?? next).trim();
    if (!email) return;
    if (email.toLowerCase() === current.toLowerCase()) { setError('That’s already your email.'); return; }
    setBusy(true); setError(null); setDone(null);
    const { error: err } = await supabase.auth.updateUser({ email }, { emailRedirectTo: appUrl() });
    setBusy(false);
    if (err) { setError(err.message); return; }
    setSentTo(email); setNewDone(false); setOldDone(false); setNewCode(''); setOldCode('');
  };

  const confirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!sentTo) return;
    setBusy(true); setError(null);
    try {
      let newOk = newDone;
      let oldOk = oldDone;
      if (!newOk && validCode.test(newCode)) {
        const { error: err } = await supabase.auth.verifyOtp({ email: sentTo, token: newCode, type: 'email_change' });
        if (err) throw new Error(`The code for ${sentTo} didn’t work: ${err.message}`);
        newOk = true; setNewDone(true);
      }
      if (!oldOk && validCode.test(oldCode)) {
        const { error: err } = await supabase.auth.verifyOtp({ email: current, token: oldCode, type: 'email_change' });
        if (err) throw new Error(`The code for ${current} didn’t work: ${err.message}`);
        oldOk = true; setOldDone(true);
      }
      // The change is complete once Supabase reports the new address on the account.
      await supabase.auth.refreshSession();
      const { data } = await supabase.auth.getUser();
      if (data.user?.email?.toLowerCase() === sentTo.toLowerCase()) {
        await reloadProfile();
        reset();
        setDone(`Your email is now ${sentTo}. Use it the next time you sign in.`);
      } else if (newOk && !oldOk) {
        setError(`Now enter the code we sent to ${current}.`);
      } else if (oldOk && !newOk) {
        setError(`Now enter the code we sent to ${sentTo}.`);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card stack-s change-email">
      <h2>Sign-in email</h2>
      {!open ? (
        <div className="row between wrap gap-s">
          <span><strong>{current}</strong><br /><span className="muted small">Your account, seats and history stay the same if you change it.</span></span>
          <Button variant="secondary" onClick={() => { setOpen(true); setDone(null); }}>Change email</Button>
        </div>
      ) : !sentTo ? (
        <form className="stack-s" onSubmit={send}>
          <FormField label="New email" hint="We’ll send a code to confirm it.">
            {(field) => <input {...field} type="email" required autoComplete="email" value={next}
              onChange={(e) => setNext(e.target.value)} placeholder="you@example.com" />}
          </FormField>
          <div className="row gap-s wrap">
            <Button type="submit" busy={busy} disabled={!next.trim()}>Send codes</Button>
            <Button variant="ghost" disabled={busy} onClick={reset}>Cancel</Button>
          </div>
        </form>
      ) : (
        <form className="stack-s" onSubmit={confirm}>
          <p className="m0" role="status">
            We sent a code to <strong>{sentTo}</strong>. If your current address <strong>{current}</strong> gets one too, enter both.
            Nothing changes until it’s confirmed.
          </p>
          <FormField label={`Code sent to ${sentTo}`}>
            {(field) => <input {...field} inputMode="numeric" autoComplete="one-time-code" value={newDone ? '✓ Confirmed' : newCode}
              disabled={newDone} onChange={(e) => setNewCode(e.target.value.trim())} pattern={newDone ? undefined : codePattern} maxLength={12} />}
          </FormField>
          <FormField label={`Code sent to ${current}`} hint="Only if you got one.">
            {(field) => <input {...field} inputMode="numeric" value={oldDone ? '✓ Confirmed' : oldCode}
              disabled={oldDone} onChange={(e) => setOldCode(e.target.value.trim())} pattern={oldDone ? undefined : codePattern} maxLength={12} />}
          </FormField>
          <div className="row gap-s wrap">
            <Button type="submit" busy={busy}
              disabled={!(validCode.test(newCode) && !newDone) && !(validCode.test(oldCode) && !oldDone)}>Confirm</Button>
            <Button variant="ghost" disabled={busy} onClick={() => void send()}>Send new codes</Button>
            <Button variant="ghost" disabled={busy} onClick={reset}>Cancel</Button>
          </div>
        </form>
      )}
      {done && <p className="small m0" role="status">{done}</p>}
      {error && <p className="error-text small m0" role="alert">{error}</p>}
    </section>
  );
}
