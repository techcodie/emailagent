/**
 * Connect to Claude: the address to paste, three steps with drawings, whether Claude has connected
 * (checked every 15 seconds, so the line changes soon after the person presses Allow), example
 * requests, and the line for Claude Code.
 */
import type { ConnectView } from '../../src/api/contract.js';
import { Banner, Button, Card, CopyField, EmptyState, Icon, PageHeader, Skeleton } from '../components/index.js';
import { formatRelative } from '../lib/format.js';
import { useApi, usePoll } from '../lib/hooks.js';
import { useCan } from '../lib/session.js';
import { ConnectSteps, GUIDE_PATH, SendStepsButton } from './connect/steps.js';
import './connect/connect.css';

function StatusLine(props: { view: ConnectView }) {
  const { lastConnectedAt, lastClientName, apps } = props.view;
  const on = apps.length > 0 && lastConnectedAt !== null;
  return (
    <p class="connect-status" role="status">
      <span class={`connect-status-dot ${on ? 'is-on' : ''}`} aria-hidden="true" />
      {on && lastConnectedAt ? (
        <span>
          <strong>{lastClientName ?? 'Claude'}</strong> last connected {formatRelative(lastConnectedAt)}
        </span>
      ) : lastConnectedAt ? (
        // Connected before, then removed: say so, so nobody wonders where it went.
        <span>Not connected now. The last connection was removed or signed out.</span>
      ) : (
        <span>Not connected yet</span>
      )}
    </p>
  );
}

function AppsCard(props: { view: ConnectView; canManage: boolean }) {
  const { apps } = props.view;
  return (
    <Card
      title="Connected apps"
      actions={
        props.canManage && apps.length > 0 ? (
          <Button size="sm" variant="quiet" href="/settings/connected-apps">
            Manage
          </Button>
        ) : undefined
      }
    >
      {apps.length === 0 ? (
        <p class="muted">None yet. After you press Allow in step 3, Claude shows here.</p>
      ) : (
        <ul class="stack-sm" aria-label="Connected apps">
          {apps.map((app) => (
            <li key={app.id} class="row-between">
              <span>
                <strong>{app.clientName}</strong>
                <span class="muted"> · allowed by {app.userName}</span>
              </span>
              <span class="subtle">{app.lastUsedAt ? `Used ${formatRelative(app.lastUsedAt)}` : 'Not used yet'}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function Page(_props: { params: Record<string, string> }) {
  const { data, error, reload } = useApi('GET /api/connect');
  const isOwner = useCan('owner');
  usePoll(() => reload(), 15_000);

  if (error && !data) {
    return (
      <>
        <PageHeader title="Connect to Claude" />
        <EmptyState icon="alert" title="This page could not load" actions={<Button onClick={() => void reload()}>Try again</Button>}>
          {error.message}
        </EmptyState>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Connect to Claude"
        description="Ask Claude about your weekly emails, replies and contacts, from your phone or computer. Set it up once; it takes about a minute."
      />
      {!data ? (
        <div class="stack-lg" aria-busy="true">
          <Skeleton block />
          <Skeleton block />
        </div>
      ) : (
        <div class="stack-lg connect-page">
          {data.reachable === 'local_only' && (
            <Banner
              tone="attention"
              inline
              icon="globe"
              actions={
                <>
                  <Button size="sm" variant="quiet" href={GUIDE_PATH}>
                    Open the guide
                  </Button>
                  <SendStepsButton />
                </>
              }
            >
              Claude can reach this app only when it is on the internet with its own web address, for example
              outreach.yourcompany.in. Send the guide to whoever looks after your website: it has the steps for them too.
            </Banner>
          )}

          <Card>
            <div class="connect-hero">
              <h2 class="visually-hidden">Your connector address</h2>
              <StatusLine view={data} />
              <CopyField value={data.mcpUrl} label="Connector address" />
              <p class="subtle">The address is safe to paste into Claude: nothing works until someone on your team signs in and presses Allow.</p>
              <div class="connect-guide-links">
                <a href={GUIDE_PATH}>
                  <Icon name="link" size="sm" /> Step-by-step guide
                </a>
                <SendStepsButton quiet />
              </div>
            </div>
          </Card>

          <section aria-labelledby="connect-steps-title">
            <h2 id="connect-steps-title" class="visually-hidden">
              Three steps
            </h2>
            <ConnectSteps />
            <p class="connect-tip">
              <Icon name="info" size="sm" />
              <span>
                In a chat, press <strong>+</strong> at the bottom left, choose <strong>Connectors</strong> and switch on Outreach. On a Team or
                Enterprise plan, an owner adds it once in Organization settings → Connectors; then everyone presses Connect.
              </span>
            </p>
          </section>

          <div class="grid-2 connect-grid">
            <Card title="Things to ask">
              <div class="stack">
                <ul class="connect-examples">
                  {data.examples.map((example) => (
                    <li key={example}>{example}</li>
                  ))}
                </ul>
                <p class="connect-never">
                  <Icon name="shield" />
                  <span>
                    Claude never approves a weekly email, switches sending back on or changes your settings, and it sends a reply only
                    when you tell it to. Those stay with you, here.
                  </span>
                </p>
              </div>
            </Card>
            <AppsCard view={data} canManage={isOwner} />
          </div>

          <Card title="Using Claude Code?">
            <div class="stack-sm">
              <p class="muted">Run this once in a terminal. Then type /mcp in Claude Code and choose “outreach” to sign in.</p>
              <CopyField value={data.claudeCodeCommand} label="Claude Code command" />
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
