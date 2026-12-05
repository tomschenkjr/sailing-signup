import { useState } from 'react';
import { appUrl, googleSignInAvailable, supabase } from '../lib/supabase';
import { Button, FormField } from '../ui/controls';
import '../styles/other.css';

const signInCodePattern = '[0-9]{6}|[0-9]{8}';
const validSignInCode = new RegExp(`^(?:${signInCodePattern})$`);

export default function Login() {
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const codeIsValid = validSignInCode.test(code);

  const sendCode = async (e: React.FormEvent) => {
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
    if (!codeIsValid) return;
    setBusy(true); setError(null);
    const { error } = await supabase.auth.verifyOtp({ email: email.trim(), token: code, type: 'email' });
    setBusy(false);
    if (error) setError(error.message);
  };

  const google = async () => {
    setBusy(true);
    setError(null);
    try {
      if (!await googleSignInAvailable()) {
        setError('Google sign-in is unavailable. Sign in with an emailed code.');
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
          <form onSubmit={sendCode} className="stack">
            <FormField label="Email">
              {(props) => <input {...props} type="email" required autoComplete="email" value={email}
                onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />}
            </FormField>
            <Button type="submit" busy={busy}>Email me a code</Button>
          </form>
        ) : (
          <form onSubmit={verify} className="stack">
            <p role="status">We sent a sign-in code to <strong>{email}</strong>. You can read the email on another device and enter the code here.</p>
            <FormField label="Sign-in code">
              {(props) => <input {...props} inputMode="numeric" autoComplete="one-time-code" value={code}
                onChange={(e) => setCode(e.target.value)} pattern={signInCodePattern} maxLength={8} required />}
            </FormField>
            <Button type="submit" busy={busy} disabled={!codeIsValid}>Sign in</Button>
            <Button variant="ghost" disabled={busy} onClick={() => {
              setSent(false);
              setCode('');
              setError(null);
            }}>Use a different email</Button>
          </form>
        )}

        <div className="divider"><span>or</span></div>
        <Button variant="secondary" className="wide" disabled={busy} onClick={google}>Continue with Google</Button>
        {error && <p className="error-text" role="alert">{error}</p>}
      </div>
    </main>
  );
}
