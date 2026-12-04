/**
 * Health: today's sending against the cap, bounces and complaints against the automatic pause
 * limits, the warm-up step, inbox and Claude status, and the switch that stops all sending.
 */
import { useState } from 'preact/hooks';
import type { ClaudeStatus, HealthView, MailboxStatus, RateView } from '../../../src/api/contract.js';
import { Button, Card, ConfirmDialog, Dot, useToast, type Tone } from '../../components/index.js';
import { api } from '../../lib/api.js';
import { formatNumber, formatPercent, formatRelative } from '../../lib/format.js';
import { useCan, useSession } from '../../lib/session.js';

export function Meter(props: { value: number; max: number; state?: RateView['state'] | 'brand'; label: string; limitAt?: number }) {
  const ratio = props.max > 0 ? Math.min(1, props.value / props.max) : 0;
  const cls = props.state && props.state !== 'ok' ? `meter-${props.state}` : '';
  return (
    <div class={`meter ${cls}`} role="meter" aria-label={props.label} aria-valuemin={0} aria-valuemax={props.max} aria-valuenow={props.value}>
      <span class="meter-fill" style={{ width: `${(ratio * 100).toFixed(1)}%` }} />
      {props.limitAt !== undefined && <span class="meter-limit" style={{ left: `calc(${(props.limitAt * 100).toFixed(1)}% - 1px)` }} aria-hidden="true" />}
    </div>
  );
}

function RateRow(props: { title: string; rate: RateView; what: string }) {
  const { rate } = props;
  // The bar shows up to twice the limit, with a mark where the automatic pause starts.
  const scale = rate.limit * 2;
  const words =
    rate.state === 'over'
      ? `Over the limit. Sending pauses by itself at ${formatPercent(rate.limit, 2)}.`
      : rate.state === 'near'
        ? `Getting close to the ${formatPercent(rate.limit, 2)} limit. Worth a look at your contact list.`
        : `Well under the ${formatPercent(rate.limit, 2)} limit.`;
  return (
    <div class="health-row">
      <div class="health-row-head">
        <strong>{props.title}</strong>
        <span>{formatPercent(rate.value, 2)}</span>
      </div>
      <Meter value={rate.value} max={scale} state={rate.state} label={`${props.title}: ${formatPercent(rate.value, 2)} of ${props.what}`} limitAt={0.5} />
      <span class="health-note">{words}</span>
    </div>
  );
}

const CLAUDE_TEXT: Record<ClaudeStatus, [string, Tone]> = {
  ok: ['Working', 'good'],
  not_checked: ['Key saved, not checked yet', 'neutral'],
  failing: ['Not working. Check the key in Settings.', 'problem'],
  off: ['Off. Drafts use the simple writer.', 'neutral'],
};

function inboxText(inbox: MailboxStatus): [string, Tone] {
  if (inbox.mode === 'demo') return ['Demo replies only', 'neutral'];
  if (inbox.mode === 'off') return ['Not connected', 'neutral'];
  if (inbox.failing) return [inbox.message ?? 'Cannot read new mail right now', 'problem'];
  if (inbox.lastOkAt) return [`Checked ${formatRelative(inbox.lastOkAt)}`, 'good'];
  return ['Connected, waiting for the first check', 'neutral'];
}

function SendingSwitch(props: { health: HealthView; onChanged: () => void }) {
  const { sending } = props.health;
  const canStop = useCan('approver');
  const canResume = useCan('owner');
  const toast = useToast();
  const { refresh } = useSession();
  const [dialog, setDialog] = useState<'stop' | 'resume' | null>(null);
  const done = async (message: string) => {
    toast.good(message);
    await refresh();
    props.onChanged();
  };
  return (
    <>
      {sending.stopped ? (
        <div class="stack-sm">
          <div class="health-status">
            <Dot tone="problem" />
            <span>
              <strong>All sending is stopped.</strong> {sending.reason}
            </span>
          </div>
          {canResume && (
            <Button variant="secondary" icon="play" onClick={() => setDialog('resume')}>
              Switch sending back on
            </Button>
          )}
        </div>
      ) : (
        canStop && (
          <Button variant="quiet" icon="stop" class="danger-text" onClick={() => setDialog('stop')}>
            Stop all sending
          </Button>
        )
      )}
      {dialog === 'stop' && (
        <ConfirmDialog
          title="Stop all sending?"
          message="Nothing more goes out until the owner switches it back on. Replies and drafts carry on."
          confirmLabel="Stop all sending"
          tone="danger"
          note={{ label: 'Why are you stopping?', required: true, placeholder: 'For example: checking the contact list' }}
          onConfirm={async (reason) => {
            await api('POST /api/sending/stop', { body: { reason } });
            await done('All sending is stopped.');
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'resume' && (
        <ConfirmDialog
          title="Switch sending back on?"
          message="Emails that were approved continue at the next send time."
          confirmLabel="Switch back on"
          note={{ label: 'Why is it safe to go on?', required: true }}
          onConfirm={async (note) => {
            await api('POST /api/sending/resume', { body: { note } });
            await done('Sending is switched back on.');
          }}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

export function HealthCard(props: { health: HealthView; onChanged: () => void }) {
  const h = props.health;
  const [claudeWords, claudeTone] = CLAUDE_TEXT[h.claude];
  const [inboxWords, inboxTone] = inboxText(h.inbox);
  const todayState = h.sentToday >= h.dailyCap ? 'near' : 'brand';
  return (
    <Card title="Health" footer={<SendingSwitch health={h} onChanged={props.onChanged} />}>
      <div class="health-list">
        <div class="health-row">
          <div class="health-row-head">
            <strong>Sent today</strong>
            <span>
              {formatNumber(h.sentToday)} of {formatNumber(h.dailyCap)}
            </span>
          </div>
          <Meter value={h.sentToday} max={h.dailyCap} state={todayState} label={`Sent today: ${h.sentToday} of ${h.dailyCap}`} />
          <span class="health-note">
            {h.warmup
              ? `Warm-up day ${h.warmup.day} of ${h.warmup.of}: up to ${formatNumber(h.warmup.cap)} emails today, so a new sending account builds trust slowly.`
              : 'Daily limit, so your sending account stays trusted.'}
          </span>
        </div>
        <RateRow title="Bounces" rate={h.bounceRate} what="emails sent in the last 30 days" />
        <RateRow title="Complaints" rate={h.complaintRate} what="emails sent in the last 30 days" />
        <div class="stack-sm">
          <div class="health-status">
            <Dot tone={inboxTone} />
            <span>
              <strong>Inbox:</strong> {inboxWords}
            </span>
          </div>
          <div class="health-status">
            <Dot tone={claudeTone} />
            <span>
              <strong>Claude:</strong> {claudeWords}
            </span>
          </div>
        </div>
      </div>
    </Card>
  );
}
