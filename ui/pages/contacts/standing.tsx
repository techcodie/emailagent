/** How a contact's standing reads everywhere: the glossary words, one tone each. */
import type { ContactStanding } from '../../../src/api/contract.js';
import { Chip, type Tone } from '../../components/index.js';

export const STANDING_TEXT: Record<ContactStanding, { text: string; tone: Tone }> = {
  can_email: { text: 'Can be emailed', tone: 'good' },
  kept_only: { text: 'Kept only (no consent)', tone: 'neutral' },
  do_not_email: { text: 'Do not email', tone: 'problem' },
};

export function StandingChip({ standing }: { standing: ContactStanding }) {
  const { text, tone } = STANDING_TEXT[standing];
  return (
    <Chip tone={tone} dot class="standing-chip">
      {text}
    </Chip>
  );
}
