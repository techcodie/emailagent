/**
 * One contact: who they are, their standing, the consent on record, the "Do not email" reason,
 * everything that happened with them, and their conversations.
 */
import { useState } from 'preact/hooks';
import type { ContactDetail, ContactHistoryKind, ConsentView } from '../../src/api/contract.js';
import { Banner, Button, Card, ConfirmDialog, Dot, EmptyState, LabelChip, Modal, PageHeader, Skeleton, useToast, type Tone } from '../components/index.js';
import { api } from '../lib/api.js';
import { formatDate, formatDateTime, formatRelative } from '../lib/format.js';
import { useApi } from '../lib/hooks.js';
import { Link } from '../lib/router.js';
import { useCan } from '../lib/session.js';
import { useConsentFields } from './contacts/ContactForm.js';
import { StandingChip } from './contacts/standing.js';
import { FormError, useSaving } from './settings/forms.js';
import './settings/settings.css';

const HISTORY_TONE: Partial<Record<ContactHistoryKind, Tone>> = {
  consent_given: 'good',
  delivered: 'good',
  clicked: 'good',
  replied: 'info',
  reply_sent: 'info',
  consent_withdrawn: 'attention',
  bounced: 'problem',
  complained: 'problem',
  unsubscribed: 'attention',
  do_not_email: 'problem',
};

const METHOD_TEXT: Record<NonNullable<ConsentView['method']>, string> = {
  form: 'Signed up on a form',
  written_reply: 'Said yes in writing',
  other: 'Another way, with written proof',
};

