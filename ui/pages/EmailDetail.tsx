/**
 * One weekly email: approve it (approvers), see it as readers will on a computer and a phone, the
 * facts it uses with their quotes from the website, the checks, the waves, who gets it, and its
 * own timeline. Pause, resume (with a note) and cancel sit in the header for those allowed.
 */
import { useState } from 'preact/hooks';
import type { EmailDetail, WaveView } from '../../src/api/contract.js';
import {
  Banner,
  Button,
  Card,
  ConfirmDialog,
  Dot,
  EmptyState,
  IframePreview,
  PageHeader,
  SegmentedControl,
  Skeleton,
  Timeline,
  useToast,
  type Tone,
} from '../components/index.js';
import { api, errorMessage } from '../lib/api.js';
import { formatDate, formatDateTime } from '../lib/format.js';
import { useApi, useDocumentTitle } from '../lib/hooks.js';
import { useSession } from '../lib/session.js';
import { ApprovalPanel } from './emails/ApprovalPanel.js';
import './emails/emails.css';
import { RecipientsCard } from './emails/RecipientsCard.js';
import { StageChip } from './emails/stage.js';
import { Meter } from './home/HealthCard.js';
import './home/home.css';
import { NumberTiles } from './home/NumbersCard.js';

type Dialog = 'pause' | 'resume' | 'cancel' | null;

const CHECK_TONE: Record<string, Tone> = { block: 'problem', fix: 'attention', warn: 'attention', info: 'neutral' };

