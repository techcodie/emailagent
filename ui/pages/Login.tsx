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
        </form>
      </Card>
      <p class="focus-foot">
        Forgot your password? Ask the owner of this app for a new invite link. If you are the owner, the person who set
        up your server can give you a new password (the steps are in the server guide).
      </p>
    </>
  );
}
