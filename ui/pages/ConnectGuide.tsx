/**
 * The Connect to Claude guide, open without signing in: the address to paste, the three steps with
 * drawings, and a closed section for whoever looks after the website when the app is not online yet.
 */
import { Card, CopyField } from '../components/index.js';
import { useSession } from '../lib/session.js';
import { ConnectSteps } from './connect/steps.js';
import './connect/connect.css';

function isLocal(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '::1' || hostname === '[::1]' || hostname.startsWith('127.');
}

export default function ConnectGuide(_props: { params: Record<string, string> }) {
  const { info } = useSession();
  const company = info?.brand.companyName;
  const local = isLocal(window.location.hostname);
  const address = `${window.location.origin}/mcp`;
  return (
    <div class="stack-lg connect-page connect-guide">
      <div class="focus-brand" style={{ marginTop: 'calc(-1 * var(--s3))' }}>
        <h1>Connect Claude{company ? ` to ${company}` : ''}</h1>
        <p class="muted">Then ask Claude about the weekly emails, replies and contacts, from a phone or a computer. It takes about a minute.</p>
      </div>
      <Card>
        <div class="connect-hero">
          <h2 class="section-title">The address to paste into Claude</h2>
          {local ? (
            <p class="muted">This app is only on this computer for now. Once it has its own web address, the address to paste is that web address with /mcp at the end, for example https://outreach.yourcompany.in/mcp.</p>
          ) : (
            <CopyField value={address} label="Connector address" />
          )}
          <p class="subtle">Nothing works until someone on the team signs in and presses Allow, so the address is safe to share.</p>
        </div>
      </Card>
      <ConnectSteps />
      <details class="advanced connect-tech">
        <summary>For whoever looks after the website</summary>
        <ol class="connect-tech-steps">
          <li>Give the app its own https web address, such as outreach.yourcompany.in, on any server that runs Node.js 22 or Docker.</li>
          <li>Set PUBLIC_BASE_URL to that address and restart the app. Claude signs in through it.</li>
          <li>Open the address, sign in, and copy the connector address from Connect to Claude. It ends in /mcp.</li>
        </ol>
      </details>
      <p class="focus-foot">
        <a href="/connect">Back to the app</a>
      </p>
    </div>
  );
}