function Actions(props: { detail: EmailDetail; onDetail: (d: EmailDetail) => void }) {
  const { detail } = props;
  const toast = useToast();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [testing, setTesting] = useState(false);
  const id = detail.email.id;

  const testSend = async () => {
    setTesting(true);
    try {
      const result = await api('POST /api/emails/:id/test-send', { params: { id } });
      if (result.ok) toast.good(result.message);
      else toast.problem(result.hint ? `${result.message} ${result.hint}` : result.message);
    } catch (err) {
      toast.problem(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  const askApprovers = async () => {
    setTesting(true);
    try {
      const result = await api('POST /api/emails/:id/request-approval', { params: { id } });
      toast.good(result.sentTo === 1 ? 'Sent to 1 approver to look at.' : `Sent to ${result.sentTo} approvers to look at.`);
      props.onDetail(await api('GET /api/emails/:id', { params: { id } }));
    } catch (err) {
      toast.problem(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };

  return (
    <>
      {detail.can.requestApproval && (
        <Button variant="secondary" icon="mail" loading={testing} onClick={() => void askApprovers()}>
          Ask the approvers by email
        </Button>
      )}
      {detail.can.testSend && (
        <Button variant="secondary" icon="send" loading={testing} onClick={() => void testSend()}>
          Send a test to me
        </Button>
      )}
      {detail.can.pause && (
        <Button variant="secondary" icon="pause" onClick={() => setDialog('pause')}>
          Pause
        </Button>
      )}
      {detail.can.resume && (
        <Button variant="primary" icon="play" onClick={() => setDialog('resume')}>
          Resume
        </Button>
      )}
      {detail.can.cancel && (
        <Button variant="quiet" icon="x" onClick={() => setDialog('cancel')}>
          Cancel email
        </Button>
      )}
      {dialog === 'pause' && (
        <ConfirmDialog
          title="Pause this email?"
          message="Nothing more goes out for it until someone resumes it with a note."
          confirmLabel="Pause"
          tone="danger"
          note={{ label: 'Why are you pausing?', required: true }}
          onConfirm={async (reason) => {
            props.onDetail(await api('POST /api/emails/:id/pause', { params: { id }, body: { reason } }));
            toast.show('Paused. Nothing more goes out for now.');
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'resume' && (
        <ConfirmDialog
          title="Resume sending?"
          message={detail.pausedReason ? `It paused because: ${detail.pausedReason}` : 'It continues at the next send time.'}
          confirmLabel="Resume"
          note={{ label: 'Why is it safe to go on?', required: true, help: 'This note is kept in the audit log.' }}
          onConfirm={async (note) => {
            props.onDetail(await api('POST /api/emails/:id/resume', { params: { id }, body: { note } }));
            toast.good('Resumed. It continues at the next send time.');
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'cancel' && (
        <ConfirmDialog
          title="Cancel this email?"
          message="Nobody else gets it. People who already got it are not affected. This cannot be undone."
          confirmLabel="Cancel email"
          cancelLabel="Keep it"
          tone="danger"
          note={{ label: 'Why are you cancelling?', required: true }}
          onConfirm={async (note) => {
            props.onDetail(await api('POST /api/emails/:id/cancel', { params: { id }, body: { note } }));
            toast.show('Cancelled. Nothing more goes out for it.');
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

function StatusBanner(props: { detail: EmailDetail }) {
  const { detail } = props;
  const stage = detail.email.stage;
  if (stage === 'paused') return <Banner tone="problem" inline>Paused: {detail.pausedReason ?? 'stopped by a person'}. Nothing more goes out until it is resumed.</Banner>;
  if (stage === 'blocked') {
    const first = detail.checks.items.find((c) => c.level === 'block');
    return <Banner tone="attention" inline>The checks stopped this draft{first ? `: ${first.message}` : '.'} A new draft is written at the next weekly time.</Banner>;
  }
  if (stage === 'rejected') return <Banner tone="neutral" inline>Not approved{detail.approval.decisionNote ? `: ${detail.approval.decisionNote}` : '.'} Nothing was sent.</Banner>;
  if (stage === 'expired') return <Banner tone="neutral" inline>The time to approve ran out, so nothing was sent. Ask for a new draft when you are ready.</Banner>;
  if (stage === 'scheduled' && detail.email.sendAt) {
    return <Banner tone="good" inline>Approved{detail.approval.approvedBy ? ` by ${detail.approval.approvedBy.replace(/^app \((.+)\)$/, '$1')}` : ''}. It goes out {formatDateTime(detail.email.sendAt)}.</Banner>;
  }
  return null;
}

function PreviewCard(props: { detail: EmailDetail }) {
  const [mode, setMode] = useState<'look' | 'text'>('look');
  const { detail } = props;
  return (
    <Card
      title={
        <div class="row-between grow">
          <h2>The email</h2>
          <SegmentedControl label="Show the email as" value={mode} onValue={setMode} options={[{ value: 'look', label: 'As it looks' }, { value: 'text', label: 'Plain text' }]} />
        </div>
      }
    >
      <div class="stack">
        <div class="stack-sm">
          <strong>{detail.content.subject}</strong>
          <span class="muted">{detail.content.preheader}</span>
        </div>
        {mode === 'look' ? (
          <IframePreview title={detail.content.subject} src={(size) => (size === 'phone' ? detail.previewUrls.phone : detail.previewUrls.desktop)} />
        ) : (
          <pre class="plain-text">{detail.previewText}</pre>
        )}
        <span class="muted">Shown for a sample reader called Priya. Each person sees their own first name.</span>
      </div>
    </Card>
  );
}

function FactsCard(props: { detail: EmailDetail }) {
  const { facts } = props.detail;
  return (
    <Card title="Facts from your website">
      {facts.length === 0 ? (
        <p class="muted">This email does not use facts from the website.</p>
      ) : (
        <div class="facts">
          {facts.map((f) => (
            <div key={f.id} class="fact">
              <span class="fact-text">{f.fact}</span>
              <blockquote class="fact-quote">“{f.quote}”</blockquote>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function ChecksCard(props: { detail: EmailDetail }) {
  const { checks } = props.detail;
  const verdict = checks.verdict === 'pass' ? 'All checks passed' : checks.verdict === 'fix' ? 'Some things need fixing' : 'Stopped by the checks';
  return (
    <Card title="Checks">
      <div class="checks">
        <div class="check">
          <Dot tone={checks.verdict === 'pass' ? 'good' : checks.verdict === 'fix' ? 'attention' : 'problem'} />
          <span>
            <strong>{verdict}</strong> <span class="muted">· {formatDateTime(checks.checkedAt)}</span>
          </span>
        </div>
        {checks.items.map((c) => (
          <div key={`${c.code}-${c.message}`} class="check">
            <Dot tone={CHECK_TONE[c.level] ?? 'neutral'} />
            <span>{c.message}</span>
          </div>
        ))}
        {checks.aiSummary && (
          <div class="check">
            <Dot tone="info" />
            <span>
              <strong>Claude’s review:</strong> {checks.aiSummary}
            </span>
          </div>
        )}
      </div>
    </Card>
  );
}

const WAVE_STATE: Record<WaveView['state'], string> = { waiting: 'Waiting', sending: 'Sending', done: 'Sent', paused: 'Paused' };

function WavesCard(props: { waves: WaveView[] }) {
  if (props.waves.length === 0) return null;
  return (
    <Card title="Waves">
      <div class="waves">
        {props.waves.map((w) => (
          <div key={`${w.day}-${w.wave}-${w.state}`} class="wave">
            <div class="wave-head">
              <strong>
                {formatDate(`${w.day}T12:00:00Z`)} · wave {w.wave}
              </strong>
              <span>
                {WAVE_STATE[w.state]}: {w.sent} of {w.planned}
              </span>
            </div>
            <Meter value={w.sent} max={w.planned} state={w.state === 'paused' ? 'over' : 'brand'} label={`Wave ${w.wave}: ${w.sent} of ${w.planned} sent`} />
          </div>
        ))}
        <span class="muted">Each sending day starts with a small first wave. The rest go only if bounces and complaints stay low.</span>
      </div>
    </Card>
  );
}

export default function Page(props: { params: Record<string, string> }) {
  const id = Number(props.params.id);
  const { info } = useSession();
  const state = useApi(Number.isInteger(id) && id > 0 ? 'GET /api/emails/:id' : null, { params: { id } });
  const detail = state.data;
  useDocumentTitle(detail ? detail.content.subject : 'Email', info?.brand.companyName);

  if (state.error && !detail) {
    return (
      <>
        <PageHeader title="Email" back={{ href: '/emails', label: 'All emails' }} />
        <EmptyState icon="mail" title={state.error.status === 404 ? 'This email does not exist' : 'This email could not load'} actions={<Button href="/emails">See all emails</Button>}>
          {state.error.message}
        </EmptyState>
      </>
    );
  }
  if (!detail) {
    return (
      <>
        <PageHeader title="Email" back={{ href: '/emails', label: 'All emails' }} />
        <Card>
          <Skeleton lines={8} label="Loading the email" />
        </Card>
      </>
    );
  }

  const e = detail.email;
  const showApproval = detail.can.approve;
  const sentSomething = e.numbers.sent > 0;
  return (
    <>
      <PageHeader
        title={e.subject}
        back={{ href: '/emails', label: 'All emails' }}
        description={
          <span class="detail-head-meta">
            <StageChip stage={e.stage} />
            <span>
              {e.featureName} · {e.segmentLabel} · written {formatDate(e.createdAt)}
            </span>
          </span>
        }
        actions={<Actions detail={detail} onDetail={state.setData} />}
      />
      <div class="stack-lg">
        <StatusBanner detail={detail} />
        <div class="detail-grid">
          {showApproval && <ApprovalPanel detail={detail} onDetail={state.setData} onReload={() => void state.reload()} />}
          {sentSomething && (
            <Card title="Numbers" class="detail-span">
              <NumberTiles numbers={e.numbers} />
            </Card>
          )}
          <PreviewCard detail={detail} />
          <div class="stack">
            <FactsCard detail={detail} />
            <ChecksCard detail={detail} />
            <WavesCard waves={detail.waves} />
          </div>
          <RecipientsCard emailId={e.id} counts={detail.recipientCounts} />
          <Card title="What happened" class="detail-span">
            {detail.timeline.length === 0 ? <p class="muted">Nothing yet.</p> : <Timeline items={detail.timeline} />}
          </Card>
        </div>
      </div>
    </>
  );
}
