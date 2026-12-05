/** Plain words and a tone for each stage of a weekly email and each recipient's state. */
import type { EmailStage, RecipientState } from '../../../src/api/contract.js';
import { Chip, type Tone } from '../../components/index.js';

export const STAGE_TEXT: Record<EmailStage, { text: string; tone: Tone }> = {
  draft: { text: 'Draft', tone: 'neutral' },
  blocked: { text: 'Stopped by checks', tone: 'attention' },
  waiting_for_ok: { text: 'Waiting for your OK', tone: 'info' },
  scheduled: { text: 'Scheduled', tone: 'info' },
  sending: { text: 'Sending', tone: 'info' },
  paused: { text: 'Paused', tone: 'problem' },
  sent: { text: 'Sent', tone: 'good' },
  rejected: { text: 'Not approved', tone: 'neutral' },
  expired: { text: 'Time ran out', tone: 'neutral' },
  cancelled: { text: 'Cancelled', tone: 'neutral' },
  failed: { text: 'Could not be written', tone: 'problem' },
};

export function StageChip(props: { stage: EmailStage }) {
  const { text, tone } = STAGE_TEXT[props.stage];
  return (
    <Chip tone={tone} dot>
      {text}
    </Chip>
  );
}

export const STATE_TEXT: Record<RecipientState, { text: string; tone: Tone }> = {
  queued: { text: 'Waiting to send', tone: 'neutral' },
  // "Sent" is the total on the Numbers card; here it means no delivery news has come back yet.
  sent: { text: 'No delivery news yet', tone: 'neutral' },
  delivered: { text: 'Delivered', tone: 'neutral' },
  clicked: { text: 'Clicked', tone: 'info' },
  replied: { text: 'Replied', tone: 'good' },
  bounced: { text: 'Bounced', tone: 'attention' },
  unsubscribed: { text: 'Unsubscribed', tone: 'neutral' },
  complained: { text: 'Marked as spam', tone: 'problem' },
  failed: { text: 'Could not send', tone: 'problem' },
  skipped: { text: 'Skipped', tone: 'neutral' },
};

export function StateChip(props: { state: RecipientState }) {
  const { text, tone } = STATE_TEXT[props.state];
  return <Chip tone={tone}>{text}</Chip>;
}
