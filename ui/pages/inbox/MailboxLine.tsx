/** "Checked 2 minutes ago · Check now", or why the inbox is not being read. */
import { useState } from 'preact/hooks';
import type { MailboxStatus } from '../../../src/api/contract.js';
import { Button, Icon, useToast } from '../../components/index.js';
import { api, errorMessage } from '../../lib/api.js';
import { formatRelative } from '../../lib/format.js';
import { useCan } from '../../lib/session.js';

export function MailboxLine(props: { status: MailboxStatus; onChecked: () => void }) {
  const s = props.status;
  const canCheck = useCan('approver');
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    try {
      const r = await api('POST /api/inbox/check-now', {});
      if (r.mailbox.failing || r.mailbox.message) toast.problem(r.mailbox.message ?? 'The inbox could not be read.');
      else toast.good(r.newMessages === 0 ? 'No new replies.' : r.newMessages === 1 ? '1 new reply.' : `${r.newMessages} new replies.`);
      props.onChecked();
    } catch (err) {
      toast.problem(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  if (s.mode === 'off') return null;
  // Demo data is not a problem to fix, so it reads as a quiet note.
  const tone = s.mode === 'demo' ? 'info' : s.failing ? 'problem' : s.message ? 'attention' : 'ok';
  const text =
    s.mode === 'demo'
      ? 'Demo data: no real mailbox is read.'
      : s.message
        ? s.message
        : s.lastCheckAt
          ? `Checked ${formatRelative(s.lastCheckAt)}`
          : 'Not checked yet';
  return (
    <div class={`mailbox-line mailbox-${tone}`} role="status">
      <Icon name={tone === 'ok' ? 'check-circle' : tone === 'info' ? 'info' : 'alert'} size="sm" />
      <span class="grow truncate" title={text}>
        {text}
      </span>
      {s.mode === 'imap' && canCheck && (
        <Button size="sm" variant="quiet" icon="refresh" loading={busy} onClick={() => void check()}>
          Check now
        </Button>
      )}
    </div>
  );
}
