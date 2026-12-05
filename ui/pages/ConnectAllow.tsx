/**
 * The consent page Claude opens while connecting: which app is asking, what it may and may never
 * do, and Allow / Don't allow. The app name comes from the app itself, so it is shown as written
 * (escaped) and marked "not verified". Signing in first is handled by the router, which keeps the
 * request id through the sign-in page.
 */
import { useState } from 'preact/hooks';
import type { OAuthConsentView, Role } from '../../src/api/contract.js';
import { Badge, Banner, Button, Card, Checkbox, EmptyState, Icon, Skeleton } from '../components/index.js';
import { api, errorMessage } from '../lib/api.js';
import { useApi } from '../lib/hooks.js';
import { useQueryParam } from '../lib/router.js';
import { useSession } from '../lib/session.js';
import './connect/connect.css';

const NEVER = ['Approve a weekly email', 'Switch sending back on', 'Change your settings or your team'];

function roleNote(role: Role | undefined, name: string): string {
  if (role === 'viewer') return `${name}, you are a viewer, so Claude can only read. It cannot write, send or change anything.`;
  if (role === 'approver') return `Claude will act as you, ${name}, with what an approver may do.`;
  return `Claude will act as you, ${name}.`;
}

function ConsentCard(props: { view: OAuthConsentView; role: Role | undefined; requestId: string }) {
  const { view } = props;
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // An app that does not go back to Claude may be someone else's: one more tick before Allow.
  const trusted = claudeHost(view.redirectHost);
  const [vouched, setVouched] = useState(false);

  const decide = async (allow: boolean) => {
    setBusy(allow ? 'allow' : 'deny');
    setProblem(null);
    try {
      const { redirectTo } = await api('POST /api/oauth/requests/:id/decision', { params: { id: props.requestId }, body: { allow } });
      setLeaving(true);
      window.location.assign(redirectTo);
    } catch (err) {
      setProblem(errorMessage(err));
      setBusy(null);
    }
  };

  if (leaving) {
    return (
      <Card>
        <div class="consent-head" role="status">
          <Icon name="check" size="lg" />
          <p>Taking you back to {view.redirectHost}…</p>
        </div>
      </Card>
    );
  }

  return (
    <Card>
      <div class="consent">
        <div class="consent-head">
          <span class="consent-logo" aria-hidden="true">
            <Icon name="claude" size="lg" />
          </span>
          <h1 id="page-title" tabIndex={-1}>
            Allow {view.clientName} to use your outreach app?
          </h1>
          {trusted ? (
            <Badge label="The name is chosen by the app; the address it goes back to is checked">Goes back to {view.redirectHost}</Badge>
          ) : (
            <Banner tone="problem" inline>
              This app goes back to <strong>{view.redirectHost}</strong>, which is not Claude. Allow it only if you set it up
              yourself.
            </Banner>
          )}
          <p>{roleNote(props.role, view.userName)}</p>
        </div>

        {problem && (
          <Banner tone="problem" inline role="alert">
            {problem}
          </Banner>
        )}

        <div>
          <h2 class="consent-section-title">It may</h2>
          <ul class="consent-list can">
            {view.abilities.map((ability) => (
              <li key={ability}>
                <Icon name="check" size="sm" />
                <span>{ability}</span>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <h2 class="consent-section-title">It can never</h2>
          <ul class="consent-list never">
            {NEVER.map((item) => (
              <li key={item}>
                <Icon name="ban" size="sm" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </div>

        {!trusted && <Checkbox checked={vouched} onChecked={setVouched} label={`I set up the app at ${view.redirectHost} myself`} />}

        <div class="consent-actions">
          <Button variant="secondary" size="lg" loading={busy === 'deny'} disabled={busy !== null} onClick={() => void decide(false)}>
            Don't allow
          </Button>
          <Button variant="primary" size="lg" loading={busy === 'allow'} disabled={busy !== null || (!trusted && !vouched)} onClick={() => void decide(true)}>
            Allow
          </Button>
        </div>
        <p class="consent-foot">
          After you choose, you go back to <strong>{view.redirectHost}</strong>.{' '}
          {props.role === 'owner'
            ? 'You can remove this connection at any time in Settings, Connected apps.'
            : 'The owner can remove this connection at any time in Settings, Connected apps.'}
        </p>
      </div>
    </Card>
  );
}

export default function Page(_props: { params: Record<string, string> }) {
  const requestId = useQueryParam('request');
  const { info } = useSession();
  const { data, error, loading } = useApi(requestId ? 'GET /api/oauth/requests/:id' : null, { params: { id: requestId ?? '' } });

  if (!requestId || (error && !data)) {
    return (
      <Card>
        <EmptyState icon="clock" title={requestId ? 'This request has expired' : 'This link is not complete'}>
          {error && error.code !== 'gone' && error.code !== 'not_found' ? error.message : 'Go back to Claude and press Connect again. Requests last ten minutes.'}
        </EmptyState>
      </Card>
    );
  }
  if (loading || !data) {
    return (
      <Card>
        <div aria-busy="true">
          <Skeleton lines={6} />
        </div>
      </Card>
    );
  }
  return <ConsentCard view={data} role={info?.user?.role} requestId={requestId} />;
}

/** Claude's own addresses (and this computer, for Claude Code): anything else gets a warning. */
function claudeHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === 'claude.ai' || h === 'claude.com' || h.endsWith('.claude.ai') || h.endsWith('.claude.com') || h === 'localhost' || h === '127.0.0.1' || h === '[::1]';
}
