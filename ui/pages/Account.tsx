/** The signed-in person's own page: who they are, their password, the theme, and signing out. */
import { useState } from 'preact/hooks';
import type { Role } from '../../src/api/contract.js';
import { Avatar, Banner, Button, Card, Chip, PageHeader, SegmentedControl, TextField, useToast } from '../components/index.js';
import { api, ApiError, errorMessage } from '../lib/api.js';
import { navigate } from '../lib/router.js';
import { useSession } from '../lib/session.js';
import { getThemeChoice, setThemeChoice, type ThemeChoice } from '../lib/theme.js';
import { MIN_PASSWORD_LENGTH } from '../../src/auth/password-rules.js';

const ROLE_TEXT: Record<Role, { name: string; can: string }> = {
  owner: { name: 'Owner', can: 'You can change everything, including settings and the team.' },
  approver: { name: 'Approver', can: 'You can approve weekly emails, answer replies and manage contacts and features.' },
  viewer: { name: 'Viewer', can: 'You can see everything but not change it.' },
};

export default function Account(_props: { params: Record<string, string> }) {
  const { info, setSession } = useSession();
  const toast = useToast();
  const [theme, setTheme] = useState<ThemeChoice>(getThemeChoice());
  const user = info?.user;
  if (!user) return null;

  const signOut = async () => {
    try {
      setSession(await api('POST /api/auth/logout'));
    } finally {
      navigate('/login', { replace: true });
    }
  };

  return (
    <>
      <PageHeader title="Account" description="Your details, password and how the app looks on this device." />
      <div class="stack-lg">
        <Card title="You">
          <div class="row" style={{ gap: 'var(--s4)' }}>
            <Avatar name={user.name} size="lg" />
            <div class="grow stack-sm" style={{ gap: '2px' }}>
              <strong>{user.name}</strong>
              <span class="muted">{user.email}</span>
            </div>
            <Chip tone="info">{ROLE_TEXT[user.role].name}</Chip>
          </div>
          <p class="muted" style={{ marginTop: 'var(--s4)' }}>
            {ROLE_TEXT[user.role].can} {user.role !== 'owner' && 'To change your name or role, ask the owner.'}
          </p>
        </Card>

        <Card title="Appearance">
          <div class="stack-sm">
            <span class="field-label" id="theme-label">
              Theme
            </span>
            <SegmentedControl
              label="Theme"
              value={theme}
              onValue={(value) => {
                setTheme(value);
                setThemeChoice(value);
              }}
              options={[
                { value: 'system', label: 'System', icon: 'monitor' },
                { value: 'light', label: 'Light', icon: 'sun' },
                { value: 'dark', label: 'Dark', icon: 'moon' },
              ]}
            />
            <span class="field-help">System follows your phone or computer. This is saved on this device only.</span>
          </div>
        </Card>

        <PasswordCard onChanged={() => toast.good('Password changed. Other devices have been signed out.')} />

        <Card title="Sign out">
          <div class="row-between">
            <p class="muted">Sign out of this device. You can sign in again any time.</p>
            <Button icon="log-out" onClick={() => void signOut()}>
              Sign out
            </Button>
          </div>
        </Card>
      </div>
    </>
  );
}

function PasswordCard(props: { onChanged: () => void }) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});

  const submit = async (event: Event) => {
    event.preventDefault();
    const problems: Record<string, string> = {};
    if (!current) problems.currentPassword = 'Please enter your current password.';
    if (next.length < MIN_PASSWORD_LENGTH) problems.newPassword = `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
    if (again !== next) problems.again = 'The two new passwords are not the same.';
    setFields(problems);
    if (Object.keys(problems).length > 0) return;
    setBusy(true);
    setError(null);
    try {
      await api('POST /api/auth/password', { body: { currentPassword: current, newPassword: next } });
      setCurrent('');
      setNext('');
      setAgain('');
      props.onChanged();
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError) setFields(err.fields);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Password">
      <form class="stack" onSubmit={(e) => void submit(e)} noValidate style={{ maxWidth: '420px' }}>
        {error && (
          <Banner tone="problem" inline>
            {error}
          </Banner>
        )}
        <TextField label="Current password" type="password" autoComplete="current-password" value={current} onValue={setCurrent} error={fields.currentPassword} />
        <TextField label="New password" type="password" autoComplete="new-password" help={`At least ${MIN_PASSWORD_LENGTH} characters.`} value={next} onValue={setNext} error={fields.newPassword} />
        <TextField label="New password again" type="password" autoComplete="new-password" value={again} onValue={setAgain} error={fields.again} />
        <div>
          <Button type="submit" variant="primary" loading={busy}>
            Change password
          </Button>
        </div>
      </form>
    </Card>
  );
}
