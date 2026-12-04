/**
 * Approve in the app. The fingerprint of the version on screen goes with the approval, so the
 * server refuses it if the email changed in the meantime (someone edited it, or Claude rewrote
 * it). Then the page reloads the new version for a fresh read.
 */
import { useState } from 'preact/hooks';
import type { EmailDetail } from '../../../src/api/contract.js';
import { Banner, Button, Card, ConfirmDialog, Icon, TextArea, useToast } from '../../components/index.js';
import { ApiError, api, errorMessage } from '../../lib/api.js';
import { formatDateTime } from '../../lib/format.js';

export function ApprovalPanel(props: { detail: EmailDetail; onDetail: (d: EmailDetail) => void; onReload: () => void }) {
  const { detail } = props;
  const toast = useToast();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);

  const approve = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api('POST /api/emails/:id/approve', {
        params: { id: detail.email.id },
        body: { fingerprint: detail.fingerprint, ...(note.trim() ? { note: note.trim() } : {}) },
      });
      props.onDetail(next);
      toast.good(next.email.sendAt ? `Approved. It goes out ${formatDateTime(next.email.sendAt)}.` : 'Approved.');
    } catch (err) {
      setError(errorMessage(err));
      // A changed or no-longer-waiting email: show the current version so the person reads it again.
      if (err instanceof ApiError && (err.status === 409 || err.status === 410)) props.onReload();
    } finally {
      setBusy(false);
    }
  };

  const expires = detail.approval.expiresAt;
  return (
    <Card class="approve-card detail-span" id="approve">
      <div class="approve-lock">
        <Icon name="check-circle" />
        <div class="stack-sm">
          <strong>You are approving exactly this version</strong>
          <span class="muted">
            Read the email below first. If anyone changes it after this, your OK no longer counts and it comes back to you.{' '}
            {expires && <>The OK is open until {formatDateTime(expires)}. </>}
            Version <span class="fingerprint">{detail.fingerprint}</span>
          </span>
        </div>
      </div>
      <TextArea label="Note for the team" optional value={note} onValue={setNote} rows={2} placeholder="For example: looks good, thank you" />
      {error && (
        <Banner tone="problem" inline>
          {error}
        </Banner>
      )}
      <div class="approve-actions">
        <Button variant="primary" size="lg" icon="check" loading={busy} onClick={() => void approve()}>
          Approve and schedule
        </Button>
        {detail.can.reject && (
          <Button variant="secondary" size="lg" disabled={busy} onClick={() => setRejecting(true)}>
            Not now
          </Button>
        )}
        <span class="muted">It goes out at the next send time, in two waves, only to people who can be emailed.</span>
      </div>
      {rejecting && (
        <ConfirmDialog
          title="Not this one?"
          message="The draft is set aside. A new one is written at the next weekly time, or you can ask for one now."
          confirmLabel="Set it aside"
          note={{ label: 'What should change?', required: true, placeholder: 'For example: pick a different feature' }}
          onConfirm={async (text) => {
            const next = await api('POST /api/emails/:id/reject', { params: { id: detail.email.id }, body: { note: text } });
            props.onDetail(next);
            toast.show('Set aside. Nothing was sent.');
          }}
          onClose={() => setRejecting(false)}
        />
      )}
    </Card>
  );
}
