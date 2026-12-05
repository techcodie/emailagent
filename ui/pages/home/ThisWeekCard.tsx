/** "This week": where the weekly email stands, and the one thing to do next as a big button. */
import { useState } from 'preact/hooks';
import type { ThisWeek } from '../../../src/api/contract.js';
import { Button, Card, Stepper, useToast } from '../../components/index.js';
import { api, errorMessage } from '../../lib/api.js';
import { formatDateTime } from '../../lib/format.js';
import { navigate } from '../../lib/router.js';

export function ThisWeekCard(props: { week: ThisWeek; onChanged: () => void }) {
  const { week } = props;
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const steps = week.steps.map((s) => ({ id: s.id, label: s.label, note: s.detail ?? undefined }));
  const currentIndex = week.steps.findIndex((s) => s.state === 'current' || s.state === 'problem');
  const finished = week.steps.every((s) => s.state === 'done');
  const problem = week.steps.some((s) => s.state === 'problem');
  const action = week.nextAction;
  // A new install (or a quiet week) can have its email written straight away.
  const offerDraft = action.kind === 'draft_now' && week.emailId === null;

  const draftNow = async () => {
    setBusy(true);
    try {
      const result = await api('POST /api/emails/draft-now', { body: {} });
      if (result.emailId !== null) {
        toast.show(result.outcome === 'pending_approval' ? 'Draft written. It is waiting for your OK.' : result.message, { tone: result.outcome === 'blocked' ? 'attention' : 'good' });
        navigate(`/emails/${result.emailId}`);
      } else {
        toast.show(result.message, { tone: result.outcome === 'failed' ? 'problem' : 'neutral' });
        props.onChanged();
      }
    } catch (err) {
      toast.problem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card class="week-card home-span" id="this-week">
      <div class="stack-sm">
        <span class="week-eyebrow">This week</span>
        <h2 class="week-headline">
          <Headline text={week.headline} />
          {offerDraft && (
            <>
              {' '}
              <span class="week-offer">Want one now?</span>
            </>
          )}
        </h2>
      </div>
      <Stepper steps={steps} current={currentIndex < 0 ? (finished ? steps.length : 0) : currentIndex} finished={finished} problem={problem} label="This week's email" />
      <div class="week-action">
        {action.kind === 'draft_now' ? (
          <Button variant="primary" size="lg" icon="sparkles" loading={busy} onClick={() => void draftNow()}>
            {action.label}
          </Button>
        ) : action.kind !== 'none' ? (
          <Button variant="primary" size="lg" href={action.href} iconRight="arrow-right">
            {action.label}
          </Button>
        ) : (
          <Button variant="secondary" size="lg" href={action.href} iconRight="arrow-right">
            {action.label}
          </Button>
        )}
        {week.nextDraftAt && <span class="muted">Next draft: {formatDateTime(week.nextDraftAt)}</span>}
      </div>
    </Card>
  );
}

/** "Waiting for your OK on “Subject”": the quoted subject goes on its own lighter line. */
function Headline(props: { text: string }) {
  const m = /^(.*?)\s*(“[^”]+”)(.*)$/.exec(props.text);
  if (!m || !m[1]) return <>{props.text}</>;
  return (
    <>
      {m[1]}
      <span class="week-headline-subject">
        {m[2]}
        {m[3]}
      </span>
    </>
  );
}
