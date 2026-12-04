/**
 * Settings section: Stop all sending. The kill switch: approvers may stop everything at once with
 * a reason; only the owner may switch sending back on, with a note.
 */
import { useState } from 'preact/hooks';
import { Banner, Button, Card, ConfirmDialog, Skeleton, useToast } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { formatDateTime } from '../../lib/format.js';
import { useCan, useSession } from '../../lib/session.js';
import { useSettingsView } from './context.js';

export default function Section() {
  const { view, reload } = useSettingsView();
  const { refresh } = useSession();
  const toast = useToast();
  const canStop = useCan('approver');
  const canResume = useCan('owner');
  const [dialog, setDialog] = useState<'stop' | 'resume' | null>(null);
  if (!view) return <Skeleton lines={3} label="Loading" />;
  const s = view.sending;
  const after = async (message: string) => {
    await Promise.all([reload(), refresh()]);
    setDialog(null);
    toast.good(message);
  };
  return (
    <Card title="Stop all sending">
      <div class="stack">
        {s.stopped ? (
          <Banner tone="problem" inline icon="stop">
            <strong>All sending is stopped.</strong> {s.reason && <>Reason: {s.reason}. </>}
            {s.at && <>Since {formatDateTime(s.at)}.</>}
          </Banner>
        ) : (
          <p class="section-lead">Sending is on. If something looks wrong, stop every email at once. Nothing more goes out until the owner switches it back on.</p>
        )}
        <div class="form-actions">
          {!s.stopped && canStop && (
            <Button variant="danger" size="lg" icon="stop" onClick={() => setDialog('stop')}>
              Stop all sending
            </Button>
          )}
          {s.stopped && canResume && (
            <Button variant="primary" icon="play" onClick={() => setDialog('resume')}>
              Switch sending back on
            </Button>
          )}
          {s.stopped && !canResume && <p class="muted">Only the owner can switch sending back on.</p>}
        </div>
      </div>
      {dialog === 'stop' && (
        <ConfirmDialog
          title="Stop all sending?"
          message="Every weekly email stops at once, including ones already sending. Replies you send by hand are not affected."
          confirmLabel="Stop all sending"
          tone="danger"
          note={{ label: 'Why?', required: true, placeholder: 'For example: wrong price in this week’s email' }}
          onClose={() => setDialog(null)}
          onConfirm={async (reason) => {
            await api('POST /api/sending/stop', { body: { reason } });
            await after('All sending is stopped.');
          }}
        />
      )}
      {dialog === 'resume' && (
        <ConfirmDialog
          title="Switch sending back on?"
          message="Paused weekly emails stay paused until someone resumes each one."
          confirmLabel="Switch back on"
          note={{ label: 'What was fixed?', required: true }}
          onClose={() => setDialog(null)}
          onConfirm={async (note) => {
            await api('POST /api/sending/resume', { body: { note } });
            await after('Sending is switched back on.');
          }}
        />
      )}
    </Card>
  );
}
