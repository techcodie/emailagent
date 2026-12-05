/** Sign in with email and password. After signing in the person goes back to where they were heading. */
import { useState } from 'preact/hooks';
import { Banner, Button, Card, TextField } from '../components/index.js';
import { api, ApiError, errorMessage } from '../lib/api.js';
import { navigate, safeNextPath, useQueryParam } from '../lib/router.js';
import { useSession } from '../lib/session.js';

export default function Login(_props: { params: Record<string, string> }) {
  const { info, setSession } = useSession();
  const next = safeNextPath(useQueryParam('next'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [forgot, setForgot] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  const submit = async (event: Event) => {
    event.preventDefault();
    const missing: Record<string, string> = {};
    if (!email.trim()) missing.email = 'Please enter your email address.';
    if (!password) missing.password = 'Please enter your password.';
    setFields(missing);
    if (Object.keys(missing).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      const session = await api('POST /api/auth/login', { body: { email: email.trim(), password } });
      setSession(session);
      navigate(next, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'rate_limited' ? 'Too many tries. Please wait 15 minutes and try again.' : errorMessage(err));
      if (err instanceof ApiError) setFields(err.fields);
      setBusy(false);
    }
  };

  const requestReset = async (event: Event) => {
    event.preventDefault();
    if (!email.trim()) {
      setFields({ email: 'Please enter your email address.' });
      return;
    }
    setFields({});
    setBusy(true);
    setError(null);
    try {
      await api('POST /api/auth/reset-request', { body: { email: email.trim() } });
      setResetSent(true);
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'rate_limited' ? 'Too many tries. Please wait 15 minutes and try again.' : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const showForgot = (on: boolean) => {
    setForgot(on);
    setResetSent(false);
    setError(null);
    setFields({});
  };

  if (forgot) {
    return (
      <>
        <div class="focus-brand" style={{ marginTop: 'calc(-1 * var(--s3))' }}>
          <h1>Forgot your password?</h1>
          <p class="muted">We email you a link to choose a new one. It works for one hour.</p>
        </div>
        <Card>
          {resetSent ? (
            <div class="stack">
              <Banner tone="good" inline icon="mail" role="status">
                If {email.trim()} has an account, a reset link is on its way. Open it on this phone or computer.
              </Banner>
              <p class="subtle">Nothing yet? Check the spam folder, or try again in a minute.</p>
              <Button variant="primary" size="lg" block onClick={() => showForgot(false)}>
                Back to sign in
              </Button>
            </div>
          ) : (
            <form class="stack" onSubmit={(e) => void requestReset(e)} noValidate>
              {error && (
                <Banner tone="problem" inline>
                  {error}
                </Banner>
              )}
              <TextField label="Email" type="email" autoComplete="username" inputMode="email" value={email} onValue={setEmail} error={fields.email} autoFocus required />
              <Button type="submit" variant="primary" size="lg" block loading={busy}>
                Email me a reset link
              </Button>
              <Button variant="quiet" block onClick={() => showForgot(false)}>
                Back to sign in
              </Button>
            </form>
          )}
        </Card>
        <p class="focus-foot">Team members can also ask the owner for a new invite link.</p>
      </>
    );
  }

  return (
    <>
      <div class="focus-brand" style={{ marginTop: 'calc(-1 * var(--s3))' }}>
        <h1>Sign in to {info?.brand.companyName ?? 'your outreach app'}</h1>
        <p class="muted">Your weekly emails, replies and contacts in one place.</p>
      </div>
      <Card>
        <form class="stack" onSubmit={(e) => void submit(e)} noValidate>
          {error && (
            <Banner tone="problem" inline>
              {error}
            </Banner>
          )}
          <TextField label="Email" type="email" autoComplete="username" inputMode="email" value={email} onValue={setEmail} error={fields.email} autoFocus required />
          <TextField label="Password" type="password" autoComplete="current-password" value={password} onValue={setPassword} error={fields.password} required />
          <Button type="submit" variant="primary" size="lg" block loading={busy}>
            Sign in
          </Button>
          <Button variant="quiet" block onClick={() => showForgot(true)}>
            Forgot your password?
          </Button>
        </form>
      </Card>
    </>
  );
}
