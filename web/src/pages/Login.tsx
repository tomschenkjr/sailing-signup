import { useState } from 'react';
import { appUrl, googleSignInAvailable, supabase } from '../lib/supabase';
import { Button, FormField } from '../ui/controls';
import '../styles/other.css';

export default function Login() {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [showCode, setShowCode] = useState(false);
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

  const google = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!await googleSignInAvailable()) {
        setError('Google sign-in is unavailable. Use the email sign-in link instead.');
        return;
      }

      const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: appUrl() } });
      if (error) throw error;
    } catch {
      setError('Could not start Google sign-in. Try again or sign in by email.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="center">
      <div className="card login auth-card">
        <header>
          <h1>Sailing Signup</h1>
          <p className="muted">Sign in to see upcoming sails and save your spot.</p>
        </header>

        {!sent ? (
          <form onSubmit={sendLink} className="stack">
            <FormField label="Email">
              {(props) => <input {...props} type="email" required autoComplete="email" value={email}
                onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />}
            </FormField>
            <Button type="submit" busy={busy}>Email me a sign-in link</Button>
          </form>
        ) : (
          <div className="stack">
            <p role="status">Check <strong>{email}</strong> for an email from Sailing Signup. Open its link to continue.</p>
            {showCode ? (
              <form onSubmit={verify} className="stack-s" id="sign-in-code">
                <FormField label="Code" hint="Enter the code if your email includes one.">
                  {(props) => <input {...props} inputMode="numeric" autoComplete="one-time-code" value={code}
                    onChange={(e) => setCode(e.target.value)} placeholder="6-digit code" />}
                </FormField>
                <Button type="submit" busy={busy} disabled={code.trim().length < 6}>Sign in</Button>
              </form>
            ) : (
              <Button variant="ghost" disabled={busy} onClick={() => setShowCode(true)}>My email includes a code</Button>
            )}
            <Button variant="ghost" disabled={busy} onClick={() => {
              setSent(false);
              setShowCode(false);
              setCode('');
              setError(null);
            }}>Use a different email</Button>
          </div>
        )}

        <div className="divider"><span>or</span></div>
        <Button variant="secondary" className="wide" disabled={busy} onClick={google}>Continue with Google</Button>
        {error && <p className="error-text" role="alert">{error}</p>}
      </div>
    </main>
  );
}
