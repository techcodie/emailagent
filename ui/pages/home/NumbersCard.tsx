/** The numbers for this week's email and for the last 30 days, as calm tiles. */
import { useState } from 'preact/hooks';
import type { EmailNumbers } from '../../../src/api/contract.js';
import { Card, SegmentedControl, Stat } from '../../components/index.js';
import { formatPercent } from '../../lib/format.js';

type View = 'email' | 'month';

function share(part: number, whole: number): string | undefined {
  return whole > 0 && part > 0 ? `${formatPercent(part / whole)} of sent` : undefined;
}

export function NumberTiles(props: { numbers: EmailNumbers }) {
  const n = props.numbers;
  return (
    <div class="numbers-grid">
      <Stat label="Sent" value={n.sent} note={n.recipients > n.sent ? `of ${n.recipients} planned` : undefined} />
      <Stat label="Delivered" value={n.delivered} note={share(n.delivered, n.sent)} />
      <Stat label="Clicks" value={n.clicks} note={share(n.clicks, n.sent)} />
      <Stat label="Replies" value={n.replies} note={share(n.replies, n.sent)} />
      <Stat label="Interested" value={n.interested} tone={n.interested > 0 ? 'good' : undefined} />
      <Stat label="Unsubscribes" value={n.unsubscribes} />
      <Stat label="Bounces" value={n.bounces} tone={n.bounces > 0 ? 'attention' : undefined} />
    </div>
  );
}

export function NumbersCard(props: { thisEmail: EmailNumbers | null; last30Days: EmailNumbers }) {
  // Until this week's email has gone out, its numbers are all zero: the month says more.
  const [view, setView] = useState<View>(props.thisEmail && props.thisEmail.sent > 0 ? 'email' : 'month');
  const numbers = view === 'email' ? props.thisEmail : props.last30Days;
  return (
    <Card
      class="home-span"
      title={
        <div class="numbers-head grow">
          <h2>Numbers</h2>
          <SegmentedControl
            label="Which numbers"
            value={view}
            onValue={setView}
            options={[
              { value: 'email', label: 'This email' },
              { value: 'month', label: 'Last 30 days' },
            ]}
          />
        </div>
      }
    >
      {numbers ? (
        <NumberTiles numbers={numbers} />
      ) : (
        <p class="numbers-empty">There is no email this week yet. Numbers show here once one goes out.</p>
      )}
    </Card>
  );
}
