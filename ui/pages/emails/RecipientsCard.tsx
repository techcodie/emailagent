/** Who got the email and what happened for each person, with a filter by state. */
import { useEffect, useState } from 'preact/hooks';
import type { RecipientRow, RecipientState } from '../../../src/api/contract.js';
import { Button, Card, DataTable, EmptyState, Pagination, Skeleton, Tabs, type Column, type TabItem } from '../../components/index.js';
import { api, errorMessage } from '../../lib/api.js';
import { formatDateTime } from '../../lib/format.js';
import { Link } from '../../lib/router.js';
import { STATE_TEXT, StateChip } from './stage.js';

type Filter = 'all' | RecipientState;

const COLUMNS: Column<RecipientRow>[] = [
  {
    key: 'person',
    header: 'Person',
    cell: (r) => (
      <span class="recipient-name">
        <span>{r.name ?? 'No name'}</span>
        <span>{r.email}</span>
      </span>
    ),
  },
  { key: 'state', header: 'What happened', cell: (r) => <StateChip state={r.state} /> },
  { key: 'wave', header: 'Wave', cell: (r) => String(r.wave), hideOnPhone: true },
  { key: 'sent', header: 'Sent', cell: (r) => (r.sentAt ? formatDateTime(r.sentAt) : '–') },
  {
    key: 'reply',
    header: 'Reply',
    cell: (r) => (r.threadId !== null ? <Link href={`/inbox/${r.threadId}`}>Open reply</Link> : '–'),
  },
];

export function RecipientsCard(props: { emailId: number; counts: Record<RecipientState, number> }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [rows, setRows] = useState<RecipientRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = Object.values(props.counts).reduce((a, b) => a + b, 0);

  const tabs: TabItem<Filter>[] = [
    { value: 'all', label: 'Everyone', count: total },
    ...(Object.keys(STATE_TEXT) as RecipientState[]).filter((s) => props.counts[s] > 0).map((s) => ({ value: s, label: STATE_TEXT[s].text, count: props.counts[s] })),
  ];

  const load = async (from: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const page = await api('GET /api/emails/:id/recipients', {
        params: { id: props.emailId },
        query: { ...(filter === 'all' ? {} : { state: filter }), ...(from ? { cursor: from } : {}), limit: 50 },
      });
      setRows((old) => (from && old ? [...old, ...page.items] : page.items));
      setCursor(page.nextCursor);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (total === 0) return;
    setRows(null);
    void load(null);
  }, [filter, props.emailId, total]);

  return (
    <Card title="Who gets it" class="detail-span" flush>
      {total === 0 ? (
        <EmptyState icon="users" title="Nobody yet">
          People are chosen when the email is approved: only those who agreed to these emails and are not on the Do not email list.
        </EmptyState>
      ) : (
        <>
          <div class="recipients-head">
            <Tabs label="Show people" value={filter} items={tabs} onValue={setFilter} />
          </div>
          {error && !rows ? (
            <EmptyState icon="alert" title="This list could not load" actions={<Button onClick={() => void load(null)}>Try again</Button>}>
              {error}
            </EmptyState>
          ) : !rows ? (
            <div class="card-body">
              <Skeleton lines={5} label="Loading people" />
            </div>
          ) : (
            <>
              <DataTable label="People this email goes to" columns={COLUMNS} rows={rows} rowKey={(r) => r.contactId} cardTitle={(r) => r.name ?? r.email} />
              <Pagination hasMore={cursor !== null} loading={loading} onMore={() => void load(cursor)} />
            </>
          )}
        </>
      )}
    </Card>
  );
}
