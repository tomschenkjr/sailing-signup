import { useState } from 'react';
import { appUrl, supabase } from '../lib/supabase';

export default function Login() {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const sendLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: appUrl(), shouldCreateUser: true },
    });
    setBusy(false);
    if (error) setError(error.message); else setSent(true);
  };

  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    const { error } = await supabase.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'email' });
    setBusy(false);
    if (error) setError(error.message);
  };

  const google = () =>
    supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: appUrl() } });

  return (
    <main className="center">
      <div className="card login">
        <h1>⛵ Sailing Signup</h1>
        <p className="muted">Sign in to see upcoming sails and save your spot.</p>

        {!sent ? (
          <form onSubmit={sendLink} className="stack">
            <label>Email<input type="email" required autoComplete="email" value={email}
              onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" /></label>
            <button className="primary" disabled={busy}>Email me a sign-in link</button>
          </form>
        ) : (
          <form onSubmit={verify} className="stack">
            <p>Check <strong>{email}</strong>. Tap the link in the email, or enter the code here
              (handy if the email opened on another device).</p>
            <label>Code<input inputMode="numeric" autoComplete="one-time-code" value={code}
              onChange={(e) => setCode(e.target.value)} placeholder="6-digit code" /></label>
            <button className="primary" disabled={busy || code.trim().length < 6}>Sign in</button>
            <button type="button" className="link" onClick={() => setSent(false)}>Use a different email</button>
          </form>
        )}

        <div className="divider"><span>or</span></div>
        <button className="secondary wide" onClick={google}>Continue with Google</button>
        {error && <p className="error-text">{error}</p>}
      </div>
    </main>
  );
}
