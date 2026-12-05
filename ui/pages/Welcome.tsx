/** Accepting an invite: the person sees who invited them and chooses a password. */
import { useState } from 'preact/hooks';
import { Banner, Button, Card, EmptyState, Skeleton, TextField } from '../components/index.js';
import { api, ApiError, errorMessage } from '../lib/api.js';
import { formatDate } from '../lib/format.js';
import { useApi } from '../lib/hooks.js';
import { navigate } from '../lib/router.js';
import { useSession } from '../lib/session.js';
import { MIN_PASSWORD_LENGTH } from '../../src/auth/password-rules.js';

const ROLE_WORDS = { owner: 'an owner', approver: 'an approver', viewer: 'a viewer' } as const;

export default function Welcome({ params }: { params: Record<string, string> }) {
  const token = params.token ?? '';
  const { setSession } = useSession();
  const invite = useApi('GET /api/auth/invite/:token', { params: { token } });
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  if (invite.loading && !invite.data) return <Card><Skeleton lines={4} /></Card>;
  if (invite.error || !invite.data) {
    const gone = invite.error?.code === 'gone' || invite.error?.code === 'not_found';
    return (
      <Card>
        <EmptyState icon="link" title={gone ? 'This invite link no longer works' : 'The invite could not be opened'} actions={<Button href="/login">Go to sign in</Button>}>
          {gone ? 'Invite links last 7 days and work once. Ask the person who invited you to send a new one.' : invite.error?.message}
        </EmptyState>
      </Card>
    );
  }
  const info = invite.data;

  const submit = async (event: Event) => {
    event.preventDefault();
    const problems: Record<string, string> = {};
    if (password.length < MIN_PASSWORD_LENGTH) problems.password = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
    else if (password.toLowerCase() === info.email.toLowerCase()) problems.password = 'Please choose something other than your email address.';
    if (again !== password) problems.again = 'The two passwords are not the same.';
    setFields(problems);
    if (Object.keys(problems).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      setSession(await api('POST /api/auth/invite/accept', { body: { token, password } }));
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError) setFields(err.fields);
      setBusy(false);
    }
  };

  return (
    <>
      <div class="focus-brand" style={{ marginTop: 'calc(-1 * var(--s3))' }}>
        <h1>Welcome, {info.name.split(' ')[0]}</h1>
        <p class="muted">
          You have been invited to {info.companyName}'s outreach app as {ROLE_WORDS[info.role]}. Choose a password to start.
        </p>
      </div>
      <Card>
        <form class="stack" onSubmit={(e) => void submit(e)} noValidate>
          {error && (
            <Banner tone="problem" inline>
              {error}
            </Banner>
          )}
          <TextField label="Email" type="email" value={info.email} onValue={() => undefined} readOnly autoComplete="username" />
          <TextField label="Choose a password" type="password" autoComplete="new-password" help={`At least ${MIN_PASSWORD_LENGTH} characters. A short sentence is easy to remember.`} value={password} onValue={setPassword} error={fields.password} autoFocus />
          <TextField label="Type it again" type="password" autoComplete="new-password" value={again} onValue={setAgain} error={fields.again} />
          <Button type="submit" variant="primary" size="lg" block loading={busy}>
            Start using the app
          </Button>
          <p class="subtle">This link works until {formatDate(info.expiresAt)}.</p>
        </form>
      </Card>
    </>
  );
}
