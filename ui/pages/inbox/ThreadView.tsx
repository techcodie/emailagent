/** The right pane: who it is, the summary, every message in order and the answer. */
import { useState } from 'preact/hooks';
import type { ContactStanding, ThreadDetail } from '../../../src/api/contract.js';
import { Avatar, Banner, Button, Chip, ConfirmDialog, Icon, LabelChip, Skeleton, useToast } from '../../components/index.js';
import { api, errorMessage } from '../../lib/api.js';
import { Link } from '../../lib/router.js';
import { useCan, useSession } from '../../lib/session.js';
import { Message } from './Message.js';
import { ReplyEditor } from './ReplyEditor.js';

const STANDING: Record<ContactStanding, { text: string; tone: 'good' | 'neutral' | 'problem' }> = {
  can_email: { text: 'Can be emailed', tone: 'good' },
  kept_only: { text: 'Kept only (no consent)', tone: 'neutral' },
  do_not_email: { text: 'Do not email', tone: 'problem' },
};

export function ThreadView(props: {
  detail: ThreadDetail | null;
  loading: boolean;
  error: string | null;
  backHref: string;
  focusKey: number;
  onChange: (d: ThreadDetail) => void;
}) {
  const { detail } = props;
  const canAct = useCan('approver');
  const { info } = useSession();
  const toast = useToast();
  const [confirmDne, setConfirmDne] = useState(false);
  const [busyDone, setBusyDone] = useState(false);

  if (props.error) {
    return (
      <section class="thread">
        <Link href={props.backHref} class="thread-back">
          <Icon name="arrow-left" size="sm" /> Inbox
        </Link>
        <Banner tone="problem" inline>
          {props.error}
        </Banner>
      </section>
    );
  }
  if (!detail) {
    return (
      <section class="thread" aria-busy="true">
        <Skeleton lines={2} label="Loading the conversation" />
        <Skeleton block />
        <Skeleton lines={4} />
      </section>
    );
  }
  const t = detail.thread;
  const who = t.contactName ?? t.contactEmail;
  const standing = detail.contact ? STANDING[detail.contact.standing] : t.doNotEmail ? STANDING.do_not_email : null;

  const toggleDone = async () => {
    setBusyDone(true);
    try {
      const next = await api('POST /api/inbox/threads/:id/done', { params: { id: String(t.id) }, body: { done: !t.done } });
      props.onChange(next);
      toast.good(next.thread.done ? 'Marked done.' : 'Moved back to the inbox.');
    } catch (err) {
      toast.problem(errorMessage(err));
    } finally {
      setBusyDone(false);
    }
  };

  return (
    <section class="thread" aria-labelledby="thread-title">
      <Link href={props.backHref} class="thread-back">
        <Icon name="arrow-left" size="sm" /> Inbox
      </Link>
      <header class="thread-head">
        <Avatar name={who} size="lg" />
        <div class="thread-who">
          <h2 id="thread-title" class="truncate">
            {who}
          </h2>
          <div class="thread-sub">
            <span class="truncate">{t.contactEmail}</span>
            {standing && <Chip tone={standing.tone}>{standing.text}</Chip>}
          </div>
        </div>
        <div class="thread-tools">
          {t.contactId !== null && (
            <Button size="sm" variant="secondary" icon="user" href={`/contacts/${t.contactId}`}>
              Open contact
            </Button>
          )}
          {canAct && (
            <Button size="sm" variant="secondary" icon={t.done ? 'inbox' : 'check'} loading={busyDone} onClick={() => void toggleDone()}>
              {t.done ? 'Not done' : 'Mark done'}
            </Button>
          )}
          {canAct && !t.doNotEmail && (
            <Button size="sm" variant="quiet" icon="ban" onClick={() => setConfirmDne(true)}>
              Do not email
            </Button>
          )}
        </div>
      </header>

      {(t.summary || t.label) && (
        <div class={`thread-summary ${t.label ? `summary-${t.label}` : ''}`}>
          <div class="row">
            {t.label && <LabelChip label={t.label} />}
            {t.needsReply && !t.done && <span class="needs-reply">Needs a reply</span>}
          </div>
          {t.summary && <p>{t.summary}</p>}
        </div>
      )}

      <div class="thread-subject">
        <Icon name="mail" size="sm" />
        <span>{t.subject}</span>
      </div>

      <div class="thread-messages">
        {detail.messages.map((m) => (
          <Message key={m.id} m={m} companyName={info?.brand.companyName ?? 'Us'} />
        ))}
      </div>

      {canAct ? (
        <ReplyEditor detail={detail} onChange={props.onChange} focusKey={props.focusKey} />
      ) : (
        <p class="muted thread-viewer-note">You can read this conversation. People with the approver role can answer it.</p>
      )}

      {confirmDne && (
        <ConfirmDialog
          title={`Stop all emails to ${who}?`}
          message="They go on the Do not email list. No weekly email or reply will reach them again unless the owner takes them off."
          confirmLabel="Do not email"
          tone="danger"
          note={{ label: 'Why? (optional)', required: false, placeholder: 'For example: asked on the phone' }}
          onConfirm={async (note) => {
            const next = await api('POST /api/inbox/threads/:id/do-not-email', { params: { id: String(t.id) }, body: note ? { note } : {} });
            props.onChange(next);
            toast.good(`${who} is on the Do not email list.`);
          }}
          onClose={() => setConfirmDne(false)}
        />
      )}
    </section>
  );
}