export default function Page(props: { params: Record<string, string> }) {
  const id = Number(props.params.id);
  const detail = useApi('GET /api/contacts/:id', { params: { id } });
  const canEdit = useCan('approver');
  const [stopping, setStopping] = useState(false);
  const [recording, setRecording] = useState(false);
  const toast = useToast();

  if (detail.error && !detail.data) {
    return (
      <>
        <PageHeader title="Contact" back={{ href: '/contacts', label: 'Contacts' }} />
        <EmptyState icon="user" title={detail.error.status === 404 ? 'This contact is not here' : 'Could not load this contact'} actions={<Button href="/contacts">See all contacts</Button>}>
          {detail.error.status === 404 ? 'It may have been removed with the demo data.' : detail.error.message}
        </EmptyState>
      </>
    );
  }
  const data = detail.data;
  if (!data) return <Skeleton lines={10} label="Loading contact" />;
  const c = data.contact;

  return (
    <>
      <PageHeader
        title={c.name ?? c.email}
        back={{ href: '/contacts', label: 'Contacts' }}
        description={
          <span class="row" style={{ flexWrap: 'wrap', gap: 'var(--s2)' }}>
            <StandingChip standing={c.standing} />
            <span class="muted">{c.name ? c.email : ''}</span>
          </span>
        }
        actions={
          canEdit && (
            <>
              {c.standing === 'kept_only' && data.consent.status !== 'withdrawn' && (
                <Button variant="secondary" icon="check" onClick={() => setRecording(true)}>
                  Record consent
                </Button>
              )}
              {c.standing !== 'do_not_email' && (
                <Button variant="danger" icon="ban" onClick={() => setStopping(true)}>
                  Do not email
                </Button>
              )}
            </>
          )
        }
      />
      <div class="stack-lg">
        {data.doNotEmail && (
          <Banner tone="problem" inline icon="ban">
            <strong>Do not email.</strong> {data.doNotEmail.reason}, {formatDate(data.doNotEmail.at)}. This person is never emailed again, even if imported again.
          </Banner>
        )}
        <div class="grid-2">
          <Card title="Details">
            <dl class="kv">
              <dt>Email</dt>
              <dd>{c.email}</dd>
              <dt>Company</dt>
              <dd>{c.company ?? '—'}</dd>
              <dt>Role</dt>
              <dd>{c.role ?? '—'}</dd>
              <dt>Group</dt>
              <dd>{c.segmentLabel}</dd>
              <dt>Country</dt>
              <dd>{c.country ?? '—'}</dd>
              <dt>Came from</dt>
              <dd>{c.source ?? '—'}</dd>
              <dt>Added</dt>
              <dd>{formatDate(c.createdAt)}</dd>
              <dt>Last emailed</dt>
              <dd>{c.lastEmailedAt ? formatDateTime(c.lastEmailedAt) : 'Never'}</dd>
            </dl>
          </Card>
          <Card title="Consent">
            <ConsentBlock consent={data.consent} />
          </Card>
        </div>
        <Card title="Conversations" flush={data.threads.length > 0}>
          {data.threads.length === 0 ? (
            <p class="muted" style={{ margin: 0 }}>
              No replies from this person yet. When they reply, the conversation shows here and in your Inbox.
            </p>
          ) : (
            <div class="list">
              {data.threads.map((t) => (
                <Link key={t.id} href={`/inbox/${t.id}`} class="list-row">
                  <span class="cell-main grow">
                    <strong class="truncate">{t.subject}</strong>
                    <span class="cell-sub truncate">{t.summary ?? t.snippet}</span>
                  </span>
                  {t.label && <LabelChip label={t.label} />}
                  <span class="cell-sub nowrap">{formatRelative(t.lastMessageAt)}</span>
                </Link>
              ))}
            </div>
          )}
        </Card>
        <Card title="History">
          {data.history.length === 0 ? (
            <p class="muted">Nothing yet.</p>
          ) : (
            <ol class="history">
              {data.history.map((h, i) => (
                <li key={`${h.kind}-${i}`}>
                  <Dot tone={HISTORY_TONE[h.kind] ?? 'neutral'} />
                  <span>{h.href ? <Link href={h.href}>{h.title}</Link> : h.title}</span>
                  <time class="cell-sub nowrap" dateTime={h.at} title={formatDateTime(h.at)}>
                    {formatDate(h.at)}
                  </time>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </div>
      {stopping && (
        <DoNotEmailDialog
          name={c.name ?? c.email}
          id={id}
          onClose={() => setStopping(false)}
          onDone={(d) => {
            detail.setData(d);
            setStopping(false);
            toast.good('Added to Do not email.');
          }}
        />
      )}
      {recording && (
        <RecordConsent
          id={id}
          onClose={() => setRecording(false)}
          onDone={(d) => {
            detail.setData(d);
            setRecording(false);
            toast.good(d.contact.standing === 'can_email' ? 'Consent recorded. They can be emailed now.' : 'Consent recorded.');
          }}
        />
      )}
    </>
  );
}

function ConsentBlock({ consent }: { consent: ConsentView }) {
  if (consent.status === 'none') {
    return <p class="muted" style={{ margin: 0 }}>No consent on record, so this person is kept only and never emailed.</p>;
  }
  return (
    <dl class="kv">
      <dt>Status</dt>
      <dd>{consent.status === 'granted' ? 'Agreed' : 'Withdrawn'}</dd>
      {consent.method && (
        <>
          <dt>How</dt>
          <dd>{METHOD_TEXT[consent.method]}</dd>
        </>
      )}
      {consent.at && (
        <>
          <dt>When</dt>
          <dd>{formatDate(consent.at)}</dd>
        </>
      )}
      {consent.where && (
        <>
          <dt>Where</dt>
          <dd>{consent.where}</dd>
        </>
      )}
      {consent.proof && (
        <>
          <dt>Proof kept</dt>
          <dd>{consent.proof}</dd>
        </>
      )}
      {consent.wording && (
        <>
          <dt>Words</dt>
          <dd>{consent.wording}</dd>
        </>
      )}
      {consent.withdrawnAt && (
        <>
          <dt>Withdrawn</dt>
          <dd>
            {formatDate(consent.withdrawnAt)}
            {consent.withdrawalMethod ? `, ${consent.withdrawalMethod}` : ''}
          </dd>
        </>
      )}
    </dl>
  );
}

function DoNotEmailDialog(props: { id: number; name: string; onClose: () => void; onDone: (d: ContactDetail) => void }) {
  return (
    <ConfirmDialog
      title={`Never email ${props.name}?`}
      message="They are taken out of every email, now and later, and their consent is marked withdrawn. This cannot be undone here."
      confirmLabel="Do not email"
      tone="danger"
      note={{ label: 'Note', required: false, placeholder: 'For example: asked on the phone' }}
      onClose={props.onClose}
      onConfirm={async (note) => props.onDone(await api('POST /api/contacts/:id/do-not-email', { params: { id: props.id }, body: note.trim() ? { note: note.trim() } : {} }))}
    />
  );
}

function RecordConsent(props: { id: number; onClose: () => void; onDone: (d: ContactDetail) => void }) {
  const saving = useSaving();
  const consent = useConsentFields();
  const submit = (e: Event) => {
    e.preventDefault();
    void saving.run(async () => props.onDone(await api('PATCH /api/contacts/:id', { params: { id: props.id }, body: { consent: consent.body() } })));
  };
  return (
    <Modal
      title="Record consent"
      description="Only when this person really agreed to get your emails. Keep the proof where you say."
      onClose={props.onClose}
      dismissOnOverlay={false}
      footer={
        <>
          <Button variant="quiet" onClick={props.onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="record-consent" loading={saving.busy} disabled={!consent.ready}>
            Save
          </Button>
        </>
      }
    >
      <form id="record-consent" class="stack" onSubmit={submit} noValidate>
        <FormError error={saving.error} />
        {consent.render(saving.fields)}
      </form>
    </Modal>
  );
}
